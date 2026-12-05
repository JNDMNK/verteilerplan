/**
 * Anmeldung, Abmeldung, eigenes Profil, Passwort ändern, TOTP-2FA.
 *
 * Login-Ablauf mit 2FA: POST /api/auth/login {email, password}
 *   → 401 { code: 'TOTP_REQUIRED' } wenn 2FA aktiv und kein Code mitgeschickt
 *   → Client fragt Code ab und sendet erneut {email, password, totp}
 * Sperre: nach LOGIN_MAX_ATTEMPTS Fehlversuchen (Passwort ODER Code) für LOGIN_LOCK_MINUTES.
 */
import type { FastifyInstance } from 'fastify';
import { checkPassword, hasPermission, LoginRequestSchema, PasswordChangeSchema, TotpCodeSchema } from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError } from '../errors.js';
import { dummyVerify, hashPassword, verifyPassword } from '../security/passwords.js';
import { decrypt, encrypt } from '../security/crypto.js';
import { generateTotpSecret, otpauthUri, verifyTotp } from '../security/totp.js';
import { audit } from '../audit.js';
import { getCompany } from '../settingsStore.js';

const INVALID = () => new HttpError(401, 'E-Mail oder Passwort falsch.', 'INVALID_CREDENTIALS');

export default async function authRoutes(app: FastifyInstance) {
  const { db, config } = app;

  async function registerFailure(userId: string, ip: string, reason: string) {
    await db.query(
      `UPDATE users SET failed_logins = failed_logins + 1,
              locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
        WHERE id = $1`,
      [userId, config.loginMaxAttempts, config.loginLockMinutes],
    );
    await audit(db, { userId, action: 'auth.login_failed', ip, details: { reason } });
  }

  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(LoginRequestSchema, req.body);
    const { rows } = await db.query(
      `SELECT id, password_hash, active, totp_enabled, totp_secret_enc, totp_last_step, locked_until
         FROM users WHERE lower(email) = $1`,
      [body.email],
    );
    const u = rows[0];
    if (!u) {
      await dummyVerify(body.password);
      throw INVALID();
    }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      const mins = Math.ceil((new Date(u.locked_until).getTime() - Date.now()) / 60000);
      throw new HttpError(423, `Zu viele Fehlversuche. Konto für ${mins} Minute(n) gesperrt.`, 'LOCKED');
    }
    const ok = await verifyPassword(u.password_hash, body.password);
    if (!ok || !u.active) {
      if (u.active) await registerFailure(u.id, req.ip, 'password');
      throw INVALID();
    }
    if (u.totp_enabled) {
      if (!body.totp) throw new HttpError(401, 'Bitte Code aus der Authenticator-App eingeben.', 'TOTP_REQUIRED');
      const secret = decrypt(u.totp_secret_enc, config.appSecret, 'totp');
      const step = verifyTotp(secret, body.totp, Date.now(), u.totp_last_step);
      if (step === null) {
        await registerFailure(u.id, req.ip, 'totp');
        throw new HttpError(401, 'Code ungültig oder abgelaufen.', 'TOTP_INVALID');
      }
      await db.query('UPDATE users SET totp_last_step = $2 WHERE id = $1', [u.id, step]);
    }
    await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
    await app.createSession(req, reply, u.id);
    await audit(db, { userId: u.id, action: 'auth.login', ip: req.ip });
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.user) await audit(db, { userId: req.user.id, action: 'auth.logout', ip: req.ip });
    await app.destroySession(req, reply);
    return { ok: true };
  });

  /** Eigener Benutzer + effektive Rechte (für die Oberfläche) */
  app.get('/api/auth/me', { preHandler: app.requireAuth }, async (req) => {
    const u = req.user!;
    const company = await getCompany(db);
    return {
      id: u.id, email: u.email, name: u.name, role: u.role,
      canSeePurchasePrices: hasPermission(u, 'prices.purchase'),
      totpEnabled: u.totpEnabled,
      permissions: {
        projectsWrite: hasPermission(u, 'projects.write'),
        usersManage: hasPermission(u, 'users.manage'),
        settingsManage: hasPermission(u, 'settings.manage'),
        pricesPurchase: hasPermission(u, 'prices.purchase'),
        articlesManage: hasPermission(u, 'articles.manage'),
      },
      companyName: company.name,
      version: config.version,
    };
  });

  app.post('/api/auth/password', { preHandler: app.requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(PasswordChangeSchema, req.body);
    const u = req.user!;
    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    if (!(await verifyPassword(rows[0].password_hash, body.currentPassword))) {
      throw new HttpError(400, 'Aktuelles Passwort ist falsch.', 'BAD_PASSWORD');
    }
    const pw = checkPassword(body.newPassword, { email: u.email, name: u.name });
    if (!pw.ok) throw new HttpError(400, pw.problems.join(' '), 'WEAK_PASSWORD');
    await db.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [u.id, await hashPassword(body.newPassword)]);
    // alle anderen Sessions beenden
    await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [u.id, u.sessionId]);
    await audit(db, { userId: u.id, action: 'auth.password_changed', ip: req.ip });
    return { ok: true };
  });

  /** Schritt 1: neues Secret erzeugen (noch nicht aktiv) */
  app.post('/api/auth/totp/setup', { preHandler: app.requireAuth }, async (req) => {
    const u = req.user!;
    if (u.totpEnabled) throw new HttpError(400, '2FA ist bereits aktiv.', 'TOTP_ACTIVE');
    const secret = generateTotpSecret();
    await db.query('UPDATE users SET totp_secret_enc = $2 WHERE id = $1', [u.id, encrypt(secret, config.appSecret, 'totp')]);
    const company = await getCompany(db);
    return { secret, otpauthUri: otpauthUri(secret, u.email, company.name ? `Verteilerplaner ${company.name}` : 'Verteilerplaner') };
  });

  /** Schritt 2: mit erstem Code bestätigen → aktiv */
  app.post('/api/auth/totp/enable', { preHandler: app.requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { code } = parse(TotpCodeSchema, req.body);
    const u = req.user!;
    const { rows } = await db.query('SELECT totp_secret_enc FROM users WHERE id = $1', [u.id]);
    if (!rows[0]?.totp_secret_enc) throw new HttpError(400, 'Bitte 2FA-Einrichtung zuerst starten.', 'TOTP_NOT_SETUP');
    const step = verifyTotp(decrypt(rows[0].totp_secret_enc, config.appSecret, 'totp'), code);
    if (step === null) throw new HttpError(400, 'Code ungültig. Uhrzeit am Handy prüfen.', 'TOTP_INVALID');
    await db.query('UPDATE users SET totp_enabled = true, totp_last_step = $2 WHERE id = $1', [u.id, step]);
    await audit(db, { userId: u.id, action: 'auth.totp_enabled', ip: req.ip });
    return { ok: true };
  });

  app.post('/api/auth/totp/disable', { preHandler: app.requireAuth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const { code } = parse(TotpCodeSchema, req.body);
    const u = req.user!;
    const { rows } = await db.query('SELECT totp_secret_enc, totp_last_step FROM users WHERE id = $1 AND totp_enabled', [u.id]);
    if (!rows[0]) throw new HttpError(400, '2FA ist nicht aktiv.', 'TOTP_INACTIVE');
    const step = verifyTotp(decrypt(rows[0].totp_secret_enc, config.appSecret, 'totp'), code, Date.now(), rows[0].totp_last_step);
    if (step === null) throw new HttpError(400, 'Code ungültig.', 'TOTP_INVALID');
    await db.query('UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL WHERE id = $1', [u.id]);
    await audit(db, { userId: u.id, action: 'auth.totp_disabled', ip: req.ip });
    return { ok: true };
  });
}

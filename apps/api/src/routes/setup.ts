/**
 * Ersteinrichtung: legt den ersten Admin an – nur solange es keinen Benutzer gibt
 * und nur mit dem SETUP_TOKEN aus der .env. Es gibt keine Standardpasswörter.
 */
import type { FastifyInstance } from 'fastify';
import { checkPassword, SetupRequestSchema } from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError } from '../errors.js';
import { safeEqual } from '../security/crypto.js';
import { hashPassword } from '../security/passwords.js';
import { tx } from '../db.js';
import { putSetting } from '../settingsStore.js';
import { audit } from '../audit.js';

async function userCount(app: FastifyInstance): Promise<number> {
  const { rows } = await app.db.query('SELECT count(*)::int AS n FROM users');
  return rows[0].n as number;
}

export default async function setupRoutes(app: FastifyInstance) {
  app.get('/api/setup/status', async () => {
    const needsSetup = (await userCount(app)) === 0;
    return { needsSetup, setupTokenConfigured: !!app.config.setupToken };
  });

  app.post('/api/setup', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(SetupRequestSchema, req.body);
    if (!app.config.setupToken) {
      throw new HttpError(400, 'SETUP_TOKEN ist in der .env nicht gesetzt. Bitte setzen und Container neu starten.', 'NO_SETUP_TOKEN');
    }
    if (!safeEqual(body.setupToken, app.config.setupToken)) {
      throw new HttpError(403, 'Setup-Token ist falsch.', 'BAD_SETUP_TOKEN');
    }
    const pw = checkPassword(body.password, { email: body.email, name: body.name });
    if (!pw.ok) throw new HttpError(400, pw.problems.join(' '), 'WEAK_PASSWORD');
    const hash = await hashPassword(body.password);

    const userId = await tx(app.db, async (c) => {
      // Sperre gegen gleichzeitige Ersteinrichtung
      await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
      const { rows } = await c.query('SELECT count(*)::int AS n FROM users');
      if (rows[0].n > 0) throw new HttpError(409, 'Die Einrichtung wurde bereits abgeschlossen.', 'ALREADY_SETUP');
      const ins = await c.query(
        `INSERT INTO users(email, name, password_hash, role, can_see_purchase_prices)
         VALUES ($1, $2, $3, 'admin', true) RETURNING id`,
        [body.email, body.name, hash],
      );
      await putSetting(c, 'company', { name: body.companyName }, ins.rows[0].id);
      return ins.rows[0].id as string;
    });
    await audit(app.db, { userId, action: 'setup.completed', ip: req.ip });
    await app.createSession(req, reply, userId);
    return { ok: true };
  });
}

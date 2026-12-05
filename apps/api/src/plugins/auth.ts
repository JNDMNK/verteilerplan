/**
 * Authentifizierung über serverseitige Sessions.
 *
 * - Cookie `vp_session` enthält ein zufälliges Token; in der DB liegt nur dessen SHA-256.
 * - `request.user` wird für jede Anfrage aus dem Cookie geladen.
 * - `app.requireAuth` / `app.requirePermission(p)` als preHandler in Routen.
 * - CSRF-Schutz: schreibende Anfragen brauchen den Header `X-Requested-With`
 *   (erzwingt CORS-Preflight, das wir nicht erlauben) und – falls PUBLIC_URL gesetzt –
 *   einen passenden Origin.
 */
import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasPermission, type Permission, type Role } from '@vp/shared';
import { randomToken, sha256 } from '../security/crypto.js';
import { forbidden, HttpError, unauthorized } from '../errors.js';
import type { Config } from '../config.js';
import type { Db } from '../db.js';

export const SESSION_COOKIE = 'vp_session';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  canSeePurchasePrices: boolean;
  totpEnabled: boolean;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: SessionUser | null;
  }
  interface FastifyInstance {
    db: Db;
    config: Config;
    requireAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requirePermission: (p: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    createSession: (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<void>;
    destroySession: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export function can(user: SessionUser | null, p: Permission): boolean {
  return !!user && hasPermission(user, p);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export default fp(async function authPlugin(app: FastifyInstance) {
  const { config, db } = app;

  const isSecure = (req: FastifyRequest) =>
    config.cookieSecure === 'true' || (config.cookieSecure === 'auto' && req.protocol === 'https');

  app.decorateRequest('user', null);

  // CSRF-Prüfung vor allem anderen
  app.addHook('onRequest', async (req) => {
    if (SAFE_METHODS.has(req.method) || !req.url.startsWith('/api/')) return;
    if (req.url.startsWith('/api/public/')) return; // öffentliche Endpunkte (z. B. Angebotslink) ohne Cookie
    if (req.headers['x-requested-with'] !== 'verteilerplaner') {
      throw new HttpError(403, 'Anfrage abgelehnt (CSRF-Schutz).', 'CSRF');
    }
    const origin = req.headers.origin;
    if (origin && config.publicUrl && origin !== config.publicUrl) {
      throw new HttpError(403, 'Anfrage von fremder Herkunft abgelehnt.', 'CSRF_ORIGIN');
    }
  });

  // Session laden
  app.addHook('preHandler', async (req) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const sid = sha256(token);
    const { rows } = await db.query(
      `SELECT s.id AS sid, s.last_seen_at, u.id, u.email, u.name, u.role, u.can_see_purchase_prices, u.totp_enabled
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = $1 AND s.expires_at > now() AND u.active`,
      [sid],
    );
    const r = rows[0];
    if (!r) return;
    req.user = {
      id: r.id, email: r.email, name: r.name, role: r.role,
      canSeePurchasePrices: r.can_see_purchase_prices, totpEnabled: r.totp_enabled, sessionId: sid,
    };
    // gleitender Ablauf, höchstens einmal pro Minute schreiben
    if (Date.now() - new Date(r.last_seen_at).getTime() > 60_000) {
      await db.query(
        `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(hours => $2) WHERE id = $1`,
        [sid, config.sessionTtlHours],
      );
    }
  });

  app.decorate('requireAuth', async (req: FastifyRequest) => {
    if (!req.user) throw unauthorized();
  });

  app.decorate('requirePermission', (p: Permission) => async (req: FastifyRequest) => {
    if (!req.user) throw unauthorized();
    if (!hasPermission(req.user, p)) throw forbidden();
  });

  app.decorate('createSession', async (req: FastifyRequest, reply: FastifyReply, userId: string) => {
    const token = randomToken(32);
    await db.query(
      `INSERT INTO sessions(id, user_id, expires_at, ip, user_agent)
       VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5)`,
      [sha256(token), userId, config.sessionTtlHours, req.ip, (req.headers['user-agent'] ?? '').slice(0, 300)],
    );
    // abgelaufene Sessions gelegentlich aufräumen
    if (Math.random() < 0.1) await db.query('DELETE FROM sessions WHERE expires_at < now()');
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecure(req),
      maxAge: config.sessionTtlHours * 3600 * 2, // Cookie etwas länger, Server-Ablauf entscheidet
    });
  });

  app.decorate('destroySession', async (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await db.query('DELETE FROM sessions WHERE id = $1', [sha256(token)]);
    reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: isSecure(req) });
  });
});

/**
 * Öffentliche Endpunkte ohne Anmeldung: Angebot über Freigabelink ansehen, annehmen oder ablehnen.
 * Zugriff nur mit dem Token aus dem Link (in der DB liegt nur dessen SHA-256). Eng begrenztes Rate-Limit.
 */
import type { FastifyInstance } from 'fastify';
import { OfferResponseSchema, type OfferSnapshot, type PublicOffer } from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError, notFound } from '../errors.js';
import { tx, type Queryable } from '../db.js';
import { audit } from '../audit.js';
import { sha256 } from '../security/crypto.js';
import { toIsoDate } from '../calcService.js';

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const gone = () => new HttpError(410, 'Dieser Link ist nicht mehr gültig. Bitte wenden Sie sich an uns.', 'LINK_INVALID');

async function findByToken(c: Queryable, token: string, lock = false) {
  if (!TOKEN.test(token)) throw notFound('Angebot');
  const { rows } = await c.query(`SELECT * FROM offers WHERE share_token_hash = $1 ${lock ? 'FOR UPDATE' : ''}`, [sha256(token)]);
  const o = rows[0];
  if (!o) throw notFound('Angebot');
  if ((o.share_expires_at && new Date(o.share_expires_at) < new Date()) || o.status === 'zurueckgezogen' || o.status === 'entwurf') throw gone();
  return o;
}

function toPublic(o: Record<string, any>): PublicOffer {
  return {
    snapshot: o.snapshot as OfferSnapshot,
    status: o.status,
    respondedAt: o.responded_at,
    respondedName: o.responded_name,
    expired: toIsoDate(o.valid_until) < toIsoDate(new Date()),
  };
}

export default async function publicRoutes(app: FastifyInstance) {
  const { db } = app;
  const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

  app.get<{ Params: { token: string } }>('/api/public/offers/:token', limited(30), async (req, reply) => {
    const o = await findByToken(db, req.params.token);
    await db.query('UPDATE offers SET share_viewed_at = now() WHERE id = $1', [o.id]);
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Robots-Tag', 'noindex');
    return toPublic(o);
  });

  app.post<{ Params: { token: string } }>('/api/public/offers/:token/respond', limited(5), async (req) => {
    const body = parse(OfferResponseSchema, req.body);
    const result = await tx(db, async (c) => {
      const o = await findByToken(c, req.params.token, true);
      if (o.status !== 'versendet') throw new HttpError(409, 'Zu diesem Angebot liegt bereits eine Antwort vor.', 'ALREADY_RESPONDED');
      if (toIsoDate(o.valid_until) < toIsoDate(new Date())) throw new HttpError(409, 'Das Angebot ist abgelaufen. Bitte fordern Sie ein neues an.', 'OFFER_EXPIRED');
      const status = body.decision === 'accept' ? 'angenommen' : 'abgelehnt';
      await c.query(
        `UPDATE offers SET status = $2, responded_at = now(), responded_name = $3, response_comment = $4, responded_ip = $5, updated_at = now() WHERE id = $1`,
        [o.id, status, body.name, body.comment, req.ip]);
      if (status === 'angenommen') await c.query(`UPDATE projects SET status = 'auftrag', updated_at = now() WHERE id = $1`, [o.project_id]);
      return { id: o.id as string, status };
    });
    await audit(db, { action: `offer.${result.status}`, entity: 'offer', entityId: result.id, ip: req.ip, details: { name: body.name } });
    return toPublic(await findByTokenAny(db, req.params.token));
  });
}

/** nach der Antwort: Datensatz auch im Status angenommen/abgelehnt lesen */
async function findByTokenAny(c: Queryable, token: string) {
  const { rows } = await c.query('SELECT * FROM offers WHERE share_token_hash = $1', [sha256(token)]);
  if (!rows[0]) throw notFound('Angebot');
  return rows[0];
}

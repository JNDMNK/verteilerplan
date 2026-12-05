/**
 * Projektkalkulation und Angebote.
 *
 * - /api/projects/:id/calc          Kalkulationseinstellungen des Projekts (Faktor, Rabatt, Zusatzpositionen)
 * - /api/projects/:id/calculation   berechnete Stückliste mit Summen (live)
 * - /api/projects/:id/offers        Angebote (eingefrorene Kalkulation)
 * - /api/offers/:id/share           Freigabelink für den Kunden
 *
 * EK, Faktoren und Marge werden serverseitig entfernt, wenn das Recht prices.purchase fehlt.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  hasPermission, mergeProtectedCalc, migratePlan, OfferCreateSchema, OfferShareSchema, OfferUpdateSchema, ProjectCalcSchema,
  redactCalculation, redactProjectCalc, type CalculationResult, type OfferSnapshot,
} from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError, notFound } from '../errors.js';
import { tx, type Queryable } from '../db.js';
import { audit } from '../audit.js';
import { getCalculation, getCompany } from '../settingsStore.js';
import { calculateProject, parseCalc, toIsoDate } from '../calcService.js';
import { randomToken, sha256 } from '../security/crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const checkId = (id: string, what: string) => { if (!UUID.test(id)) throw notFound(what); };

async function loadProject(c: Queryable, id: string) {
  const { rows } = await c.query('SELECT * FROM projects WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Projekt');
  return rows[0];
}

async function nextOfferNumber(c: Queryable, prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  const { rows } = await c.query(
    `INSERT INTO counters(name, value) VALUES ($1, 1)
     ON CONFLICT (name) DO UPDATE SET value = counters.value + 1 RETURNING value`, [`offer-${year}`]);
  return `${prefix ? prefix + '-' : ''}${year}-${String(rows[0].value).padStart(4, '0')}`;
}

function addDays(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toIsoDate(d);
}

async function buildSnapshot(c: Queryable, project: Record<string, any>, base: { number: string; title: string; intro: string; closing: string; validUntil: string; date?: string }) {
  const company = await getCompany(c);
  const internal = await calculateProject(c, { plan: project.plan, calc: project.calc });
  const { offerIntro: _i, offerClosing: _c, ...companyPublic } = company;
  const { priceOverrides: _p, ...plan } = migratePlan(project.plan);
  const snapshot: OfferSnapshot = {
    number: base.number, title: base.title, date: base.date ?? toIsoDate(new Date()), validUntil: base.validUntil,
    company: companyPublic, customer: project.customer,
    project: { number: project.number, name: project.name, objectName: project.object_name },
    intro: base.intro, closing: base.closing,
    calculation: redactCalculation(internal),
    plan: plan as OfferSnapshot['plan'],
  };
  return { snapshot, internal };
}

function offerDto(r: Record<string, any>, ek: boolean, withSnapshot = true) {
  return {
    id: r.id, projectId: r.project_id, number: r.number, title: r.title, status: r.status,
    validUntil: toIsoDate(r.valid_until), net: Number(r.net), gross: Number(r.gross), planRevision: r.plan_revision,
    projectRevision: r.project_revision ?? null, projectNumber: r.project_number ?? null, projectName: r.project_name ?? null,
    share: {
      active: !!r.share_token_hash && (!r.share_expires_at || new Date(r.share_expires_at) > new Date()),
      expiresAt: r.share_expires_at, createdAt: r.share_created_at, viewedAt: r.share_viewed_at,
    },
    response: r.responded_at ? { at: r.responded_at, name: r.responded_name, comment: r.response_comment } : null,
    createdAt: r.created_at, createdByName: r.created_by_name ?? null, updatedAt: r.updated_at,
    ...(withSnapshot ? { snapshot: r.snapshot as OfferSnapshot } : {}),
    ...(withSnapshot && ek ? { internal: r.internal as CalculationResult } : {}),
  };
}

const SELECT_OFFER = `SELECT o.*, u.name AS created_by_name, p.revision AS project_revision, p.number AS project_number, p.name AS project_name
  FROM offers o JOIN projects p ON p.id = o.project_id LEFT JOIN users u ON u.id = o.created_by`;

async function loadOffer(c: Queryable, id: string) {
  const { rows } = await c.query(`${SELECT_OFFER} WHERE o.id = $1`, [id]);
  if (!rows[0]) throw notFound('Angebot');
  return rows[0];
}

/** Basis-URL für Freigabelinks: PUBLIC_URL, sonst aus der Anfrage */
function baseUrl(app: FastifyInstance, req: FastifyRequest): string {
  return app.config.publicUrl ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
}

export default async function offerRoutes(app: FastifyInstance) {
  const { db } = app;
  const read = { preHandler: app.requirePermission('projects.read') };
  const write = { preHandler: app.requirePermission('projects.write') };
  const ek = (req: FastifyRequest) => hasPermission(req.user!, 'prices.purchase');

  // --- Projektkalkulation ---------------------------------------------------
  app.get<{ Params: { id: string } }>('/api/projects/:id/calc', read, async (req) => {
    checkId(req.params.id, 'Projekt');
    const calc = parseCalc((await loadProject(db, req.params.id)).calc);
    return ek(req) ? calc : redactProjectCalc(calc);
  });

  app.put<{ Params: { id: string } }>('/api/projects/:id/calc', write, async (req) => {
    checkId(req.params.id, 'Projekt');
    let calc = parse(ProjectCalcSchema, req.body);
    await tx(db, async (c) => {
      const { rows } = await c.query('SELECT calc FROM projects WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!rows[0]) throw notFound('Projekt');
      if (!ek(req)) calc = mergeProtectedCalc(calc, parseCalc(rows[0].calc));
      await c.query('UPDATE projects SET calc = $2, updated_by = $3, updated_at = now() WHERE id = $1', [req.params.id, JSON.stringify(calc), req.user!.id]);
    });
    await audit(db, { userId: req.user!.id, action: 'project.calc', entity: 'project', entityId: req.params.id, ip: req.ip });
    return ek(req) ? calc : redactProjectCalc(calc);
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/calculation', read, async (req) => {
    checkId(req.params.id, 'Projekt');
    const p = await loadProject(db, req.params.id);
    const r = await calculateProject(db, p);
    return { revision: p.revision, calculation: ek(req) ? r : redactCalculation(r) };
  });

  // --- Angebote ---------------------------------------------------------------
  app.get<{ Params: { id: string } }>('/api/projects/:id/offers', read, async (req) => {
    checkId(req.params.id, 'Projekt');
    const { rows } = await db.query(`${SELECT_OFFER} WHERE o.project_id = $1 ORDER BY o.created_at DESC`, [req.params.id]);
    return rows.map((r) => offerDto(r, ek(req), false));
  });

  app.get('/api/offers', read, async (req) => {
    const { rows } = await db.query(`${SELECT_OFFER} ORDER BY o.created_at DESC LIMIT 300`);
    return rows.map((r) => offerDto(r, ek(req), false));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/offers', write, async (req, reply) => {
    checkId(req.params.id, 'Projekt');
    const body = parse(OfferCreateSchema, req.body);
    const id = await tx(db, async (c) => {
      const p = (await c.query('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!p) throw notFound('Projekt');
      if (!migratePlan(p.plan).devices.length) throw new HttpError(400, 'Die Planung ist noch leer.', 'PLAN_EMPTY');
      const settings = await getCalculation(c);
      const company = await getCompany(c);
      const number = await nextOfferNumber(c, settings.offerNumberPrefix);
      const base = {
        number,
        title: body.title || `Elektroverteiler – ${p.name}`,
        intro: body.intro ?? company.offerIntro,
        closing: body.closing ?? company.offerClosing,
        validUntil: addDays(settings.offerValidityDays),
      };
      const { snapshot, internal } = await buildSnapshot(c, p, base);
      const { rows } = await c.query(
        `INSERT INTO offers(project_id, number, title, valid_until, snapshot, internal, plan_revision, net, gross, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [p.id, number, base.title, base.validUntil, JSON.stringify(snapshot), JSON.stringify(internal), p.revision, internal.net, internal.gross, req.user!.id]);
      if (p.status === 'entwurf') await c.query(`UPDATE projects SET status = 'angebot', updated_at = now() WHERE id = $1`, [p.id]);
      return rows[0].id as string;
    });
    await audit(db, { userId: req.user!.id, action: 'offer.created', entity: 'offer', entityId: id, ip: req.ip });
    return reply.code(201).send(offerDto(await loadOffer(db, id), ek(req)));
  });

  app.get<{ Params: { id: string } }>('/api/offers/:id', read, async (req) => {
    checkId(req.params.id, 'Angebot');
    return offerDto(await loadOffer(db, req.params.id), ek(req));
  });

  app.patch<{ Params: { id: string } }>('/api/offers/:id', write, async (req) => {
    checkId(req.params.id, 'Angebot');
    const body = parse(OfferUpdateSchema, req.body);
    await tx(db, async (c) => {
      const o = (await c.query('SELECT * FROM offers WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!o) throw notFound('Angebot');
      const textChange = body.title !== undefined || body.intro !== undefined || body.closing !== undefined || body.validUntil !== undefined;
      if (textChange && o.status !== 'entwurf') throw new HttpError(409, 'Nur Entwürfe können bearbeitet werden. Legen Sie ein neues Angebot an.', 'OFFER_FROZEN');
      const snap = o.snapshot as OfferSnapshot;
      if (body.title !== undefined) snap.title = body.title;
      if (body.intro !== undefined) snap.intro = body.intro;
      if (body.closing !== undefined) snap.closing = body.closing;
      if (body.validUntil !== undefined) snap.validUntil = body.validUntil;
      await c.query(
        `UPDATE offers SET title = $2, valid_until = $3, snapshot = $4, status = coalesce($5, status), updated_at = now() WHERE id = $1`,
        [o.id, snap.title, snap.validUntil, JSON.stringify(snap), body.status ?? null]);
      if (body.status === 'angenommen') await c.query(`UPDATE projects SET status = 'auftrag', updated_at = now() WHERE id = $1`, [o.project_id]);
    });
    await audit(db, { userId: req.user!.id, action: 'offer.updated', entity: 'offer', entityId: req.params.id, ip: req.ip, details: { status: body.status } });
    return offerDto(await loadOffer(db, req.params.id), ek(req));
  });

  /** Entwurf mit aktuellem Planungs- und Preisstand neu berechnen */
  app.post<{ Params: { id: string } }>('/api/offers/:id/recalculate', write, async (req) => {
    checkId(req.params.id, 'Angebot');
    await tx(db, async (c) => {
      const o = (await c.query('SELECT * FROM offers WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!o) throw notFound('Angebot');
      if (o.status !== 'entwurf') throw new HttpError(409, 'Nur Entwürfe können neu berechnet werden.', 'OFFER_FROZEN');
      const p = await loadProject(c, o.project_id);
      const s = o.snapshot as OfferSnapshot;
      const { snapshot, internal } = await buildSnapshot(c, p, { number: o.number, title: s.title, intro: s.intro, closing: s.closing, validUntil: s.validUntil });
      await c.query(
        'UPDATE offers SET snapshot = $2, internal = $3, plan_revision = $4, net = $5, gross = $6, updated_at = now() WHERE id = $1',
        [o.id, JSON.stringify(snapshot), JSON.stringify(internal), p.revision, internal.net, internal.gross]);
    });
    return offerDto(await loadOffer(db, req.params.id), ek(req));
  });

  app.delete<{ Params: { id: string } }>('/api/offers/:id', write, async (req) => {
    checkId(req.params.id, 'Angebot');
    const o = await loadOffer(db, req.params.id);
    if (o.status !== 'entwurf' && !hasPermission(req.user!, 'users.manage')) {
      throw new HttpError(409, 'Versendete Angebote können nur Administratoren löschen. Setzen Sie stattdessen „Zurückgezogen".', 'OFFER_FROZEN');
    }
    await db.query('DELETE FROM offers WHERE id = $1', [o.id]);
    await audit(db, { userId: req.user!.id, action: 'offer.deleted', entity: 'offer', entityId: o.id, ip: req.ip, details: { number: o.number } });
    return { ok: true };
  });

  // --- Freigabelink -------------------------------------------------------------
  app.post<{ Params: { id: string } }>('/api/offers/:id/share', write, async (req) => {
    checkId(req.params.id, 'Angebot');
    const { days } = parse(OfferShareSchema, req.body);
    const token = randomToken(24);
    const res = await db.query(
      `UPDATE offers SET share_token_hash = $2, share_created_at = now(), share_viewed_at = NULL,
              share_expires_at = CASE WHEN $3::int IS NULL THEN (valid_until + 1)::timestamptz ELSE now() + make_interval(days => $3::int) END,
              status = CASE WHEN status = 'entwurf' THEN 'versendet' ELSE status END, updated_at = now()
        WHERE id = $1 AND status IN ('entwurf', 'versendet') RETURNING share_expires_at`,
      [req.params.id, sha256(token), days ?? null]);
    if (!res.rowCount) {
      await loadOffer(db, req.params.id);
      throw new HttpError(409, 'Für angenommene, abgelehnte oder zurückgezogene Angebote gibt es keinen Freigabelink.', 'OFFER_CLOSED');
    }
    await audit(db, { userId: req.user!.id, action: 'offer.shared', entity: 'offer', entityId: req.params.id, ip: req.ip });
    return { url: `${baseUrl(app, req)}/angebot/${token}`, expiresAt: res.rows[0].share_expires_at };
  });

  app.delete<{ Params: { id: string } }>('/api/offers/:id/share', write, async (req) => {
    checkId(req.params.id, 'Angebot');
    const res = await db.query('UPDATE offers SET share_token_hash = NULL, share_expires_at = NULL, updated_at = now() WHERE id = $1', [req.params.id]);
    if (!res.rowCount) throw notFound('Angebot');
    await audit(db, { userId: req.user!.id, action: 'offer.unshared', entity: 'offer', entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });
}

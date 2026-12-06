/**
 * Artikelstamm und Warengruppen.
 * Lesen: alle angemeldeten Benutzer (EK und Gruppenfaktor nur mit Recht prices.purchase).
 * Schreiben/Import: Recht articles.manage (Admin, Planer mit EK-Recht).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ArticleGroupInputSchema, ArticleInputSchema, ARTICLE_KINDS, articlesCsv, hasPermission, parseArticleCsv, type ArticleInput } from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError, notFound } from '../errors.js';
import { tx, type Queryable } from '../db.js';
import { audit } from '../audit.js';
import { getCalculation } from '../settingsStore.js';
import { rowToArticle, rowToSupplierArticle, SELECT_ARTICLES, SELECT_SUPPLIER_ARTICLES } from '../calcService.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const checkId = (id: string, what = 'Artikel') => { if (!UUID.test(id)) throw notFound(what); };

const COLS = ['number', 'manufacturer', 'manufacturer_number', 'ean', 'name', 'kind', 'unit', 'te_width', 'mounting_minutes',
  'purchase_price', 'price_unit', 'price_date', 'group_id', 'attributes', 'notes', 'active'] as const;

function values(a: ArticleInput): unknown[] {
  return [a.number, a.manufacturer, a.manufacturerNumber, a.ean, a.name, a.kind, a.unit, a.teWidth, a.mountingMinutes,
    a.purchasePrice, a.priceUnit, a.priceDate, a.groupId, JSON.stringify(a.attributes), a.notes, a.active];
}

function uniqueError(err: unknown): never {
  if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'Diese Artikelnummer gibt es bereits.', 'ARTICLE_EXISTS');
  if ((err as { code?: string }).code === '23503') throw new HttpError(400, 'Warengruppe nicht gefunden.', 'GROUP_NOT_FOUND');
  throw err;
}

export async function insertArticle(c: Queryable, a: ArticleInput, userId: string, source = 'manuell'): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO articles(${COLS.join(', ')}, created_by, updated_by, price_source)
     VALUES (${COLS.map((_, i) => `$${i + 1}`).join(', ')}, $${COLS.length + 1}, $${COLS.length + 1}, $${COLS.length + 2}) RETURNING id`,
    [...values(a), userId, a.purchasePrice == null ? '' : source]);
  return rows[0].id;
}

async function updateArticle(c: Queryable, id: string, a: ArticleInput, userId: string, source = 'manuell'): Promise<boolean> {
  const priceIdx = COLS.indexOf('purchase_price') + 2;
  const res = await c.query(
    `UPDATE articles SET price_source = CASE WHEN purchase_price IS DISTINCT FROM $${priceIdx}::numeric THEN $${COLS.length + 3} ELSE price_source END,
            ${COLS.map((col, i) => `${col} = $${i + 2}`).join(', ')}, updated_by = $${COLS.length + 2}, updated_at = now()
      WHERE id = $1`,
    [id, ...values(a), userId, source]);
  return !!res.rowCount;
}

const ImportSchema = z.object({
  csv: z.string().min(1).max(5_000_000),
  /** true = nur prüfen, nichts speichern */
  dryRun: z.boolean().default(false),
});

export default async function articleRoutes(app: FastifyInstance) {
  const { db } = app;
  const auth = { preHandler: app.requireAuth };
  const manage = { preHandler: app.requirePermission('articles.manage') };

  app.get<{ Querystring: { q?: string; kind?: string; groupId?: string; inactive?: string; limit?: string } }>('/api/articles', auth, async (req) => {
    const { defaultFactor } = await getCalculation(db);
    const q = (req.query.q ?? '').trim();
    const kind = (ARTICLE_KINDS as readonly string[]).includes(req.query.kind ?? '') ? req.query.kind! : '';
    const groupId = UUID.test(req.query.groupId ?? '') ? req.query.groupId! : null;
    const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 2000);
    const { rows } = await db.query(
      `${SELECT_ARTICLES}
        WHERE ($1 = '' OR a.name ILIKE '%' || $1 || '%' OR a.number ILIKE $1 || '%' OR a.manufacturer_number ILIKE $1 || '%'
               OR a.manufacturer ILIKE '%' || $1 || '%' OR a.ean = $1)
          AND ($2 = '' OR a.kind = $2)
          AND ($3::uuid IS NULL OR a.group_id = $3)
          AND (a.active OR $4)
        ORDER BY a.kind, a.name LIMIT $5`,
      [q, kind, groupId, req.query.inactive === 'true', limit]);
    const ek = hasPermission(req.user!, 'prices.purchase');
    return rows.map((r) => rowToArticle(r, defaultFactor, ek));
  });

  /** Artikelstamm als CSV (Format des CSV-Imports); EK-Spalte nur mit Recht prices.purchase */
  app.get('/api/articles/export.csv', auth, async (req, reply) => {
    const { defaultFactor } = await getCalculation(db);
    const ek = hasPermission(req.user!, 'prices.purchase');
    const { rows } = await db.query(`${SELECT_ARTICLES} ORDER BY a.kind, a.name`);
    const csv = articlesCsv(rows.map((r) => rowToArticle(r, defaultFactor, ek)), ek);
    const date = new Date().toISOString().slice(0, 10);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="artikelstamm-${date}.csv"`)
      .header('cache-control', 'no-store')
      .send(csv);
  });

  app.get<{ Params: { id: string } }>('/api/articles/:id', auth, async (req) => {
    checkId(req.params.id);
    const { defaultFactor } = await getCalculation(db);
    const { rows } = await db.query(`${SELECT_ARTICLES} WHERE a.id = $1`, [req.params.id]);
    if (!rows[0]) throw notFound('Artikel');
    return rowToArticle(rows[0], defaultFactor, hasPermission(req.user!, 'prices.purchase'));
  });

  /** Preise der Großhändler für diesen Artikel (nur mit EK-Recht) */
  app.get<{ Params: { id: string } }>('/api/articles/:id/supplier-prices', { preHandler: app.requirePermission('prices.purchase') }, async (req) => {
    checkId(req.params.id);
    const { rows } = await db.query(`${SELECT_SUPPLIER_ARTICLES} WHERE sa.article_id = $1 ORDER BY s.name`, [req.params.id]);
    return rows.map(rowToSupplierArticle);
  });

  app.post('/api/articles', manage, async (req, reply) => {
    const body = parse(ArticleInputSchema, req.body);
    const id = await insertArticle(db, body, req.user!.id).catch(uniqueError);
    await audit(db, { userId: req.user!.id, action: 'article.created', entity: 'article', entityId: id, ip: req.ip });
    return reply.code(201).send({ id });
  });

  app.put<{ Params: { id: string } }>('/api/articles/:id', manage, async (req) => {
    checkId(req.params.id);
    const body = parse(ArticleInputSchema, req.body);
    const ok = await updateArticle(db, req.params.id, body, req.user!.id).catch(uniqueError);
    if (!ok) throw notFound('Artikel');
    await audit(db, { userId: req.user!.id, action: 'article.updated', entity: 'article', entityId: req.params.id, ip: req.ip, details: { purchasePrice: body.purchasePrice, priceDate: body.priceDate } });
    return { id: req.params.id };
  });

  app.delete<{ Params: { id: string } }>('/api/articles/:id', manage, async (req) => {
    checkId(req.params.id);
    const res = await db.query('DELETE FROM articles WHERE id = $1', [req.params.id]);
    if (!res.rowCount) throw notFound('Artikel');
    await audit(db, { userId: req.user!.id, action: 'article.deleted', entity: 'article', entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });

  /**
   * CSV-Import. Zuordnung bestehender Artikel: eigene Artikelnummer → Hersteller + Hersteller-Nr. → EAN.
   * Gefundene Artikel werden aktualisiert, sonst neu angelegt. Unbekannte Warengruppen werden angelegt.
   */
  app.post('/api/articles/import', { ...manage, bodyLimit: 6 * 1024 * 1024 }, async (req) => {
    const { csv, dryRun } = parse(ImportSchema, req.body);
    const parsed = parseArticleCsv(csv);
    let created = 0, updated = 0, groupsCreated = 0;
    await tx(db, async (c) => {
      const groups = new Map<string, string>();
      for (const g of (await c.query('SELECT id, lower(name) AS n FROM article_groups')).rows) groups.set(g.n, g.id);
      for (const row of parsed.rows) {
        const a = { ...row.article };
        if (row.groupName) {
          const key = row.groupName.toLowerCase();
          let gid = groups.get(key);
          if (!gid) {
            gid = (await c.query('INSERT INTO article_groups(name) VALUES ($1) RETURNING id', [row.groupName])).rows[0].id as string;
            groups.set(key, gid);
            groupsCreated++;
          }
          a.groupId = gid;
        }
        let existing: string | undefined;
        if (a.number) existing = (await c.query('SELECT id FROM articles WHERE lower(number) = lower($1)', [a.number])).rows[0]?.id;
        if (!existing && a.manufacturer && a.manufacturerNumber) {
          existing = (await c.query('SELECT id FROM articles WHERE lower(manufacturer) = lower($1) AND lower(manufacturer_number) = lower($2) LIMIT 1',
            [a.manufacturer, a.manufacturerNumber])).rows[0]?.id;
        }
        if (!existing && a.ean) existing = (await c.query('SELECT id FROM articles WHERE ean = $1 LIMIT 1', [a.ean])).rows[0]?.id;
        if (existing) { await updateArticle(c, existing, a, req.user!.id, 'CSV-Import'); updated++; }
        else { await insertArticle(c, a, req.user!.id, 'CSV-Import'); created++; }
      }
      if (dryRun) throw new DryRun();
    }).catch((err) => { if (!(err instanceof DryRun)) uniqueError(err); });
    if (!dryRun) await audit(db, { userId: req.user!.id, action: 'article.import', ip: req.ip, details: { created, updated, errors: parsed.errors.length } });
    return { dryRun, created, updated, groupsCreated, errors: parsed.errors.slice(0, 200), errorCount: parsed.errors.length };
  });

  // --- Warengruppen ---------------------------------------------------------
  app.get('/api/article-groups', auth, async (req) => {
    const { rows } = await db.query(
      `SELECT g.id, g.name, g.factor, g.sort, count(a.id)::int AS article_count
         FROM article_groups g LEFT JOIN articles a ON a.group_id = g.id
        GROUP BY g.id ORDER BY g.sort, lower(g.name)`);
    const ek = hasPermission(req.user!, 'prices.purchase');
    return rows.map((r) => ({ id: r.id, name: r.name, sort: r.sort, articleCount: r.article_count, factor: ek ? r.factor : null }));
  });

  app.post('/api/article-groups', manage, async (req, reply) => {
    const body = parse(ArticleGroupInputSchema, req.body);
    try {
      const { rows } = await db.query('INSERT INTO article_groups(name, factor, sort) VALUES ($1,$2,$3) RETURNING id', [body.name, body.factor, body.sort]);
      await audit(db, { userId: req.user!.id, action: 'article_group.created', entity: 'article_group', entityId: rows[0].id, ip: req.ip, details: body });
      return reply.code(201).send({ id: rows[0].id });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'Diese Warengruppe gibt es bereits.', 'GROUP_EXISTS');
      throw err;
    }
  });

  app.put<{ Params: { id: string } }>('/api/article-groups/:id', manage, async (req) => {
    checkId(req.params.id, 'Warengruppe');
    const body = parse(ArticleGroupInputSchema, req.body);
    try {
      const res = await db.query('UPDATE article_groups SET name = $2, factor = $3, sort = $4 WHERE id = $1', [req.params.id, body.name, body.factor, body.sort]);
      if (!res.rowCount) throw notFound('Warengruppe');
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'Diese Warengruppe gibt es bereits.', 'GROUP_EXISTS');
      throw err;
    }
    await audit(db, { userId: req.user!.id, action: 'article_group.updated', entity: 'article_group', entityId: req.params.id, ip: req.ip, details: body });
    return { id: req.params.id };
  });

  app.delete<{ Params: { id: string } }>('/api/article-groups/:id', manage, async (req) => {
    checkId(req.params.id, 'Warengruppe');
    const res = await db.query('DELETE FROM article_groups WHERE id = $1', [req.params.id]);
    if (!res.rowCount) throw notFound('Warengruppe');
    await audit(db, { userId: req.user!.id, action: 'article_group.deleted', entity: 'article_group', entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });
}

class DryRun extends Error {}

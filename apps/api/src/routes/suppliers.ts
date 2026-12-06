/**
 * Großhändler: Stammdaten, Rabattgruppen (eigene Konditionen), DATANORM-Import mit Vorschau,
 * Zuordnung zum eigenen Artikelstamm und Übernahme des Netto-EK.
 * Alles nur mit Recht articles.manage (enthält das EK-Recht).
 */
import type { FastifyInstance } from 'fastify';
import { gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import {
  ApplyPricesSchema, CreateFromSupplierSchema, DatanormImportSchema, datanormChunks, decodeDatanorm, detectDatanormEncoding, DiscountListSchema, guessArticleFromText,
  netUnitPrice, parseDatanorm, SupplierInputSchema, SupplierLinkSchema, ArticleInputSchema,
  type ApplyPricesResult, type DatanormImportInput, type DatanormImportResult, type DatanormJob, type DatanormPriceChange, type DiscountGroup, type DnResult, type Supplier,
} from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError, notFound } from '../errors.js';
import { tx, type Queryable } from '../db.js';
import { audit } from '../audit.js';
import { rowToSupplierArticle, SELECT_SUPPLIER_ARTICLES, toIsoDate } from '../calcService.js';
import { insertArticle } from './articles.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const checkId = (id: string, what = 'Großhändler') => { if (!UUID.test(id)) throw notFound(what); };
const MAX_UNCOMPRESSED = 400 * 1024 * 1024;
const BATCH = 2000;

class DryRun extends Error {}

/** Laufende/fertige Hintergrund-Importe (im Speicher des API-Prozesses, 2 h aufbewahrt) */
const jobs = new Map<string, DatanormJob & { userId: string }>();
function pruneJobs() {
  const limit = Date.now() - 2 * 3600_000;
  for (const [id, j] of jobs) if (j.finishedAt && Date.parse(j.finishedAt) < limit) jobs.delete(id);
}
const publicJob = ({ userId: _u, ...j }: DatanormJob & { userId: string }): DatanormJob => j;
/** gibt der Ereignisschleife Luft (Statusabfragen bleiben beantwortbar) */
const yieldLoop = () => new Promise<void>((res) => setImmediate(res));

function uniqueName(err: unknown): never {
  if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'Diesen Großhändler gibt es bereits.', 'SUPPLIER_EXISTS');
  throw err;
}

async function supplierExists(db: Queryable, id: string) {
  checkId(id);
  const { rows } = await db.query('SELECT id, name FROM suppliers WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Großhändler');
  return rows[0] as { id: string; name: string };
}

function decodeFile(f: { name: string; data: string; gzip: boolean }): Uint8Array {
  let buf: Buffer = Buffer.from(f.data, 'base64');
  if (f.gzip) {
    try { buf = gunzipSync(buf, { maxOutputLength: MAX_UNCOMPRESSED }); }
    catch { throw new HttpError(400, `Datei ${f.name} konnte nicht entpackt werden.`, 'BAD_FILE'); }
  }
  if (buf.subarray(0, 2).toString('latin1') === 'PK') throw new HttpError(400, `${f.name} ist ein ZIP-Archiv – bitte vorher entpacken und die DATANORM-Dateien einzeln wählen.`, 'ZIP_FILE');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export default async function supplierRoutes(app: FastifyInstance) {
  const { db } = app;
  const manage = { preHandler: app.requirePermission('articles.manage') };

  // --- Stammdaten -------------------------------------------------------------
  app.get('/api/suppliers', manage, async () => {
    const { rows } = await db.query(
      `SELECT s.*,
              (SELECT count(*) FROM supplier_articles sa WHERE sa.supplier_id = s.id)::int AS article_count,
              (SELECT count(*) FROM supplier_articles sa WHERE sa.supplier_id = s.id AND sa.article_id IS NOT NULL)::int AS linked_count,
              li.created_at AS li_at, li.price_date AS li_price_date, li.file_name AS li_file
         FROM suppliers s
         LEFT JOIN LATERAL (SELECT created_at, price_date, file_name FROM imports i
                             WHERE i.supplier_id = s.id AND i.kind = 'datanorm' ORDER BY created_at DESC LIMIT 1) li ON true
        ORDER BY s.active DESC, lower(s.name)`);
    return rows.map((r): Supplier => ({
      id: r.id, name: r.name, customerNumber: r.customer_number, contact: r.contact, notes: r.notes, active: r.active,
      articleCount: r.article_count, linkedCount: r.linked_count,
      lastImport: r.li_at ? { at: r.li_at, priceDate: r.li_price_date ? toIsoDate(r.li_price_date) : null, fileName: r.li_file } : null,
    }));
  });

  app.post('/api/suppliers', manage, async (req, reply) => {
    const b = parse(SupplierInputSchema, req.body);
    const { rows } = await db.query(
      'INSERT INTO suppliers(name, customer_number, contact, notes, active) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [b.name, b.customerNumber, b.contact, b.notes, b.active]).catch(uniqueName);
    await audit(db, { userId: req.user!.id, action: 'supplier.created', entity: 'supplier', entityId: rows[0].id, ip: req.ip, details: { name: b.name } });
    return reply.code(201).send({ id: rows[0].id });
  });

  app.put<{ Params: { id: string } }>('/api/suppliers/:id', manage, async (req) => {
    checkId(req.params.id);
    const b = parse(SupplierInputSchema, req.body);
    const res = await db.query('UPDATE suppliers SET name=$2, customer_number=$3, contact=$4, notes=$5, active=$6 WHERE id=$1',
      [req.params.id, b.name, b.customerNumber, b.contact, b.notes, b.active]).catch(uniqueName);
    if (!res.rowCount) throw notFound('Großhändler');
    await audit(db, { userId: req.user!.id, action: 'supplier.updated', entity: 'supplier', entityId: req.params.id, ip: req.ip });
    return { id: req.params.id };
  });

  app.delete<{ Params: { id: string } }>('/api/suppliers/:id', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    await db.query('DELETE FROM suppliers WHERE id = $1', [s.id]);
    await audit(db, { userId: req.user!.id, action: 'supplier.deleted', entity: 'supplier', entityId: s.id, ip: req.ip, details: { name: s.name } });
    return { ok: true };
  });

  // --- Rabattgruppen ------------------------------------------------------------
  app.get<{ Params: { id: string } }>('/api/suppliers/:id/discounts', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    const { rows } = await db.query(
      `SELECT d.code, d.percent, d.name, (SELECT count(*) FROM supplier_articles sa WHERE sa.supplier_id = d.supplier_id AND sa.discount_group = d.code)::int AS n
         FROM supplier_discounts d WHERE d.supplier_id = $1
       UNION ALL
       SELECT sa.discount_group, NULL, '', count(*)::int FROM supplier_articles sa
        WHERE sa.supplier_id = $1 AND sa.discount_group <> ''
          AND NOT EXISTS (SELECT 1 FROM supplier_discounts d WHERE d.supplier_id = $1 AND d.code = sa.discount_group)
        GROUP BY sa.discount_group
       ORDER BY 1`, [s.id]);
    return rows.map((r) => ({ code: r.code, percent: r.percent, name: r.name, articleCount: r.n }));
  });

  /** ersetzt alle Konditionen des Händlers */
  app.put<{ Params: { id: string } }>('/api/suppliers/:id/discounts', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    const list = parse(DiscountListSchema, req.body);
    const codes = new Set<string>();
    for (const d of list) {
      if (codes.has(d.code)) throw new HttpError(400, `Rabattgruppe ${d.code} ist doppelt.`, 'DUPLICATE');
      codes.add(d.code);
    }
    await tx(db, async (c) => {
      await c.query('DELETE FROM supplier_discounts WHERE supplier_id = $1', [s.id]);
      await saveDiscounts(c, s.id, list);
    });
    await audit(db, { userId: req.user!.id, action: 'supplier.discounts', entity: 'supplier', entityId: s.id, ip: req.ip, details: { count: list.length } });
    return { ok: true, count: list.length };
  });

  // --- DATANORM-Import ----------------------------------------------------------
  async function runImport(s: { id: string; name: string }, body: DatanormImportInput, userId: string, ip: string,
    progress: (phase: string, done: number, total: number) => void): Promise<DatanormImportResult> {
    // Alle Dateien in einen Datenbestand lesen (DN4 liefert oft .001, .RAB, .WRG getrennt)
    let parsed: DnResult | undefined;
    const errors: DatanormImportResult['errors'] = [];
    const encodings = new Set<string>();
    progress('Dateien lesen', 0, body.files.length);
    for (const f of body.files) {
      await yieldLoop();
      const bytes = decodeFile(f);
      f.data = ''; // Base64 freigeben (Speicher)
      const encoding = detectDatanormEncoding(bytes);
      encodings.add(encoding);
      const before = parsed?.errors.length ?? 0;
      // in Abschnitten lesen: der Server bleibt ansprechbar (Statusabfragen, andere Nutzer)
      for (const c of datanormChunks(bytes, encoding)) {
        parsed = parseDatanorm(c.text, parsed, c.lineOffset);
        progress(`Datei ${f.name} lesen`, Math.round(c.bytesDone / 1024), Math.round(bytes.length / 1024));
        await yieldLoop();
      }
      for (const e of (parsed?.errors ?? []).slice(before)) errors.push({ file: f.name, ...e });
    }
    if (!parsed) throw new HttpError(400, 'Die Dateien sind leer.', 'NO_RECORDS');
    const r = parsed!;
    const warnings: string[] = [];
    if (r.version === null) warnings.push('Kein DATANORM-Vorlaufsatz (V) gefunden – Version unbekannt. Bitte Vorschau sorgfältig prüfen.');
    if (!r.articles.size && !r.discounts.length && !r.deleted.size && !r.productGroups.size) {
      throw new HttpError(400, 'In den Dateien wurden keine DATANORM-Sätze gefunden.', 'NO_RECORDS');
    }
    const priceDate = r.date ?? toIsoDate(new Date());
    if (!r.date) warnings.push('Kein Preisstand im Vorlaufsatz – heutiges Datum wird verwendet.');
    const noPrice = [...r.articles.values()].filter((a) => a.price === undefined).length;
    if (noPrice) warnings.push(`${noPrice} Artikel ohne Preis (z. B. nur B-Sätze). Bestehende Preise bleiben erhalten.`);

    const result: DatanormImportResult = {
      dryRun: body.dryRun, version: r.version, priceDate, supplierText: r.supplierText, encoding: [...encodings].join(', '),
      records: r.counts, articles: r.articles.size, created: 0, changed: 0, unchanged: 0, removed: 0,
      priceChanges: [], discounts: r.discounts, productGroups: r.productGroups.size, autoLinked: 0, warnings, errors: errors.slice(0, 200), errorCount: errors.length,
    };

    if (!r.articles.size && r.productGroups.size) warnings.push(`Nur Warengruppen (${r.productGroups.size}) – Artikel stehen in den übrigen DATANORM-Dateien (z. B. DATANORM.001).`);
    await yieldLoop();
    progress('Vergleich mit dem Bestand', 0, r.articles.size);
    await tx(db, async (c) => {
      // Bestand für Vergleich laden
      const existing = new Map<string, { price: number | null; unit: number; kind: string; name: string }>();
      const ex = await c.query('SELECT number, price, price_unit, price_kind, name FROM supplier_articles WHERE supplier_id = $1', [s.id]);
      for (const row of ex.rows) existing.set(row.number, { price: row.price, unit: row.price_unit, kind: row.price_kind, name: row.name });

      const changes: DatanormPriceChange[] = [];
      const rows = [...r.articles.values()];
      let n = 0;
      for (const a of rows) {
        if (++n % 50000 === 0) { progress('Vergleich mit dem Bestand', n, rows.length); await yieldLoop(); }
        const old = existing.get(a.number);
        if (!old) { result.created++; continue; }
        if (a.price === undefined) { result.unchanged++; continue; }
        const oldUnit = old.price == null ? null : old.price / (old.unit || 1);
        const newUnit = a.price / (a.priceUnit ?? old.unit ?? 1);
        if (oldUnit === null || Math.abs(oldUnit - newUnit) > 0.00005 || old.kind !== a.priceKind) {
          result.changed++;
          if (oldUnit) changes.push({ number: a.number, name: a.name ?? old.name, old: oldUnit, new: Math.round(newUnit * 10000) / 10000, changePercent: Math.round((newUnit / oldUnit - 1) * 1000) / 10 });
        } else result.unchanged++;
      }
      changes.sort((x, y) => Math.abs(y.changePercent) - Math.abs(x.changePercent));
      result.priceChanges = changes.slice(0, 100);
      const big = changes.filter((x) => Math.abs(x.changePercent) >= 50).length;
      if (big) warnings.push(`${big} Preise ändern sich um 50 % oder mehr – häufig ein Zeichen für eine falsch gelesene Preiseinheit.`);

      // Upsert in Blöcken
      for (let i = 0; i < rows.length; i += BATCH) {
        progress('Artikel speichern', i, rows.length);
        const chunk = rows.slice(i, i + BATCH);
        await c.query(
          `INSERT INTO supplier_articles AS sa (supplier_id, number, name, unit, ean, matchcode, price_kind, price, price_unit, discount_group, product_group, price_date)
           SELECT $1, t.number, coalesce(t.name, ''), coalesce(t.unit, ''), coalesce(t.ean, ''), coalesce(t.matchcode, ''),
                  coalesce(t.price_kind, 'list'), t.price, coalesce(t.price_unit, 1), coalesce(t.discount_group, ''), coalesce(t.product_group, ''),
                  CASE WHEN t.price IS NULL THEN NULL ELSE $2::date END
             FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::numeric[], $10::int[], $11::text[], $12::text[])
                  AS t(number, name, unit, ean, matchcode, price_kind, price, price_unit, discount_group, product_group)
           ON CONFLICT (supplier_id, number) DO UPDATE SET
             name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE sa.name END,
             unit = CASE WHEN EXCLUDED.unit <> '' THEN EXCLUDED.unit ELSE sa.unit END,
             ean = CASE WHEN EXCLUDED.ean <> '' THEN EXCLUDED.ean ELSE sa.ean END,
             matchcode = CASE WHEN EXCLUDED.matchcode <> '' THEN EXCLUDED.matchcode ELSE sa.matchcode END,
             price_kind = CASE WHEN EXCLUDED.price IS NOT NULL THEN EXCLUDED.price_kind ELSE sa.price_kind END,
             price = coalesce(EXCLUDED.price, sa.price),
             price_unit = CASE WHEN EXCLUDED.price IS NOT NULL THEN EXCLUDED.price_unit ELSE sa.price_unit END,
             price_date = coalesce(EXCLUDED.price_date, sa.price_date),
             discount_group = CASE WHEN EXCLUDED.discount_group <> '' THEN EXCLUDED.discount_group ELSE sa.discount_group END,
             product_group = CASE WHEN EXCLUDED.product_group <> '' THEN EXCLUDED.product_group ELSE sa.product_group END,
             updated_at = now()`,
          [s.id, priceDate,
            chunk.map((a) => a.number), chunk.map((a) => a.name ?? null), chunk.map((a) => a.unit ?? null), chunk.map((a) => a.ean ?? null),
            chunk.map((a) => a.matchcode ?? null), chunk.map((a) => a.priceKind ?? null), chunk.map((a) => a.price ?? null),
            chunk.map((a) => (a.price === undefined ? null : a.priceUnit ?? 1)), chunk.map((a) => a.discountGroup ?? null),
            chunk.map((a) => a.productGroup ?? null)]);
      }

      // Löschungen
      if (r.deleted.size) {
        const del = await c.query('DELETE FROM supplier_articles WHERE supplier_id = $1 AND number = ANY($2::text[])', [s.id, [...r.deleted]]);
        result.removed += del.rowCount ?? 0;
      }
      if (body.replaceAll && rows.length) {
        progress('Nicht mehr enthaltene Artikel entfernen', rows.length, rows.length);
        // alle Artikel aus der Datei wurden eben mit updated_at = now() (Transaktionsbeginn) geschrieben
        const del = await c.query('DELETE FROM supplier_articles WHERE supplier_id = $1 AND updated_at <> now()', [s.id]);
        result.removed += del.rowCount ?? 0;
      }

      if (body.importDiscounts && r.discounts.length) await saveDiscounts(c, s.id, r.discounts);
      if (r.productGroups.size) {
        const pg = [...r.productGroups];
        await c.query(
          `INSERT INTO supplier_product_groups(supplier_id, code, name) SELECT $1, t.code, t.name FROM unnest($2::text[], $3::text[]) AS t(code, name)
           ON CONFLICT (supplier_id, code) DO UPDATE SET name = EXCLUDED.name`,
          [s.id, pg.map(([k]) => k.slice(0, 30)), pg.map(([, v]) => v.slice(0, 200))]);
      }

      if (body.autoLink) { progress('Zuordnung per EAN', rows.length, rows.length); result.autoLinked = await autoLink(c, s.id); }

      if (body.dryRun) throw new DryRun();
      await c.query(
        `INSERT INTO imports(supplier_id, kind, file_name, price_date, stats, created_by) VALUES ($1, 'datanorm', $2, $3, $4, $5)`,
        [s.id, body.files.map((f) => f.name).join(', ').slice(0, 500), priceDate,
          JSON.stringify({ version: r.version, records: r.counts, articles: result.articles, created: result.created, changed: result.changed, removed: result.removed, autoLinked: result.autoLinked, errors: result.errorCount }),
          userId]);
    }).catch((err) => { if (!(err instanceof DryRun)) throw err; });

    if (!body.dryRun) {
      await audit(db, { userId, action: 'supplier.datanorm', entity: 'supplier', entityId: s.id, ip,
        details: { files: body.files.map((f) => f.name), articles: result.articles, created: result.created, changed: result.changed } });
    }
    return result;
  }

  app.post<{ Params: { id: string } }>('/api/suppliers/:id/datanorm', { ...manage, bodyLimit: 150 * 1024 * 1024 }, async (req, reply) => {
    const s = await supplierExists(db, req.params.id);
    const body = parse(DatanormImportSchema, req.body);
    if (!body.background) return runImport(s, body, req.user!.id, req.ip, () => undefined);

    // Hintergrund: Antwort sofort, damit kein Proxy-Zeitlimit (z. B. 60 s bei Nginx Proxy Manager) greift
    pruneJobs();
    if ([...jobs.values()].some((j) => j.supplierId === s.id && j.status === 'running')) {
      throw new HttpError(409, 'Für diesen Großhändler läuft bereits ein Import.', 'IMPORT_RUNNING');
    }
    const job: DatanormJob & { userId: string } = {
      id: randomUUID(), supplierId: s.id, userId: req.user!.id, status: 'running', phase: 'Start', done: 0, total: 0,
      startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null,
    };
    jobs.set(job.id, job);
    const progress = (phase: string, done: number, total: number) => { job.phase = phase; job.done = done; job.total = total; };
    setImmediate(() => {
      runImport(s, body, req.user!.id, req.ip, progress)
        .then((r) => { job.result = r; job.status = 'done'; job.phase = 'fertig'; })
        .catch((e: unknown) => {
          job.status = 'error';
          job.error = e instanceof HttpError ? e.message : 'Import fehlgeschlagen. Details im Server-Log.';
          if (!(e instanceof HttpError)) app.log.error(e, 'DATANORM-Import fehlgeschlagen');
        })
        .finally(() => { job.finishedAt = new Date().toISOString(); });
    });
    return reply.code(202).send(publicJob(job));
  });

  app.get<{ Params: { id: string } }>('/api/datanorm-jobs/:id', manage, async (req, reply) => {
    const job = jobs.get(req.params.id);
    if (!job || (job.userId !== req.user!.id && req.user!.role !== 'admin')) throw notFound('Import');
    reply.header('Cache-Control', 'no-store');
    return publicJob(job);
  });

  app.get<{ Params: { id: string } }>('/api/suppliers/:id/imports', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    const { rows } = await db.query(
      `SELECT i.id, i.kind, i.file_name, i.price_date, i.stats, i.created_at, u.name AS by_name
         FROM imports i LEFT JOIN users u ON u.id = i.created_by WHERE i.supplier_id = $1 ORDER BY i.created_at DESC LIMIT 50`, [s.id]);
    return rows.map((r) => ({ id: r.id, kind: r.kind, fileName: r.file_name, priceDate: r.price_date ? toIsoDate(r.price_date) : null, stats: r.stats, createdAt: r.created_at, createdByName: r.by_name }));
  });

  // --- Großhändler-Artikel und Zuordnung -------------------------------------------
  app.get<{ Params: { id: string }; Querystring: { q?: string; linked?: string; limit?: string; offset?: string } }>('/api/suppliers/:id/articles', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    const q = (req.query.q ?? '').trim();
    const linked = req.query.linked === 'yes' ? true : req.query.linked === 'no' ? false : null;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const where = `sa.supplier_id = $1
          AND ($2 = '' OR sa.number ILIKE $2 || '%' OR sa.ean = $2 OR sa.name ILIKE '%' || $2 || '%' OR sa.matchcode ILIKE $2 || '%')
          AND ($3::boolean IS NULL OR (sa.article_id IS NOT NULL) = $3)`;
    const [list, count] = await Promise.all([
      db.query(`${SELECT_SUPPLIER_ARTICLES} WHERE ${where} ORDER BY sa.article_id IS NULL, sa.name LIMIT $4 OFFSET $5`, [s.id, q, linked, limit, offset]),
      db.query(`SELECT count(*)::int AS n FROM supplier_articles sa WHERE ${where}`, [s.id, q, linked]),
    ]);
    return { total: count.rows[0].n, items: list.rows.map(rowToSupplierArticle) };
  });

  app.put<{ Params: { id: string } }>('/api/supplier-articles/:id/link', manage, async (req) => {
    checkId(req.params.id, 'Großhändler-Artikel');
    const { articleId } = parse(SupplierLinkSchema, req.body);
    try {
      const res = await db.query('UPDATE supplier_articles SET article_id = $2 WHERE id = $1', [req.params.id, articleId]);
      if (!res.rowCount) throw notFound('Großhändler-Artikel');
    } catch (err) {
      if ((err as { code?: string }).code === '23503') throw notFound('Artikel');
      throw err;
    }
    const { rows } = await db.query(`${SELECT_SUPPLIER_ARTICLES} WHERE sa.id = $1`, [req.params.id]);
    return rowToSupplierArticle(rows[0]);
  });

  /** Eigenen Artikel aus einem Großhändler-Artikel anlegen (Typ/Merkmale aus dem Text erraten) und verknüpfen */
  app.post<{ Params: { id: string } }>('/api/supplier-articles/:id/create-article', manage, async (req, reply) => {
    checkId(req.params.id, 'Großhändler-Artikel');
    const opts = parse(CreateFromSupplierSchema, req.body ?? {});
    const { rows } = await db.query(`${SELECT_SUPPLIER_ARTICLES} WHERE sa.id = $1`, [req.params.id]);
    if (!rows[0]) throw notFound('Großhändler-Artikel');
    const sa = rowToSupplierArticle(rows[0]);
    if (sa.articleId) throw new HttpError(409, 'Dieser Artikel ist bereits zugeordnet.', 'ALREADY_LINKED');
    const guess = guessArticleFromText(sa.name);
    const net = sa.netUnitPrice;
    const input = parse(ArticleInputSchema, {
      number: '', manufacturer: opts.manufacturer, manufacturerNumber: opts.manufacturerNumber, ean: sa.ean,
      name: sa.name || sa.number, kind: opts.kind ?? guess.kind ?? 'material', unit: normalizeUnit(sa.unit),
      teWidth: guess.teWidth ?? null, mountingMinutes: null,
      purchasePrice: net === null ? null : Math.round(net * sa.priceUnit * 10000) / 10000, priceUnit: sa.priceUnit,
      priceDate: net === null ? null : sa.priceDate, groupId: opts.groupId, attributes: guess.attributes,
      notes: `Aus ${sa.supplierName} Art.-Nr. ${sa.number}`, active: true,
    });
    const articleId = await tx(db, async (c) => {
      const id = await insertArticle(c, input, req.user!.id, sa.supplierName);
      await c.query('UPDATE supplier_articles SET article_id = $2 WHERE id = $1', [sa.id, id]);
      return id;
    });
    await audit(db, { userId: req.user!.id, action: 'article.created', entity: 'article', entityId: articleId, ip: req.ip, details: { fromSupplierArticle: sa.id } });
    return reply.code(201).send({ articleId, kind: input.kind, attributes: input.attributes });
  });

  app.post<{ Params: { id: string } }>('/api/suppliers/:id/auto-link', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    const linked = await autoLink(db, s.id);
    return { linked };
  });

  /** Netto-EK der verknüpften Artikel in den Artikelstamm übernehmen */
  app.post<{ Params: { id: string } }>('/api/suppliers/:id/apply-prices', manage, async (req) => {
    const s = await supplierExists(db, req.params.id);
    const { mode, dryRun } = parse(ApplyPricesSchema, req.body ?? {});
    const { rows } = await db.query(
      `${SELECT_SUPPLIER_ARTICLES.replace('a.name AS article_name', 'a.name AS article_name, a.purchase_price AS a_price, a.price_unit AS a_unit, a.price_date AS a_date')}
        WHERE sa.supplier_id = $1 AND sa.article_id IS NOT NULL ORDER BY a.name`, [s.id]);
    const result: ApplyPricesResult = { dryRun, updated: 0, skipped: 0, noPrice: 0, changes: [] };
    const updates: { id: string; price: number; unit: number; date: string | null }[] = [];
    // Bei mehreren Händlerartikeln je eigenem Artikel den günstigsten nehmen
    const best = new Map<string, { sa: ReturnType<typeof rowToSupplierArticle>; row: Record<string, any> }>();
    for (const row of rows) {
      const sa = rowToSupplierArticle(row);
      if (sa.netUnitPrice === null) { result.noPrice++; continue; }
      const cur = best.get(sa.articleId!);
      if (!cur || sa.netUnitPrice < cur.sa.netUnitPrice!) best.set(sa.articleId!, { sa, row });
    }
    for (const { sa, row } of best.values()) {
      const oldUnit = row.a_price == null ? null : Number(row.a_price) / (row.a_unit || 1);
      const newUnit = sa.netUnitPrice!;
      const same = oldUnit !== null && Math.abs(oldUnit - newUnit) < 0.00005 && (row.a_date ? toIsoDate(row.a_date) : null) === sa.priceDate;
      if (same || (mode === 'cheaper' && oldUnit !== null && newUnit >= oldUnit) || (mode === 'missing' && oldUnit !== null)) { result.skipped++; continue; }
      result.updated++;
      if (result.changes.length < 300) result.changes.push({ articleId: sa.articleId!, name: sa.articleName ?? sa.name, old: oldUnit, new: newUnit, supplierNumber: sa.number });
      updates.push({ id: sa.articleId!, price: Math.round(newUnit * sa.priceUnit * 10000) / 10000, unit: sa.priceUnit, date: sa.priceDate });
    }
    if (!dryRun && updates.length) {
      await tx(db, async (c) => {
        for (let i = 0; i < updates.length; i += BATCH) {
          const u = updates.slice(i, i + BATCH);
          await c.query(
            `UPDATE articles a SET purchase_price = t.price, price_unit = t.unit, price_date = t.date, price_source = $1, updated_by = $2, updated_at = now()
               FROM unnest($3::uuid[], $4::numeric[], $5::int[], $6::date[]) AS t(id, price, unit, date) WHERE a.id = t.id`,
            [s.name, req.user!.id, u.map((x) => x.id), u.map((x) => x.price), u.map((x) => x.unit), u.map((x) => x.date)]);
        }
      });
      await audit(db, { userId: req.user!.id, action: 'supplier.apply_prices', entity: 'supplier', entityId: s.id, ip: req.ip, details: { mode, updated: result.updated } });
    }
    return result;
  });
}

async function saveDiscounts(c: Queryable, supplierId: string, list: DiscountGroup[]) {
  if (!list.length) return;
  await c.query(
    `INSERT INTO supplier_discounts(supplier_id, code, percent, name)
     SELECT $1, t.code, t.percent, t.name FROM unnest($2::text[], $3::numeric[], $4::text[]) AS t(code, percent, name)
     ON CONFLICT (supplier_id, code) DO UPDATE SET percent = EXCLUDED.percent, name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE supplier_discounts.name END`,
    [supplierId, list.map((d) => d.code), list.map((d) => d.percent), list.map((d) => d.name)]);
}

/** Unverknüpfte Händlerartikel per EAN mit eindeutigen eigenen Artikeln verknüpfen */
async function autoLink(c: Queryable, supplierId: string): Promise<number> {
  const res = await c.query(
    `UPDATE supplier_articles sa SET article_id = m.id
       FROM (SELECT ean, min(id::text)::uuid AS id FROM articles WHERE ean <> '' GROUP BY ean HAVING count(*) = 1) m
      WHERE sa.supplier_id = $1 AND sa.article_id IS NULL AND sa.ean <> '' AND sa.ean = m.ean`, [supplierId]);
  return res.rowCount ?? 0;
}

function normalizeUnit(u: string): string {
  const v = u.trim().toLowerCase().replace(/\.$/, '');
  if (['stk', 'stck', 'st', 'stück', 'stueck', 'pce', 'pc'].includes(v)) return 'Stk';
  if (v === 'm' || v === 'mtr' || v === 'meter') return 'm';
  return u.trim() || 'Stk';
}


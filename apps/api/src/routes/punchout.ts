/**
 * Großhändlervergleich und Shop-Anbindung (IDS-Connect 2.x / OCI).
 *
 * Ablauf Punchout:
 *  1. POST /api/suppliers/:id/punchout liefert ein Formular, das der Browser in einem neuen Tab an den Shop sendet.
 *     Die Rücksprungadresse (hookurl / HOOK_URL) enthält ein Einmal-Token (in der DB nur als SHA-256).
 *  2. Der Shop sendet den Warenkorb per POST an /api/public/punchout/:token (ohne Sitzung, daher Token).
 *  3. Wir speichern den Warenkorb und leiten auf /einkauf/:id weiter; dort prüft der Nutzer und übernimmt Preise
 *     bzw. Positionen (mit Anmeldung und Rechten).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  buildIdsCart, compareSuppliers, hasPermission, parseIdsCart, parseMultipartRaw, parseOciFieldLines, parseShopReturn,
  parseUrlEncodedRaw, PunchoutApplySchema, PunchoutStartSchema, ShopConfigInputSchema, supplierOrderItems, cartItemUnitPrice,
  ProjectCalcSchema,
  type ComparisonNeed, type ComparisonOffer, type ComparisonSupplierInfo, type ParsedCart, type PunchoutApplyResult,
  type PunchoutCartLine, type PunchoutDetail, type PunchoutForm, type ShopConfig, type SupplierComparison,
} from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError, notFound } from '../errors.js';
import { tx, type Queryable } from '../db.js';
import { audit } from '../audit.js';
import { decrypt, encrypt, randomToken, sha256 } from '../security/crypto.js';
import { calculateProject, parseCalc, rowToSupplierArticle, SELECT_SUPPLIER_ARTICLES, toIsoDate } from '../calcService.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{30,64}$/;
const checkId = (id: string, what: string) => { if (!UUID.test(id)) throw notFound(what); };
const PUNCHOUT_HOURS = 4;
const MAX_CART_BYTES = 5 * 1024 * 1024;

function shopDto(r: Record<string, any>, hookBase: string | null): ShopConfig {
  return {
    shopType: r.shop_type, shopUrl: r.shop_url, shopUser: r.shop_user, idsVersion: r.ids_version, ociFields: r.oci_fields,
    hasPassword: !!r.shop_password_enc, customerNumber: r.customer_number, hookBase,
  };
}

/** Vergleich für ein Projekt: Bedarf aus der Stückliste, Angebote aus den Großhändler-Artikeln */
export async function projectComparison(db: Queryable, project: { plan: unknown; calc: unknown }): Promise<SupplierComparison> {
  const calc = await calculateProject(db, project);
  const needs: ComparisonNeed[] = [];
  let unlinked = 0;
  for (const p of calc.positions) {
    if (p.kind === 'labor' || p.kind === 'small_material' || p.qty <= 0) continue;
    if (!p.articleId) { unlinked++; continue; }
    needs.push({ articleId: p.articleId, name: p.name, articleNumber: p.articleNumber ?? '', qty: p.qty, unit: p.unit, currentPrice: p.purchasePrice ?? null });
  }
  const ids = [...new Set(needs.map((n) => n.articleId))];
  if (!ids.length) return compareSuppliers([], [], [], unlinked);
  const { rows } = await db.query(`${SELECT_SUPPLIER_ARTICLES} WHERE sa.article_id = ANY($1::uuid[]) AND s.active`, [ids]);
  const offers: ComparisonOffer[] = rows.map((r) => {
    const sa = rowToSupplierArticle(r);
    return {
      articleId: sa.articleId!, supplierId: sa.supplierId, supplierArticleId: sa.id, number: sa.number, ean: sa.ean,
      name: sa.name, unit: sa.unit, unitPrice: sa.netUnitPrice, priceDate: sa.priceDate,
    };
  });
  const supIds = [...new Set(offers.map((o) => o.supplierId))];
  const sup = supIds.length
    ? (await db.query('SELECT id, name, shop_type, customer_number FROM suppliers WHERE id = ANY($1::uuid[])', [supIds])).rows
    : [];
  const suppliers: ComparisonSupplierInfo[] = sup.map((s) => ({ id: s.id, name: s.name, shopType: s.shop_type, customerNumber: s.customer_number }));
  return compareSuppliers(needs, offers, suppliers, unlinked);
}

async function loadSupplier(db: Queryable, id: string) {
  checkId(id, 'Großhändler');
  const { rows } = await db.query('SELECT * FROM suppliers WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Großhändler');
  return rows[0];
}

export default async function punchoutRoutes(app: FastifyInstance) {
  const { db, config } = app;
  const manage = { preHandler: app.requirePermission('articles.manage') };
  const purchase = { preHandler: app.requirePermission('prices.purchase') };

  const baseUrl = (req: FastifyRequest) => config.publicUrl ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;

  // --- Shop-Einstellungen -------------------------------------------------------
  app.get<{ Params: { id: string } }>('/api/suppliers/:id/shop', manage, async (req) => {
    return shopDto(await loadSupplier(db, req.params.id), config.publicUrl ?? null);
  });

  app.put<{ Params: { id: string } }>('/api/suppliers/:id/shop', manage, async (req) => {
    const b = parse(ShopConfigInputSchema, req.body);
    await loadSupplier(db, req.params.id);
    if (b.shopType !== 'none' && !b.shopUrl) throw new HttpError(400, 'Bitte die Adresse des Shops angeben.', 'SHOP_URL_MISSING');
    const pw = b.shopPassword === undefined ? undefined : b.shopPassword === '' ? null : encrypt(b.shopPassword, config.appSecret, 'shop');
    await db.query(
      `UPDATE suppliers SET shop_type = $2, shop_url = $3, shop_user = $4, ids_version = $5, oci_fields = $6
         ${pw === undefined ? '' : ', shop_password_enc = $7'} WHERE id = $1`,
      [req.params.id, b.shopType, b.shopUrl, b.shopUser, b.idsVersion, b.ociFields, ...(pw === undefined ? [] : [pw])]);
    await audit(db, {
      userId: req.user!.id, action: 'supplier.shop', entity: 'supplier', entityId: req.params.id, ip: req.ip,
      details: { shopType: b.shopType, shopUrl: b.shopUrl, passwordChanged: pw !== undefined },
    });
    return shopDto(await loadSupplier(db, req.params.id), config.publicUrl ?? null);
  });

  // --- Großhändlervergleich -----------------------------------------------------
  app.get<{ Params: { id: string } }>('/api/projects/:id/supplier-comparison', purchase, async (req) => {
    checkId(req.params.id, 'Projekt');
    const { rows } = await db.query('SELECT id, name, number, plan, calc FROM projects WHERE id = $1', [req.params.id]);
    if (!rows[0]) throw notFound('Projekt');
    return projectComparison(db, rows[0]);
  });

  // --- Punchout starten ---------------------------------------------------------
  app.post<{ Params: { id: string } }>('/api/suppliers/:id/punchout', purchase, async (req, reply) => {
    const b = parse(PunchoutStartSchema, req.body);
    const s = await loadSupplier(db, req.params.id);
    if (!s.active) throw new HttpError(400, 'Der Großhändler ist deaktiviert.', 'SUPPLIER_INACTIVE');
    if (s.shop_type === 'none' || !s.shop_url) throw new HttpError(400, 'Für diesen Großhändler ist kein Shop eingerichtet.', 'NO_SHOP');
    if (s.shop_type === 'ids' && b.action === 'OCI') throw new HttpError(400, 'Dieser Shop ist per IDS-Connect angebunden.', 'WRONG_ACTION');
    if (s.shop_type === 'oci' && b.action !== 'OCI') throw new HttpError(400, 'Dieser Shop ist per OCI angebunden – nur „Shop öffnen" ist möglich.', 'WRONG_ACTION');

    const warnings: string[] = [];
    let password = '';
    if (s.shop_password_enc) {
      try { password = decrypt(s.shop_password_enc, config.appSecret, 'shop'); }
      catch { warnings.push('Das gespeicherte Shop-Passwort ließ sich nicht entschlüsseln (APP_SECRET geändert?). Bitte neu eingeben.'); }
    }

    let project: { id: string; name: string; number: string; plan: unknown; calc: unknown } | null = null;
    if (b.projectId) {
      project = (await db.query('SELECT id, name, number, plan, calc FROM projects WHERE id = $1', [b.projectId])).rows[0] ?? null;
      if (!project) throw notFound('Projekt');
    }
    const kommission = project ? `${project.number} ${project.name}`.trim() : '';

    // Warenkorb für WKS
    let cartXml = '';
    let itemCount = 0;
    if (b.action === 'WKS') {
      if (!project) throw new HttpError(400, 'Zum Senden des Warenkorbs bitte ein Projekt wählen.', 'PROJECT_MISSING');
      const cmp = await projectComparison(db, project);
      const items = supplierOrderItems(cmp, s.id);
      if (!items.length) throw new HttpError(400, 'In der Stückliste ist kein Artikel diesem Großhändler zugeordnet.', 'NO_ITEMS');
      itemCount = items.length;
      cartXml = buildIdsCart({ items, kommission, version: s.ids_version });
      const missing = cmp.lines.filter((l) => !l.offers.some((o) => o.supplierId === s.id)).length;
      if (missing) warnings.push(`${missing} Stücklistenposition(en) sind diesem Großhändler nicht zugeordnet und fehlen im Warenkorb.`);
    }
    if (b.action === 'ADL' && !b.articleNumber) throw new HttpError(400, 'Artikelnummer fehlt.', 'ARTICLE_MISSING');

    // Rücksprung (nicht bei ADL)
    let id: string | null = null;
    let hookUrl = '';
    if (b.action !== 'ADL') {
      const base = baseUrl(req);
      if (!base.startsWith('https://')) warnings.push('Die Rücksprungadresse ist nicht https – die meisten Shops lehnen das ab. Bitte PUBLIC_URL mit https:// setzen.');
      if (!config.publicUrl) warnings.push('PUBLIC_URL ist nicht gesetzt – die Rücksprungadresse wurde aus der Anfrage abgeleitet.');
      const token = randomToken(32);
      hookUrl = `${base}/api/public/punchout/${token}`;
      if (hookUrl.length > 256) warnings.push('Die Rücksprungadresse ist länger als 256 Zeichen (IDS-Grenze).');
      const { rows } = await db.query(
        `INSERT INTO punchouts(token_hash, supplier_id, user_id, project_id, action, expires_at)
         VALUES ($1,$2,$3,$4,$5, now() + make_interval(hours => $6)) RETURNING id`,
        [sha256(token), s.id, req.user!.id, project?.id ?? null, b.action, PUNCHOUT_HOURS]);
      id = rows[0].id;
    }

    let form: PunchoutForm;
    if (s.shop_type === 'ids') {
      const fields: PunchoutForm['fields'] = [
        { name: 'kndnr', value: s.customer_number },
        { name: 'name_kunde', value: s.shop_user },
        { name: 'pw_kunde', value: password },
        { name: 'action', value: b.action },
        { name: 'version', value: s.ids_version },
      ];
      if (hookUrl) fields.push({ name: 'hookurl', value: hookUrl });
      if (b.action === 'WKS') fields.push({ name: 'warenkorb', value: cartXml, multiline: true });
      if (b.action === 'ADL') fields.push({ name: 'ghnummer', value: b.articleNumber! });
      form = { id, url: s.shop_url, method: 'post', enctype: 'multipart/form-data', fields, itemCount, warnings };
    } else {
      const fields = parseOciFieldLines(s.oci_fields, { USER: s.shop_user, PASSWORD: password, CUSTOMER: s.customer_number });
      fields.push({ name: 'HOOK_URL', value: hookUrl });
      form = { id, url: s.shop_url, method: 'post', enctype: 'application/x-www-form-urlencoded', fields, itemCount, warnings };
    }
    if (!s.customer_number && s.shop_type === 'ids') warnings.push('Keine Kundennummer hinterlegt (Stammdaten des Großhändlers).');

    await audit(db, { userId: req.user!.id, action: 'punchout.started', entity: 'supplier', entityId: s.id, ip: req.ip, details: { action: b.action, punchoutId: id, items: itemCount } });
    reply.header('Cache-Control', 'no-store');
    return form;
  });

  // --- Rücksprung vom Shop (öffentlich, Token) -----------------------------------
  await app.register(async (pub) => {
    // eigene Parser nur in diesem Kontext – andere Routen nehmen weiterhin nur JSON an
    pub.addContentTypeParser(['application/x-www-form-urlencoded', 'multipart/form-data'], { parseAs: 'buffer', bodyLimit: MAX_CART_BYTES },
      (_req, body, done) => done(null, body));
    pub.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_CART_BYTES }, (_req, body, done) => done(null, body));

    const handler = async (req: FastifyRequest<{ Params: { token: string } }>, reply: import('fastify').FastifyReply) => {
      const web = config.publicUrl ?? '';
      const fail = (code: string) => reply.code(303).header('Location', `${web}/einkauf?fehler=${code}`).send();
      if (!TOKEN.test(req.params.token)) return fail('link');
      const { rows } = await db.query('SELECT id, status, expires_at FROM punchouts WHERE token_hash = $1', [sha256(req.params.token)]);
      const po = rows[0];
      if (!po) return fail('link');
      if (po.status !== 'offen') return reply.code(303).header('Location', `${web}/einkauf/${po.id}`).send();
      if (new Date(po.expires_at) < new Date()) return fail('abgelaufen');

      let cart: ParsedCart | null = null;
      let error = '';
      try {
        const ct = String(req.headers['content-type'] ?? '');
        const body = req.method === 'GET'
          ? new TextEncoder().encode(req.url.split('?')[1] ?? '')
          : new Uint8Array(req.body as Buffer);
        const fields = /multipart\/form-data/i.test(ct) ? parseMultipartRaw(body, ct) : parseUrlEncodedRaw(body);
        if (!fields.size && /xml/i.test(ct)) {
          // manche Shops senden das XML direkt als Anfragekörper
          cart = parseIdsCart(new TextDecoder().decode(body));
        } else {
          cart = parseShopReturn(fields);
        }
        if (cart.items.length > 5000) throw new Error('Der Warenkorb enthält mehr als 5000 Positionen.');
      } catch (e) {
        error = (e as Error).message.slice(0, 500);
        req.log.warn({ punchout: po.id, err: error }, 'Warenkorb vom Shop nicht lesbar');
      }
      if (cart) {
        const upd = await db.query(
          `UPDATE punchouts SET status = 'empfangen', cart = $2, item_count = $3, error = '', received_at = now(), received_ip = $4
            WHERE id = $1 AND status = 'offen'`,
          [po.id, JSON.stringify(cart), cart.items.length, req.ip]);
        if (upd.rowCount) await audit(db, { action: 'punchout.received', entity: 'punchout', entityId: po.id, ip: req.ip, details: { items: cart.items.length, format: cart.format } });
      } else {
        await db.query('UPDATE punchouts SET error = $2 WHERE id = $1', [po.id, error]);
      }
      reply.header('Cache-Control', 'no-store');
      return reply.code(303).header('Location', `${web}/einkauf/${po.id}`).send();
    };
    const limit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
    pub.post('/api/public/punchout/:token', limit, handler);
    pub.get('/api/public/punchout/:token', limit, handler);
  });

  // --- Empfangene Warenkörbe ------------------------------------------------------
  const SELECT_PO = `SELECT po.*, s.name AS supplier_name, p.name AS project_name, u.name AS user_name
    FROM punchouts po JOIN suppliers s ON s.id = po.supplier_id
    LEFT JOIN projects p ON p.id = po.project_id LEFT JOIN users u ON u.id = po.user_id`;

  const status = (r: Record<string, any>): PunchoutDetail['status'] =>
    r.status === 'offen' && new Date(r.expires_at) < new Date() ? 'abgelaufen' : r.status;

  app.get('/api/punchouts', purchase, async () => {
    const { rows } = await db.query(`${SELECT_PO} ORDER BY po.created_at DESC LIMIT 100`);
    return rows.map((r) => ({
      id: r.id, supplierId: r.supplier_id, supplierName: r.supplier_name, projectId: r.project_id, projectName: r.project_name,
      userName: r.user_name, action: r.action, status: status(r), itemCount: r.item_count, error: r.error,
      createdAt: r.created_at, receivedAt: r.received_at, appliedAt: r.applied_at,
    }));
  });

  async function loadDetail(c: Queryable, id: string): Promise<PunchoutDetail & { error: string }> {
    checkId(id, 'Warenkorb');
    const { rows } = await c.query(`${SELECT_PO} WHERE po.id = $1`, [id]);
    const r = rows[0];
    if (!r) throw notFound('Warenkorb');
    const cart = r.cart as ParsedCart | null;
    const lines: PunchoutCartLine[] = [];
    if (cart) {
      const numbers = cart.items.map((i) => i.number).filter(Boolean);
      const eans = cart.items.map((i) => i.ean).filter(Boolean);
      const sa = (await c.query(`${SELECT_SUPPLIER_ARTICLES} WHERE sa.supplier_id = $1 AND (sa.number = ANY($2::text[]) OR (sa.ean <> '' AND sa.ean = ANY($3::text[])))`,
        [r.supplier_id, numbers, eans])).rows.map(rowToSupplierArticle);
      const own = eans.length ? (await c.query(`SELECT id, name, ean FROM articles WHERE active AND ean = ANY($1::text[])`, [eans])).rows : [];
      for (const it of cart.items) {
        const m = sa.find((x) => x.number === it.number) ?? (it.ean ? sa.find((x) => x.ean === it.ean) : undefined);
        const ownByEan = !m?.articleId && it.ean ? own.filter((a) => a.ean === it.ean) : [];
        const article = m?.articleId ? { id: m.articleId, name: m.articleName } : ownByEan.length === 1 ? { id: ownByEan[0].id, name: ownByEan[0].name } : null;
        lines.push({
          ...it, supplierArticleId: m?.id ?? null, articleId: article?.id ?? null, articleName: article?.name ?? null,
          currentPrice: m?.netUnitPrice ?? null, unitPrice: cartItemUnitPrice(it),
        });
      }
    }
    return {
      id: r.id, supplierId: r.supplier_id, supplierName: r.supplier_name, projectId: r.project_id, projectName: r.project_name,
      action: r.action, status: status(r), createdAt: r.created_at, receivedAt: r.received_at, appliedAt: r.applied_at,
      cart, lines, error: r.error,
    };
  }

  app.get<{ Params: { id: string } }>('/api/punchouts/:id', purchase, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return loadDetail(db, req.params.id);
  });

  app.post<{ Params: { id: string } }>('/api/punchouts/:id/apply', manage, async (req) => {
    const b = parse(PunchoutApplySchema, req.body);
    if (b.addToProjectId && !hasPermission(req.user!, 'projects.write')) throw new HttpError(403, 'Keine Berechtigung für Projekte.', 'FORBIDDEN');
    const result = await tx(db, async (c) => {
      const lock = await c.query('SELECT status FROM punchouts WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!lock.rows[0]) throw notFound('Warenkorb');
      const d = await loadDetail(c, req.params.id);
      if (!d.cart) throw new HttpError(400, 'Zu diesem Vorgang wurde noch kein Warenkorb empfangen.', 'NO_CART');
      const res: PunchoutApplyResult = { pricesUpdated: 0, supplierArticlesCreated: 0, itemsAdded: 0, skipped: 0 };
      const today = toIsoDate(new Date());
      const selected = d.lines.map((l, i) => ({ l, i })).filter(({ i }) => !b.lines.length || b.lines.includes(i));
      const newItems: { name: string; qty: number; unit: string; purchasePrice?: number; articleId?: string }[] = [];
      for (const { l } of selected) {
        if (!l.number || l.qty < 0) { res.skipped++; continue; }
        // Preiseinheit muss ganzzahlig sein; sonst Preis je Einheit speichern
        const basisOk = Number.isInteger(l.priceBasis) && l.priceBasis >= 1 && l.priceBasis <= 100000;
        const price = l.netPrice == null ? null : basisOk ? l.netPrice : l.unitPrice;
        const priceUnit = basisOk ? l.priceBasis : 1;
        if (l.supplierArticleId) {
          if (b.updatePrices && price != null) {
            await c.query(
              `UPDATE supplier_articles SET price = $2, price_unit = $3, price_kind = 'net', price_date = $4, updated_at = now() WHERE id = $1`,
              [l.supplierArticleId, price, priceUnit, today]);
            res.pricesUpdated++;
          }
        } else if (b.createSupplierArticles) {
          const ins = await c.query(
            `INSERT INTO supplier_articles(supplier_id, number, name, unit, ean, price_kind, price, price_unit, price_date, article_id)
             VALUES ($1,$2,$3,$4,$5,'net',$6,$7,$8,$9)
             ON CONFLICT (supplier_id, number) DO NOTHING RETURNING id`,
            [d.supplierId, l.number.slice(0, 40), l.name.slice(0, 200), l.unit, l.ean, price, priceUnit, price == null ? null : today, l.articleId]);
          if (ins.rowCount) res.supplierArticlesCreated++;
        }
        if (b.addToProjectId && l.qty > 0) {
          newItems.push({
            name: (l.articleName ?? l.name ?? l.number).slice(0, 300) || l.number, qty: l.qty, unit: (l.unit || 'Stk').slice(0, 20),
            ...(l.unitPrice != null ? { purchasePrice: l.unitPrice } : {}), ...(l.articleId ? { articleId: l.articleId } : {}),
          });
        }
      }
      if (b.addToProjectId && newItems.length) {
        const pr = await c.query('SELECT calc FROM projects WHERE id = $1 FOR UPDATE', [b.addToProjectId]);
        if (!pr.rows[0]) throw notFound('Projekt');
        const calc = parseCalc(pr.rows[0].calc);
        if (calc.items.length + newItems.length > 300) throw new HttpError(400, 'Zu viele Zusatzpositionen im Projekt (max. 300).', 'TOO_MANY_ITEMS');
        const stamp = Date.now().toString(36);
        calc.items.push(...newItems.map((n, i) => ({ id: `wk-${stamp}-${i}`, minutes: undefined, salesPrice: undefined, ...n })));
        const valid = ProjectCalcSchema.parse(calc);
        await c.query('UPDATE projects SET calc = $2, updated_by = $3, updated_at = now() WHERE id = $1', [b.addToProjectId, JSON.stringify(valid), req.user!.id]);
        res.itemsAdded = newItems.length;
      }
      await c.query(`UPDATE punchouts SET status = 'uebernommen', applied_at = now() WHERE id = $1`, [req.params.id]);
      return res;
    });
    await audit(db, { userId: req.user!.id, action: 'punchout.applied', entity: 'punchout', entityId: req.params.id, ip: req.ip, details: { ...result, projectId: b.addToProjectId } });
    return result;
  });
}

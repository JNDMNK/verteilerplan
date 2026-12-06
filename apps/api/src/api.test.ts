/**
 * Integrationstests gegen eine echte PostgreSQL-Datenbank.
 * Start: TEST_DATABASE_URL=postgres://… npm test -w apps/api
 * Ohne TEST_DATABASE_URL werden diese Tests übersprungen.
 * ACHTUNG: Die Test-Datenbank wird geleert!
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { createPool, migrate, type Db } from './db.js';
import { loadConfig } from './config.js';
import { hotp, totpStep } from './security/totp.js';
import { BUILTIN_TEMPLATES, emptyPlan } from '@vp/shared';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const DB_URL = process.env.TEST_DATABASE_URL;
const H = { 'x-requested-with': 'verteilerplaner' };

describe.skipIf(!DB_URL)('API-Integration', () => {
  let app: FastifyInstance;
  let db: Db;
  let adminCookie = '';
  let leserCookie = '';

  const cookieOf = (res: { headers: Record<string, unknown> }) => {
    const sc = res.headers['set-cookie'];
    const raw = Array.isArray(sc) ? sc[0] : String(sc);
    return raw.split(';')[0]!;
  };

  beforeAll(async () => {
    db = createPool(DB_URL!);
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(db, () => undefined);
    const config = loadConfig({
      DATABASE_URL: DB_URL, APP_SECRET: 'test-secret-'.padEnd(40, 'x'), SETUP_TOKEN: 'setup-123',
      LOGIN_MAX_ATTEMPTS: '3', COOKIE_SECURE: 'auto', PUBLIC_URL: 'https://vp.example.de',
    });
    app = await buildApp(config, db, { logger: false });
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  it('Ersteinrichtung nur mit korrektem Token und starkem Passwort', async () => {
    let res = await app.inject({ method: 'GET', url: '/api/setup/status' });
    expect(res.json()).toMatchObject({ needsSetup: true });

    const payload = { setupToken: 'falsch', companyName: 'Elektro Muster GmbH', name: 'Max Meister', email: 'max@muster.de', password: 'Sicher-Verteiler-2026' };
    res = await app.inject({ method: 'POST', url: '/api/setup', headers: H, payload });
    expect(res.statusCode).toBe(403);

    res = await app.inject({ method: 'POST', url: '/api/setup', headers: H, payload: { ...payload, setupToken: 'setup-123', password: 'kurz' } });
    expect(res.statusCode).toBe(400);

    res = await app.inject({ method: 'POST', url: '/api/setup', headers: H, payload: { ...payload, setupToken: 'setup-123' } });
    expect(res.statusCode).toBe(200);
    adminCookie = cookieOf(res);
    expect(String(res.headers['set-cookie'])).toContain('HttpOnly');

    res = await app.inject({ method: 'POST', url: '/api/setup', headers: H, payload: { ...payload, setupToken: 'setup-123' } });
    expect(res.statusCode).toBe(409);
  });

  it('Secure-Cookie hinter HTTPS-Proxy (X-Forwarded-Proto)', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/auth/login',
      headers: { ...H, 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.7' },
      remoteAddress: '172.18.0.5',
      payload: { email: 'max@muster.de', password: 'Sicher-Verteiler-2026' },
    });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['set-cookie'])).toContain('Secure');
  });

  it('CSRF: schreibende Anfrage ohne Header oder mit fremder Origin wird abgelehnt', async () => {
    let res = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: adminCookie }, payload: { name: 'X' } });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...H, cookie: adminCookie, origin: 'https://boese.example' }, payload: { name: 'X' } });
    expect(res.statusCode).toBe(403);
  });

  it('me liefert Rechte', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: adminCookie } });
    expect(res.json()).toMatchObject({ role: 'admin', companyName: 'Elektro Muster GmbH', permissions: { usersManage: true } });
  });

  it('Rollen: Leser darf lesen, aber nicht schreiben; EK-Faktor wird ausgeblendet', async () => {
    let res = await app.inject({ method: 'POST', url: '/api/users', headers: { ...H, cookie: adminCookie },
      payload: { name: 'Lisa Leser', email: 'lisa@muster.de', role: 'leser', password: 'Nur-Lesen-Zugang-1' } });
    expect(res.statusCode).toBe(201);
    res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'lisa@muster.de', password: 'Nur-Lesen-Zugang-1' } });
    const leser = cookieOf(res);
    res = await app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: leser } });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'POST', url: '/api/projects', headers: { ...H, cookie: leser }, payload: { name: 'Test' } });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie: leser } });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: leser } });
    expect(res.json().calculation.defaultFactor).toBeUndefined();
    res = await app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: adminCookie } });
    expect(res.json().calculation.defaultFactor).toBe(1.3);
  });

  it('Sperre nach Fehlversuchen', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'lisa@muster.de', password: 'falsch-falsch' } });
      expect(r.statusCode).toBe(401);
    }
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'lisa@muster.de', password: 'Nur-Lesen-Zugang-1' } });
    expect(res.statusCode).toBe(423);
  });

  it('letzter Admin ist geschützt', async () => {
    const me = (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: adminCookie } })).json();
    const res = await app.inject({ method: 'PATCH', url: `/api/users/${me.id}`, headers: { ...H, cookie: adminCookie }, payload: { role: 'planer' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('LAST_ADMIN');
  });

  it('TOTP-2FA einrichten und damit anmelden', async () => {
    let res = await app.inject({ method: 'POST', url: '/api/auth/totp/setup', headers: { ...H, cookie: adminCookie } });
    const { secret, otpauthUri } = res.json();
    expect(otpauthUri).toContain('otpauth://totp/');
    res = await app.inject({ method: 'POST', url: '/api/auth/totp/enable', headers: { ...H, cookie: adminCookie }, payload: { code: '000000' } });
    expect(res.statusCode).toBe(400);
    // Code des vorherigen Schritts zum Aktivieren, damit der aktuelle beim Login noch frei ist
    res = await app.inject({ method: 'POST', url: '/api/auth/totp/enable', headers: { ...H, cookie: adminCookie }, payload: { code: hotp(secret, totpStep() - 1) } });
    expect(res.statusCode).toBe(200);

    const login = { email: 'max@muster.de', password: 'Sicher-Verteiler-2026' };
    res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: login });
    expect(res.json().code).toBe('TOTP_REQUIRED');
    res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { ...login, totp: hotp(secret, totpStep()) } });
    expect(res.statusCode).toBe(200);
    // derselbe Code darf nicht erneut funktionieren
    res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { ...login, totp: hotp(secret, totpStep()) } });
    expect(res.statusCode).toBe(401);
  });

  it('Projekte: anlegen, Plan speichern mit Revisionskonflikt, Version, Duplizieren', async () => {
    const auth = { ...H, cookie: adminCookie };
    let res = await app.inject({ method: 'POST', url: '/api/projects', headers: auth,
      payload: { name: 'EFH Müller', customer: { name: 'Familie Müller', city: 'Kassel' }, objectName: 'Neubau EFH' } });
    expect(res.statusCode).toBe(201);
    const p = res.json();
    expect(p.number).toMatch(/^P-\d{4}-0001$/);
    expect(p.revision).toBe(1);

    const plan = { ...emptyPlan('uv'), reservePercent: 30 };
    res = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, headers: auth, payload: { baseRevision: 1, plan } });
    expect(res.json().revision).toBe(2);
    // veraltete Revision → Konflikt
    res = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, headers: auth, payload: { baseRevision: 1, plan } });
    expect(res.statusCode).toBe(409);
    expect(res.json().server.revision).toBe(2);
    // force → überschreibt und sichert Serverstand als Version
    res = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, headers: auth, payload: { baseRevision: 1, plan: { ...plan, reservePercent: 10 }, force: true } });
    expect(res.json().plan.reservePercent).toBe(10);

    res = await app.inject({ method: 'GET', url: `/api/projects/${p.id}/versions`, headers: auth });
    const versions = res.json();
    expect(versions).toHaveLength(1);
    res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/versions/${versions[0].id}/restore`, headers: auth });
    expect(res.json().plan.reservePercent).toBe(30);

    res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/duplicate`, headers: auth });
    expect(res.json().name).toBe('EFH Müller (Kopie)');
    expect(res.json().number).toMatch(/0002$/);

    res = await app.inject({ method: 'GET', url: '/api/projects?q=müller', headers: auth });
    expect(res.json()).toHaveLength(2);
  });

  it('Vorlagen: speichern, Projekt aus Vorlage anlegen, doppelter Name abgelehnt', async () => {
    const auth = { ...H, cookie: adminCookie };
    const plan = BUILTIN_TEMPLATES[0]!.build();
    let res = await app.inject({ method: 'POST', url: '/api/templates', headers: auth, payload: { name: 'Mein EFH', plan } });
    expect(res.statusCode).toBe(201);
    res = await app.inject({ method: 'POST', url: '/api/templates', headers: auth, payload: { name: 'mein efh', plan } });
    expect(res.statusCode).toBe(409);
    res = await app.inject({ method: 'GET', url: '/api/templates', headers: auth });
    expect(res.json()[0].plan.devices.length).toBe(plan.devices.length);
    res = await app.inject({ method: 'POST', url: '/api/projects', headers: auth, payload: { name: 'Aus Vorlage', plan } });
    expect(res.statusCode).toBe(201);
    expect(res.json().plan.devices.length).toBe(plan.devices.length);
  });

  it('Artikel, Kalkulation, Angebot und Freigabelink (EK nur mit Recht)', async () => {
    const auth = { ...H, cookie: adminCookie };
    // Artikel per CSV
    const csv = 'Artikelnummer;Bezeichnung;Typ;EK;Preisstand;Warengruppe;Pole;Nennstrom;Charakteristik;FI-Typ;Fehlerstrom-mA;ÜSS-Typ;Felder;Reihen;Montageart\n' +
      'LS-B16;LS B16 1-polig;LS;3,50;01.12.2026;Schutzgeräte;1;16;B;;;;;;\n' +
      'LS-B10;LS B10 1-polig;LS;3,40;01.12.2026;Schutzgeräte;1;10;B;;;;;;\n' +
      'FI-40;FI 40A 30mA Typ A 4p;FI;30;01.12.2026;Schutzgeräte;4;40;;A;30;;;;\n' +
      'XX;Kaputt;Toaster;1;;;;;;;;;;;\n';
    let res = await app.inject({ method: 'POST', url: '/api/articles/import', headers: auth, payload: { csv, dryRun: true } });
    expect(res.json()).toMatchObject({ dryRun: true, created: 3, errorCount: 1 });
    res = await app.inject({ method: 'GET', url: '/api/articles', headers: auth });
    expect(res.json()).toHaveLength(0);
    res = await app.inject({ method: 'POST', url: '/api/articles/import', headers: auth, payload: { csv } });
    expect(res.json()).toMatchObject({ created: 3, updated: 0, groupsCreated: 1 });
    res = await app.inject({ method: 'POST', url: '/api/articles/import', headers: auth, payload: { csv } });
    expect(res.json()).toMatchObject({ created: 0, updated: 3 });
    res = await app.inject({ method: 'GET', url: '/api/articles?q=LS-B16', headers: auth });
    expect(res.json()[0]).toMatchObject({ purchasePrice: 3.5, salesPrice: 4.55, priceDate: '2026-12-01', groupName: 'Schutzgeräte' });

    // Leser sieht keinen EK, darf keine Artikel anlegen (vorher Sperre aus dem Sperr-Test aufheben)
    const users = (await app.inject({ method: 'GET', url: '/api/users', headers: auth })).json();
    const lisa = users.find((u: any) => u.email === 'lisa@muster.de');
    await app.inject({ method: 'PATCH', url: `/api/users/${lisa.id}`, headers: auth, payload: { unlock: true } });
    res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'lisa@muster.de', password: 'Nur-Lesen-Zugang-1' } });
    const leser = { ...H, cookie: cookieOf(res) };
    res = await app.inject({ method: 'GET', url: '/api/articles?q=LS-B16', headers: leser });
    expect(res.json()[0].purchasePrice).toBeUndefined();
    expect(res.json()[0].salesPrice).toBe(4.55);
    res = await app.inject({ method: 'POST', url: '/api/articles', headers: leser, payload: { name: 'X', kind: 'mcb' } });
    expect(res.statusCode).toBe(403);
    // CSV-Export: EK nur mit Recht
    res = await app.inject({ method: 'GET', url: '/api/articles/export.csv', headers: auth });
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body.split('\r\n')[0]).toContain(';EK;');
    expect(res.body).toContain('3,5');
    res = await app.inject({ method: 'GET', url: '/api/articles/export.csv', headers: leser });
    expect(res.statusCode).toBe(200);
    expect(res.body.split('\r\n')[0]).not.toContain(';EK;');
    expect(res.body).not.toContain('3,5');

    // Projekt aus Vorlage + Projektfaktor
    res = await app.inject({ method: 'POST', url: '/api/projects', headers: auth, payload: { name: 'EFH Kalkulation', plan: BUILTIN_TEMPLATES[0]!.build(), customer: { name: 'Familie Kunde' } } });
    const pid = res.json().id;
    res = await app.inject({ method: 'PUT', url: `/api/projects/${pid}/calc`, headers: auth, payload: { factor: 2, discountPercent: 5, items: [{ id: 'fahrt', name: 'Anfahrt', qty: 1, unit: 'psch', purchasePrice: 20 }] } });
    expect(res.statusCode).toBe(200);
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}/calculation`, headers: auth });
    const calc = res.json().calculation;
    const b16 = calc.positions.find((p: any) => p.articleNumber === 'LS-B16');
    expect(b16).toMatchObject({ purchasePrice: 3.5, factor: 2, salesPrice: 7 });
    expect(calc.positions.find((p: any) => p.name === 'Anfahrt').salesPrice).toBe(40);
    expect(calc.materialPurchase).toBeGreaterThan(0);
    // Leser: gleiche VK, aber keine EK/Faktor – und darf Kalkulation nicht ändern
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}/calculation`, headers: leser });
    const lc = res.json().calculation;
    expect(JSON.stringify(lc)).not.toMatch(/purchasePrice|"factor"|materialPurchase/);
    expect(lc.net).toBe(calc.net);
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}/calc`, headers: leser });
    expect(res.json().factor).toBeUndefined();
    res = await app.inject({ method: 'PUT', url: `/api/projects/${pid}/calc`, headers: leser, payload: { factor: 1 } });
    expect(res.statusCode).toBe(403);

    // Angebot
    res = await app.inject({ method: 'POST', url: `/api/projects/${pid}/offers`, headers: auth, payload: {} });
    expect(res.statusCode).toBe(201);
    const offer = res.json();
    expect(offer.number).toMatch(/^A-\d{4}-0001$/);
    expect(offer.status).toBe('entwurf');
    expect(offer.net).toBe(calc.net);
    expect(JSON.stringify(offer.snapshot)).not.toMatch(/purchasePrice|"factor"|materialPurchase/);
    expect(offer.internal.materialPurchase).toBeGreaterThan(0);
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}`, headers: auth });
    expect(res.json().status).toBe('angebot');
    res = await app.inject({ method: 'GET', url: `/api/offers/${offer.id}`, headers: leser });
    expect(res.json().internal).toBeUndefined();
    res = await app.inject({ method: 'PATCH', url: `/api/offers/${offer.id}`, headers: auth, payload: { intro: 'Sehr geehrte Familie Kunde,' } });
    expect(res.json().snapshot.intro).toBe('Sehr geehrte Familie Kunde,');

    // Freigabelink
    res = await app.inject({ method: 'POST', url: `/api/offers/${offer.id}/share`, headers: auth, payload: {} });
    const { url } = res.json();
    expect(url).toMatch(/^https:\/\/vp\.example\.de\/angebot\/[A-Za-z0-9_-]+$/);
    const token = url.split('/').pop();
    res = await app.inject({ method: 'GET', url: `/api/public/offers/${token}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'versendet', expired: false, snapshot: { customer: { name: 'Familie Kunde' }, intro: 'Sehr geehrte Familie Kunde,' } });
    expect(JSON.stringify(res.json())).not.toMatch(/purchasePrice|"factor"|materialPurchase|internal/);
    // Versendet → Texte eingefroren
    res = await app.inject({ method: 'PATCH', url: `/api/offers/${offer.id}`, headers: auth, payload: { intro: 'X' } });
    expect(res.statusCode).toBe(409);
    // falscher Token
    res = await app.inject({ method: 'GET', url: `/api/public/offers/${'a'.repeat(32)}` });
    expect(res.statusCode).toBe(404);
    // Annahme ohne Bestätigung abgelehnt, mit Bestätigung angenommen
    res = await app.inject({ method: 'POST', url: `/api/public/offers/${token}/respond`, payload: { decision: 'accept', name: 'Erika Kunde' } });
    expect(res.statusCode).toBe(400);
    res = await app.inject({ method: 'POST', url: `/api/public/offers/${token}/respond`, payload: { decision: 'accept', name: 'Erika Kunde', confirm: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'angenommen', respondedName: 'Erika Kunde' });
    res = await app.inject({ method: 'POST', url: `/api/public/offers/${token}/respond`, payload: { decision: 'decline', name: 'Erika Kunde' } });
    expect(res.statusCode).toBe(409);
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}`, headers: auth });
    expect(res.json().status).toBe('auftrag');
    // Link widerrufen
    res = await app.inject({ method: 'DELETE', url: `/api/offers/${offer.id}/share`, headers: auth });
    res = await app.inject({ method: 'GET', url: `/api/public/offers/${token}` });
    expect(res.statusCode).toBe(404);
  });

  it('Großhändler: DATANORM-Import mit Vorschau, Zuordnung per EAN, EK-Übernahme', async () => {
    let res = await app.inject({ method: 'POST', url: '/api/auth/login', headers: H, payload: { email: 'lisa@muster.de', password: 'Nur-Lesen-Zugang-1' } });
    const leser = { ...H, cookie: cookieOf(res) };
    leserCookie = leser.cookie;
    const auth = { ...H, cookie: adminCookie };
    res = await app.inject({ method: 'GET', url: '/api/suppliers', headers: leser });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'POST', url: '/api/suppliers', headers: auth, payload: { name: 'Beispiel GH', customerNumber: '4711' } });
    expect(res.statusCode).toBe(201);
    const sid = res.json().id;
    res = await app.inject({ method: 'POST', url: '/api/suppliers', headers: auth, payload: { name: 'beispiel gh' } });
    expect(res.statusCode).toBe(409);

    // eigener Artikel LS-B16 bekommt die EAN aus der Beispieldatei
    await db.query("UPDATE articles SET ean = '4012345678901' WHERE number = 'LS-B16'");
    const file = readFileSync(new URL('../../../testdata/beispiel-datanorm4.001', import.meta.url));
    const files = [{ name: 'DATANORM.001', data: gzipSync(file).toString('base64'), gzip: true }];

    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/datanorm`, headers: auth, payload: { files, dryRun: true, importDiscounts: true } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ dryRun: true, version: 4, priceDate: '2026-12-05', articles: 5, created: 5, autoLinked: 1, encoding: 'cp850' });
    expect((await db.query('SELECT count(*)::int AS n FROM supplier_articles')).rows[0].n).toBe(0);

    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/datanorm`, headers: auth, payload: { files, dryRun: false, importDiscounts: true } });
    expect(res.json()).toMatchObject({ dryRun: false, created: 5, removed: 0, autoLinked: 1 });
    res = await app.inject({ method: 'GET', url: '/api/suppliers', headers: auth });
    expect(res.json()[0]).toMatchObject({ name: 'Beispiel GH', articleCount: 5, linkedCount: 1, lastImport: { priceDate: '2026-12-05' } });
    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/discounts`, headers: auth });
    expect(res.json().find((d: any) => d.code === 'LS1')).toMatchObject({ percent: 35, articleCount: 2 });

    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/articles?q=100001`, headers: auth });
    const ls = res.json().items[0];
    expect(ls).toMatchObject({ price: 8.9, discountPercent: 35, netUnitPrice: 5.785, articleNumber: 'LS-B16' });
    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/articles?linked=no`, headers: auth });
    expect(res.json().total).toBe(4);

    // EK übernehmen: Vorschau, „nur günstiger" überspringt, dann alle
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/apply-prices`, headers: auth, payload: { mode: 'cheaper' } });
    expect(res.json()).toMatchObject({ updated: 0, skipped: 1 });
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/apply-prices`, headers: auth, payload: { mode: 'all', dryRun: false } });
    expect(res.json()).toMatchObject({ updated: 1, changes: [{ old: 3.5, new: 5.785 }] });
    res = await app.inject({ method: 'GET', url: '/api/articles?q=LS-B16', headers: auth });
    const art = res.json()[0];
    expect(art).toMatchObject({ purchasePrice: 5.785, priceDate: '2026-12-05', priceSource: 'Beispiel GH' });
    res = await app.inject({ method: 'GET', url: `/api/articles/${art.id}/supplier-prices`, headers: auth });
    expect(res.json()).toHaveLength(1);
    res = await app.inject({ method: 'GET', url: `/api/articles/${art.id}/supplier-prices`, headers: leser });
    expect(res.statusCode).toBe(403);

    // Artikel aus Händlerartikel anlegen (Typ aus Text erraten)
    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/articles?q=100003`, headers: auth });
    const fi = res.json().items[0];
    res = await app.inject({ method: 'POST', url: `/api/supplier-articles/${fi.id}/create-article`, headers: auth, payload: {} });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ kind: 'rcd', attributes: { poles: 4, ratedCurrent: 40, residualCurrentMa: 30, rcdType: 'A' } });
    res = await app.inject({ method: 'POST', url: `/api/supplier-articles/${fi.id}/create-article`, headers: auth, payload: {} });
    expect(res.statusCode).toBe(409);
    // Zuordnung lösen
    res = await app.inject({ method: 'PUT', url: `/api/supplier-articles/${fi.id}/link`, headers: auth, payload: { articleId: null } });
    expect(res.json().articleId).toBeNull();

    // Preisänderung per P-Satz (unkomprimiert), Preisänderungen werden gemeldet
    const upd = 'V;050;20270115;Beispiel GH\r\nP;A;100001;1;000001790;;;;;;\r\n';
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/datanorm`, headers: auth, payload: { files: [{ name: 'upd.txt', data: Buffer.from(upd).toString('base64') }], dryRun: false } });
    expect(res.json()).toMatchObject({ version: 5, changed: 1, created: 0, priceChanges: [{ number: '100001', old: 8.9, new: 17.9, changePercent: 101.1 }] });
    expect(res.json().warnings.join(' ')).toContain('Preiseinheit');
    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/imports`, headers: auth });
    expect(res.json()).toHaveLength(2);

    // Hintergrund-Import (für große Kataloge hinter Proxy-Zeitlimits) mit Warengruppen aus DATANORM.WRG
    const wrg = Buffer.from('V 051226DATANORM 4  WARENGRUPPEN                                                        COPYRIGHT TEST                     04EUR\r\nS;;101;Leitungsschutzschalter;;;\r\nS;;56;Z\x84hlerplatz- und Verteilersysteme;;;\r\n', 'latin1');
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/datanorm`, headers: auth, payload: { files: [{ name: 'DATANORM.WRG', data: wrg.toString('base64') }], dryRun: false, background: true } });
    expect(res.statusCode).toBe(202);
    const jobId = res.json().id;
    let job = res.json();
    for (let i = 0; i < 50 && job.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      job = (await app.inject({ method: 'GET', url: `/api/datanorm-jobs/${jobId}`, headers: auth })).json();
    }
    expect(job).toMatchObject({ status: 'done', result: { productGroups: 2, articles: 0 } });
    expect(job.result.warnings.join(' ')).toContain('Nur Warengruppen');
    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/articles?q=100001`, headers: auth });
    expect(res.json().items[0].productGroupName).toBe('Leitungsschutzschalter');
    res = await app.inject({ method: 'GET', url: `/api/datanorm-jobs/${jobId}`, headers: leser });
    expect(res.statusCode).toBe(403);

    // ZIP wird mit Hinweis abgelehnt
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/datanorm`, headers: auth, payload: { files: [{ name: 'dn.zip', data: Buffer.from('PK\x03\x04xx').toString('base64') }] } });
    expect(res.statusCode).toBe(400);
  });

  it('Shop-Anbindung: Großhändlervergleich, IDS-Warenkorb senden/empfangen, OCI-Rückgabe', async () => {
    const auth = { ...H, cookie: adminCookie };
    let res;
    const leser = { ...H, cookie: leserCookie };
    const sid = (await db.query("SELECT id FROM suppliers WHERE name = 'Beispiel GH'")).rows[0].id;

    // Shop einrichten – Passwort wird nie zurückgegeben
    res = await app.inject({ method: 'PUT', url: `/api/suppliers/${sid}/shop`, headers: auth, payload: { shopType: 'ids', shopUrl: 'http://unsicher.example' } });
    expect(res.statusCode).toBe(400);
    res = await app.inject({ method: 'PUT', url: `/api/suppliers/${sid}/shop`, headers: auth, payload: { shopType: 'ids', shopUrl: 'https://shop.example.de/ids', shopUser: 'max', shopPassword: 'geheim-123' } });
    expect(res.json()).toMatchObject({ shopType: 'ids', hasPassword: true, customerNumber: '4711', hookBase: 'https://vp.example.de' });
    expect(JSON.stringify(res.json())).not.toContain('geheim');
    expect((await db.query('SELECT shop_password_enc FROM suppliers WHERE id = $1', [sid])).rows[0].shop_password_enc).not.toContain('geheim');
    res = await app.inject({ method: 'PUT', url: `/api/suppliers/${sid}/shop`, headers: auth, payload: { shopType: 'ids', shopUrl: 'https://shop.example.de/ids', shopUser: 'max' } });
    expect(res.json().hasPassword).toBe(true);

    // Vergleich: Projekt mit LS-B16 (dem Händlerartikel 100001 zugeordnet)
    await db.query("UPDATE supplier_articles SET article_id = (SELECT id FROM articles WHERE number = 'LS-B16') WHERE number = '100001'");
    const projects = (await app.inject({ method: 'GET', url: '/api/projects', headers: auth })).json();
    let pid = '';
    for (const p of projects) {
      const c = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}/supplier-comparison`, headers: auth })).json();
      if (c.lines?.some((l: any) => l.offers.some((o: any) => o.supplierId === sid))) { pid = p.id; break; }
    }
    expect(pid).not.toBe('');
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}/supplier-comparison`, headers: auth });
    const cmp = res.json();
    expect(cmp.suppliers[0]).toMatchObject({ id: sid, name: 'Beispiel GH', shopType: 'ids' });
    expect(cmp.bestMix.covered).toBeGreaterThan(0);
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}/supplier-comparison`, headers: leser });
    expect(res.statusCode).toBe(403);

    // Warenkorb senden (WKS): Formular mit Zugangsdaten und XML
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/punchout`, headers: leser, payload: { action: 'WKE' } });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/punchout`, headers: auth, payload: { action: 'OCI' } });
    expect(res.statusCode).toBe(400);
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/punchout`, headers: auth, payload: { action: 'WKS', projectId: pid } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const form = res.json();
    const f = Object.fromEntries(form.fields.map((x: any) => [x.name, x.value]));
    expect(form).toMatchObject({ url: 'https://shop.example.de/ids', method: 'post', enctype: 'multipart/form-data' });
    expect(f).toMatchObject({ kndnr: '4711', name_kunde: 'max', pw_kunde: 'geheim-123', action: 'WKS', version: '2.5' });
    expect(f.warenkorb).toContain('<ArtNo>100001</ArtNo>');
    expect(f.hookurl).toMatch(/^https:\/\/vp\.example\.de\/api\/public\/punchout\/[A-Za-z0-9_-]{43}$/);

    // Shop schickt den Warenkorb zurück (multipart, Windows-1252 trotz UTF-8-Deklaration, ohne CSRF-Header)
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Warenkorb xmlns="http://www.itek.de/Shop-Anbindung/Warenkorb/"><WarenkorbInfo><RueckgabeKZ>Warenkorbrückgabe</RueckgabeKZ><Version>2.5</Version></WarenkorbInfo>
<Order><OrderInfo><Cur>EUR</Cur></OrderInfo>
<OrderItem><ArtNo>100001</ArtNo><Qty>4</Qty><QU>PCE</QU><Kurztext>LS B16</Kurztext><NetPrice>450</NetPrice><PriceBasis>100</PriceBasis></OrderItem>
<OrderItem><ArtNo>NEU-1</ArtNo><Qty>2</Qty><QU>MTR</QU><Kurztext>Hutschiene für Zähler</Kurztext><NetPrice>3,10</NetPrice></OrderItem>
</Order></Warenkorb>`;
    const b = 'shopboundary';
    const body = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="warenkorb"\r\n\r\n`),
      Buffer.from(xml, 'latin1'),
      Buffer.from(`\r\n--${b}--\r\n`),
    ]);
    const hookPath = new URL(f.hookurl).pathname;
    res = await app.inject({ method: 'POST', url: hookPath, headers: { 'content-type': `multipart/form-data; boundary=${b}`, origin: 'https://shop.example.de' }, payload: body });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`https://vp.example.de/einkauf/${form.id}`);
    // zweite Zustellung ändert nichts
    res = await app.inject({ method: 'POST', url: hookPath, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'warenkorb=kaputt' });
    expect(res.headers.location).toBe(`https://vp.example.de/einkauf/${form.id}`);
    res = await app.inject({ method: 'POST', url: '/api/public/punchout/falsch-falsch-falsch-falsch-falsch', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'a=1' });
    expect(res.headers.location).toBe('https://vp.example.de/einkauf?fehler=link');

    res = await app.inject({ method: 'GET', url: `/api/punchouts/${form.id}`, headers: auth });
    const d = res.json();
    expect(d).toMatchObject({ status: 'empfangen', supplierName: 'Beispiel GH' });
    expect(d.cart.warnings.join(' ')).toContain('Zeichensatz');
    expect(d.lines[0]).toMatchObject({ number: '100001', unitPrice: 4.5, qty: 4 });
    expect(d.lines[0].supplierArticleId).toBeTruthy();
    expect(d.lines[0].articleId).toBeTruthy();
    expect(d.lines[1]).toMatchObject({ number: 'NEU-1', name: 'Hutschiene für Zähler', unit: 'm', unitPrice: 3.1, supplierArticleId: null });
    res = await app.inject({ method: 'GET', url: `/api/punchouts/${form.id}`, headers: leser });
    expect(res.statusCode).toBe(403);

    // übernehmen: Preis aktualisieren, neuen Händlerartikel anlegen, Positionen ins Projekt
    res = await app.inject({ method: 'POST', url: `/api/punchouts/${form.id}/apply`, headers: auth, payload: { addToProjectId: pid } });
    expect(res.json()).toEqual({ pricesUpdated: 1, supplierArticlesCreated: 1, itemsAdded: 2, skipped: 0 });
    res = await app.inject({ method: 'GET', url: `/api/suppliers/${sid}/articles?q=100001`, headers: auth });
    expect(res.json().items[0]).toMatchObject({ price: 450, priceUnit: 100, priceKind: 'net', netUnitPrice: 4.5 });
    res = await app.inject({ method: 'GET', url: `/api/projects/${pid}/calc`, headers: auth });
    const items = res.json().items.filter((i: any) => i.id.startsWith('wk-'));
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({ name: 'Hutschiene für Zähler', qty: 2, unit: 'm', purchasePrice: 3.1 });
    res = await app.inject({ method: 'GET', url: '/api/punchouts', headers: auth });
    expect(res.json()[0]).toMatchObject({ id: form.id, status: 'uebernommen', itemCount: 2 });

    // OCI: Rückgabe per urlencoded
    await app.inject({ method: 'PUT', url: `/api/suppliers/${sid}/shop`, headers: auth, payload: { shopType: 'oci', shopUrl: 'https://oci.example.de/login', shopUser: 'max', ociFields: '~OkCode=ADDI\nUSERNAME={USER}\nPASSWORD={PASSWORD}' } });
    res = await app.inject({ method: 'POST', url: `/api/suppliers/${sid}/punchout`, headers: auth, payload: { action: 'OCI' } });
    const oci = res.json();
    const of = Object.fromEntries(oci.fields.map((x: any) => [x.name, x.value]));
    expect(of).toMatchObject({ '~OkCode': 'ADDI', USERNAME: 'max', PASSWORD: 'geheim-123' });
    res = await app.inject({
      method: 'POST', url: new URL(of.HOOK_URL).pathname, headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'NEW_ITEM-DESCRIPTION%5B1%5D=FI+40A&NEW_ITEM-QUANTITY%5B1%5D=1&NEW_ITEM-UNIT%5B1%5D=PCE&NEW_ITEM-PRICE%5B1%5D=29.90&NEW_ITEM-CURRENCY%5B1%5D=EUR&NEW_ITEM-VENDORMAT%5B1%5D=100003',
    });
    expect(res.statusCode).toBe(303);
    res = await app.inject({ method: 'GET', url: `/api/punchouts/${oci.id}`, headers: auth });
    expect(res.json().lines[0]).toMatchObject({ number: '100003', name: 'FI 40A', unitPrice: 29.9 });
    expect(res.json().lines[0].supplierArticleId).toBeTruthy();
  });

  it('Zählerschrank: neues ZS-Projekt mit Feldern, TAB-Daten gespeichert, Kalkulation mit Zählerplätzen', async () => {
    const auth = { ...H, cookie: adminCookie };
    let res = await app.inject({ method: 'POST', url: '/api/projects', headers: auth, payload: { name: 'MFH Zähler', distributionType: 'zs' } });
    expect(res.statusCode).toBe(201);
    const p = (await app.inject({ method: 'GET', url: `/api/projects/${res.json().id}`, headers: auth })).json();
    expect(p.plan.meterCabinet.fields.map((f: any) => f.kind)).toEqual(['meter', 'apz', 'distribution', 'distribution']);
    expect(p.plan.enclosure).toMatchObject({ fields: 2, rows: 5 });
    const mc = { ...p.plan.meterCabinet, heightMm: 1350, fields: [...p.plan.meterCabinet.fields, { id: 'r1', kind: 'reserve' }] };
    res = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, headers: auth, payload: { baseRevision: p.revision, plan: { ...p.plan, meterCabinet: mc } } });
    expect(res.statusCode).toBe(200);
    expect(res.json().plan.meterCabinet).toMatchObject({ heightMm: 1350, edition: '2026' });
    expect(res.json().plan.meterCabinet.fields[4]).toMatchObject({ kind: 'reserve', slsA: 63, meterType: 'ehz' });
    // ungültige Bauhöhe wird abgelehnt
    res = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/plan`, headers: auth, payload: { baseRevision: res.json().revision, plan: { ...p.plan, meterCabinet: { ...mc, heightMm: 1200 } } } });
    expect(res.statusCode).toBe(400);
    res = await app.inject({ method: 'GET', url: `/api/projects/${p.id}/calculation`, headers: auth });
    const keys = res.json().calculation.positions.map((x: any) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['zs:zs_cabinet', 'zs:zs_meter_ehz', 'zs:zs_reserve', 'zs:zs_apz', 'zs:zs_distribution']));
    expect(keys.some((k: string) => k.startsWith('dev:sls'))).toBe(true);
  });

  it('Logout beendet die Session', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...H, cookie: adminCookie } });
    expect(res.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: adminCookie } });
    expect(me.statusCode).toBe(401);
  });
});

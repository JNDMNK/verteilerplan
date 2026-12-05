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

const DB_URL = process.env.TEST_DATABASE_URL;
const H = { 'x-requested-with': 'verteilerplaner' };

describe.skipIf(!DB_URL)('API-Integration', () => {
  let app: FastifyInstance;
  let db: Db;
  let adminCookie = '';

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

  it('Logout beendet die Session', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...H, cookie: adminCookie } });
    expect(res.statusCode).toBe(200);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: adminCookie } });
    expect(me.statusCode).toBe(401);
  });
});

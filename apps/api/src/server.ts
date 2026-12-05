/**
 * Einstiegspunkt im Container: Konfiguration laden, auf DB warten,
 * Migrationen ausführen, Server starten, sauber herunterfahren.
 */
import { mkdir } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { buildApp } from './app.js';

async function waitForDb(pool: ReturnType<typeof createPool>, log: (m: string) => void) {
  for (let i = 1; i <= 30; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      log(`Datenbank noch nicht erreichbar (${i}/30): ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error('Datenbank nicht erreichbar – Abbruch.');
}

async function main() {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  const log = (m: string) => console.log(`[verteilerplaner] ${m}`);

  await waitForDb(pool, log);
  const applied = await migrate(pool, log);
  log(applied.length ? `${applied.length} Migration(en) ausgeführt.` : 'Datenbankschema aktuell.');

  for (const sub of ['uploads', 'symbols', 'datanorm', 'logo', 'exports']) {
    await mkdir(`${config.dataDir}/${sub}`, { recursive: true }).catch(() => undefined);
  }

  const { rows } = await pool.query('SELECT count(*)::int AS n FROM users');
  if (rows[0].n === 0) {
    if (config.setupToken && process.env.SETUP_TOKEN_PRINT === '1') {
      // Komplett-Container: Token automatisch erzeugt → im Log anzeigen (nur solange kein Benutzer existiert)
      log('==============================================================');
      log('  ERSTEINRICHTUNG: Im Browser öffnen und diesen Setup-Token eingeben:');
      log(`  SETUP-TOKEN: ${config.setupToken}`);
      log('==============================================================');
    } else {
      log(config.setupToken
        ? 'Noch kein Benutzer angelegt → im Browser die Ersteinrichtung mit dem SETUP_TOKEN aus der .env durchführen.'
        : 'WARNUNG: Noch kein Benutzer und kein SETUP_TOKEN gesetzt. SETUP_TOKEN in .env eintragen und neu starten.');
    }
  }
  if (!config.publicUrl) log('Hinweis: PUBLIC_URL ist nicht gesetzt (Origin-Prüfung inaktiv).');

  const app = await buildApp(config, pool);
  const shutdown = async (sig: string) => {
    log(`${sig} empfangen, fahre herunter …`);
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error('[verteilerplaner] Startfehler:', err instanceof Error ? err.message : err);
  process.exit(1);
});

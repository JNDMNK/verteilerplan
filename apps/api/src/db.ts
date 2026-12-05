/**
 * Datenbankzugriff (node-postgres) und Migrationsrunner.
 *
 * Migrationen sind reine SQL-Dateien in apps/api/migrations, alphabetisch
 * sortiert (001_…, 002_…). Jede läuft genau einmal in einer Transaktion.
 * Ein Advisory-Lock verhindert parallele Migrationen bei mehreren Starts.
 */
import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export type Db = pg.Pool;
export type Queryable = pg.Pool | pg.PoolClient;

// numeric → number (Preise werden als numeric gespeichert, im JS als number verarbeitet)
pg.types.setTypeParser(1700, (v) => Number.parseFloat(v));
// bigint (count(*)) → number
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export function createPool(databaseUrl: string): Db {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, idleTimeoutMillis: 30_000 });
  // Fehler auf ruhenden Verbindungen (z. B. DB-Neustart) dürfen den Prozess nicht beenden
  pool.on('error', (err) => console.error('[db] Verbindung verloren:', err.message));
  return pool;
}

/** Führt fn in einer Transaktion aus. */
export async function tx<T>(db: Db, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const DEFAULT_MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

export async function migrate(db: Db, log: (msg: string) => void, dir = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  const client = await db.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(727274)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), 'utf8');
      log(`Migration ${file} …`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} fehlgeschlagen: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => undefined);
    client.release();
  }
  return applied;
}

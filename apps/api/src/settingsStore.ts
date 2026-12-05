/** Lesen/Schreiben der Einstellungen (Tabelle settings, Schlüssel → jsonb). */
import { CalculationSettingsSchema, CompanySettingsSchema, type CalculationSettings, type CompanySettings } from '@vp/shared';
import type { Queryable } from './db.js';

async function getRaw(db: Queryable, key: string): Promise<unknown> {
  const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [key]);
  return rows[0]?.value ?? {};
}

export async function getCompany(db: Queryable): Promise<CompanySettings> {
  return CompanySettingsSchema.parse(await getRaw(db, 'company'));
}

export async function getCalculation(db: Queryable): Promise<CalculationSettings> {
  return CalculationSettingsSchema.parse(await getRaw(db, 'calculation'));
}

export async function putSetting(db: Queryable, key: string, value: unknown, userId: string | null): Promise<void> {
  await db.query(
    `INSERT INTO settings(key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), userId],
  );
}

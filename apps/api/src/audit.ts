import type { Queryable } from './db.js';

/** Schreibt einen Eintrag ins Audit-Log. Fehler hier dürfen die Aktion nicht abbrechen. */
export async function audit(
  db: Queryable,
  entry: { userId?: string | null; action: string; entity?: string; entityId?: string; ip?: string; details?: unknown },
): Promise<void> {
  try {
    await db.query(
      'INSERT INTO audit_log(user_id, action, entity, entity_id, ip, details) VALUES ($1,$2,$3,$4,$5,$6)',
      [entry.userId ?? null, entry.action, entry.entity ?? null, entry.entityId ?? null, entry.ip ?? null,
        entry.details === undefined ? null : JSON.stringify(entry.details)],
    );
  } catch {
    /* bewusst ignoriert */
  }
}

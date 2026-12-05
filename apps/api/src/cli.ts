/**
 * Verwaltungs-CLI für Notfälle (im Container ausführen):
 *
 *   docker exec -it verteilerplaner-api node dist/cli.js reset-password admin@firma.de
 *   docker exec -it verteilerplaner-api node dist/cli.js unlock admin@firma.de
 *   docker exec -it verteilerplaner-api node dist/cli.js reset-2fa admin@firma.de
 *   docker exec -it verteilerplaner-api node dist/cli.js list-users
 *
 * reset-password erzeugt ein zufälliges Einmal-Passwort und gibt es aus.
 */
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { hashPassword } from './security/passwords.js';

async function main() {
  const [cmd, email] = process.argv.slice(2);
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await migrate(pool, () => undefined);
  try {
    switch (cmd) {
      case 'list-users': {
        const { rows } = await pool.query('SELECT email, name, role, active, totp_enabled, locked_until FROM users ORDER BY email');
        console.table(rows);
        break;
      }
      case 'reset-password': {
        if (!email) throw new Error('E-Mail fehlt');
        // 3 Zeichenarten garantiert + 16 Zufallszeichen
        const pw = `Vp-${randomBytes(12).toString('base64url')}7`;
        const r = await pool.query(
          'UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE lower(email) = lower($1) RETURNING id',
          [email, await hashPassword(pw)]);
        if (!r.rowCount) throw new Error('Benutzer nicht gefunden');
        await pool.query('DELETE FROM sessions WHERE user_id = $1', [r.rows[0].id]);
        console.log(`Neues Passwort für ${email}: ${pw}\nBitte nach der Anmeldung sofort ändern.`);
        break;
      }
      case 'unlock': {
        const r = await pool.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE lower(email) = lower($1)', [email]);
        console.log(r.rowCount ? 'Entsperrt.' : 'Benutzer nicht gefunden.');
        break;
      }
      case 'reset-2fa': {
        const r = await pool.query('UPDATE users SET totp_enabled = false, totp_secret_enc = NULL, totp_last_step = NULL WHERE lower(email) = lower($1)', [email]);
        console.log(r.rowCount ? '2FA zurückgesetzt.' : 'Benutzer nicht gefunden.');
        break;
      }
      default:
        console.log('Befehle: list-users | reset-password <email> | unlock <email> | reset-2fa <email>');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

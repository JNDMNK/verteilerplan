/**
 * Benutzerverwaltung (nur Admin).
 * Schutzregeln: der letzte aktive Admin kann weder herabgestuft noch deaktiviert werden;
 * bei Rollen-/Passwortänderung oder Deaktivierung werden die Sessions des Benutzers beendet.
 */
import type { FastifyInstance } from 'fastify';
import { checkPassword, UserCreateSchema, UserUpdateSchema } from '@vp/shared';
import { parse } from '../validate.js';
import { HttpError, notFound } from '../errors.js';
import { hashPassword } from '../security/passwords.js';
import { audit } from '../audit.js';
import { tx } from '../db.js';

const USER_COLUMNS = `id, email, name, role, can_see_purchase_prices, active, totp_enabled,
  failed_logins, locked_until, last_login_at, created_at`;

function toDto(r: Record<string, unknown>) {
  return {
    id: r.id, email: r.email, name: r.name, role: r.role,
    canSeePurchasePrices: r.can_see_purchase_prices, active: r.active, totpEnabled: r.totp_enabled,
    locked: !!r.locked_until && new Date(r.locked_until as string) > new Date(),
    failedLogins: r.failed_logins, lastLoginAt: r.last_login_at, createdAt: r.created_at,
  };
}

export default async function userRoutes(app: FastifyInstance) {
  const { db } = app;
  const guard = { preHandler: app.requirePermission('users.manage') };

  app.get('/api/users', guard, async () => {
    const { rows } = await db.query(`SELECT ${USER_COLUMNS} FROM users ORDER BY name`);
    return rows.map(toDto);
  });

  app.post('/api/users', guard, async (req, reply) => {
    const body = parse(UserCreateSchema, req.body);
    const pw = checkPassword(body.password, { email: body.email, name: body.name });
    if (!pw.ok) throw new HttpError(400, pw.problems.join(' '), 'WEAK_PASSWORD');
    const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [body.email]);
    if (exists.rowCount) throw new HttpError(409, 'Diese E-Mail-Adresse ist bereits vergeben.', 'EMAIL_TAKEN');
    const { rows } = await db.query(
      `INSERT INTO users(email, name, password_hash, role, can_see_purchase_prices)
       VALUES ($1,$2,$3,$4,$5) RETURNING ${USER_COLUMNS}`,
      [body.email, body.name, await hashPassword(body.password), body.role, body.canSeePurchasePrices],
    );
    await audit(db, { userId: req.user!.id, action: 'user.created', entity: 'user', entityId: rows[0].id, ip: req.ip, details: { role: body.role } });
    return reply.code(201).send(toDto(rows[0]));
  });

  app.patch<{ Params: { id: string } }>('/api/users/:id', guard, async (req) => {
    const body = parse(UserUpdateSchema, req.body);
    const id = req.params.id;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Benutzer');

    const updated = await tx(db, async (c) => {
      const cur = (await c.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!cur) throw notFound('Benutzer');

      const losesAdmin = cur.role === 'admin' && cur.active &&
        ((body.role && body.role !== 'admin') || body.active === false);
      if (losesAdmin) {
        const { rows } = await c.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND active`);
        if (rows[0].n <= 1) throw new HttpError(400, 'Der letzte aktive Administrator kann nicht herabgestuft oder deaktiviert werden.', 'LAST_ADMIN');
      }
      if (id === req.user!.id && body.active === false) {
        throw new HttpError(400, 'Sie können sich nicht selbst deaktivieren.', 'SELF_DEACTIVATE');
      }

      const sets: string[] = [];
      const vals: unknown[] = [id];
      const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
      if (body.name !== undefined) add('name', body.name);
      if (body.role !== undefined) add('role', body.role);
      if (body.canSeePurchasePrices !== undefined) add('can_see_purchase_prices', body.canSeePurchasePrices);
      if (body.active !== undefined) add('active', body.active);
      if (body.password !== undefined) {
        const pw = checkPassword(body.password, { email: cur.email, name: cur.name });
        if (!pw.ok) throw new HttpError(400, pw.problems.join(' '), 'WEAK_PASSWORD');
        add('password_hash', await hashPassword(body.password));
      }
      if (body.resetTotp) { sets.push('totp_enabled = false', 'totp_secret_enc = NULL', 'totp_last_step = NULL'); }
      if (body.unlock) { sets.push('failed_logins = 0', 'locked_until = NULL'); }
      if (!sets.length) return cur;
      sets.push('updated_at = now()');
      const res = await c.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING ${USER_COLUMNS}`, vals);

      const killSessions = body.role !== undefined || body.active === false || body.password !== undefined ||
        body.resetTotp || body.canSeePurchasePrices === false;
      if (killSessions && id !== req.user!.id) await c.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      return res.rows[0];
    });
    const { password: _pw, ...logged } = body;
    await audit(db, { userId: req.user!.id, action: 'user.updated', entity: 'user', entityId: id, ip: req.ip,
      details: { ...logged, passwordReset: body.password !== undefined } });
    return toDto(updated);
  });
}

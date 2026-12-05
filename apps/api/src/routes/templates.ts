/**
 * Eigene Planungsvorlagen. Lesen: alle; anlegen: Planer/Admin; löschen: Ersteller oder Admin.
 * Die mitgelieferten Vorlagen (BUILTIN_TEMPLATES in packages/shared) liegen im Code
 * und sind daher auch offline verfügbar.
 */
import type { FastifyInstance } from 'fastify';
import { hasPermission, migratePlan, TemplateCreateSchema } from '@vp/shared';
import { parse } from '../validate.js';
import { forbidden, HttpError, notFound } from '../errors.js';
import { audit } from '../audit.js';

const UUID = /^[0-9a-f-]{36}$/i;

export default async function templateRoutes(app: FastifyInstance) {
  const { db } = app;

  app.get('/api/templates', { preHandler: app.requirePermission('projects.read') }, async () => {
    const { rows } = await db.query(
      `SELECT t.id, t.name, t.description, t.plan, t.created_at, t.created_by, u.name AS created_by_name
         FROM templates t LEFT JOIN users u ON u.id = t.created_by ORDER BY lower(t.name)`);
    return rows.map((r) => ({
      id: r.id, name: r.name, description: r.description, plan: migratePlan(r.plan),
      createdAt: r.created_at, createdBy: r.created_by, createdByName: r.created_by_name,
    }));
  });

  app.post('/api/templates', { preHandler: app.requirePermission('projects.write') }, async (req, reply) => {
    const body = parse(TemplateCreateSchema, req.body);
    try {
      const { rows } = await db.query(
        'INSERT INTO templates(name, description, plan, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [body.name, body.description, JSON.stringify(body.plan), req.user!.id]);
      await audit(db, { userId: req.user!.id, action: 'template.created', entity: 'template', entityId: rows[0].id, ip: req.ip });
      return reply.code(201).send({ id: rows[0].id });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new HttpError(409, 'Eine Vorlage mit diesem Namen gibt es bereits.', 'TEMPLATE_EXISTS');
      throw err;
    }
  });

  app.delete<{ Params: { id: string } }>('/api/templates/:id', { preHandler: app.requirePermission('projects.write') }, async (req) => {
    if (!UUID.test(req.params.id)) throw notFound('Vorlage');
    const { rows } = await db.query('SELECT created_by FROM templates WHERE id = $1', [req.params.id]);
    if (!rows[0]) throw notFound('Vorlage');
    if (rows[0].created_by !== req.user!.id && !hasPermission(req.user!, 'users.manage')) throw forbidden();
    await db.query('DELETE FROM templates WHERE id = $1', [req.params.id]);
    await audit(db, { userId: req.user!.id, action: 'template.deleted', entity: 'template', entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });
}

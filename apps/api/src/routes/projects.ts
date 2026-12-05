/**
 * Projekte: anlegen, auflisten, ändern, duplizieren, archivieren, löschen,
 * Plandokument speichern (mit optimistischer Sperre) und Versionen.
 *
 * Sync-Prinzip: Jede Speicherung des Plans erhöht `revision`. Der Client sendet die
 * Revision, auf der seine Änderung basiert. Passt sie nicht → 409 mit Serverstand;
 * mit `force: true` wird überschrieben, der Serverstand vorher als Version gesichert.
 */
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import {
  emptyPlan, migratePlan, PlanSaveSchema, ProjectCreateSchema, ProjectUpdateSchema, VersionCreateSchema,
} from '@vp/shared';
import { parse } from '../validate.js';
import { notFound } from '../errors.js';
import { tx, type Queryable } from '../db.js';
import { audit } from '../audit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkId(id: string, what = 'Projekt') {
  if (!UUID.test(id)) throw notFound(what);
}

async function nextProjectNumber(c: Queryable): Promise<string> {
  const year = new Date().getFullYear();
  const { rows } = await c.query(
    `INSERT INTO counters(name, value) VALUES ($1, 1)
     ON CONFLICT (name) DO UPDATE SET value = counters.value + 1 RETURNING value`,
    [`project-${year}`],
  );
  return `P-${year}-${String(rows[0].value).padStart(4, '0')}`;
}

function toListDto(r: Record<string, any>) {
  return {
    id: r.id, number: r.number, name: r.name, customerName: r.customer?.name ?? '',
    objectName: r.object_name, distributionType: r.distribution_type, status: r.status,
    archived: r.archived, revision: r.revision, updatedAt: r.updated_at, updatedByName: r.updated_by_name ?? null,
  };
}

function toDto(r: Record<string, any>) {
  return {
    ...toListDto(r),
    customer: r.customer, remark: r.remark, plan: migratePlan(r.plan),
    createdAt: r.created_at, createdByName: r.created_by_name ?? null,
  };
}

const SELECT_PROJECT = `SELECT p.*, cu.name AS created_by_name, uu.name AS updated_by_name
  FROM projects p LEFT JOIN users cu ON cu.id = p.created_by LEFT JOIN users uu ON uu.id = p.updated_by`;

async function loadProject(c: Queryable, id: string, lock = false) {
  const { rows } = await c.query(`${SELECT_PROJECT} WHERE p.id = $1 ${lock ? 'FOR UPDATE OF p' : ''}`, [id]);
  if (!rows[0]) throw notFound('Projekt');
  return rows[0];
}

async function createVersion(c: pg.PoolClient, projectId: string, plan: unknown, revision: number, comment: string, userId: string) {
  const { rows } = await c.query(
    `INSERT INTO project_versions(project_id, version_no, comment, plan, revision, created_by)
     VALUES ($1, (SELECT coalesce(max(version_no), 0) + 1 FROM project_versions WHERE project_id = $1), $2, $3, $4, $5)
     RETURNING id, version_no, comment, revision, created_at`,
    [projectId, comment, JSON.stringify(plan), revision, userId],
  );
  return rows[0];
}

export default async function projectRoutes(app: FastifyInstance) {
  const { db } = app;
  const read = { preHandler: app.requirePermission('projects.read') };
  const write = { preHandler: app.requirePermission('projects.write') };

  app.get<{ Querystring: { q?: string; archived?: string } }>('/api/projects', read, async (req) => {
    const q = (req.query.q ?? '').trim();
    const archived = req.query.archived === 'true';
    const { rows } = await db.query(
      `${SELECT_PROJECT}
        WHERE p.archived = $1
          AND ($2 = '' OR p.name ILIKE '%' || $2 || '%' OR p.number ILIKE '%' || $2 || '%'
               OR p.customer->>'name' ILIKE '%' || $2 || '%' OR p.object_name ILIKE '%' || $2 || '%')
        ORDER BY p.updated_at DESC LIMIT 500`,
      [archived, q],
    );
    return rows.map(toListDto);
  });

  app.post('/api/projects', write, async (req, reply) => {
    const body = parse(ProjectCreateSchema, req.body);
    const id = await tx(db, async (c) => {
      const number = await nextProjectNumber(c);
      const { rows } = await c.query(
        `INSERT INTO projects(number, name, customer, object_name, remark, distribution_type, plan, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`,
        [number, body.name, JSON.stringify(body.customer), body.objectName, body.remark, body.distributionType,
          JSON.stringify(body.plan ? { ...body.plan, distributionType: body.distributionType } : emptyPlan(body.distributionType)), req.user!.id],
      );
      return rows[0].id as string;
    });
    await audit(db, { userId: req.user!.id, action: 'project.created', entity: 'project', entityId: id, ip: req.ip });
    return reply.code(201).send(toDto(await loadProject(db, id)));
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id', read, async (req) => {
    checkId(req.params.id);
    return toDto(await loadProject(db, req.params.id));
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', write, async (req) => {
    checkId(req.params.id);
    const body = parse(ProjectUpdateSchema, req.body);
    const sets: string[] = [];
    const vals: unknown[] = [req.params.id, req.user!.id];
    const add = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (body.name !== undefined) add('name', body.name);
    if (body.customer !== undefined) add('customer', JSON.stringify(body.customer));
    if (body.objectName !== undefined) add('object_name', body.objectName);
    if (body.remark !== undefined) add('remark', body.remark);
    if (body.status !== undefined) add('status', body.status);
    if (body.archived !== undefined) add('archived', body.archived);
    if (sets.length) {
      const res = await db.query(
        `UPDATE projects SET ${sets.join(', ')}, updated_by = $2, updated_at = now() WHERE id = $1`, vals);
      if (!res.rowCount) throw notFound('Projekt');
      await audit(db, { userId: req.user!.id, action: 'project.updated', entity: 'project', entityId: req.params.id, ip: req.ip, details: Object.keys(body) });
    }
    return toDto(await loadProject(db, req.params.id));
  });

  app.delete<{ Params: { id: string } }>('/api/projects/:id', { preHandler: app.requirePermission('users.manage') }, async (req) => {
    checkId(req.params.id);
    const res = await db.query('DELETE FROM projects WHERE id = $1 RETURNING number', [req.params.id]);
    if (!res.rowCount) throw notFound('Projekt');
    await audit(db, { userId: req.user!.id, action: 'project.deleted', entity: 'project', entityId: req.params.id, ip: req.ip, details: res.rows[0] });
    return { ok: true };
  });

  app.put<{ Params: { id: string } }>('/api/projects/:id/plan', write, async (req, reply) => {
    checkId(req.params.id);
    const body = parse(PlanSaveSchema, req.body);
    const result = await tx(db, async (c) => {
      const cur = await loadProject(c, req.params.id, true);
      if (cur.revision !== body.baseRevision) {
        if (!body.force) return { conflict: true as const, server: toDto(cur) };
        await createVersion(c, cur.id, cur.plan, cur.revision, `Automatisch gesichert vor Überschreiben (Rev. ${cur.revision})`, req.user!.id);
      }
      await c.query(
        `UPDATE projects SET plan = $2, distribution_type = $3, revision = revision + 1, updated_by = $4, updated_at = now() WHERE id = $1`,
        [cur.id, JSON.stringify(body.plan), body.plan.distributionType, req.user!.id],
      );
      return { conflict: false as const };
    });
    if (result.conflict) {
      return reply.code(409).send({
        message: 'Das Projekt wurde zwischenzeitlich von jemand anderem geändert.',
        code: 'REVISION_CONFLICT',
        server: result.server,
      });
    }
    return toDto(await loadProject(db, req.params.id));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/duplicate', write, async (req, reply) => {
    checkId(req.params.id);
    const newId = await tx(db, async (c) => {
      const src = await loadProject(c, req.params.id);
      const number = await nextProjectNumber(c);
      const { rows } = await c.query(
        `INSERT INTO projects(number, name, customer, object_name, remark, distribution_type, plan, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`,
        [number, `${src.name} (Kopie)`, JSON.stringify(src.customer), src.object_name, src.remark,
          src.distribution_type, JSON.stringify(src.plan), req.user!.id],
      );
      return rows[0].id as string;
    });
    await audit(db, { userId: req.user!.id, action: 'project.duplicated', entity: 'project', entityId: newId, ip: req.ip, details: { from: req.params.id } });
    return reply.code(201).send(toDto(await loadProject(db, newId)));
  });

  app.get<{ Params: { id: string } }>('/api/projects/:id/versions', read, async (req) => {
    checkId(req.params.id);
    const { rows } = await db.query(
      `SELECT v.id, v.version_no, v.comment, v.revision, v.created_at, u.name AS created_by_name
         FROM project_versions v LEFT JOIN users u ON u.id = v.created_by
        WHERE v.project_id = $1 ORDER BY v.version_no DESC`,
      [req.params.id],
    );
    return rows.map((r) => ({
      id: r.id, versionNo: r.version_no, comment: r.comment, revision: r.revision,
      createdAt: r.created_at, createdByName: r.created_by_name,
    }));
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/versions', write, async (req, reply) => {
    checkId(req.params.id);
    const { comment } = parse(VersionCreateSchema, req.body);
    const v = await tx(db, async (c) => {
      const cur = await loadProject(c, req.params.id, true);
      return createVersion(c, cur.id, cur.plan, cur.revision, comment, req.user!.id);
    });
    return reply.code(201).send({ id: v.id, versionNo: v.version_no, comment: v.comment, revision: v.revision, createdAt: v.created_at });
  });

  app.post<{ Params: { id: string; vid: string } }>('/api/projects/:id/versions/:vid/restore', write, async (req) => {
    checkId(req.params.id);
    checkId(req.params.vid, 'Version');
    await tx(db, async (c) => {
      const cur = await loadProject(c, req.params.id, true);
      const { rows } = await c.query('SELECT version_no, plan FROM project_versions WHERE id = $1 AND project_id = $2', [req.params.vid, cur.id]);
      if (!rows[0]) throw notFound('Version');
      await createVersion(c, cur.id, cur.plan, cur.revision, `Automatisch gesichert vor Wiederherstellung von V${rows[0].version_no}`, req.user!.id);
      const plan = migratePlan(rows[0].plan);
      await c.query(
        `UPDATE projects SET plan = $2, distribution_type = $3, revision = revision + 1, updated_by = $4, updated_at = now() WHERE id = $1`,
        [cur.id, JSON.stringify(plan), plan.distributionType, req.user!.id],
      );
    });
    await audit(db, { userId: req.user!.id, action: 'project.version_restored', entity: 'project', entityId: req.params.id, ip: req.ip, details: { version: req.params.vid } });
    return toDto(await loadProject(db, req.params.id));
  });
}

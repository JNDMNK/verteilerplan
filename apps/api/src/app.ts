/**
 * Baut die Fastify-Instanz zusammen (ohne zu lauschen) – so auch in Tests nutzbar.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import authPlugin from './plugins/auth.js';
import healthRoutes from './routes/health.js';
import setupRoutes from './routes/setup.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import settingsRoutes from './routes/settings.js';
import projectRoutes from './routes/projects.js';
import templateRoutes from './routes/templates.js';
import articleRoutes from './routes/articles.js';
import supplierRoutes from './routes/suppliers.js';
import punchoutRoutes from './routes/punchout.js';
import offerRoutes from './routes/offers.js';
import publicRoutes from './routes/public.js';

export async function buildApp(config: Config, db: Db, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : {
      level: config.logLevel,
      redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    },
    // Hinter Nginx Proxy Manager + nginx im Web-Container: X-Forwarded-* aus privaten Netzen vertrauen
    // Zahl (Hop-Anzahl) ist laut Fastify-Doku erlaubt, fehlt aber in den Typen
    trustProxy: config.trustProxy as string | boolean,
    bodyLimit: 2 * 1024 * 1024, // JSON; große Uploads (DATANORM/DXF) bekommen eigene Limits
  });

  app.decorate('config', config);
  app.decorate('db', db);

  await app.register(helmet, {
    // CSP setzt der nginx im Web-Container für die Oberfläche; die API liefert nur JSON
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      code: 'RATE_LIMIT',
      message: `Zu viele Anfragen. Bitte in ${Math.ceil(ctx.ttl / 1000)} s erneut versuchen.`,
    }),
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ message: err.message, code: err.code, details: err.details });
    }
    const e = err as { statusCode?: number; message?: string; code?: string };
    if (e.statusCode && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ message: e.message, code: e.code });
    }
    req.log.error(err);
    return reply.code(500).send({ message: 'Interner Fehler. Details im Server-Log.', code: 'INTERNAL' });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ message: 'Nicht gefunden.', code: 'NOT_FOUND' }));

  await app.register(authPlugin);
  await app.register(healthRoutes);
  await app.register(setupRoutes);
  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(settingsRoutes);
  await app.register(projectRoutes);
  await app.register(templateRoutes);
  await app.register(articleRoutes);
  await app.register(supplierRoutes);
  await app.register(punchoutRoutes);
  await app.register(offerRoutes);
  await app.register(publicRoutes);

  return app;
}

import type { FastifyInstance } from 'fastify';

export default async function healthRoutes(app: FastifyInstance) {
  // Für Docker-Healthcheck: prüft auch die DB-Verbindung
  app.get('/api/health', { logLevel: 'warn', config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await app.db.query('SELECT 1');
      return { status: 'ok', version: app.config.version };
    } catch {
      return reply.code(503).send({ status: 'db_unavailable', version: app.config.version });
    }
  });
}

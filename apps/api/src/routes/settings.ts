/**
 * Firmen- und Kalkulationseinstellungen.
 * Lesen: alle angemeldeten Benutzer – der Kalkulationsfaktor nur mit Recht prices.purchase.
 * Schreiben: nur Admin (settings.manage).
 */
import type { FastifyInstance } from 'fastify';
import { CalculationSettingsSchema, CompanySettingsSchema, hasPermission } from '@vp/shared';
import { parse } from '../validate.js';
import { getCalculation, getCompany, putSetting } from '../settingsStore.js';
import { audit } from '../audit.js';

export default async function settingsRoutes(app: FastifyInstance) {
  const { db } = app;

  app.get('/api/settings', { preHandler: app.requireAuth }, async (req) => {
    const company = await getCompany(db);
    const calc = await getCalculation(db);
    const { defaultFactor, ...publicCalc } = calc;
    return {
      company,
      calculation: hasPermission(req.user!, 'prices.purchase') ? calc : publicCalc,
    };
  });

  app.put('/api/settings/company', { preHandler: app.requirePermission('settings.manage') }, async (req) => {
    const body = parse(CompanySettingsSchema, req.body);
    await putSetting(db, 'company', body, req.user!.id);
    await audit(db, { userId: req.user!.id, action: 'settings.company', ip: req.ip });
    return body;
  });

  app.put('/api/settings/calculation', { preHandler: app.requirePermission('settings.manage') }, async (req) => {
    const body = parse(CalculationSettingsSchema, req.body);
    await putSetting(db, 'calculation', body, req.user!.id);
    await audit(db, { userId: req.user!.id, action: 'settings.calculation', ip: req.ip, details: body });
    return body;
  });
}

/**
 * Plandokument: die eine Datenquelle für Aufbauzeichnung, Stückliste und
 * (später) den einpoligen Stromlaufplan.
 *
 * - Mechanik: `enclosure` + `device.placement` + `device.teWidth`
 * - Elektrik: `device.upstreamId` (Einspeisebaum), `device.phases`, `device.circuit`
 *
 * Änderungen am Schema: `schemaVersion` erhöhen und eine Migrationsfunktion in
 * `migratePlan()` ergänzen, damit gespeicherte Projekte weiter laden.
 */
import { z } from 'zod';
import { defaultMeterCabinet, MeterCabinetSchema, meterDistributionEnclosure } from './meter.js';

/** 1 Teilungseinheit (TE) = 17,5 mm (DIN 43880) */
export const TE_MM = 17.5;

export const PLAN_SCHEMA_VERSION = 1;

export const DEVICE_KINDS = [
  'main_switch', 'sls', 'spd', 'rcd', 'mcb', 'rcbo', 'afdd', 'contactor',
  'bell_transformer', 'timer', 'terminal', 'other',
] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const DEVICE_KIND_LABELS: Record<DeviceKind, string> = {
  main_switch: 'Hauptschalter',
  sls: 'SLS-Schalter',
  spd: 'Überspannungsschutz',
  rcd: 'FI-Schutzschalter (RCD)',
  mcb: 'Leitungsschutzschalter (LS)',
  rcbo: 'FI/LS-Kombination',
  afdd: 'Brandschutzschalter (AFDD)',
  contactor: 'Schütz',
  bell_transformer: 'Klingeltrafo',
  timer: 'Zeitschaltuhr',
  terminal: 'Klemme',
  other: 'Sonstiges REG',
};

export const NETWORK_SYSTEMS = ['TN-C', 'TN-S', 'TN-C-S', 'TT'] as const;
export const MOUNTING_TYPES = ['AP', 'UP', 'HW'] as const;
export const MOUNTING_LABELS = { AP: 'Aufputz', UP: 'Unterputz', HW: 'Hohlwand' } as const;
export const PHASES = ['L1', 'L2', 'L3'] as const;

export const CircuitSchema = z.object({
  /** Betriebsmittelkennzeichen, z. B. -F3 */
  bmk: z.string().max(30).default(''),
  /** Stromkreisbezeichnung, z. B. „Küche Steckdosen" */
  designation: z.string().max(200).default(''),
  cable: z.string().max(100).optional(),
  lengthM: z.number().min(0).max(10000).optional(),
  room: z.string().max(100).optional(),
});
export type Circuit = z.infer<typeof CircuitSchema>;

export const DeviceSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(DEVICE_KINDS),
  articleId: z.string().max(64).optional(),
  label: z.string().max(200).default(''),
  poles: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(1),
  ratedCurrent: z.number().min(0).max(1000).optional(),
  characteristic: z.enum(['B', 'C', 'D', 'K', 'Z']).optional(),
  rcdType: z.enum(['A', 'F', 'B', 'B+', 'AC']).optional(),
  residualCurrentMa: z.number().min(0).max(3000).optional(),
  spdType: z.enum(['1', '2', '3', '1+2']).optional(),
  teWidth: z.number().min(0).max(100),
  /** speisendes Gerät (Baumstruktur für Stromlaufplan) */
  upstreamId: z.string().max(64).optional(),
  phases: z.array(z.enum(PHASES)).max(3).optional(),
  circuit: CircuitSchema.optional(),
  placement: z.object({ row: z.number().int().min(0), slot: z.number().min(0) }).optional(),
});
export type Device = z.infer<typeof DeviceSchema>;

export const EnclosureSchema = z.object({
  articleId: z.string().max(64).optional(),
  manufacturer: z.string().max(100).optional(),
  series: z.string().max(100).optional(),
  mounting: z.enum(MOUNTING_TYPES).default('AP'),
  fields: z.number().int().min(1).max(10).default(1),
  rows: z.number().int().min(1).max(20).default(4),
  tePerRow: z.number().int().min(1).max(60).default(12),
  ipRating: z.string().max(10).default('IP30'),
});
export type Enclosure = z.infer<typeof EnclosureSchema>;

export const PlanDocumentSchema = z.object({
  schemaVersion: z.literal(PLAN_SCHEMA_VERSION),
  distributionType: z.enum(['uv', 'zs']),
  network: z.object({ system: z.enum(NETWORK_SYSTEMS).default('TN-S') }),
  enclosure: EnclosureSchema.nullable(),
  reservePercent: z.number().min(0).max(100).default(20),
  devices: z.array(DeviceSchema).max(500),
  /** Projekt-Faktor überschreibt den globalen Faktor (Etappe 3) */
  priceOverrides: z.object({
    factor: z.number().min(0.1).max(20).optional(),
    perGroup: z.record(z.string(), z.number().min(0.1).max(20)).optional(),
  }).optional(),
  /** Zählerschrank nach VDE-AR-N 4100 (nur bei distributionType 'zs') */
  meterCabinet: MeterCabinetSchema.optional(),
});
export type PlanDocument = z.infer<typeof PlanDocumentSchema>;

export function emptyPlan(distributionType: 'uv' | 'zs' = 'uv'): PlanDocument {
  const base: PlanDocument = {
    schemaVersion: PLAN_SCHEMA_VERSION,
    distributionType,
    network: { system: 'TN-S' },
    enclosure: null,
    reservePercent: 20,
    devices: [],
  };
  if (distributionType === 'zs') {
    const mc = defaultMeterCabinet();
    return { ...base, meterCabinet: mc, enclosure: meterDistributionEnclosure(mc) };
  }
  return base;
}

/** Hebt ältere Plandokumente auf die aktuelle Schemaversion. */
export function migratePlan(raw: unknown): PlanDocument {
  // Bisher nur Version 1 – hier künftig: if (raw.schemaVersion === 1) raw = v1toV2(raw) …
  return PlanDocumentSchema.parse(raw);
}

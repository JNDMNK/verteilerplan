/**
 * Zählerschrank nach VDE-AR-N 4100 (TAR Niederspannung) mit Zählerplätzen nach DIN VDE 0603-1.
 *
 * Aufbau eines Zählerplatzes (je Feld 250 mm breit), von oben nach unten:
 *   Verteilerfeld VF 300 mm (nur Bauhöhe 1350 mm, optional)
 *   anlagenseitiger Anschlussraum AAR 300 mm
 *   Zählerfeld ZF 450 mm (eHZ mit BKE-I 300 mm + Raum für Zusatzanwendungen RfZ 150 mm; Dreipunkt 450 mm)
 *   netzseitiger Anschlussraum NAR 300 mm (5-polige Sammelschiene, Trennvorrichtung SLS für die Kundenanlage)
 * Zusätzlich ein Feld für den Abschlusspunkt Zählerplatz (APZ, Ausgabe 2019-04) bzw. das Steuergerätefeld
 * (SG-Feld, Ausgabe 2026-04) sowie Verteilerfelder für die Kundenanlage.
 *
 * Die Prüfungen sind Hinweise zur Orientierung. Maßgeblich sind die VDE-AR-N 4100 im Original und die TAB
 * des zuständigen Netzbetreibers.
 */
import { z } from 'zod';
import type { Device, Enclosure, PlanDocument } from './plan.js';
import { makeEnclosure } from './catalog.js';
import { autoLayout } from './layout.js';

// Werte hier lokal, damit plan.ts dieses Modul ohne Zirkelbezug importieren kann
const MOUNTING_TYPES = ['AP', 'UP', 'HW'] as const;
const TE_MM = 17.5;

export const FIELD_WIDTH = 250;
export const AREA = { VF: 300, AAR: 300, ZF: 450, ZF_METER: 300, RFZ: 150, NAR: 300, APZ_MIN: 300 } as const;
export const METER_HEIGHTS = [1050, 1350] as const;
/** Mitte der Messeinrichtung über Fußboden (VDE-AR-N 4100) */
export const METER_CENTER_MIN = 800;
export const METER_CENTER_MAX = 1800;
/** Direktmessung bis 63 A Betriebsstrom */
export const DIRECT_METERING_MAX_A = 63;
export const SLS_CURRENTS = [35, 40, 50, 63] as const;
export const MAIN_FUSES = [35, 50, 63, 80, 100, 125, 160, 200, 250] as const;

export const TAB_EDITIONS = ['2019', '2026'] as const;
export const TAB_EDITION_LABELS = { '2019': 'VDE-AR-N 4100:2019-04', '2026': 'VDE-AR-N 4100:2026-04' } as const;

export const METER_FIELD_KINDS = ['meter', 'apz', 'distribution', 'reserve'] as const;
export type MeterFieldKind = (typeof METER_FIELD_KINDS)[number];

export const METER_USAGES = ['wohnung', 'allgemein', 'waermepumpe', 'wallbox', 'pv', 'gewerbe', 'sonstiges'] as const;
export type MeterUsage = (typeof METER_USAGES)[number];
export const METER_USAGE_LABELS: Record<MeterUsage, string> = {
  wohnung: 'Wohnung / Haushalt',
  allgemein: 'Allgemeinstrom',
  waermepumpe: 'Wärmepumpe',
  wallbox: 'Ladeeinrichtung (Wallbox)',
  pv: 'Erzeugungsanlage (PV)',
  gewerbe: 'Gewerbe',
  sonstiges: 'Sonstiges',
};

export const METER_TYPES = ['ehz', '3pt'] as const;
export const METER_TYPE_LABELS = { ehz: 'eHZ (BKE-I)', '3pt': 'Dreipunkt' } as const;

export const MeterFieldSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(METER_FIELD_KINDS),
  /** z. B. „WE 1 EG links" */
  label: z.string().max(80).default(''),
  meterType: z.enum(METER_TYPES).default('ehz'),
  usage: z.enum(METER_USAGES).default('wohnung'),
  /** Bemessungsstrom der Trennvorrichtung (SLS) im NAR */
  slsA: z.number().min(0).max(400).default(63),
  /** steuerbare Verbrauchseinrichtung nach § 14a EnWG hinter diesem Zähler */
  controllable: z.boolean().default(false),
  /** Zweirichtungszähler (Einspeisung) */
  bidirectional: z.boolean().default(false),
});
export type MeterField = z.infer<typeof MeterFieldSchema>;

export const MeterCabinetSchema = z.object({
  edition: z.enum(TAB_EDITIONS).default('2026'),
  heightMm: z.union([z.literal(1050), z.literal(1350)]).default(1050),
  mounting: z.enum(MOUNTING_TYPES).default('AP'),
  /** Unterkante des Zählerschranks über Fußboden */
  bottomMm: z.number().min(0).max(2500).default(1000),
  /** Hausanschlusssicherung (NH) */
  mainFuseA: z.number().min(0).max(1000).default(63),
  /** äußerer Blitzschutz am Gebäude */
  lightningProtection: z.boolean().default(false),
  /** Überspannungsschutz Typ 1 (Kombiableiter) im NAR */
  spdType1: z.boolean().default(true),
  fields: z.array(MeterFieldSchema).max(10).default([]),
});
export type MeterCabinet = z.infer<typeof MeterCabinetSchema>;

let seq = 0;
const fid = () => `mf-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function meterField(kind: MeterFieldKind, patch: Partial<MeterField> = {}): MeterField {
  return MeterFieldSchema.parse({ id: fid(), kind, ...patch });
}

export const APZ_LABEL = { '2019': 'Raum für APZ', '2026': 'Steuergerätefeld (SG-Feld)' } as const;
export function fieldTitle(f: MeterField, edition: MeterCabinet['edition'] = '2026'): string {
  switch (f.kind) {
    case 'meter': return f.label || METER_USAGE_LABELS[f.usage];
    case 'apz': return APZ_LABEL[edition];
    case 'distribution': return f.label || 'Verteilerfeld';
    case 'reserve': return f.label || 'Reserve-Zählerplatz';
  }
}

// ---------------------------------------------------------------------------
// Vorlagen
// ---------------------------------------------------------------------------

export const METER_PRESETS = [
  {
    id: 'efh', name: 'Einfamilienhaus', description: '1 Zählerplatz, SG-/APZ-Feld, 2 Verteilerfelder',
    build: (): MeterField[] => [meterField('meter', { usage: 'wohnung', label: 'Haushalt' }), meterField('apz'), meterField('distribution'), meterField('distribution')],
  },
  {
    id: 'efh14a', name: 'EFH mit Wärmepumpe/Wallbox (§ 14a)', description: 'Haushalt + separat gemessene steuerbare Verbraucher, Reserve',
    build: (): MeterField[] => [
      meterField('meter', { usage: 'wohnung', label: 'Haushalt', bidirectional: true }),
      meterField('meter', { usage: 'waermepumpe', label: 'Wärmepumpe', controllable: true, slsA: 35 }),
      meterField('apz'), meterField('distribution'), meterField('distribution'),
    ],
  },
  {
    id: 'mfh3', name: 'Mehrfamilienhaus 3 WE', description: '3 Wohnungen, Allgemeinstrom, SG-/APZ-Feld',
    build: (): MeterField[] => [
      meterField('meter', { usage: 'wohnung', label: 'WE 1', slsA: 35 }),
      meterField('meter', { usage: 'wohnung', label: 'WE 2', slsA: 35 }),
      meterField('meter', { usage: 'wohnung', label: 'WE 3', slsA: 35 }),
      meterField('meter', { usage: 'allgemein', label: 'Allgemein', slsA: 35 }),
      meterField('apz'),
    ],
  },
] as const;

export function defaultMeterCabinet(): MeterCabinet {
  return MeterCabinetSchema.parse({ fields: METER_PRESETS[0].build() });
}

// ---------------------------------------------------------------------------
// Geometrie
// ---------------------------------------------------------------------------

/** Reiheneinheiten (150 mm) je Bauhöhe: 1050 mm = 7 RE, 1350 mm = 9 RE */
export const rowUnits = (h: MeterCabinet['heightMm']) => h / 150;
/** nutzbare Reihen im Verteilerfeld (oben und unten je 150 mm Anschlussraum) */
export const distributionRows = (h: MeterCabinet['heightMm']) => rowUnits(h) - 2;
export const TE_PER_METER_FIELD = 12;

/** Gehäuse für den Verteilerteil (Verteilerfelder nebeneinander) – damit funktionieren Layout und Prüfungen wie beim UV */
export function meterDistributionEnclosure(mc: MeterCabinet): Enclosure | null {
  const n = mc.fields.filter((f) => f.kind === 'distribution').length;
  if (!n) return null;
  return makeEnclosure(n, distributionRows(mc.heightMm), { mounting: mc.mounting, series: 'Zählerschrank-Verteilerfeld' });
}

/** Zählerschrank im Plan setzen und den Verteilerteil abgleichen */
export function setMeterCabinet(plan: PlanDocument, mc: MeterCabinet): PlanDocument {
  const enc = meterDistributionEnclosure(mc);
  const old = plan.enclosure;
  const same = !!old && !!enc && old.fields === enc.fields && old.rows === enc.rows && old.mounting === enc.mounting;
  if (same) return { ...plan, meterCabinet: mc };
  const loose = plan.devices.map(({ placement: _p, ...d }) => d as Device);
  return { ...plan, meterCabinet: mc, enclosure: enc, devices: enc ? autoLayout(loose, enc).devices : loose };
}

export interface MeterArea { key: string; label: string; y: number; h: number; tone: 'nar' | 'zf' | 'rfz' | 'aar' | 'vf' | 'apz' | 'dist' | 'free' }
export interface MeterColumn { field: MeterField; index: number; x: number; areas: MeterArea[] }

/** Frontansicht in mm (y = 0 oben) */
export function meterGeometry(mc: MeterCabinet) {
  const H = mc.heightMm;
  const M = 25;
  const columns: MeterColumn[] = mc.fields.map((f, i) => {
    const x = M + i * FIELD_WIDTH;
    const areas: MeterArea[] = [];
    let y = 0;
    const push = (key: string, label: string, h: number, tone: MeterArea['tone']) => { areas.push({ key, label, y, h, tone }); y += h; };
    if (f.kind === 'meter' || f.kind === 'reserve') {
      if (H === 1350) push('vf', 'Verteilerfeld', AREA.VF, 'vf');
      push('aar', 'AAR', AREA.AAR, 'aar');
      if (f.meterType === 'ehz') { push('zf', f.kind === 'reserve' ? 'eHZ (frei)' : 'eHZ', AREA.ZF_METER, 'zf'); push('rfz', 'RfZ', AREA.RFZ, 'rfz'); }
      else push('zf', f.kind === 'reserve' ? 'Zähler (frei)' : 'Zähler 3-Punkt', AREA.ZF, 'zf');
      push('nar', 'NAR', AREA.NAR, 'nar');
    } else if (f.kind === 'apz') {
      push('apz', mc.edition === '2019' ? 'APZ' : 'SG-Feld', Math.max(AREA.APZ_MIN, H - AREA.NAR - AREA.AAR), 'apz');
      push('free', 'frei', H - y, 'free');
    } else {
      push('dtop', 'Anschluss', 150, 'free');
      push('dist', 'Verteilerfeld', H - 300, 'dist');
      push('dbot', 'Anschluss', 150, 'free');
    }
    return { field: f, index: i, x, areas };
  });
  const width = M * 2 + mc.fields.length * FIELD_WIDTH;
  /** Mitte der Messeinrichtung über Unterkante (eHZ: NAR + RfZ + halbe Zählerhöhe; Dreipunkt: NAR + halbes Zählerfeld) */
  const meterCenterFromBottom = (f: MeterField) => AREA.NAR + (f.meterType === 'ehz' ? AREA.RFZ + AREA.ZF_METER / 2 : AREA.ZF / 2);
  return { width, height: H, margin: M, columns, outerWidth: mc.fields.length * FIELD_WIDTH + 2 * M, meterCenterFromBottom };
}

/** Lage eines Geräts aus dem Verteilerteil im Zählerschrank (mm, relativ zur Schrankoberkante) */
export function distributionDeviceRect(mc: MeterCabinet, d: Device): { x: number; y: number; w: number; h: number } | null {
  if (!d.placement) return null;
  const g = meterGeometry(mc);
  const distCols = g.columns.filter((c) => c.field.kind === 'distribution');
  const fi = Math.floor(d.placement.slot / TE_PER_METER_FIELD);
  const col = distCols[fi];
  if (!col) return null;
  const inner = (FIELD_WIDTH - TE_PER_METER_FIELD * TE_MM) / 2;
  const x = col.x + inner + (d.placement.slot - fi * TE_PER_METER_FIELD) * TE_MM;
  const y = 150 + d.placement.row * 150 + 30;
  return { x, y, w: d.teWidth * TE_MM, h: 90 };
}

// ---------------------------------------------------------------------------
// Bauteile für Stückliste/Kalkulation
// ---------------------------------------------------------------------------

export interface MeterBomItem {
  /** Zubehör-Schlüssel (Artikel mit gleichem accessoryKey liefert Preis) */
  key: 'zs_cabinet' | 'zs_meter_ehz' | 'zs_meter_3pt' | 'zs_apz' | 'zs_distribution' | 'zs_reserve';
  name: string;
  qty: number;
  minutes: number;
  attributes?: { fields?: number; rows?: number; mounting?: Enclosure['mounting'] };
}

/** Feste Bauteile des Zählerschranks */
export function meterCabinetBom(mc: MeterCabinet): MeterBomItem[] {
  const count = (k: MeterFieldKind, t?: MeterField['meterType']) => mc.fields.filter((f) => f.kind === k && (!t || f.meterType === t)).length;
  const items: MeterBomItem[] = [];
  if (mc.fields.length) {
    items.push({
      key: 'zs_cabinet', name: `Zählerschrank ${mc.fields.length}-feldig, Bauhöhe ${mc.heightMm} mm, ${mc.mounting === 'AP' ? 'Aufputz' : mc.mounting === 'UP' ? 'Unterputz' : 'Hohlwand'}`,
      qty: 1, minutes: 60 + 15 * mc.fields.length + (mc.mounting === 'AP' ? 0 : 30 * mc.fields.length),
      attributes: { fields: mc.fields.length, rows: rowUnits(mc.heightMm), mounting: mc.mounting },
    });
  }
  const ehz = count('meter', 'ehz'), pt = count('meter', '3pt');
  if (ehz) items.push({ key: 'zs_meter_ehz', name: 'Zählerplatz eHZ komplett (NAR mit Sammelschiene, Zählerfeld BKE-I mit RfZ, AAR)', qty: ehz, minutes: 45 });
  if (pt) items.push({ key: 'zs_meter_3pt', name: 'Zählerplatz Dreipunkt komplett (NAR mit Sammelschiene, Zählerfeld, AAR)', qty: pt, minutes: 45 });
  const res = count('reserve');
  if (res) items.push({ key: 'zs_reserve', name: 'Reserve-Zählerplatz (vorbereitet, ohne Zähler)', qty: res, minutes: 20 });
  const apz = count('apz');
  if (apz) items.push({ key: 'zs_apz', name: mc.edition === '2019' ? 'Feld für APZ (Abschlusspunkt Zählerplatz)' : 'Steuergerätefeld (SG-Feld) mit APZ', qty: apz, minutes: 20 });
  const dist = count('distribution');
  if (dist) items.push({ key: 'zs_distribution', name: `Verteilerfeld ${distributionRows(mc.heightMm)}-reihig, 12 TE je Reihe`, qty: dist, minutes: 10 });
  return items;
}

/**
 * Geräte des Zählerschranks (SLS im NAR, Hauptschalter im AAR bei Dreipunkt, Überspannungsschutz Typ 1).
 * Sie stehen nicht im Verteilerteil, werden aber wie Geräte kalkuliert.
 */
export function meterCabinetDevices(mc: MeterCabinet): Device[] {
  const out: Device[] = [];
  let n = 0;
  for (const f of mc.fields) {
    if (f.kind !== 'meter' && f.kind !== 'reserve') continue;
    n++;
    out.push({ id: `zs-sls-${f.id}`, kind: 'sls', poles: 3, ratedCurrent: f.slsA, teWidth: 4.5, label: `${fieldTitle(f, mc.edition)} (NAR)`, circuit: { bmk: `-F0.${n}`, designation: fieldTitle(f, mc.edition) } });
    if (f.kind === 'meter' && f.meterType === '3pt') {
      out.push({ id: `zs-hs-${f.id}`, kind: 'main_switch', poles: 3, ratedCurrent: 63, teWidth: 3, label: `${fieldTitle(f, mc.edition)} (AAR)`, circuit: { bmk: `-Q0.${n}`, designation: 'Hauptschalter hinter Messeinrichtung' } });
    }
  }
  if (mc.spdType1 && mc.fields.some((f) => f.kind === 'meter')) {
    out.push({ id: 'zs-spd1', kind: 'spd', spdType: '1+2', poles: 4, teWidth: 8, label: 'Kombiableiter Typ 1+2 (NAR)', circuit: { bmk: '-F0.0', designation: 'Überspannungsschutz Hauptstromversorgung' } });
  }
  return out;
}

// ---------------------------------------------------------------------------
// TAB-Prüfungen
// ---------------------------------------------------------------------------

export interface MeterHint {
  level: 'error' | 'warn' | 'info';
  code: string;
  message: string;
  fieldIds?: string[];
}

export function checkMeterCabinet(mc: MeterCabinet, opts: { distributionDevices?: number } = {}): MeterHint[] {
  const h: MeterHint[] = [];
  const meters = mc.fields.filter((f) => f.kind === 'meter');
  const ed = TAB_EDITION_LABELS[mc.edition];

  if (!meters.length) h.push({ level: 'error', code: 'TAB_NO_METER', message: 'Kein Zählerplatz vorgesehen.' });

  // APZ / SG-Feld
  if (!mc.fields.some((f) => f.kind === 'apz')) {
    h.push({ level: 'error', code: 'TAB_APZ', message: `${APZ_LABEL[mc.edition]} fehlt (${ed}: im Zählerschrank vorzusehen, mind. ${AREA.APZ_MIN} mm hoch).` });
  }

  // Direktmessung
  const over = meters.filter((f) => f.slsA > DIRECT_METERING_MAX_A);
  if (over.length) {
    h.push({ level: 'error', code: 'TAB_DIRECT_63', fieldIds: over.map((f) => f.id), message: `Direktmessung nur bis ${DIRECT_METERING_MAX_A} A – darüber ist eine Wandlermessung nötig (mit dem Netzbetreiber abstimmen).` });
  }

  // Trennvorrichtung
  const noSls = mc.fields.filter((f) => (f.kind === 'meter' || f.kind === 'reserve') && !f.slsA);
  if (noSls.length) h.push({ level: 'error', code: 'TAB_SLS', fieldIds: noSls.map((f) => f.id), message: 'Je Zählerplatz ist im NAR eine selektive Trennvorrichtung (SLS) für die Kundenanlage vorzusehen.' });

  // Selektivität zur Hausanschlusssicherung
  const maxSls = Math.max(0, ...mc.fields.filter((f) => f.kind === 'meter').map((f) => f.slsA));
  if (maxSls && mc.mainFuseA && maxSls >= mc.mainFuseA) {
    h.push({ level: 'warn', code: 'TAB_SELECTIVITY', message: `SLS ${maxSls} A ist nicht kleiner als die Hausanschlusssicherung ${mc.mainFuseA} A – Selektivität mit dem Netzbetreiber klären.` });
  }
  if (meters.length > 1 && mc.mainFuseA && mc.mainFuseA < 63) {
    h.push({ level: 'warn', code: 'TAB_MAIN_FUSE', message: `Hausanschlusssicherung ${mc.mainFuseA} A bei ${meters.length} Zählerplätzen – Bemessung der Hauptleitung (DIN 18015-1) prüfen.` });
  }
  const small = meters.filter((f) => f.usage === 'wohnung' && f.slsA > 0 && f.slsA < 35);
  if (small.length) h.push({ level: 'warn', code: 'TAB_SLS_SMALL', fieldIds: small.map((f) => f.id), message: 'SLS unter 35 A für eine Wohnung ist ungewöhnlich klein (DIN 18015-1).' });

  // Montagehöhe
  if (meters.length) {
    const g = meterGeometry(mc);
    const centers = meters.map((f) => mc.bottomMm + g.meterCenterFromBottom(f));
    const lo = Math.min(...centers), hi = Math.max(...centers);
    if (lo < METER_CENTER_MIN || hi > METER_CENTER_MAX) {
      h.push({ level: 'error', code: 'TAB_HEIGHT', message: `Mitte der Messeinrichtung liegt bei ${(lo / 1000).toFixed(2).replace('.', ',')} m – zulässig sind 0,80 m bis 1,80 m über Fußboden. Unterkante anpassen.` });
    }
  }

  // Dreipunkt
  const pt = meters.filter((f) => f.meterType === '3pt');
  if (pt.length) h.push({ level: 'info', code: 'TAB_3PT', fieldIds: pt.map((f) => f.id), message: 'Dreipunkt-Zählerplatz: hinter der Messeinrichtung ist im AAR ein Hauptschalter vorzusehen (ist eingeplant). Viele Netzbetreiber verlangen bei Neuanlagen eHZ mit BKE-I.' });

  // Allgemeinstrom
  const flats = meters.filter((f) => f.usage === 'wohnung').length;
  if (flats >= 2 && !meters.some((f) => f.usage === 'allgemein')) {
    h.push({ level: 'warn', code: 'TAB_COMMON', message: 'Mehrere Wohnungen ohne Zählerplatz für Allgemeinstrom (Treppenhaus, Außenbeleuchtung, Klingel).' });
  }

  // § 14a / Steuerung
  const ctrl = meters.filter((f) => f.controllable);
  if (ctrl.length) {
    h.push({ level: 'info', code: 'TAB_14A', fieldIds: ctrl.map((f) => f.id), message: 'Steuerbare Verbrauchseinrichtung (§ 14a EnWG): Steuerung über das Steuergerät im SG-/APZ-Feld, Steuerklemmleiste im AAR. Modul (gemeinsame oder separate Messung) mit dem Netzbetreiber festlegen.' });
  }
  if (meters.some((f) => f.usage === 'waermepumpe' || f.usage === 'wallbox') && !ctrl.length) {
    h.push({ level: 'warn', code: 'TAB_14A_MISSING', message: 'Wärmepumpe/Wallbox ohne Kennzeichnung als steuerbare Verbrauchseinrichtung – ab 4,2 kW gilt § 14a EnWG.' });
  }
  if (meters.some((f) => f.usage === 'pv') || meters.some((f) => f.bidirectional)) {
    h.push({ level: 'info', code: 'TAB_PV', message: 'Erzeugungsanlage: Zweirichtungszähler und Anmeldung nach VDE-AR-N 4105 beim Netzbetreiber.' });
  }

  // Überspannungsschutz
  if (mc.lightningProtection && !mc.spdType1) {
    h.push({ level: 'error', code: 'TAB_SPD1', message: 'Gebäude mit äußerem Blitzschutz: Überspannungsschutz Typ 1 im Hauptstromversorgungssystem (z. B. NAR) erforderlich.' });
  } else if (!mc.spdType1) {
    h.push({ level: 'warn', code: 'TAB_SPD', message: 'Kein Überspannungsschutz in der Hauptstromversorgung. Empfehlung: Kombiableiter Typ 1+2 im NAR (nicht im Hausanschlusskasten).' });
  }

  // Reserve
  if (meters.length && !mc.fields.some((f) => f.kind === 'reserve') && !meters.some((f) => f.controllable)) {
    h.push({ level: 'info', code: 'TAB_RESERVE', message: 'Kein Reserve-Zählerplatz – für spätere Wärmepumpe/Wallbox (separate Messung) einen freien Zählerplatz einplanen.' });
  }

  // Verteilerteil
  if ((opts.distributionDevices ?? 0) > 0 && !mc.fields.some((f) => f.kind === 'distribution')) {
    h.push({ level: 'error', code: 'TAB_NO_DIST', message: 'Es sind Geräte geplant, aber kein Verteilerfeld im Zählerschrank vorhanden.' });
  }

  // Breite
  if (mc.fields.length > 5) {
    h.push({ level: 'warn', code: 'TAB_WIDTH', message: `${mc.fields.length} Felder (${(mc.fields.length * FIELD_WIDTH / 1000).toFixed(2).replace('.', ',')} m) – gängige Zählerschränke haben bis 5 Felder; ggf. Schränke kombinieren.` });
  }

  h.push({ level: 'info', code: 'TAB_AREA', message: 'Vor dem Zählerschrank einen Arbeits- und Bedienbereich von mind. 1,20 m Tiefe, 1,00 m Breite und 2,00 m Höhe freihalten.' });
  h.push({ level: 'info', code: 'TAB_NB', message: `Geprüft nach ${ed} in Grundzügen. Ergänzende TAB des Netzbetreibers beachten.` });
  return h;
}

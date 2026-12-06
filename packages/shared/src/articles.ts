/**
 * Artikelstamm: Schemas, automatische Zuordnung Gerät → Artikel und CSV-Import.
 *
 * Ein Gerät im Plan braucht keinen fest zugeordneten Artikel. Bei der Kalkulation
 * wird der passende Artikel über Typ und technische Merkmale gesucht (z. B. LS, B, 16 A,
 * 1-polig). Eine feste Zuordnung (`device.articleId` bzw. Auswahl in der Kalkulation)
 * hat Vorrang.
 */
import { z } from 'zod';
import { DEVICE_KINDS, MOUNTING_TYPES, type Device, type DeviceKind, type Enclosure } from './plan.js';

export const ARTICLE_KINDS = [...DEVICE_KINDS, 'enclosure', 'accessory', 'material', 'service'] as const;
export type ArticleKind = (typeof ARTICLE_KINDS)[number];

export const ARTICLE_KIND_LABELS: Record<ArticleKind, string> = {
  main_switch: 'Hauptschalter',
  sls: 'SLS-Schalter',
  spd: 'Überspannungsschutz',
  rcd: 'FI-Schutzschalter',
  mcb: 'Leitungsschutzschalter',
  rcbo: 'FI/LS',
  afdd: 'Brandschutzschalter',
  contactor: 'Schütz',
  bell_transformer: 'Klingeltrafo',
  timer: 'Zeitschaltuhr',
  terminal: 'Klemme',
  other: 'Sonstiges REG',
  enclosure: 'Verteilerschrank',
  accessory: 'Zubehör',
  material: 'Material',
  service: 'Leistung',
};

/** Automatisch ergänztes Zubehör. Ein Artikel mit passendem `accessoryKey` liefert Preis und Bezeichnung. */
export const ACCESSORY_KEYS = [
  'busbar_3p', 'blank_strip', 'terminal_n', 'terminal_pe', 'feed_terminals',
  'zs_cabinet', 'zs_meter_ehz', 'zs_meter_3pt', 'zs_reserve', 'zs_apz', 'zs_distribution',
] as const;
export type AccessoryKey = (typeof ACCESSORY_KEYS)[number];
export const ACCESSORY_LABELS: Record<AccessoryKey, string> = {
  busbar_3p: 'Phasenschiene 3-polig, 12 TE',
  blank_strip: 'Berührungsschutz / Blindabdeckstreifen, 12 TE',
  terminal_n: 'N-Klemme (Reihenklemme)',
  terminal_pe: 'PE-Klemme (Reihenklemme)',
  feed_terminals: 'Einspeiseklemmen-Satz L1–L3, N, PE',
  zs_cabinet: 'Zählerschrank-Gehäuse (Felder/Reihen am Artikel)',
  zs_meter_ehz: 'Zählerplatz eHZ komplett',
  zs_meter_3pt: 'Zählerplatz Dreipunkt komplett',
  zs_reserve: 'Reserve-Zählerplatz',
  zs_apz: 'APZ- / Steuergerätefeld',
  zs_distribution: 'Verteilerfeld für Zählerschrank',
};

const num = (min: number, max: number) => z.number().min(min).max(max);

export const ArticleAttributesSchema = z.object({
  poles: z.number().int().min(1).max(4).optional(),
  ratedCurrent: num(0, 1000).optional(),
  characteristic: z.enum(['B', 'C', 'D', 'K', 'Z']).optional(),
  rcdType: z.enum(['A', 'F', 'B', 'B+', 'AC']).optional(),
  residualCurrentMa: num(0, 3000).optional(),
  spdType: z.enum(['1', '2', '3', '1+2']).optional(),
  fields: z.number().int().min(1).max(10).optional(),
  rows: z.number().int().min(1).max(20).optional(),
  mounting: z.enum(MOUNTING_TYPES).optional(),
  accessoryKey: z.enum(ACCESSORY_KEYS).optional(),
});
export type ArticleAttributes = z.infer<typeof ArticleAttributesSchema>;

const optText = (max: number) => z.string().trim().max(max).default('');

export const ArticleInputSchema = z.object({
  number: optText(60),
  manufacturer: optText(100),
  manufacturerNumber: optText(100),
  ean: z.string().trim().regex(/^(\d{8}|\d{12,14})?$/, 'EAN: 8 oder 12–14 Ziffern').default(''),
  name: z.string().trim().min(1, 'Bezeichnung fehlt').max(300),
  kind: z.enum(ARTICLE_KINDS),
  unit: z.string().trim().min(1).max(20).default('Stk'),
  teWidth: num(0, 100).nullable().default(null),
  mountingMinutes: num(0, 10000).nullable().default(null),
  /** Einkaufspreis netto je Preiseinheit */
  purchasePrice: num(0, 10_000_000).nullable().default(null),
  priceUnit: z.number().int().min(1).max(10000).default(1),
  priceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Datum JJJJ-MM-TT').nullable().default(null),
  groupId: z.string().uuid().nullable().default(null),
  attributes: ArticleAttributesSchema.default({}),
  notes: optText(2000),
  active: z.boolean().default(true),
});
export type ArticleInput = z.infer<typeof ArticleInputSchema>;

/** Artikel wie ihn die API liefert. EK-Felder fehlen ohne Recht `prices.purchase`. */
export interface Article extends Omit<ArticleInput, 'purchasePrice'> {
  id: string;
  purchasePrice?: number | null;
  /** Herkunft des EK (manuell, CSV-Import, Großhändler …) – nur mit EK-Recht */
  priceSource?: string;
  /** VK je Einheit mit Warengruppen- bzw. Standardfaktor (ohne Projektfaktor) */
  salesPrice: number | null;
  groupName: string | null;
  updatedAt: string;
}

export const ArticleGroupInputSchema = z.object({
  name: z.string().trim().min(1, 'Name fehlt').max(100),
  factor: num(0.1, 20).nullable().default(null),
  sort: z.number().int().min(0).max(9999).default(0),
});
export type ArticleGroupInput = z.infer<typeof ArticleGroupInputSchema>;
export interface ArticleGroup extends ArticleGroupInput { id: string; articleCount?: number }

// ---------------------------------------------------------------------------
// Zuordnung Gerät → Artikel
// ---------------------------------------------------------------------------

/** Kalkulationsrelevante Merkmale eines Geräts mit den üblichen Standardwerten */
export function deviceAttributes(d: Device): ArticleAttributes {
  const a: ArticleAttributes = { poles: d.poles };
  if (d.ratedCurrent !== undefined) a.ratedCurrent = d.ratedCurrent;
  if (['mcb', 'rcbo', 'afdd'].includes(d.kind)) a.characteristic = d.characteristic ?? 'B';
  if (d.kind === 'rcd' || d.kind === 'rcbo') {
    a.rcdType = d.rcdType ?? 'A';
    a.residualCurrentMa = d.residualCurrentMa ?? 30;
  }
  if (d.kind === 'spd') a.spdType = d.spdType ?? '2';
  return a;
}

const MATCH_KEYS = ['poles', 'ratedCurrent', 'characteristic', 'rcdType', 'residualCurrentMa', 'spdType'] as const;

/**
 * Passt der Artikel? Jedes Merkmal, das beide haben, muss gleich sein.
 * Rückgabe: Punktzahl (mehr gleiche Merkmale = besser) oder -1.
 */
export function matchScore(attrs: ArticleAttributes, art: Pick<Article, 'attributes'>): number {
  let score = 0;
  for (const k of MATCH_KEYS) {
    const want = attrs[k];
    const have = art.attributes[k];
    if (want === undefined || have === undefined) continue;
    if (want !== have) return -1;
    score++;
  }
  return score;
}

type Matchable = Pick<Article, 'id' | 'kind' | 'attributes' | 'active' | 'priceDate' | 'manufacturer'> & { purchasePrice?: number | null; salesPrice?: number | null };

function better(a: Matchable, b: Matchable): boolean {
  const pa = a.purchasePrice ?? a.salesPrice, pb = b.purchasePrice ?? b.salesPrice;
  if ((pa != null) !== (pb != null)) return pa != null;
  return (a.priceDate ?? '') > (b.priceDate ?? '');
}

export function findArticleForDevice<A extends Matchable>(d: Device, articles: A[]): A | undefined {
  const attrs = deviceAttributes(d);
  let best: A | undefined;
  let bestScore = -1;
  for (const a of articles) {
    if (!a.active || a.kind !== d.kind) continue;
    const s = matchScore(attrs, a);
    if (s < 0) continue;
    // Merkmal-Pflicht: Nennstrom muss bei Schutzgeräten angegeben sein, sonst wäre jeder LS ein Treffer
    if (['mcb', 'rcbo', 'afdd', 'rcd', 'main_switch', 'sls'].includes(d.kind) && attrs.ratedCurrent !== undefined && a.attributes.ratedCurrent === undefined) continue;
    if (s > bestScore || (s === bestScore && best && better(a, best))) { best = a; bestScore = s; }
  }
  return best;
}

export function findArticleForEnclosure<A extends Matchable>(e: Enclosure, articles: A[]): A | undefined {
  let best: A | undefined;
  for (const a of articles) {
    if (!a.active || a.kind !== 'enclosure') continue;
    const at = a.attributes;
    if (at.fields !== e.fields || at.rows !== e.rows) continue;
    if (at.mounting && at.mounting !== e.mounting) continue;
    if (e.manufacturer && a.manufacturer && a.manufacturer.toLowerCase() !== e.manufacturer.toLowerCase()) continue;
    if (!best || better(a, best)) best = a;
  }
  return best;
}

export function findAccessoryArticle<A extends Matchable>(key: AccessoryKey, articles: A[], want?: { fields?: number; rows?: number; mounting?: string }): A | undefined {
  let best: A | undefined;
  let bestScore = -1;
  for (const a of articles) {
    if (!a.active || a.attributes.accessoryKey !== key) continue;
    let score = 0;
    if (want) {
      const at = a.attributes;
      if (want.fields !== undefined && at.fields !== undefined) { if (at.fields !== want.fields) continue; score += 2; }
      if (want.rows !== undefined && at.rows !== undefined) { if (at.rows !== want.rows) continue; score += 2; }
      if (want.mounting && at.mounting) { if (at.mounting !== want.mounting) continue; score += 1; }
    }
    if (score > bestScore || (score === bestScore && best && better(a, best))) { best = a; bestScore = score; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// CSV-Import (Semikolon, deutsche Dezimalzahlen, z. B. aus Excel)
// ---------------------------------------------------------------------------

export const ARTICLE_CSV_COLUMNS = [
  'Artikelnummer', 'Hersteller', 'Hersteller-Nr', 'EAN', 'Bezeichnung', 'Typ', 'Einheit', 'TE', 'Montage-Min',
  'EK', 'Preiseinheit', 'Preisstand', 'Warengruppe', 'Pole', 'Nennstrom', 'Charakteristik', 'FI-Typ',
  'Fehlerstrom-mA', 'ÜSS-Typ', 'Felder', 'Reihen', 'Montageart', 'Zubehör',
] as const;

const KIND_ALIASES: Record<string, ArticleKind> = {
  hs: 'main_switch', hauptschalter: 'main_switch', sls: 'sls', üss: 'spd', uess: 'spd', überspannungsschutz: 'spd',
  fi: 'rcd', rcd: 'rcd', ls: 'mcb', mcb: 'mcb', 'fi/ls': 'rcbo', filis: 'rcbo', rcbo: 'rcbo', afdd: 'afdd',
  brandschutzschalter: 'afdd', schütz: 'contactor', schuetz: 'contactor', klingeltrafo: 'bell_transformer',
  zeitschaltuhr: 'timer', klemme: 'terminal', sonstiges: 'other', reg: 'other', schrank: 'enclosure',
  verteiler: 'enclosure', zubehör: 'accessory', zubehoer: 'accessory', material: 'material', leistung: 'service',
};

export function parseKind(s: string): ArticleKind | undefined {
  const v = s.trim().toLowerCase();
  if ((ARTICLE_KINDS as readonly string[]).includes(v)) return v as ArticleKind;
  return KIND_ALIASES[v];
}

/** Zerlegt CSV (Trennzeichen ; oder , oder Tab, Anführungszeichen nach RFC 4180) */
export function splitCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const sep = [';', '\t', ','].map((c) => [c, firstLine.split(c).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/** „1.234,56" / „1234.56" / „12,5" → Zahl */
export function parseDecimal(s: string): number | undefined {
  let v = s.trim().replace(/\s|€/g, '');
  if (!v) return undefined;
  if (v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function parseDate(s: string): string | null {
  const v = s.trim();
  if (!v) return null;
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(v);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? v : null;
}

export interface ArticleCsvRow { line: number; article: ArticleInput; groupName: string }
export interface ArticleCsvResult { rows: ArticleCsvRow[]; errors: { line: number; message: string }[] }

export function parseArticleCsv(text: string): ArticleCsvResult {
  const table = splitCsv(text);
  const errors: ArticleCsvResult['errors'] = [];
  const rows: ArticleCsvRow[] = [];
  if (!table.length) return { rows, errors: [{ line: 1, message: 'Datei ist leer.' }] };
  const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_.]/g, '').replace('ü', 'ue').replace('ö', 'oe').replace('ä', 'ae');
  const header = table[0]!.map(norm);
  const idx = (col: string) => header.indexOf(norm(col));
  if (idx('Bezeichnung') < 0 || idx('Typ') < 0) {
    return { rows, errors: [{ line: 1, message: `Kopfzeile mit mindestens „Bezeichnung" und „Typ" erforderlich. Spalten: ${ARTICLE_CSV_COLUMNS.join(';')}` }] };
  }
  for (let r = 1; r < table.length; r++) {
    const line = r + 1;
    const cells = table[r]!;
    const c = (col: string) => { const i = idx(col); return i >= 0 ? (cells[i] ?? '').trim() : ''; };
    const n = (col: string) => parseDecimal(c(col));
    const kind = parseKind(c('Typ'));
    if (!kind) { errors.push({ line, message: `Unbekannter Typ „${c('Typ')}"` }); continue; }
    const attrs: Record<string, unknown> = {
      poles: n('Pole'), ratedCurrent: n('Nennstrom'), characteristic: c('Charakteristik').toUpperCase() || undefined,
      rcdType: c('FI-Typ').toUpperCase() || undefined, residualCurrentMa: n('Fehlerstrom-mA'),
      spdType: c('ÜSS-Typ') || undefined, fields: n('Felder'), rows: n('Reihen'),
      mounting: c('Montageart').toUpperCase() || undefined, accessoryKey: c('Zubehör') || undefined,
    };
    for (const k of Object.keys(attrs)) if (attrs[k] === undefined) delete attrs[k];
    const parsed = ArticleInputSchema.safeParse({
      number: c('Artikelnummer'), manufacturer: c('Hersteller'), manufacturerNumber: c('Hersteller-Nr'),
      ean: c('EAN'), name: c('Bezeichnung'), kind, unit: c('Einheit') || 'Stk',
      teWidth: n('TE') ?? null, mountingMinutes: n('Montage-Min') ?? null,
      purchasePrice: n('EK') ?? null, priceUnit: n('Preiseinheit') ?? 1, priceDate: parseDate(c('Preisstand')),
      attributes: attrs,
    });
    if (!parsed.success) {
      const iss = parsed.error.issues[0]!;
      errors.push({ line, message: `${iss.path.join('.') || 'Zeile'}: ${iss.message}` });
      continue;
    }
    rows.push({ line, article: parsed.data, groupName: c('Warengruppe') });
  }
  return { rows, errors };
}

export function isDeviceKind(k: string): k is DeviceKind {
  return (DEVICE_KINDS as readonly string[]).includes(k);
}

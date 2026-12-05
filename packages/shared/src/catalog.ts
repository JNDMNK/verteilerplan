/**
 * Standard-Gerätekatalog (herstellerneutral) mit typischen Breiten in TE.
 *
 * Diese Werte gelten, solange einem Gerät kein Artikel aus dem Artikelstamm
 * zugeordnet ist. Ab Etappe 3/4 liefert der Artikel (DATANORM/BMEcat/manuell)
 * die exakte Breite, das Symbol und den Preis.
 */
import type { Device, DeviceKind, Enclosure } from './plan.js';

/** Typische Breite in TE je Gerät */
export function defaultTeWidth(d: Pick<Device, 'kind' | 'poles' | 'spdType'>): number {
  const p = d.poles ?? 1;
  switch (d.kind) {
    case 'main_switch': return p >= 4 ? 4 : 3;           // Lasttrennschalter 3p/4p
    case 'sls': return p >= 4 ? 6 : 4.5;                  // SLS 1,5 TE je Pol
    case 'spd': return d.spdType === '1+2' || d.spdType === '1' ? 4 : p >= 4 ? 4 : 3;
    case 'rcd': return p >= 4 ? 4 : 2;
    case 'mcb': return p >= 3 ? 3 : p === 2 ? 2 : 1;
    case 'rcbo': return p >= 3 ? 4 : 2;                  // FI/LS 1p+N 2 TE (Kompakt 1 TE → Artikel)
    case 'afdd': return 2;                                // AFDD mit LS bzw. FI/LS, 1p+N
    case 'contactor': return p >= 3 ? 2 : 1;
    case 'bell_transformer': return 2;
    case 'timer': return 2;
    case 'terminal': return 1;
    case 'other': return 1;
  }
}

/** Kurzbezeichnung auf dem Gerätesymbol, z. B. „B16", „40A 30mA A", „63A" */
export function deviceShortLabel(d: Device): string {
  switch (d.kind) {
    case 'mcb': return `${d.characteristic ?? 'B'}${d.ratedCurrent ?? ''}`;
    case 'rcbo': return `${d.characteristic ?? 'B'}${d.ratedCurrent ?? ''} ${d.residualCurrentMa ?? 30}mA`;
    case 'afdd': return `AFDD ${d.characteristic ?? 'B'}${d.ratedCurrent ?? ''}`;
    case 'rcd': return `${d.ratedCurrent ?? 40}A ${d.residualCurrentMa ?? 30}mA ${d.rcdType ?? 'A'}`;
    case 'main_switch': return `HS ${d.ratedCurrent ?? 63}A`;
    case 'sls': return `SLS E${d.ratedCurrent ?? 35}`;
    case 'spd': return `ÜSS T${d.spdType ?? '2'}`;
    case 'contactor': return `Schütz ${d.ratedCurrent ?? 20}A`;
    case 'bell_transformer': return 'Klingeltrafo';
    case 'timer': return 'Zeitschaltuhr';
    case 'terminal': return 'Klemme';
    case 'other': return d.label || 'REG';
  }
}

/** Präfix des Betriebsmittelkennzeichens nach DIN EN 81346 (vereinfacht) */
export const BMK_PREFIX: Record<DeviceKind, string> = {
  main_switch: 'Q', sls: 'F', spd: 'F', rcd: 'F', mcb: 'F', rcbo: 'F', afdd: 'F',
  contactor: 'K', bell_transformer: 'T', timer: 'K', terminal: 'X', other: 'U',
};

// ---------------------------------------------------------------------------
// Schränke
// ---------------------------------------------------------------------------

/** Breite eines Feldes in TE (Standard-Verteilerfeld 250 mm → 12 TE) */
export const TE_PER_FIELD = 12;
/** Maße für die Zeichnung in mm (typisch Feld 250 mm, Reihenabstand 150 mm) */
export const FIELD_WIDTH_MM = 250;
export const ROW_HEIGHT_MM = 150;
export const DEVICE_HEIGHT_MM = 90;

export interface EnclosureSeries {
  id: string;
  manufacturer: string;
  series: string;
  mountings: Enclosure['mounting'][];
  maxFields: number;
  maxRows: number;
  ipRating: string;
}

/**
 * Herstellerserien als Auswahlhilfe. Die konkreten Artikel (Artikelnummer, Preis,
 * exakte Maße) kommen aus dem Artikelstamm bzw. Hersteller-Import (Etappe 3/4).
 */
export const ENCLOSURE_SERIES: EnclosureSeries[] = [
  { id: 'generic', manufacturer: '', series: 'Universal', mountings: ['AP', 'UP', 'HW'], maxFields: 5, maxRows: 7, ipRating: 'IP30' },
  { id: 'sj-univers', manufacturer: 'Striebel & John', series: 'Univers / Kleinverteiler', mountings: ['AP', 'UP', 'HW'], maxFields: 4, maxRows: 7, ipRating: 'IP30' },
  { id: 'hager-volta', manufacturer: 'Hager', series: 'volta', mountings: ['AP', 'UP', 'HW'], maxFields: 4, maxRows: 6, ipRating: 'IP30' },
  { id: 'abb-mistral', manufacturer: 'ABB', series: 'Mistral', mountings: ['AP'], maxFields: 2, maxRows: 4, ipRating: 'IP41' },
  { id: 'abb-uk600', manufacturer: 'ABB', series: 'UK600', mountings: ['UP', 'HW'], maxFields: 4, maxRows: 6, ipRating: 'IP30' },
  { id: 'siemens-univers', manufacturer: 'Siemens', series: 'Univers', mountings: ['AP', 'UP'], maxFields: 5, maxRows: 7, ipRating: 'IP44' },
  { id: 'spelsberg', manufacturer: 'Spelsberg', series: 'Feuchtraum-KV', mountings: ['AP'], maxFields: 2, maxRows: 4, ipRating: 'IP65' },
];

export function makeEnclosure(fields: number, rows: number, base: Partial<Enclosure> = {}): Enclosure {
  return {
    mounting: base.mounting ?? 'AP',
    ipRating: base.ipRating ?? 'IP30',
    manufacturer: base.manufacturer,
    series: base.series,
    articleId: base.articleId,
    fields,
    rows,
    tePerRow: fields * TE_PER_FIELD,
  };
}

export function enclosureCapacityTe(e: Enclosure): number {
  return e.rows * e.tePerRow;
}

export function enclosureLabel(e: Enclosure): string {
  const m = { AP: 'Aufputz', UP: 'Unterputz', HW: 'Hohlwand' }[e.mounting];
  const name = [e.manufacturer, e.series].filter(Boolean).join(' ');
  return `${name ? name + ', ' : ''}${m}, ${e.fields}-feldig, ${e.rows}-reihig (${e.rows * e.tePerRow} TE), ${e.ipRating}`;
}

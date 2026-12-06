/**
 * Tabellen-Exporte (CSV für Excel/LibreOffice): Stromkreisliste, Stückliste/Kalkulation, Artikelstamm.
 * Format: UTF-8 mit BOM, Semikolon, deutsche Dezimalzahlen – öffnet in Excel direkt richtig.
 */
import { deviceShortLabel } from './catalog.js';
import { DEVICE_KIND_LABELS, type Device, type PlanDocument } from './plan.js';
import { ARTICLE_CSV_COLUMNS, type Article, type ArticleKind } from './articles.js';
import type { CalculationResult } from './calculation.js';

export type CsvCell = string | number | null | undefined;

const deNum = (n: number, digits = 4) => n.toLocaleString('de-DE', { useGrouping: false, maximumFractionDigits: digits });

export function csvCell(v: CsvCell): string {
  if (v == null) return '';
  let s = typeof v === 'number' ? (Number.isFinite(v) ? deNum(v) : '') : String(v);
  // Formel-Injektion in Tabellenprogrammen verhindern
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== 'number') s = `'${s}`;
  return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: CsvCell[][]): string {
  return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

const isoToDe = (s: string | null | undefined) => (s ? s.slice(0, 10).split('-').reverse().join('.') : '');

/** Geräte in Einbaureihenfolge (Reihe, Platz) */
export function devicesInOrder(plan: PlanDocument): Device[] {
  return [...plan.devices].sort((a, b) =>
    (a.placement?.row ?? 1e9) - (b.placement?.row ?? 1e9) || (a.placement?.slot ?? 0) - (b.placement?.slot ?? 0));
}

export const CIRCUIT_LIST_COLUMNS = ['BMK', 'Gerät', 'Kenndaten', 'Pole', 'TE', 'Stromkreis', 'Raum', 'Leitung', 'Länge m', 'Phasen', 'vorgeschaltet', 'Reihe', 'Platz'] as const;

export function circuitListRows(plan: PlanDocument): CsvCell[][] {
  const byId = new Map(plan.devices.map((d) => [d.id, d]));
  return devicesInOrder(plan).map((d) => [
    d.circuit?.bmk ?? '', DEVICE_KIND_LABELS[d.kind], deviceShortLabel(d), d.poles, d.teWidth,
    d.circuit?.designation || d.label || '', d.circuit?.room ?? '', d.circuit?.cable ?? '', d.circuit?.lengthM ?? null,
    (d.phases ?? []).join(' '), d.upstreamId ? (byId.get(d.upstreamId)?.circuit?.bmk ?? '') : '',
    d.placement ? d.placement.row + 1 : null, d.placement ? Math.round(d.placement.slot * 10) / 10 + 1 : null,
  ]);
}

export function circuitListCsv(plan: PlanDocument): string {
  return toCsv([[...CIRCUIT_LIST_COLUMNS], ...circuitListRows(plan)]);
}

/**
 * Stückliste/Kalkulation. withPurchase = EK/Faktor-Spalten (nur wenn die Kalkulation sie enthält
 * und der Benutzer das EK-Recht hat). prices = false → reine Materialliste ohne Preise.
 */
export function calculationCsv(r: CalculationResult, opts: { withPurchase?: boolean; prices?: boolean } = {}): string {
  const prices = opts.prices ?? true;
  const ek = prices && !!opts.withPurchase;
  const head = ['Pos.', 'Menge', 'Einheit', 'Bezeichnung', 'Details', 'Hersteller', 'Hersteller-Nr', 'Artikelnummer'];
  if (ek) head.push('EK je Einheit', 'Faktor', 'Preisstand');
  if (prices) head.push('EP netto', 'GP netto');
  head.push('Montage-Min je Einheit');
  const rows: CsvCell[][] = [head];
  r.positions.forEach((p, i) => {
    const row: CsvCell[] = [i + 1, p.qty, p.unit, p.name, p.detail ?? '', p.manufacturer ?? '', p.manufacturerNumber ?? '', p.articleNumber ?? ''];
    if (ek) row.push(p.purchasePrice ?? null, p.factor ?? null, isoToDe(p.priceDate));
    if (prices) row.push(p.salesPrice, p.salesPrice == null ? null : p.total);
    row.push(p.minutes || null);
    rows.push(row);
  });
  if (prices) {
    const pad = (label: string, v: number) => { const row: CsvCell[] = Array(head.length).fill(''); row[3] = label; row[head.length - 2] = v; return row; };
    rows.push([]);
    if (r.discount > 0) { rows.push(pad('Zwischensumme', r.subtotal)); rows.push(pad(`Rabatt ${deNum(r.discountPercent, 2)} %`, -r.discount)); }
    rows.push(pad('Summe netto', r.net), pad(`MwSt. ${deNum(r.vatPercent, 2)} %`, r.vat), pad('Gesamt brutto', r.gross));
    if (ek && r.materialPurchase != null) rows.push(pad('Material-EK gesamt', r.materialPurchase));
  }
  return toCsv(rows);
}

export const KIND_CSV: Record<ArticleKind, string> = {
  main_switch: 'HS', sls: 'SLS', spd: 'ÜSS', rcd: 'FI', mcb: 'LS', rcbo: 'FI/LS', afdd: 'AFDD', contactor: 'Schütz',
  bell_transformer: 'Klingeltrafo', timer: 'Zeitschaltuhr', terminal: 'Klemme', other: 'Sonstiges',
  enclosure: 'Schrank', accessory: 'Zubehör', material: 'Material', service: 'Leistung',
};

/** Artikelstamm im Format des CSV-Imports (Rundreise möglich). EK nur, wenn im Artikel enthalten. */
export function articlesCsv(articles: Article[], withPurchase: boolean): string {
  const cols = withPurchase ? [...ARTICLE_CSV_COLUMNS] : ARTICLE_CSV_COLUMNS.filter((c) => c !== 'EK');
  const rows: CsvCell[][] = [cols];
  for (const a of articles) {
    const at = a.attributes ?? {};
    const v: Record<string, CsvCell> = {
      Artikelnummer: a.number, Hersteller: a.manufacturer, 'Hersteller-Nr': a.manufacturerNumber, EAN: a.ean, Bezeichnung: a.name,
      Typ: KIND_CSV[a.kind], Einheit: a.unit, TE: a.teWidth, 'Montage-Min': a.mountingMinutes, EK: a.purchasePrice ?? null,
      Preiseinheit: a.priceUnit, Preisstand: isoToDe(a.priceDate), Warengruppe: a.groupName ?? '', Pole: at.poles,
      Nennstrom: at.ratedCurrent, Charakteristik: at.characteristic, 'FI-Typ': at.rcdType, 'Fehlerstrom-mA': at.residualCurrentMa,
      'ÜSS-Typ': at.spdType, Felder: at.fields, Reihen: at.rows, Montageart: at.mounting, Zubehör: at.accessoryKey,
    };
    rows.push(cols.map((c) => v[c]));
  }
  return toCsv(rows);
}

/** Dateiname ohne Sonderzeichen */
export function safeFileName(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'export';
}

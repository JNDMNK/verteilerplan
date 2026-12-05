/**
 * Platzberechnung und automatische Verteilung der Geräte auf die Hutschienen.
 *
 * Grundsätze aus der Praxis:
 * - Einspeisung (Hauptschalter/SLS, ÜSS) oben links
 * - jeder FI mit seinen nachgeschalteten LS/AFDD als zusammenhängende Gruppe,
 *   eine Gruppe wird nur dann auf mehrere Reihen verteilt, wenn sie breiter als eine Reihe ist
 * - danach FI/LS-Kombis, dann Sonstiges (Schütze, Klingeltrafo, Zeitschaltuhr)
 *
 * Positionen werden in TE ab dem linken Rand der Reihe gespeichert (`placement.slot`).
 */
import type { Device, Enclosure, PlanDocument } from './plan.js';
import { ENCLOSURE_SERIES, makeEnclosure, TE_PER_FIELD } from './catalog.js';

const INFEED_KINDS = new Set(['main_switch', 'sls', 'spd']);
const OTHER_KINDS = new Set(['contactor', 'bell_transformer', 'timer', 'terminal', 'other']);

/** ID-Erzeugung, funktioniert auch in unsicheren Kontexten (http im LAN) */
export function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c?.randomUUID) {
    try { return c.randomUUID(); } catch { /* unsicherer Kontext */ }
  }
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** TE je Feld (eigene Hutschienen je Feld) */
export function fieldTe(e: Enclosure): number {
  return e.tePerRow / Math.max(1, e.fields);
}

/**
 * Nächste gültige Position ab cursor: ein Gerät darf nicht über eine Feldgrenze ragen,
 * sonst rückt es an den Anfang des nächsten Feldes.
 */
export function slotFor(cursor: number, width: number, perField: number): number {
  if (width > perField) return cursor;
  const f1 = Math.floor(cursor / perField + 1e-9);
  const f2 = Math.floor((cursor + width) / perField - 1e-9);
  return f1 === f2 ? cursor : Math.ceil(cursor / perField - 1e-9) * perField;
}

/** Positionen einer Reihe (in Reihenfolge) berechnen; liefert Slots und das Reihenende */
export function packRowSlots(widths: number[], perField: number): { slots: number[]; end: number } {
  let cur = 0;
  const slots = widths.map((w) => {
    const s = slotFor(cur, w, perField);
    cur = s + w;
    return s;
  });
  return { slots, end: cur };
}

export function usedTe(devices: Device[]): number {
  return devices.reduce((s, d) => s + d.teWidth, 0);
}

/** Benötigte Kapazität inkl. Reserve, auf ganze TE gerundet */
export function requiredTeWithReserve(plan: PlanDocument): number {
  return Math.ceil(usedTe(plan.devices) * (1 + plan.reservePercent / 100));
}

/** Logische Gruppen in der Reihenfolge der automatischen Anordnung */
export function deviceGroups(devices: Device[]): Device[][] {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const rcds = devices.filter((d) => d.kind === 'rcd');
  const rcdIds = new Set(rcds.map((r) => r.id));
  const infeed = devices.filter((d) => INFEED_KINDS.has(d.kind));
  const groups: Device[][] = [];
  if (infeed.length) {
    // Hauptschalter/SLS vor ÜSS
    groups.push([...infeed].sort((a, b) => (a.kind === 'spd' ? 1 : 0) - (b.kind === 'spd' ? 1 : 0)));
  }
  for (const rcd of rcds) {
    groups.push([rcd, ...devices.filter((d) => d.upstreamId === rcd.id && d.kind !== 'rcd')]);
  }
  const done = new Set(groups.flat().map((d) => d.id));
  const loose = devices.filter((d) => !done.has(d.id) && !OTHER_KINDS.has(d.kind));
  for (const d of loose) {
    // LS ohne FI (oder mit unbekanntem FI) einzeln
    if (d.upstreamId && rcdIds.has(d.upstreamId) && byId.has(d.upstreamId)) continue;
    groups.push([d]);
  }
  const others = devices.filter((d) => !done.has(d.id) && OTHER_KINDS.has(d.kind));
  if (others.length) groups.push(others);
  return groups;
}

export interface LayoutResult {
  devices: Device[];
  /** Geräte, die nicht mehr in den Schrank passen (Reihe ≥ rows) */
  overflowIds: string[];
  rowsUsed: number;
}

/** Ordnet alle Geräte neu an (überschreibt manuelle Positionen). */
export function autoLayout(devices: Device[], enclosure: Enclosure): LayoutResult {
  const cap = enclosure.tePerRow;
  const pf = fieldTe(enclosure);
  const placed = new Map<string, { row: number; slot: number }>();
  let row = 0;
  let used = 0;
  const simulate = (start: number, g: Device[]) => g.reduce((cur, d) => slotFor(cur, d.teWidth, pf) + d.teWidth, start);
  const put = (d: Device) => {
    let s = slotFor(used, d.teWidth, pf);
    if (s + d.teWidth > cap + 1e-9 && used > 0) {
      row++;
      s = 0;
    }
    placed.set(d.id, { row, slot: s });
    used = s + d.teWidth;
  };
  for (const g of deviceGroups(devices)) {
    if (used > 0 && simulate(used, g) > cap + 1e-9 && simulate(0, g) <= cap + 1e-9) {
      row++;
      used = 0;
    }
    g.forEach(put);
  }
  const out = devices.map((d) => ({ ...d, placement: placed.get(d.id) ?? { row: 0, slot: 0 } }));
  return finish(out, enclosure);
}

function finish(devices: Device[], enclosure: Enclosure): LayoutResult {
  const overflowIds = devices
    .filter((d) => d.placement && (d.placement.row >= enclosure.rows || d.placement.slot + d.teWidth > enclosure.tePerRow + 1e-9))
    .map((d) => d.id);
  const rowsUsed = devices.reduce((m, d) => Math.max(m, (d.placement?.row ?? 0) + 1), 0);
  return { devices, overflowIds, rowsUsed };
}

/** Reihen aus den Positionen bilden, je Reihe nach Position sortiert */
export function rowsOf(devices: Device[], rowCount: number): Device[][] {
  const maxRow = Math.max(rowCount - 1, ...devices.map((d) => d.placement?.row ?? 0));
  const rows: Device[][] = Array.from({ length: maxRow + 1 }, () => []);
  for (const d of devices) rows[d.placement?.row ?? 0]!.push(d);
  for (const r of rows) r.sort((a, b) => (a.placement?.slot ?? 0) - (b.placement?.slot ?? 0));
  return rows;
}

/** Schiebt die Geräte jeder Reihe lückenlos nach links (Slots neu berechnen) */
export function packRows(devices: Device[], rowCount: number, perField = Infinity): Device[] {
  const rows = rowsOf(devices, rowCount);
  const pos = new Map<string, { row: number; slot: number }>();
  rows.forEach((r, ri) => {
    const { slots } = packRowSlots(r.map((d) => d.teWidth), perField);
    r.forEach((d, i) => pos.set(d.id, { row: ri, slot: slots[i]! }));
  });
  return devices.map((d) => ({ ...d, placement: pos.get(d.id) }));
}

/**
 * Behält vorhandene (manuelle) Positionen bei und setzt nur neue Geräte:
 * möglichst direkt hinter das letzte Gerät derselben Gruppe, sonst in die erste
 * Reihe mit genug Platz, sonst in eine Überlaufreihe.
 */
export function ensureLayout(devices: Device[], enclosure: Enclosure): LayoutResult {
  const valid = new Set(devices.map((d) => d.id));
  const missing = devices.filter((d) => !d.placement);
  if (missing.length === devices.length) return autoLayout(devices, enclosure);
  const pf = fieldTe(enclosure);
  let current = packRows(devices.filter((d) => d.placement), enclosure.rows, pf);
  for (const d of missing) {
    const rows = rowsOf(current, enclosure.rows);
    // passt d an Index i in Reihe r?
    const fitsAt = (r: Device[], i: number) => {
      const w = r.map((x) => x.teWidth);
      w.splice(i, 0, d.teWidth);
      return packRowSlots(w, pf).end <= enclosure.tePerRow + 1e-9;
    };
    let target: { row: number; index: number } | null = null;
    const anchorId = d.upstreamId && valid.has(d.upstreamId) ? d.upstreamId : undefined;
    if (anchorId) {
      rows.forEach((r, ri) => {
        const lastIdx = r.reduce((li, x, i) => (x.id === anchorId || x.upstreamId === anchorId ? i : li), -1);
        if (lastIdx >= 0 && !target && ri < enclosure.rows && fitsAt(r, lastIdx + 1)) target = { row: ri, index: lastIdx + 1 };
      });
    }
    if (!target) {
      const ri = rows.findIndex((r, i) => i < enclosure.rows && fitsAt(r, r.length));
      target = ri >= 0 ? { row: ri, index: rows[ri]!.length } : { row: Math.max(enclosure.rows, rows.length), index: 0 };
    }
    current = insertAt(current, { ...d, placement: { row: 0, slot: 0 } }, target.row, target.index, enclosure.rows, pf);
  }
  // ursprüngliche Reihenfolge des Arrays erhalten (wichtig für Stückliste/Stromkreisliste)
  const byId = new Map(current.map((d) => [d.id, d]));
  return finish(devices.map((d) => byId.get(d.id)!), enclosure);
}

function insertAt(devices: Device[], dev: Device, row: number, index: number, rowCount: number, perField: number): Device[] {
  const rows = rowsOf(devices.filter((d) => d.id !== dev.id), Math.max(rowCount, row + 1));
  while (rows.length <= row) rows.push([]);
  const r = rows[row]!;
  r.splice(Math.max(0, Math.min(index, r.length)), 0, dev);
  const pos = new Map<string, { row: number; slot: number }>();
  rows.forEach((rr, ri) => {
    const { slots } = packRowSlots(rr.map((d) => d.teWidth), perField);
    rr.forEach((d, i) => pos.set(d.id, { row: ri, slot: slots[i]! }));
  });
  const all = devices.some((d) => d.id === dev.id) ? devices : [...devices, dev];
  return all.map((d) => ({ ...d, placement: pos.get(d.id) }));
}

/** Drag & Drop: Gerät an Position index in Reihe row verschieben */
export function moveDevice(devices: Device[], id: string, row: number, index: number, enclosure: Enclosure): LayoutResult {
  const dev = devices.find((d) => d.id === id);
  if (!dev) return finish(devices, enclosure);
  const moved = insertAt(devices, dev, row, index, enclosure.rows, fieldTe(enclosure));
  const byId = new Map(moved.map((d) => [d.id, d]));
  return finish(devices.map((d) => byId.get(d.id)!), enclosure);
}

export interface EnclosureSuggestion {
  enclosure: Enclosure;
  capacityTe: number;
}

/**
 * Schlägt den kleinsten passenden Schrank vor (gleiche Serie/Montageart),
 * so dass alle Gruppen inkl. Reserve hineinpassen. Bevorzugt gleiche Feldanzahl.
 */
export function suggestEnclosure(plan: PlanDocument, base?: Enclosure | null): EnclosureSuggestion | null {
  const series = ENCLOSURE_SERIES.find((s) => s.manufacturer === (base?.manufacturer ?? '') && s.series === (base?.series ?? 'Universal'))
    ?? ENCLOSURE_SERIES[0]!;
  const need = requiredTeWithReserve(plan);
  const candidates: Enclosure[] = [];
  for (let f = 1; f <= series.maxFields; f++) {
    for (let r = 1; r <= series.maxRows; r++) {
      candidates.push(makeEnclosure(f, r, { ...base, mounting: base?.mounting ?? series.mountings[0], ipRating: base?.ipRating ?? series.ipRating, manufacturer: series.manufacturer || undefined, series: series.series }));
    }
  }
  const fits = candidates.filter((e) => {
    if (e.rows * e.tePerRow < need) return false;
    const lay = autoLayout(plan.devices, e);
    // Reserve muss auch nach Gruppenumbrüchen noch vorhanden sein
    const freeTe = e.rows * e.tePerRow - usedTe(plan.devices);
    return lay.overflowIds.length === 0 && freeTe >= need - usedTe(plan.devices);
  });
  if (!fits.length) return null;
  // kleinste Kapazität, bei Gleichstand: gleiche Feldanzahl wie bisher, dann weniger Felder (schmaler)
  fits.sort((a, b) => {
    const ca = a.rows * a.tePerRow, cb = b.rows * b.tePerRow;
    if (ca !== cb) return ca - cb;
    const sa = base && a.fields === base.fields ? 0 : 1, sb = base && b.fields === base.fields ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return a.fields - b.fields;
  });
  const e = fits[0]!;
  return { enclosure: e, capacityTe: e.rows * e.tePerRow };
}

export { TE_PER_FIELD };

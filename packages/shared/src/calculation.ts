/**
 * Stückliste und Kalkulation (Etappe 3).
 *
 * Eingaben: Plandokument (was ist verbaut), Projektkalkulation (Faktor, Rabatt,
 * Zusatzpositionen …), Artikelstamm (EK, Montagezeit) und Kalkulationseinstellungen.
 * Ausgabe: Positionen mit EK/VK, Arbeitszeit und Summen.
 *
 * Läuft rein (ohne I/O). Die API rechnet damit und entfernt EK, Faktoren und Marge,
 * wenn der Benutzer das Recht `prices.purchase` nicht hat (siehe redactCalculation).
 */
import { z } from 'zod';
import { DEVICE_KINDS, DEVICE_KIND_LABELS, type Device, type DeviceKind, type PlanDocument } from './plan.js';
import { enclosureCapacityTe, enclosureLabel } from './catalog.js';
import { meterCabinetBom, meterCabinetDevices } from './meter.js';
import { rowsOf, usedTe } from './layout.js';
import {
  ACCESSORY_LABELS, deviceAttributes, findAccessoryArticle, findArticleForDevice, findArticleForEnclosure,
  type AccessoryKey, type Article, type ArticleAttributes,
} from './articles.js';

// ---------------------------------------------------------------------------
// Einstellungen und Projektkalkulation
// ---------------------------------------------------------------------------

/** Montage- und Verdrahtungszeit je Gerät in Minuten (ohne Artikelangabe) */
export const DEFAULT_LABOR_MINUTES: Record<DeviceKind, number> = {
  main_switch: 20, sls: 25, spd: 20, rcd: 15, mcb: 10, rcbo: 12, afdd: 15,
  contactor: 15, bell_transformer: 15, timer: 15, terminal: 3, other: 10,
};

export const LaborSettingsSchema = z.object({
  perDevice: z.object(Object.fromEntries(DEVICE_KINDS.map((k) => [k, z.number().min(0).max(1000).default(DEFAULT_LABOR_MINUTES[k])])) as
    Record<DeviceKind, z.ZodDefault<z.ZodNumber>>).default(DEFAULT_LABOR_MINUTES),
  /** Verteiler setzen/montieren: Grundzeit + je Feld */
  enclosureBase: z.number().min(0).max(10000).default(30),
  enclosurePerField: z.number().min(0).max(10000).default(20),
  /** Zuschlag je Feld bei Unterputz/Hohlwand (Ausschnitt, Einputzen) */
  flushPerField: z.number().min(0).max(10000).default(45),
  /** Abgehende Stromkreise einführen und anklemmen */
  perCircuit: z.number().min(0).max(1000).default(8),
  /** Prüfung und Dokumentation (DIN VDE 0100-600) */
  testingBase: z.number().min(0).max(10000).default(30),
  testingPerCircuit: z.number().min(0).max(1000).default(5),
});
export type LaborSettings = z.infer<typeof LaborSettingsSchema>;

export const ExtraItemSchema = z.object({
  id: z.string().min(1).max(64),
  articleId: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Bezeichnung fehlt').max(300),
  qty: z.number().min(0).max(100000),
  unit: z.string().trim().min(1).max(20).default('Stk'),
  /** EK je Einheit (nur mit EK-Recht sichtbar) */
  purchasePrice: z.number().min(0).max(10_000_000).optional(),
  /** fester VK je Einheit – hat Vorrang vor EK × Faktor */
  salesPrice: z.number().min(0).max(10_000_000).optional(),
  minutes: z.number().min(0).max(100000).optional(),
});
export type ExtraItem = z.infer<typeof ExtraItemSchema>;

export const LABOR_MODES = ['separate', 'included'] as const;
export const LABOR_MODE_LABELS = {
  separate: 'Arbeitszeit als eigene Position',
  included: 'Montage in die Einheitspreise einrechnen',
} as const;

export const ProjectCalcSchema = z.object({
  /** Projektfaktor (überschreibt Standard- und Warengruppenfaktor) */
  factor: z.number().min(0.1).max(20).optional(),
  /** Faktor je Warengruppe nur für dieses Projekt */
  groupFactors: z.record(z.string(), z.number().min(0.1).max(20)).default({}),
  discountPercent: z.number().min(0).max(100).default(0),
  laborMode: z.enum(LABOR_MODES).default('separate'),
  hourlyRate: z.number().min(0).max(1000).optional(),
  laborExtraMinutes: z.number().min(-100000).max(100000).default(0),
  autoAccessories: z.boolean().default(true),
  smallMaterial: z.boolean().default(true),
  /** Feste Artikelwahl je Stücklistenposition (Schlüssel = Positionsschlüssel) */
  articleChoice: z.record(z.string(), z.string().uuid()).default({}),
  items: z.array(ExtraItemSchema).max(300).default([]),
});
export type ProjectCalc = z.infer<typeof ProjectCalcSchema>;

/** Die Teile der Kalkulation, die nur mit EK-Recht gelesen/geschrieben werden dürfen */
export function redactProjectCalc(c: ProjectCalc): ProjectCalc {
  const { factor: _f, ...rest } = c;
  return { ...rest, groupFactors: {}, items: c.items.map(({ purchasePrice: _p, ...i }) => i) };
}

/** Übernimmt EK-geschützte Felder aus dem bisherigen Stand (für Benutzer ohne EK-Recht) */
export function mergeProtectedCalc(incoming: ProjectCalc, existing: ProjectCalc): ProjectCalc {
  const old = new Map(existing.items.map((i) => [i.id, i]));
  return {
    ...incoming,
    factor: existing.factor,
    groupFactors: existing.groupFactors,
    items: incoming.items.map((i) => {
      const { purchasePrice: _ignored, ...rest } = i;
      const prev = old.get(i.id);
      return prev?.purchasePrice !== undefined && (!prev.articleId || prev.articleId === i.articleId) ? { ...rest, purchasePrice: prev.purchasePrice } : rest;
    }),
  };
}

// ---------------------------------------------------------------------------
// Ergebnis
// ---------------------------------------------------------------------------

export type CalcPositionKind = 'device' | 'enclosure' | 'accessory' | 'small_material' | 'extra' | 'labor';

export interface CalcPosition {
  key: string;
  kind: CalcPositionKind;
  articleId?: string;
  /** true = Artikel automatisch gefunden (nicht fest gewählt) */
  articleAuto?: boolean;
  articleNumber?: string;
  manufacturer?: string;
  manufacturerNumber?: string;
  name: string;
  /** Kurzbeschreibung der Geräte, z. B. BMK „-F3 bis -F8" */
  detail?: string;
  qty: number;
  unit: string;
  /** EK je Einheit (nur intern) */
  purchasePrice?: number | null;
  factor?: number;
  /** VK je Einheit (bei „included" inkl. Montageanteil) */
  salesPrice: number | null;
  total: number;
  /** Montagezeit je Einheit in Minuten */
  minutes: number;
  priceDate?: string | null;
  warnings: string[];
}

export interface CalcLaborLine { label: string; minutes: number }

export interface CalculationResult {
  positions: CalcPosition[];
  labor: { minutes: number; hours: number; rate: number; total: number; mode: ProjectCalc['laborMode']; breakdown: CalcLaborLine[] };
  materialSales: number;
  laborTotal: number;
  subtotal: number;
  discountPercent: number;
  discount: number;
  net: number;
  vatPercent: number;
  vat: number;
  gross: number;
  /** nur intern */
  materialPurchase?: number;
  materialMargin?: number;
  /** alle Positionen mit Preis? */
  complete: boolean;
  warnings: string[];
}

export interface CalcContext {
  articles: (Article & { purchasePrice?: number | null })[];
  /** Faktor je Warengruppen-ID aus dem Stamm */
  groupFactors: Record<string, number | null | undefined>;
  settings: {
    defaultFactor: number; hourlyRate: number; vatPercent: number; priceMaxAgeDays: number;
    smallMaterialPercent: number; labor: LaborSettings;
  };
  /** Stichtag für die Preisalter-Prüfung (ISO-Datum) */
  today?: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const ACTIVE_CIRCUIT_KINDS: DeviceKind[] = ['mcb', 'rcbo', 'afdd'];

export function deviceDescription(d: Device): string {
  const a = deviceAttributes(d);
  const A = d.ratedCurrent;
  switch (d.kind) {
    case 'mcb': return `Leitungsschutzschalter ${a.characteristic}${A ?? ''}, ${d.poles}-polig`;
    case 'rcbo': return `FI/LS-Schalter ${a.characteristic}${A ?? ''}, ${a.residualCurrentMa} mA, Typ ${a.rcdType}`;
    case 'afdd': return `Brandschutzschalter (AFDD) ${a.characteristic}${A ?? ''}`;
    case 'rcd': return `FI-Schutzschalter ${A ?? 40} A / ${a.residualCurrentMa} mA, Typ ${a.rcdType}, ${d.poles}-polig`;
    case 'main_switch': return `Hauptschalter ${A ?? 63} A, ${d.poles}-polig`;
    case 'sls': return `SLS-Schalter E${A ?? 35}, ${d.poles}-polig`;
    case 'spd': return `Überspannungsschutz Typ ${a.spdType}, ${d.poles}-polig`;
    case 'contactor': return `Installationsschütz ${A ?? 20} A, ${d.poles}-polig`;
    default: return d.label ? `${DEVICE_KIND_LABELS[d.kind]} „${d.label}"` : DEVICE_KIND_LABELS[d.kind];
  }
}

/** Positionsschlüssel: gleiche Geräte (Typ + Merkmale) landen in einer Position */
export function devicePositionKey(d: Device): string {
  if (d.articleId) return `art:${d.articleId}`;
  const a: ArticleAttributes = deviceAttributes(d);
  const parts = Object.entries(a).filter(([, v]) => v !== undefined).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => `${k}=${v}`);
  const label = ['other', 'terminal', 'timer', 'bell_transformer'].includes(d.kind) ? `|${d.label.trim().toLowerCase()}` : '';
  return `dev:${d.kind}|${parts.join(',')}${label}`;
}

function bmkRange(devs: Device[]): string | undefined {
  const b = devs.map((d) => d.circuit?.bmk).filter(Boolean) as string[];
  if (!b.length) return undefined;
  if (b.length <= 4) return b.join(', ');
  return `${b.slice(0, 3).join(', ')} … ${b[b.length - 1]}`;
}

function daysBetween(a: string, b: string): number {
  return Math.floor((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

export function calculate(plan: PlanDocument, calcIn: Partial<ProjectCalc>, ctx: CalcContext): CalculationResult {
  const calc = ProjectCalcSchema.parse(calcIn ?? {});
  const s = ctx.settings;
  const today = ctx.today ?? new Date().toISOString().slice(0, 10);
  const byId = new Map(ctx.articles.map((a) => [a.id, a]));
  const rate = calc.hourlyRate ?? s.hourlyRate;
  const warnings: string[] = [];
  const positions: CalcPosition[] = [];

  const factorFor = (groupId: string | null | undefined): number =>
    (groupId ? calc.groupFactors[groupId] : undefined) ?? calc.factor ?? (groupId ? ctx.groupFactors[groupId] ?? undefined : undefined) ?? s.defaultFactor;

  /** Artikelpreis + Prüfungen auf eine Position anwenden */
  function priced(p: Omit<CalcPosition, 'salesPrice' | 'total' | 'warnings' | 'minutes'> & { minutes?: number }, art: CalcContext['articles'][number] | undefined, defaultMinutes: number): CalcPosition {
    const pos: CalcPosition = { ...p, salesPrice: null, total: 0, minutes: defaultMinutes, warnings: [] };
    if (!art) {
      pos.warnings.push('Kein passender Artikel im Artikelstamm – Preis fehlt.');
      return pos;
    }
    pos.articleId = art.id;
    pos.articleNumber = art.number || undefined;
    pos.manufacturer = art.manufacturer || undefined;
    pos.manufacturerNumber = art.manufacturerNumber || undefined;
    pos.name = art.name || pos.name;
    pos.priceDate = art.priceDate;
    if (art.mountingMinutes != null) pos.minutes = art.mountingMinutes;
    if (art.purchasePrice == null) {
      pos.warnings.push('Kein EK beim Artikel hinterlegt.');
      return pos;
    }
    const ek = art.purchasePrice / (art.priceUnit || 1);
    pos.purchasePrice = round2(ek);
    pos.factor = factorFor(art.groupId);
    pos.salesPrice = round2(ek * pos.factor);
    if (!art.priceDate) pos.warnings.push('Preisstand unbekannt.');
    else if (daysBetween(art.priceDate, today) > s.priceMaxAgeDays) pos.warnings.push(`Preisstand ${art.priceDate} ist älter als ${s.priceMaxAgeDays} Tage.`);
    return pos;
  }

  // --- Schrank ---------------------------------------------------------------
  const enc = plan.enclosure;
  let enclosureMinutes = 0;
  let meterMinutes = 0;
  const mc = plan.distributionType === 'zs' ? plan.meterCabinet : undefined;
  if (mc) {
    // Zählerschrank: Gehäuse, Zählerplätze, Felder als Bauteile; der Verteilerteil steckt darin
    for (const b of meterCabinetBom(mc)) {
      const key = `zs:${b.key}`;
      const chosen = (b.key === 'zs_cabinet' ? enc?.articleId : undefined) ?? calc.articleChoice[key];
      const art = chosen ? byId.get(chosen) : findAccessoryArticle(b.key, ctx.articles, b.attributes);
      const p = priced({ key, kind: b.key === 'zs_cabinet' ? 'enclosure' : 'accessory', name: b.name, qty: b.qty, unit: 'Stk', articleAuto: !chosen }, art, 0);
      p.minutes = 0;
      meterMinutes += b.minutes * b.qty;
      positions.push(p);
    }
    if (!mc.fields.length) warnings.push('Zählerschrank ohne Felder.');
  } else if (enc) {
    enclosureMinutes = s.labor.enclosureBase + s.labor.enclosurePerField * enc.fields + (enc.mounting === 'AP' ? 0 : s.labor.flushPerField * enc.fields);
    const chosen = enc.articleId ?? calc.articleChoice['enclosure'];
    const art = chosen ? byId.get(chosen) : findArticleForEnclosure(enc, ctx.articles);
    const p = priced({ key: 'enclosure', kind: 'enclosure', name: `Verteiler ${enclosureLabel(enc)}`, qty: 1, unit: 'Stk', articleAuto: !chosen }, art, 0);
    p.minutes = enclosureMinutes; // Verteilermontage hängt an der Feldzahl, nicht am Artikel
    positions.push(p);
  } else {
    warnings.push('Kein Verteilerschrank gewählt.');
  }

  // --- Geräte ----------------------------------------------------------------
  const ordered = [...(mc ? meterCabinetDevices(mc) : []), ...(enc ? rowsOf(plan.devices, enc.rows).flat() : plan.devices)];
  const groups = new Map<string, Device[]>();
  for (const d of ordered) {
    const k = devicePositionKey(d);
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  for (const [key, devs] of groups) {
    const d0 = devs[0]!;
    const chosen = d0.articleId ?? calc.articleChoice[key];
    const art = chosen ? byId.get(chosen) : findArticleForDevice(d0, ctx.articles);
    const p = priced({ key, kind: 'device', name: deviceDescription(d0), detail: bmkRange(devs), qty: devs.length, unit: 'Stk', articleAuto: !chosen }, art, s.labor.perDevice[d0.kind]);
    if (chosen && !art) p.warnings.unshift('Gewählter Artikel existiert nicht mehr.');
    positions.push(p);
  }

  // --- Zubehör ---------------------------------------------------------------
  const circuits = plan.devices.filter((d) => ACTIVE_CIRCUIT_KINDS.includes(d.kind)).length;
  if (calc.autoAccessories && enc) {
    const rows = rowsOf(plan.devices, enc.rows);
    const busbars = rows.reduce((n, r) => (r.some((d) => ['rcd', 'mcb', 'rcbo', 'afdd'].includes(d.kind)) ? n + Math.ceil(usedTe(r) / 12) : n), 0);
    const free = Math.max(0, enclosureCapacityTe(enc) - usedTe(plan.devices));
    const qty: Partial<Record<AccessoryKey, number>> = {
      busbar_3p: busbars,
      blank_strip: Math.ceil(free / 12),
      terminal_n: circuits,
      terminal_pe: circuits,
      feed_terminals: plan.devices.length ? 1 : 0,
    };
    for (const k of Object.keys(qty) as AccessoryKey[]) {
      if (!qty[k]) continue;
      const key = `acc:${k}`;
      const chosen = calc.articleChoice[key];
      const art = chosen ? byId.get(chosen) : findAccessoryArticle(k, ctx.articles);
      positions.push(priced({ key, kind: 'accessory', name: ACCESSORY_LABELS[k], qty: qty[k], unit: 'Stk', articleAuto: !chosen }, art, 0));
    }
  }

  // --- Zusatzpositionen ------------------------------------------------------
  for (const it of calc.items) {
    const art = it.articleId ? byId.get(it.articleId) : undefined;
    const p = art
      ? priced({ key: `item:${it.id}`, kind: 'extra', name: it.name, qty: it.qty, unit: it.unit, articleAuto: false }, art, it.minutes ?? 0)
      : { key: `item:${it.id}`, kind: 'extra' as const, name: it.name, qty: it.qty, unit: it.unit, salesPrice: null, total: 0, minutes: it.minutes ?? 0, warnings: [] as string[] };
    if (!art) {
      p.name = it.name;
      if (it.purchasePrice !== undefined) {
        p.purchasePrice = it.purchasePrice;
        p.factor = factorFor(null);
        p.salesPrice = round2(it.purchasePrice * p.factor);
      }
    } else {
      p.name = it.name || p.name;
    }
    if (it.minutes !== undefined) p.minutes = it.minutes;
    if (it.salesPrice !== undefined) p.salesPrice = it.salesPrice;
    if (p.salesPrice === null && !p.warnings.length) p.warnings.push('Kein Preis angegeben.');
    positions.push(p);
  }

  // --- Kleinmaterial ---------------------------------------------------------
  const materialEk = () => positions.reduce((n, p) => n + (p.purchasePrice ?? 0) * p.qty, 0);
  if (calc.smallMaterial && s.smallMaterialPercent > 0 && positions.length) {
    const ek = round2(materialEk() * s.smallMaterialPercent / 100);
    const f = factorFor(null);
    positions.push({
      key: 'small_material', kind: 'small_material', name: 'Kleinmaterial (Aderendhülsen, Brücken, Beschriftung, Kabelbinder)',
      detail: `${s.smallMaterialPercent} % vom Material-EK`, qty: 1, unit: 'psch', purchasePrice: ek, factor: f,
      salesPrice: round2(ek * f), total: 0, minutes: 0, warnings: [],
    });
  }

  // --- Arbeitszeit -----------------------------------------------------------
  const deviceMinutes = positions.filter((p) => p.kind === 'device').reduce((n, p) => n + p.minutes * p.qty, 0);
  const accMinutes = positions.filter((p) => p.kind === 'accessory' || p.kind === 'extra').reduce((n, p) => n + p.minutes * p.qty, 0);
  const circuitMinutes = circuits * s.labor.perCircuit;
  const testingMinutes = plan.devices.length ? s.labor.testingBase + circuits * s.labor.testingPerCircuit : 0;
  const breakdown: CalcLaborLine[] = [
    { label: 'Verteiler setzen und montieren', minutes: enclosureMinutes },
    { label: 'Zählerschrank setzen, Zählerplätze und Hauptleitungen anschließen', minutes: meterMinutes },
    { label: 'Geräte montieren und verdrahten', minutes: deviceMinutes },
    { label: `${circuits} Stromkreise einführen und anschließen`, minutes: circuitMinutes },
    { label: 'Zubehör und Zusatzpositionen', minutes: accMinutes },
    { label: 'Prüfung und Dokumentation (DIN VDE 0100-600)', minutes: testingMinutes },
    { label: 'Zuschlag/Abzug Projekt', minutes: calc.laborExtraMinutes },
  ].filter((l) => l.minutes !== 0);
  const totalMinutes = Math.max(0, breakdown.reduce((n, l) => n + l.minutes, 0));
  // auf Viertelstunden aufrunden
  const hours = Math.ceil(totalMinutes / 15) / 4;

  if (calc.laborMode === 'included') {
    // Montageanteil in die Einheitspreise der Positionen mit eigener Zeit
    for (const p of positions) {
      if (!p.minutes || p.salesPrice === null) continue;
      p.salesPrice = round2(p.salesPrice + p.minutes * rate / 60);
    }
    // Zeiten von Positionen ohne Preis gehen nicht verloren, sondern in die Arbeitsposition
    const unpriced = positions.filter((p) => p.salesPrice === null).reduce((n, p) => n + p.minutes * p.qty, 0);
    const rest = circuitMinutes + testingMinutes + calc.laborExtraMinutes + unpriced;
    if (rest > 0) {
      const h = Math.ceil(rest / 15) / 4;
      positions.push({
        key: 'labor', kind: 'labor', name: 'Anschluss der Stromkreise, Prüfung und Dokumentation (DIN VDE 0100-600)',
        qty: h, unit: 'Std', salesPrice: rate, total: 0, minutes: 0, warnings: [],
      });
    }
  } else if (hours > 0) {
    positions.push({
      key: 'labor', kind: 'labor', name: 'Montage, Verdrahtung, Prüfung und Dokumentation des Verteilers',
      detail: breakdown.map((l) => `${l.label}: ${Math.round(l.minutes)} min`).join(' · '),
      qty: hours, unit: 'Std', salesPrice: rate, total: 0, minutes: 0, warnings: [],
    });
  }

  for (const p of positions) p.total = p.salesPrice === null ? 0 : round2(p.salesPrice * p.qty);

  const laborTotal = round2(positions.filter((p) => p.kind === 'labor').reduce((n, p) => n + p.total, 0));
  const materialSales = round2(positions.filter((p) => p.kind !== 'labor').reduce((n, p) => n + p.total, 0));
  const subtotal = round2(materialSales + laborTotal);
  const discount = round2(subtotal * calc.discountPercent / 100);
  const net = round2(subtotal - discount);
  const vat = round2(net * s.vatPercent / 100);
  const materialPurchase = round2(materialEk());
  const missing = positions.filter((p) => p.salesPrice === null);
  if (missing.length) warnings.push(`${missing.length} Position(en) ohne Preis – die Summe ist unvollständig.`);
  const old = positions.filter((p) => p.warnings.some((w) => w.startsWith('Preisstand') && w.includes('älter')));
  if (old.length) warnings.push(`${old.length} Position(en) mit veraltetem Preisstand.`);

  return {
    positions,
    labor: { minutes: totalMinutes, hours, rate, total: round2(hours * rate), mode: calc.laborMode, breakdown },
    materialSales, laborTotal, subtotal, discountPercent: calc.discountPercent, discount, net,
    vatPercent: s.vatPercent, vat, gross: round2(net + vat),
    materialPurchase,
    materialMargin: round2(materialSales - materialPurchase),
    complete: missing.length === 0,
    warnings,
  };
}

/** Entfernt EK, Faktoren und Marge (für Benutzer ohne EK-Recht und für Kunden) */
export function redactCalculation(r: CalculationResult): CalculationResult {
  const { materialPurchase: _a, materialMargin: _b, ...rest } = r;
  return {
    ...rest,
    positions: r.positions.map(({ purchasePrice: _p, factor: _f, ...p }) => ({
      ...p,
      warnings: p.warnings.filter((w) => !w.includes('EK')),
    })),
  };
}

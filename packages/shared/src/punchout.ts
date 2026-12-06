/**
 * Shop-Anbindung an Großhändler: IDS-Connect 2.5 (Warenkorb-XML) und OCI (NEW_ITEM-Felder).
 *
 * - Shop-Einstellungen je Großhändler
 * - Warenkorb aus dem Projekt an den Shop senden (IDS „WKS")
 * - Warenkorb aus dem Shop empfangen (IDS „WKE", OCI) – robust gegen falsch deklarierte
 *   Zeichensätze und unsaubere XML-Köpfe, wie sie bei einigen Shops vorkommen
 * - Großhändlervergleich über die Stückliste
 */
import { z } from 'zod';
import { XMLParser } from 'fast-xml-parser';
import { isGtin } from './datanorm.js';

export const SHOP_TYPES = ['none', 'ids', 'oci'] as const;
export type ShopType = (typeof SHOP_TYPES)[number];
export const SHOP_TYPE_LABELS: Record<ShopType, string> = { none: 'keine', ids: 'IDS-Connect', oci: 'OCI' };

export const IDS_VERSIONS = ['2.5', '2.4', '2.3', '2.2', '2.1', '2.0'] as const;
export const IDS_NAMESPACE = 'http://www.itek.de/Shop-Anbindung/Warenkorb/';

export const PUNCHOUT_ACTIONS = ['WKE', 'WKS', 'ADL', 'OCI'] as const;
export type PunchoutAction = (typeof PUNCHOUT_ACTIONS)[number];
export const PUNCHOUT_ACTION_LABELS: Record<PunchoutAction, string> = {
  WKE: 'Shop öffnen (Warenkorb zurückholen)',
  WKS: 'Warenkorb an den Shop senden',
  ADL: 'Artikel im Shop anzeigen',
  OCI: 'Shop öffnen (OCI)',
};

const DEFAULT_OCI_FIELDS = '~OkCode=ADDI\n~TARGET=_top\n~CALLER=CTLG';

export const ShopConfigInputSchema = z.object({
  shopType: z.enum(SHOP_TYPES).default('none'),
  shopUrl: z.string().trim().max(500).refine((v) => v === '' || /^https:\/\/[^\s]+$/i.test(v), 'Die Shop-Adresse muss mit https:// beginnen.').default(''),
  shopUser: z.string().trim().max(120).default(''),
  /** undefined = unverändert, '' = löschen */
  shopPassword: z.string().max(200).optional(),
  idsVersion: z.enum(IDS_VERSIONS).default('2.5'),
  /** OCI: zusätzliche Felder „Name=Wert", eine Zeile je Feld; {USER}/{PASSWORD}/{CUSTOMER} werden ersetzt */
  ociFields: z.string().max(4000).default(DEFAULT_OCI_FIELDS),
});
export type ShopConfigInput = z.infer<typeof ShopConfigInputSchema>;

export interface ShopConfig extends Omit<ShopConfigInput, 'shopPassword'> {
  hasPassword: boolean;
  /** Kundennummer aus den Stammdaten (IDS: kndnr) */
  customerNumber: string;
  /** Rücksprungadresse, falls PUBLIC_URL gesetzt ist */
  hookBase: string | null;
}

export const PunchoutStartSchema = z.object({
  action: z.enum(PUNCHOUT_ACTIONS),
  projectId: z.string().uuid().optional(),
  /** ADL: Artikelnummer des Händlers */
  articleNumber: z.string().trim().max(40).optional(),
});
export type PunchoutStart = z.infer<typeof PunchoutStartSchema>;

/** Formular, das der Browser per POST an den Shop schickt (Zugangsdaten bleiben nicht im Browser gespeichert). */
export interface PunchoutForm {
  id: string | null;
  url: string;
  method: 'post' | 'get';
  enctype: 'multipart/form-data' | 'application/x-www-form-urlencoded';
  fields: { name: string; value: string; multiline?: boolean }[];
  itemCount: number;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Warenkorb
// ---------------------------------------------------------------------------

export interface CartItem {
  /** Artikelnummer des Händlers */
  number: string;
  ean: string;
  manufacturerNumber: string;
  name: string;
  longText: string;
  qty: number;
  unit: string;
  /** Netto-EK je Preiseinheit (priceBasis) */
  netPrice: number | null;
  priceBasis: number;
  /** Angebotspreis, falls der Shop ihn liefert */
  offerPrice: number | null;
  vat: number | null;
  note: string;
  error: string;
}

export interface ParsedCart {
  format: 'ids' | 'oci';
  version: string;
  /** IDS: true bei „Warenkorbrückgabe mit Bestellung" – der Händler hat bereits eine Bestellung erhalten */
  ordered: boolean;
  kommission: string;
  currency: string;
  items: CartItem[];
  warnings: string[];
}

/** Netto-EK je Mengeneinheit */
export function cartItemUnitPrice(i: Pick<CartItem, 'netPrice' | 'priceBasis'>): number | null {
  if (i.netPrice == null) return null;
  return Math.round((i.netPrice / (i.priceBasis || 1)) * 10000) / 10000;
}

// Mengeneinheiten (UN/ECE Rec. 20, wie in IDS-Connect verwendet) ↔ eigene Einheiten
const QU_TO_UNIT: Record<string, string> = {
  PCE: 'Stk', C62: 'Stk', EA: 'Stk', MTR: 'm', CMT: 'cm', MMT: 'mm', KTM: 'km', MTK: 'm²', CMK: 'cm²', MTQ: 'm³', CMQ: 'cm³',
  PR: 'Paar', SET: 'Satz', KGM: 'kg', GRM: 'g', TNE: 't', LTR: 'l', HLT: 'hl', DZN: 'Dtzd', RO: 'Rolle', PK: 'Pck', CT: 'Krt',
};
const UNIT_TO_QU: Record<string, string> = {
  stk: 'PCE', 'stück': 'PCE', st: 'PCE', stck: 'PCE', pce: 'PCE', m: 'MTR', meter: 'MTR', cm: 'CMT', mm: 'MMT', km: 'KTM',
  'm²': 'MTK', qm: 'MTK', 'm2': 'MTK', 'm³': 'MTQ', cbm: 'MTQ', paar: 'PR', satz: 'SET', set: 'SET', kg: 'KGM', g: 'GRM',
  t: 'TNE', l: 'LTR', liter: 'LTR', dtzd: 'DZN', rolle: 'RO', pck: 'PK', pak: 'PK', krt: 'CT',
};
export function quToUnit(qu: string): string {
  const t = qu.trim();
  return QU_TO_UNIT[t.toUpperCase()] ?? (t || 'Stk');
}
export function unitToQu(unit: string): string {
  return UNIT_TO_QU[unit.trim().toLowerCase()] ?? 'PCE';
}

/** Zahl aus „12.5", „12,5" oder „1.234,56" */
export function parseLooseNumber(v: unknown): number | null {
  if (v == null) return null;
  let s = String(v).trim().replace(/\s/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Zeichensatz und Formulardaten (roh, damit falsch deklarierte Zeichensätze erkennbar bleiben)
// ---------------------------------------------------------------------------

/** UTF-8, sonst Windows-1252 (deckt ISO-8859-1 ab) */
export function decodeShopBytes(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'windows-1252' } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''), encoding: 'utf-8' };
  } catch { /* kein gültiges UTF-8 */ }
  return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
}

function percentDecodeBytes(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x2b) out.push(0x20);
    else if (c === 0x25 && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3))) { out.push(Number.parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else if (c < 0x80) out.push(c);
    else out.push(...new TextEncoder().encode(s[i]!));
  }
  return Uint8Array.from(out);
}

export type RawFields = Map<string, Uint8Array[]>;

function addField(m: RawFields, name: string, v: Uint8Array) {
  const list = m.get(name);
  if (list) list.push(v); else m.set(name, [v]);
}

/** application/x-www-form-urlencoded → Feldname → Rohbytes */
export function parseUrlEncodedRaw(body: Uint8Array): RawFields {
  const text = new TextDecoder('latin1').decode(body);
  const m: RawFields = new Map();
  for (const part of text.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const name = decodeShopBytes(percentDecodeBytes(eq < 0 ? part : part.slice(0, eq))).text;
    addField(m, name, percentDecodeBytes(eq < 0 ? '' : part.slice(eq + 1)));
  }
  return m;
}

function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from: number): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** multipart/form-data → Feldname → Rohbytes (auch Datei-Teile, manche Shops senden den Warenkorb als Datei) */
export function parseMultipartRaw(body: Uint8Array, contentType: string): RawFields {
  const bm = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!bm) throw new Error('multipart ohne boundary');
  const boundary = new TextEncoder().encode(`--${bm[1] ?? bm[2]}`);
  const crlf2 = Uint8Array.from([13, 10, 13, 10]);
  const m: RawFields = new Map();
  let pos = indexOfBytes(body, boundary, 0);
  while (pos >= 0) {
    let start = pos + boundary.length;
    if (body[start] === 45 && body[start + 1] === 45) break; // abschließendes „--"
    if (body[start] === 13 && body[start + 1] === 10) start += 2;
    const next = indexOfBytes(body, boundary, start);
    if (next < 0) break;
    const headEnd = indexOfBytes(body, crlf2, start);
    if (headEnd >= 0 && headEnd < next) {
      const head = new TextDecoder('latin1').decode(body.subarray(start, headEnd));
      const name = /content-disposition:[^\r\n]*?\bname=(?:"([^"]*)"|([^;\s\r\n]+))/i.exec(head);
      let end = next;
      if (body[end - 2] === 13 && body[end - 1] === 10) end -= 2;
      if (name) addField(m, decodeShopBytes(new TextEncoder().encode(name[1] ?? name[2] ?? '')).text, body.subarray(headEnd + 4, end));
    }
    pos = next;
  }
  return m;
}

/** Feld als Text (erstes Vorkommen); Groß-/Kleinschreibung des Namens egal */
export function rawField(m: RawFields, name: string): string | undefined {
  for (const [k, v] of m) if (k.toLowerCase() === name.toLowerCase()) return decodeShopBytes(v[0]!).text;
  return undefined;
}

// ---------------------------------------------------------------------------
// IDS-Connect: Warenkorb lesen
// ---------------------------------------------------------------------------

/** Setzt fehlende Anführungszeichen in XML-Deklaration und Wurzelelement (kommt bei einigen Shops vor). */
export function repairXmlHead(xml: string): string {
  let s = xml.replace(/^﻿/, '').trimStart();
  const quote = (tag: string) => tag.replace(/(\s[\w:.-]+)\s*=\s*([^\s"'>?]+)/g, '$1="$2"');
  s = s.replace(/^<\?xml[^>]*\?>/, quote);
  s = s.replace(/<(?![?!])[^>]+>/, quote);
  return s;
}

const text = (v: unknown): string => {
  if (v == null) return '';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '#text' in o ? String(o['#text']).trim() : '';
  }
  return String(v).trim();
};
const arr = <T>(v: T | T[] | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Liest einen IDS-Warenkorb (warenkorb_empfangen). Wirft bei unbrauchbaren Daten. */
export function parseIdsCart(xml: string): ParsedCart {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Der Warenkorb enthält eine DOCTYPE-Deklaration und wird aus Sicherheitsgründen abgelehnt.');
  const parser = new XMLParser({
    removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, trimValues: true, ignoreDeclaration: true,
    processEntities: true, htmlEntities: false,
    isArray: (name) => name === 'Order' || name === 'OrderItem',
  });
  let doc: Record<string, any>;
  try { doc = parser.parse(repairXmlHead(xml), true) as Record<string, any>; }
  catch (e) { throw new Error(`Der Warenkorb ist kein gültiges XML: ${(e as Error).message}`); }
  const root = doc.Warenkorb;
  if (!root || typeof root !== 'object') throw new Error('Kein IDS-Warenkorb (Element „Warenkorb" fehlt).');
  const info = root.WarenkorbInfo ?? {};
  const warnings: string[] = [];
  const rkz = text(info.RueckgabeKZ).toLowerCase();
  const orders = arr(root.Order) as Record<string, any>[];
  if (orders.length > 1) warnings.push(`Der Warenkorb enthält ${orders.length} Bestellungen – alle Positionen werden zusammengefasst.`);
  const items: CartItem[] = [];
  let kommission = '', currency = '';
  for (const o of orders) {
    const oi = o.OrderInfo ?? {};
    kommission ||= text(oi.Kommission);
    currency ||= text(oi.Cur);
    for (const it of arr(o.OrderItem) as Record<string, any>[]) {
      const number = text(it.ArtNo);
      const qty = parseLooseNumber(text(it.Qty)) ?? 0;
      const basis = parseLooseNumber(text(it.PriceBasis));
      const ean = text(it.EAN);
      items.push({
        number, ean: isGtin(ean) ? ean : '', manufacturerNumber: text(it.ManufacturerID),
        name: text(it.Kurztext) || text(it.Langtext).slice(0, 100), longText: text(it.Langtext),
        qty, unit: quToUnit(text(it.QU)),
        netPrice: parseLooseNumber(text(it.NetPrice)), priceBasis: basis && basis > 0 ? basis : 1,
        offerPrice: parseLooseNumber(text(it.OfferPrice)), vat: parseLooseNumber(text(it.VAT)),
        note: text(it.Hinweis), error: [text(it.Fehlercode), text(it.Fehlertext)].filter(Boolean).join(' '),
      });
      if (!number) warnings.push(`Position ${items.length} ohne Artikelnummer.`);
    }
  }
  if (currency && currency.toUpperCase() !== 'EUR') warnings.push(`Währung ${currency} – Preise werden nicht umgerechnet.`);
  return {
    format: 'ids', version: text(info.Version), ordered: rkz.includes('bestellung'), kommission, currency: currency || 'EUR', items, warnings,
  };
}

// ---------------------------------------------------------------------------
// OCI: NEW_ITEM-Felder lesen
// ---------------------------------------------------------------------------

/** Liest OCI-Rückgabefelder (NEW_ITEM-…[n]). */
export function parseOciCart(fields: Map<string, string>): ParsedCart {
  const rows = new Map<number, Record<string, string>>();
  const longTexts = new Map<number, string>();
  for (const [rawKey, value] of fields) {
    const key = rawKey.toUpperCase();
    const lt = /^NEW_ITEM-LONGTEXT_(\d+):132\[\]$/.exec(key);
    if (lt) { const n = Number(lt[1]); longTexts.set(n, (longTexts.get(n) ?? '') + value); continue; }
    const m = /^NEW_ITEM-([A-Z_]+)\[(\d+)\]$/.exec(key);
    if (!m) continue;
    const n = Number(m[2]);
    const row = rows.get(n) ?? {};
    row[m[1]!] = value.trim();
    rows.set(n, row);
  }
  const warnings: string[] = [];
  const items: CartItem[] = [];
  let currency = '';
  for (const n of [...rows.keys()].sort((a, b) => a - b)) {
    const r = rows.get(n)!;
    const ext = r.EXT_PRODUCT_ID ?? '';
    const number = r.VENDORMAT || (isGtin(ext) ? '' : ext) || r.MANUFACTMAT || '';
    const basis = parseLooseNumber(r.PRICEUNIT);
    currency ||= r.CURRENCY ?? '';
    items.push({
      number, ean: isGtin(ext) ? ext : '', manufacturerNumber: r.MANUFACTMAT ?? '',
      name: r.DESCRIPTION ?? '', longText: longTexts.get(n)?.trim() ?? '',
      qty: parseLooseNumber(r.QUANTITY) ?? 0, unit: quToUnit(r.UNIT ?? ''),
      netPrice: parseLooseNumber(r.PRICE), priceBasis: basis && basis > 0 ? basis : 1, offerPrice: null,
      vat: null, note: r.LEADTIME ? `Lieferzeit ${r.LEADTIME} Tage` : '', error: '',
    });
    if (!number) warnings.push(`Position ${n} ohne Artikelnummer.`);
  }
  if (currency && currency.toUpperCase() !== 'EUR') warnings.push(`Währung ${currency} – Preise werden nicht umgerechnet.`);
  return { format: 'oci', version: '', ordered: false, kommission: '', currency: currency || 'EUR', items, warnings };
}

/** Erkennt das Format der Shop-Rückgabe anhand der Felder. */
export function parseShopReturn(fields: RawFields): ParsedCart {
  const wk = fields.get('warenkorb') ?? [...fields].find(([k]) => k.toLowerCase() === 'warenkorb')?.[1];
  if (wk?.length) {
    const { text: xml, encoding } = decodeShopBytes(wk[0]!);
    const cart = parseIdsCart(xml);
    const declared = /encoding\s*=\s*["']?([\w-]+)/i.exec(xml.slice(0, 200))?.[1]?.toLowerCase();
    if (declared && declared !== encoding && !(declared === 'iso-8859-1' && encoding === 'windows-1252')) {
      cart.warnings.push(`Zeichensatz laut Shop „${declared}", tatsächlich ${encoding} – automatisch korrigiert.`);
    }
    return cart;
  }
  const oci = new Map<string, string>();
  for (const [k, v] of fields) if (/^NEW_ITEM-/i.test(k)) oci.set(k, decodeShopBytes(v[0]!).text);
  if (oci.size) return parseOciCart(oci);
  throw new Error('Die Rückgabe des Shops enthält keinen Warenkorb (weder IDS „warenkorb" noch OCI „NEW_ITEM-…").');
}

// ---------------------------------------------------------------------------
// IDS-Connect: Warenkorb senden
// ---------------------------------------------------------------------------

export function xmlText(s: string, max?: number): string {
  // Steuerzeichen sind in XML 1.0 nicht erlaubt
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const cut = max ? [...clean].slice(0, max).join('') : clean;
  return cut.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface OutgoingCartItem {
  number: string;
  ean?: string;
  name: string;
  qty: number;
  unit: string;
}

/** Warenkorb im Format warenkorb_senden (IDS-Connect 2.x) */
export function buildIdsCart(opts: { items: OutgoingCartItem[]; kommission?: string; version?: string; now?: Date }): string {
  const now = opts.now ?? new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  const time = `${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
  const version = opts.version ?? '2.5';
  const l: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<Warenkorb xmlns="${IDS_NAMESPACE}">`,
    ' <WarenkorbInfo>',
    `  <Date>${date}</Date>`,
    `  <Time>${time}</Time>`,
    `  <Version>${xmlText(version)}</Version>`,
    ' </WarenkorbInfo>',
    ' <Order>',
    '  <OrderInfo>',
    '   <Cur>EUR</Cur>',
  ];
  if (opts.kommission) l.push(`   <Kommission>${xmlText(opts.kommission, 80)}</Kommission>`);
  l.push('  </OrderInfo>');
  for (const it of opts.items) {
    l.push('  <OrderItem>');
    if (it.ean && isGtin(it.ean)) l.push(`   <EAN>${it.ean}</EAN>`);
    l.push(`   <ArtNo>${xmlText(it.number, 15)}</ArtNo>`);
    l.push(`   <Qty>${(Math.round(it.qty * 100) / 100).toFixed(2)}</Qty>`);
    l.push(`   <QU>${unitToQu(it.unit)}</QU>`);
    if (it.name) l.push(`   <Kurztext>${xmlText(it.name, 100)}</Kurztext>`);
    l.push('  </OrderItem>');
  }
  l.push(' </Order>', '</Warenkorb>', '');
  return l.join('\r\n');
}

/** OCI-Zusatzfelder „Name=Wert" je Zeile; Platzhalter {USER}, {PASSWORD}, {CUSTOMER} */
export function parseOciFieldLines(lines: string, vars: Record<string, string>): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const line of lines.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const value = t.slice(eq + 1).replace(/\{(USER|PASSWORD|CUSTOMER)\}/g, (_, k: string) => vars[k] ?? '');
    out.push({ name: t.slice(0, eq).trim(), value });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Empfangener Warenkorb im System
// ---------------------------------------------------------------------------

export interface PunchoutCartLine extends CartItem {
  /** zugeordneter Großhändler-Artikel (über Artikelnummer, sonst EAN) */
  supplierArticleId: string | null;
  /** verknüpfter eigener Artikel */
  articleId: string | null;
  articleName: string | null;
  /** bisheriger Netto-EK je Einheit beim Händler */
  currentPrice: number | null;
  unitPrice: number | null;
}

export interface PunchoutDetail {
  id: string;
  supplierId: string;
  supplierName: string;
  projectId: string | null;
  projectName: string | null;
  action: PunchoutAction;
  status: 'offen' | 'empfangen' | 'uebernommen' | 'abgelaufen';
  createdAt: string;
  receivedAt: string | null;
  appliedAt: string | null;
  cart: ParsedCart | null;
  lines: PunchoutCartLine[];
}

export const PunchoutApplySchema = z.object({
  /** Preise beim Großhändler-Artikel speichern (Preisstand heute) */
  updatePrices: z.boolean().default(true),
  /** unbekannte Händler-Artikel anlegen */
  createSupplierArticles: z.boolean().default(true),
  /** Positionen als Zusatzpositionen in die Kalkulation dieses Projekts übernehmen */
  addToProjectId: z.string().uuid().nullable().default(null),
  /** nur diese Zeilen (Index); leer = alle */
  lines: z.array(z.number().int().min(0).max(5000)).max(5000).default([]),
});
export type PunchoutApply = z.infer<typeof PunchoutApplySchema>;

export interface PunchoutApplyResult {
  pricesUpdated: number;
  supplierArticlesCreated: number;
  itemsAdded: number;
  skipped: number;
}

// ---------------------------------------------------------------------------
// Großhändlervergleich
// ---------------------------------------------------------------------------

export interface ComparisonNeed {
  articleId: string;
  name: string;
  articleNumber: string;
  qty: number;
  unit: string;
  /** aktueller EK im Artikelstamm je Einheit */
  currentPrice: number | null;
}

export interface ComparisonOffer {
  articleId: string;
  supplierId: string;
  supplierArticleId: string;
  number: string;
  ean: string;
  name: string;
  unit: string;
  unitPrice: number | null;
  priceDate: string | null;
}

export interface ComparisonSupplierInfo { id: string; name: string; shopType: ShopType; customerNumber: string }

export interface SupplierComparison {
  suppliers: (ComparisonSupplierInfo & {
    /** Summe der Positionen mit Preis */
    total: number;
    /** Positionen mit Preis / gesamt */
    covered: number;
    /** Händler-Artikel ohne Preis oder ohne Zuordnung */
    missing: number;
    oldestPriceDate: string | null;
    cheapestCount: number;
  })[];
  lines: (ComparisonNeed & {
    offers: ComparisonOffer[];
    bestSupplierId: string | null;
    bestTotal: number | null;
  })[];
  needs: number;
  /** Summe bei Einkauf jeder Position beim günstigsten Händler */
  bestMix: { total: number; covered: number };
  /** Summe zum aktuellen EK im Artikelstamm */
  currentTotal: number;
  currentCovered: number;
  /** Stücklistenpositionen ohne Artikel aus dem Stamm (nicht vergleichbar) */
  unlinkedPositions: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function compareSuppliers(needs: ComparisonNeed[], offers: ComparisonOffer[], suppliers: ComparisonSupplierInfo[], unlinkedPositions = 0): SupplierComparison {
  const byArticle = new Map<string, ComparisonNeed>();
  for (const n of needs) {
    const ex = byArticle.get(n.articleId);
    if (ex) ex.qty += n.qty; else byArticle.set(n.articleId, { ...n });
  }
  // je Händler und Artikel nur das günstigste Angebot (ein Artikel kann mehreren Händlernummern zugeordnet sein)
  const offersByArticle = new Map<string, Map<string, ComparisonOffer>>();
  for (const o of offers) {
    const m = offersByArticle.get(o.articleId) ?? new Map<string, ComparisonOffer>();
    const prev = m.get(o.supplierId);
    if (!prev || (o.unitPrice != null && (prev.unitPrice == null || o.unitPrice < prev.unitPrice))) m.set(o.supplierId, o);
    offersByArticle.set(o.articleId, m);
  }
  const stats = new Map(suppliers.map((s) => [s.id, { ...s, total: 0, covered: 0, missing: 0, oldestPriceDate: null as string | null, cheapestCount: 0 }]));
  const lines: SupplierComparison['lines'] = [];
  let bestTotal = 0, bestCovered = 0, currentTotal = 0, currentCovered = 0;
  for (const need of byArticle.values()) {
    const list = [...(offersByArticle.get(need.articleId)?.values() ?? [])].filter((o) => stats.has(o.supplierId));
    let best: ComparisonOffer | null = null;
    for (const s of stats.values()) {
      const o = list.find((x) => x.supplierId === s.id);
      if (!o || o.unitPrice == null) { s.missing++; continue; }
      s.covered++;
      s.total += o.unitPrice * need.qty;
      if (o.priceDate && (!s.oldestPriceDate || o.priceDate < s.oldestPriceDate)) s.oldestPriceDate = o.priceDate;
      if (!best || o.unitPrice < best.unitPrice!) best = o;
    }
    if (best) { stats.get(best.supplierId)!.cheapestCount++; bestTotal += best.unitPrice! * need.qty; bestCovered++; }
    if (need.currentPrice != null) { currentTotal += need.currentPrice * need.qty; currentCovered++; }
    lines.push({
      ...need,
      offers: list.sort((a, b) => (a.unitPrice ?? Infinity) - (b.unitPrice ?? Infinity)),
      bestSupplierId: best?.supplierId ?? null,
      bestTotal: best ? r2(best.unitPrice! * need.qty) : null,
    });
  }
  return {
    suppliers: [...stats.values()].map((s) => ({ ...s, total: r2(s.total) }))
      .sort((a, b) => b.covered - a.covered || a.total - b.total),
    lines: lines.sort((a, b) => a.name.localeCompare(b.name, 'de')),
    needs: byArticle.size,
    bestMix: { total: r2(bestTotal), covered: bestCovered },
    currentTotal: r2(currentTotal),
    currentCovered,
    unlinkedPositions,
  };
}

/** Bestellliste je Händler als Positionen für den IDS-Warenkorb */
export function supplierOrderItems(cmp: SupplierComparison, supplierId: string, onlyCheapest = false): OutgoingCartItem[] {
  const out: OutgoingCartItem[] = [];
  for (const l of cmp.lines) {
    if (onlyCheapest && l.bestSupplierId !== supplierId) continue;
    const o = l.offers.find((x) => x.supplierId === supplierId);
    if (!o) continue;
    out.push({ number: o.number, ean: o.ean, name: o.name || l.name, qty: l.qty, unit: l.unit });
  }
  return out;
}

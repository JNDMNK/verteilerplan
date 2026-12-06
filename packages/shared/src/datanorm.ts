/**
 * DATANORM 4 und 5 lesen (Großhändler-Artikel, Preise, Rabattgruppen).
 *
 * Verbreiteter Aufbau (Semikolon-getrennt):
 *   V  Vorlaufsatz (DN4: feste Breite mit Datum TTMMJJ und Version „04"; DN5: „V;050;…")
 *   A  Artikel:  A;Kz;ArtNr;Textkz;Kurztext1;Kurztext2;Preiskz;PE;ME;Preis;Rabattgruppe;Warengruppe;Langtextschl.
 *               Kz: N/A = neu/ändern, L = löschen · Preiskz: 1 = Listenpreis (brutto), 2 = Nettopreis
 *               PE: 0/1/2/3 = je 1/10/100/1000 · Preis ohne Komma in Cent
 *   B  Zusatz:   B;Kz;ArtNr;Matchcode;Alt-ArtNr;Katalogseite;…;EAN;…   (DN5: in A enthalten)
 *   P  Preise:   P;A;ArtNr;Preiskz;Preis;Rabattkz;Rabatt;… (bis zu 3 Artikel je Zeile, je 9 Felder)
 *   R  Rabatt:   R;Kz;Rabattgruppe;Rabattkz;Rabatt;Bezeichnung   (Rabattkz 1 = Prozent mit 2 Nachkommastellen)
 *   D/T Langtexte (werden übersprungen)
 *
 * Die Feldpositionen stehen in einer Tabelle (FIELDS), damit sie sich an abweichende Lieferanten-
 * Dateien leicht anpassen lassen. EAN werden zusätzlich über die Prüfziffer erkannt, egal in welchem Feld.
 */
import { defaultTeWidth } from './catalog.js';
import type { ArticleAttributes, ArticleKind } from './articles.js';
import { isDeviceKind } from './articles.js';

export const DN_FIELDS = {
  A: { mode: 1, number: 2, textKey: 3, text1: 4, text2: 5, priceKind: 6, priceUnit: 7, unit: 8, price: 9, discountGroup: 10, productGroup: 11 },
  B: { mode: 1, number: 2, matchcode: 3, altNumber: 4, ean: 8 },
  /** P-Satz: Beginn des ersten Blocks, Blocklänge, Positionen im Block */
  P: { start: 2, block: 9, number: 0, priceKind: 1, price: 2 },
  R: { group: 2, kind: 3, value: 4, text: 5 },
} as const;

export interface DnArticle {
  number: string;
  name?: string;
  unit?: string;
  priceKind?: 'list' | 'net';
  price?: number;
  priceUnit?: number;
  discountGroup?: string;
  productGroup?: string;
  ean?: string;
  matchcode?: string;
}

export interface DnDiscount { code: string; percent: number; name: string }

export interface DnResult {
  version: 4 | 5 | null;
  /** Preisstand aus dem Vorlaufsatz (ISO) */
  date: string | null;
  supplierText: string;
  articles: Map<string, DnArticle>;
  deleted: Set<string>;
  discounts: DnDiscount[];
  /** Warengruppen aus S-Sätzen (z. B. Datei DATANORM.WRG): Code → Bezeichnung */
  productGroups: Map<string, string>;
  counts: Record<string, number>;
  errors: { line: number; message: string }[];
}

// ---------------------------------------------------------------------------
// Zeichensatz: DATANORM 4 ist meist DOS-Codepage 850, neuere Dateien Windows-1252 oder UTF-8
// ---------------------------------------------------------------------------

const CP850 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ';

let CP850_TABLE: string[] | null = null;
export function decodeCp850(bytes: Uint8Array): string {
  CP850_TABLE ??= Array.from({ length: 256 }, (_, b) => (b < 0x80 ? String.fromCharCode(b) : CP850[b - 0x80]!));
  const t = CP850_TABLE;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    let s = '';
    const end = Math.min(bytes.length, i + 8192);
    for (let j = i; j < end; j++) s += t[bytes[j]!];
    parts.push(s);
  }
  return parts.join('');
}

export type DnEncoding = 'utf-8' | 'cp850' | 'windows-1252';

/** Zeichensatz erkennen, ohne den ganzen Text auf einmal zu erzeugen (große Kataloge) */
export function detectDatanormEncoding(bytes: Uint8Array): DnEncoding {
  const dec = new TextDecoder('utf-8', { fatal: true });
  try {
    const step = 16 << 20;
    for (let i = 0; i < bytes.length; i += step) dec.decode(bytes.subarray(i, i + step), { stream: i + step < bytes.length });
    return 'utf-8';
  } catch { /* kein gültiges UTF-8 */ }
  let dos = 0, win = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b < 0x80) continue;
    if (b === 0x81 || b === 0x84 || b === 0x94 || b === 0x8e || b === 0x99 || b === 0x9a || b === 0xe1) dos++;
    else if (b === 0xfc || b === 0xe4 || b === 0xf6 || b === 0xc4 || b === 0xd6 || b === 0xdc || b === 0xdf) win++;
  }
  return dos > win ? 'cp850' : 'windows-1252';
}

/**
 * Zerlegt eine (große) DATANORM-Datei an Zeilengrenzen in Textabschnitte.
 * So bleibt der Server zwischen den Abschnitten ansprechbar und es entsteht kein Riesen-String.
 */
export function* datanormChunks(bytes: Uint8Array, encoding: DnEncoding, chunkBytes = 4 << 20): Generator<{ text: string; lineOffset: number; bytesDone: number }> {
  const utf8 = new TextDecoder('utf-8');
  const w1252 = new TextDecoder('windows-1252');
  let pos = 0, lineOffset = 0;
  while (pos < bytes.length) {
    let end = Math.min(bytes.length, pos + chunkBytes);
    if (end < bytes.length) {
      const nl = bytes.lastIndexOf(0x0a, end - 1);
      if (nl >= pos) end = nl + 1;
    }
    const slice = bytes.subarray(pos, end);
    let text = encoding === 'cp850' ? decodeCp850(slice) : (encoding === 'utf-8' ? utf8 : w1252).decode(slice);
    if (pos === 0) text = text.replace(/^\uFEFF/, '');
    yield { text, lineOffset, bytesDone: end };
    for (let i = 0; i < slice.length; i++) if (slice[i] === 0x0a) lineOffset++;
    pos = end;
  }
}

/** Erkennt UTF-8, CP850 oder Windows-1252 und liefert Text */
export function decodeDatanorm(bytes: Uint8Array): { text: string; encoding: 'utf-8' | 'cp850' | 'windows-1252' } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''), encoding: 'utf-8' };
  } catch { /* kein gültiges UTF-8 */ }
  let dos = 0, win = 0;
  for (const b of bytes) {
    if (b === 0x81 || b === 0x84 || b === 0x94 || b === 0x8e || b === 0x99 || b === 0x9a || b === 0xe1) dos++;
    else if (b === 0xfc || b === 0xe4 || b === 0xf6 || b === 0xc4 || b === 0xd6 || b === 0xdc || b === 0xdf) win++;
  }
  if (dos > win) return { text: decodeCp850(bytes), encoding: 'cp850' };
  return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
}

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

/** GTIN/EAN-8/12/13/14 mit gültiger Prüfziffer? */
export function isGtin(s: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(s) || /^0+$/.test(s)) return false;
  const d = s.split('').map(Number);
  const check = d.pop()!;
  const sum = d.reverse().reduce((n, x, i) => n + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Preis: ohne Komma = Cent („000012345" → 123,45), mit Komma/Punkt = Dezimalzahl */
export function parseDnPrice(s: string | undefined): number | undefined {
  const v = (s ?? '').trim();
  if (!v) return undefined;
  if (/^\d+$/.test(v)) return Number(v) / 100;
  const n = Number(v.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** Preiseinheit: Kennziffer 0–3 oder direkte Angabe 1/10/100/1000 */
export function parseDnPriceUnit(s: string | undefined): number {
  const v = Number((s ?? '').trim() || '0');
  if (v >= 0 && v <= 3 && Number.isInteger(v)) return 10 ** v;
  return [1, 10, 100, 1000].includes(v) ? v : 1;
}

function parseHeaderDate(s: string): string | null {
  let m = /(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)/.exec(s);
  const m8 = /(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/.exec(s);
  if (m8) return `${m8[1]}-${m8[2]}-${m8[3]}`;
  m = m && Number(m[2]) <= 12 && Number(m[1]) <= 31 ? m : null;
  return m ? `20${m[3]}-${m[2]}-${m[1]}` : null;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export function parseDatanorm(text: string, into?: DnResult, lineOffset = 0): DnResult {
  const r: DnResult = into ?? {
    version: null, date: null, supplierText: '', articles: new Map(), deleted: new Set(), discounts: [], productGroups: new Map(), counts: {}, errors: [],
  };
  r.productGroups ??= new Map();
  const art = (nr: string): DnArticle => {
    let a = r.articles.get(nr);
    if (!a) { a = { number: nr }; r.articles.set(nr, a); }
    return a;
  };
  const err = (line: number, message: string) => { if (r.errors.length < 500) r.errors.push({ line, message }); };
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\x1a$/, ''); // DOS-Dateiende
    if (!line.trim()) continue;
    const type = line[0]!.toUpperCase();
    r.counts[type] = (r.counts[type] ?? 0) + 1;
    const no = i + 1 + lineOffset;
    if (type === 'V') {
      if (line[1] === ';') {
        const f = line.split(';');
        const ver = f.find((x) => /^0?[45]\d{1,2}$/.test(x.trim()));
        if (ver) r.version = ver.trim().replace(/^0/, '').startsWith('5') ? 5 : 4;
        r.date ??= parseHeaderDate(f.slice(1).find((x) => /^\d{6}(\d{2})?$/.test(x.trim())) ?? '');
        r.supplierText ||= f.slice(2).map((x) => x.trim()).filter((x) => x && !/^\d+$/.test(x) && x.length > 3).join(' · ').slice(0, 200);
      } else {
        // DN4 feste Breite: Pos. 3–8 Datum TTMMJJ, 9–123 Infotexte, 124–125 Version
        r.date ??= parseHeaderDate(line.slice(2, 8));
        r.supplierText ||= line.slice(8, 123).replace(/\s{2,}/g, ' · ').trim().slice(0, 200);
        const ver = line.slice(123, 125).trim();
        const alt = /(?<!\d)0([45])\s*(?:EUR|DM)?\s*$/.exec(line)?.[1];
        if (ver === '04' || (ver !== '05' && alt === '4')) r.version = 4;
        else if (ver === '05' || alt === '5') r.version = 5;
      }
      continue;
    }
    if (!line.includes(';')) {
      if (line.length >= 100) err(no, 'Feste Satzlänge ohne Semikolon – DATANORM 3 wird nicht unterstützt.');
      continue;
    }
    const f = line.split(';');
    if (type === 'A') {
      const F = DN_FIELDS.A;
      const nr = (f[F.number] ?? '').trim();
      if (!nr) { err(no, 'A-Satz ohne Artikelnummer'); continue; }
      if ((f[F.mode] ?? '').trim().toUpperCase() === 'L') { r.deleted.add(nr); r.articles.delete(nr); continue; }
      const a = art(nr);
      const name = [f[F.text1], f[F.text2]].map((x) => (x ?? '').trim()).filter(Boolean).join(' ');
      if (name) a.name = name;
      const pk = (f[F.priceKind] ?? '').trim();
      const price = parseDnPrice(f[F.price]);
      if (price !== undefined) {
        a.price = price;
        a.priceKind = pk === '2' ? 'net' : 'list';
        a.priceUnit = parseDnPriceUnit(f[F.priceUnit]);
      }
      const unit = (f[F.unit] ?? '').trim();
      if (unit) a.unit = unit;
      const rg = (f[F.discountGroup] ?? '').trim();
      if (rg) a.discountGroup = rg;
      const wg = (f[F.productGroup] ?? '').trim();
      if (wg) a.productGroup = wg;
      // DN5: EAN steht im A-Satz – über Prüfziffer finden
      if (!a.ean) { const e = f.slice(12).map((x) => x.trim()).find(isGtin); if (e) a.ean = e; }
    } else if (type === 'B') {
      const F = DN_FIELDS.B;
      const nr = (f[F.number] ?? '').trim();
      if (!nr) { err(no, 'B-Satz ohne Artikelnummer'); continue; }
      if ((f[F.mode] ?? '').trim().toUpperCase() === 'L') { r.deleted.add(nr); r.articles.delete(nr); continue; }
      const a = art(nr);
      const mc = (f[F.matchcode] ?? '').trim();
      if (mc) a.matchcode = mc;
      const e = [f[F.ean], ...f.slice(3)].map((x) => (x ?? '').trim()).find(isGtin);
      if (e) a.ean = e;
    } else if (type === 'P') {
      const F = DN_FIELDS.P;
      let found = 0;
      for (let s = F.start; s + F.price < f.length; s += F.block) {
        const nr = (f[s + F.number] ?? '').trim();
        const kz = (f[s + F.priceKind] ?? '').trim();
        const price = parseDnPrice(f[s + F.price]);
        if (!nr || !/^[12]$/.test(kz) || price === undefined) break;
        const a = art(nr);
        a.price = price;
        a.priceKind = kz === '2' ? 'net' : 'list';
        found++;
      }
      if (!found) err(no, 'P-Satz nicht lesbar');
    } else if (type === 'S') {
      // S;Kz;Hauptwarengruppe;Bezeichnung;Warengruppe;Bezeichnung
      const main = (f[2] ?? '').trim(), mainName = (f[3] ?? '').trim();
      const sub = (f[4] ?? '').trim(), subName = (f[5] ?? '').trim();
      if (!main && !sub) { err(no, 'S-Satz ohne Warengruppe'); continue; }
      if (main && mainName) r.productGroups.set(main, mainName);
      if (sub) r.productGroups.set(sub, subName || mainName);
    } else if (type === 'R') {
      const F = DN_FIELDS.R;
      const code = (f[F.group] ?? '').trim();
      const kz = (f[F.kind] ?? '').trim();
      const raw = (f[F.value] ?? '').trim();
      if (!code || !raw) { err(no, 'R-Satz unvollständig'); continue; }
      const val = /^\d+$/.test(raw) ? Number(raw) / 100 : parseDnPrice(raw);
      if (val === undefined) { err(no, 'R-Satz: Rabatt nicht lesbar'); continue; }
      // Kz 1 = Rabatt in %, Kz 2 = Multiplikator (Netto = Liste × Faktor)
      let percent = val;
      if (kz === '2') {
        const mult = /^\d+$/.test(raw) ? Number(raw) / 1000 : val;
        percent = Math.round((1 - mult) * 10000) / 100;
      }
      if (percent < 0 || percent > 100) { err(no, `R-Satz: Rabatt ${percent} % unplausibel`); continue; }
      r.discounts = r.discounts.filter((d) => d.code !== code);
      r.discounts.push({ code, percent, name: (f[F.text] ?? '').trim() });
    }
  }
  return r;
}

// ---------------------------------------------------------------------------
// Typ und Merkmale aus dem Artikeltext erraten (für „in Artikelstamm übernehmen")
// ---------------------------------------------------------------------------

export interface ArticleGuess { kind?: ArticleKind; attributes: ArticleAttributes; teWidth?: number }

export function guessArticleFromText(text: string): ArticleGuess {
  const t = ` ${text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')} `;
  const has = (re: RegExp) => re.test(t);
  let kind: ArticleKind | undefined;
  if (has(/fi[\s/-]?ls|rcbo|fehlerstrom-?leitungsschutz/)) kind = 'rcbo';
  else if (has(/brandschutz|afdd|lichtbogen/)) kind = 'afdd';
  else if (has(/fehlerstrom|fi-schutz|fi schutz|\brcd\b|\bfi\b|\brccb\b/)) kind = 'rcd';
  else if (has(/leitungsschutz|ls-schalter|\bls\b|\bmcb\b|sicherungsautomat/)) kind = 'mcb';
  else if (has(/ueberspann|\buess\b|\bspd\b|kombiableiter|blitzstrom/)) kind = 'spd';
  else if (has(/\bsls\b|selektiv/)) kind = 'sls';
  else if (has(/hauptschalter|lasttrenn|trennschalter/)) kind = 'main_switch';
  else if (has(/schuetz/)) kind = 'contactor';
  else if (has(/klingel/)) kind = 'bell_transformer';
  else if (has(/zeitschalt|schaltuhr/)) kind = 'timer';
  else if (has(/phasenschiene|sammelschiene|reihenklemme|beruehrungsschutz|abdeckstreifen|einspeiseklemme/)) kind = 'accessory';
  else if (has(/kleinverteiler|verteiler|zaehlerschrank|\bkv\b/)) kind = 'enclosure';

  const a: ArticleAttributes = {};
  const char = /[\s(,/]([bcdkz])\s?-?(\d{1,3})(?:\s?a)?[\s,)/]/.exec(t);
  if (char && ['mcb', 'rcbo', 'afdd'].includes(kind ?? '')) {
    a.characteristic = char[1]!.toUpperCase() as ArticleAttributes['characteristic'];
    a.ratedCurrent = Number(char[2]);
  }
  if (a.ratedCurrent === undefined) {
    const cur = /(?<![\d,.])(\d{1,3})\s?a(?![a-z])/.exec(t);
    if (cur && kind && ['mcb', 'rcbo', 'afdd', 'rcd', 'main_switch', 'sls', 'contactor'].includes(kind)) a.ratedCurrent = Number(cur[1]);
    const sls = /\be\s?(\d{2,3})\b/.exec(t);
    if (kind === 'sls' && sls) a.ratedCurrent = Number(sls[1]);
  }
  const ma = /(\d{2,3})\s?ma\b/.exec(t);
  if (ma && (kind === 'rcd' || kind === 'rcbo')) a.residualCurrentMa = Number(ma[1]);
  const rt = /typ\s?(b\+|ac|a|f|b)(?![a-z0-9])/.exec(t);
  if (rt && (kind === 'rcd' || kind === 'rcbo')) a.rcdType = rt[1]!.toUpperCase() as ArticleAttributes['rcdType'];
  const st = /(?:typ|t)\s?(1\s?\+\s?2|1|2|3)(?!\d)/.exec(t);
  if (st && kind === 'spd') a.spdType = st[1]!.replace(/\s/g, '') as ArticleAttributes['spdType'];
  if (has(/3\s?\+\s?n|3p\s?\+\s?n/)) a.poles = 4;
  else if (has(/1\s?\+\s?n|1p\s?\+\s?n/)) a.poles = 2;
  else {
    const p = /(\d)\s?-?pol|(?<![a-z\d])(\d)\s?p(?![a-z])/.exec(t);
    if (p && kind && isDeviceKind(kind)) a.poles = Number(p[1] ?? p[2]);
  }
  if (kind === 'enclosure') {
    const fl = /(\d)\s?-?feld/.exec(t);
    const rw = /(\d)\s?-?reih/.exec(t);
    if (fl) a.fields = Number(fl[1]);
    if (rw) a.rows = Number(rw[1]);
    if (has(/aufputz|\bap\b/)) a.mounting = 'AP';
    else if (has(/unterputz|\bup\b/)) a.mounting = 'UP';
    else if (has(/hohlwand|\bhw\b/)) a.mounting = 'HW';
  }
  if (kind === 'accessory') {
    if (has(/phasenschiene|sammelschiene/)) a.accessoryKey = 'busbar_3p';
    else if (has(/beruehrungsschutz|abdeckstreifen/)) a.accessoryKey = 'blank_strip';
    else if (has(/einspeiseklemme/)) a.accessoryKey = 'feed_terminals';
    else if (has(/reihenklemme|klemme/) && has(/gruen|gelb|\bpe\b|schutzleiter/)) a.accessoryKey = 'terminal_pe';
    else if (has(/reihenklemme|klemme/) && has(/blau|\bn\b|neutral/)) a.accessoryKey = 'terminal_n';
  }
  const guess: ArticleGuess = { kind, attributes: a };
  if (kind && isDeviceKind(kind) && a.poles) {
    guess.teWidth = defaultTeWidth({ kind, poles: a.poles as 1 | 2 | 3 | 4, spdType: a.spdType });
  }
  return guess;
}

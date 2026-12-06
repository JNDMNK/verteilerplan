/**
 * Leistungsverzeichnis als GAEB DA XML 3.2 – für Streit V.1 und andere Handwerker-/AVA-Programme.
 *
 *   X83 Angebotsaufforderung: Positionen mit Texten und Mengen, ohne Preise (zum Weiterkalkulieren)
 *   X84 Angebotsabgabe:       nur Mengen und Preise zu den Positionen der passenden X83
 *   X86 Auftragserteilung:    Texte, Mengen und Preise mit Auftraggeber/-nehmer und Summen
 *
 * Gliederung: Titel (2-stellig) / Position (4-stellig, in 10er-Schritten). Elementreihenfolge nach dem
 * jeweiligen Phasen-Schema (X84 ohne Titeltexte, Langtext nur als DetailTxt).
 */
import type { CalcPosition, CalcPositionKind, CalculationResult } from './calculation.js';

export type GaebPhase = 83 | 84 | 86;

export interface GaebParty { name: string; street?: string; zip?: string; city?: string; phone?: string; email?: string }

export interface GaebInput {
  phase: GaebPhase;
  /** Angebots-/LV-Nummer */
  number: string;
  title: string;
  date: string;
  project: { number: string; name: string; objectName?: string };
  company: GaebParty;
  customer: GaebParty;
  calculation: CalculationResult;
  progName?: string;
}

const CATEGORIES: { kinds: CalcPositionKind[]; label: string }[] = [
  { kinds: ['enclosure'], label: 'Verteilergehäuse' },
  { kinds: ['device'], label: 'Schutz- und Schaltgeräte' },
  { kinds: ['accessory', 'small_material'], label: 'Zubehör und Kleinmaterial' },
  { kinds: ['extra'], label: 'Sonstige Leistungen' },
  { kinds: ['labor'], label: 'Montage, Verdrahtung und Prüfung' },
];

export function xmlEscape(s: string): string {
  // Steuerzeichen außer Tab/Zeilenumbruch sind in XML 1.0 nicht erlaubt
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const dec = (v: number, digits: number) => (Math.round(v * 10 ** digits) / 10 ** digits).toFixed(digits);
const qty = (v: number) => String(Math.round(v * 1000) / 1000);

class Xml {
  lines: string[] = [];
  private depth = 0;
  open(tag: string, attrs = '') { this.lines.push(`${'  '.repeat(this.depth)}<${tag}${attrs}>`); this.depth++; }
  close(tag: string) { this.depth--; this.lines.push(`${'  '.repeat(this.depth)}</${tag}>`); }
  el(tag: string, v: string | number | null | undefined) {
    if (v === null || v === undefined || v === '') return;
    this.lines.push(`${'  '.repeat(this.depth)}<${tag}>${xmlEscape(String(v))}</${tag}>`);
  }
  /** Text in <p><span>…</span></p>, je Zeile ein Absatz */
  text(tag: string, s: string) {
    this.open(tag);
    for (const line of s.split(/\r?\n/).filter((l) => l.trim())) this.lines.push(`${'  '.repeat(this.depth)}<p><span>${xmlEscape(line)}</span></p>`);
    this.close(tag);
  }
}

/** Kurztext: GAEB-Programme zeigen meist ~70 Zeichen */
function outline(p: CalcPosition): string {
  return p.name.length > 70 ? `${p.name.slice(0, 69)}…` : p.name;
}

function detail(p: CalcPosition): string {
  const lines = [p.name];
  const mfr = [p.manufacturer, p.manufacturerNumber].filter(Boolean).join(' ');
  if (mfr) lines.push(`Fabrikat: ${mfr}`);
  if (p.articleNumber) lines.push(`Artikel-Nr.: ${p.articleNumber}`);
  if (p.detail) lines.push(p.detail);
  return lines.join('\n');
}

function party(x: Xml, tag: string, p: GaebParty) {
  x.open(tag);
  x.open('Address');
  x.el('Name1', p.name || '-');
  x.el('Street', p.street);
  x.el('PCode', p.zip);
  x.el('City', p.city);
  x.el('Phone', p.phone);
  x.el('Email', p.email);
  x.close('Address');
  x.close(tag);
}

export function calculationToGaeb(inp: GaebInput): string {
  const { phase, calculation: r } = inp;
  const priced = phase !== 83;
  const full = phase !== 84;
  const x = new Xml();
  x.open('GAEB', ` xmlns="http://www.gaeb.de/GAEB_DA_XML/DA${phase}/3.2"`);
  x.open('GAEBInfo');
  x.el('Version', '3.2');
  x.el('VersDate', '2013-10');
  x.el('Date', inp.date.slice(0, 10));
  x.el('ProgSystem', 'Verteilerplaner');
  x.el('ProgName', inp.progName ?? 'Verteilerplaner');
  x.close('GAEBInfo');

  x.open('PrjInfo');
  x.el('NamePrj', inp.project.number || inp.number);
  x.el('LblPrj', [inp.project.name, inp.project.objectName].filter(Boolean).join(' – ').slice(0, 250));
  if (full) { x.el('Cur', 'EUR'); x.el('CurLbl', 'Euro'); }
  x.close('PrjInfo');

  x.open('Award');
  x.el('DP', phase);
  x.open('AwardInfo');
  x.el('Cur', 'EUR');
  x.el('CurLbl', 'Euro');
  x.close('AwardInfo');
  if (full) party(x, 'OWN', inp.customer);
  if (priced) party(x, 'CTR', inp.company);

  x.open('BoQ', ' ID="BoQ1"');
  x.open('BoQInfo');
  x.el('Name', inp.number || 'LV');
  if (full) {
    x.el('LblBoQ', inp.title.slice(0, 250));
    x.el('OutlCompl', 'AllTxt');
  }
  for (const [type, len] of [['BoQLevel', 2], ['Item', 4]] as const) {
    x.open('BoQBkdn'); x.el('Type', type); x.el('Length', len); x.el('Num', 'Yes'); x.close('BoQBkdn');
  }
  if (priced) {
    x.open('Totals');
    x.el('Total', dec(r.subtotal, 2));
    if (r.discount > 0) { x.el('DiscountPcnt', dec(r.discountPercent, 2)); x.el('TotAfterDisc', dec(r.net, 2)); }
    x.el('VAT', dec(r.vatPercent, 2));
    x.el('TotalNet', dec(r.net, 2));
    x.el('VATAmount', dec(r.vat, 2));
    x.el('TotalGross', dec(r.gross, 2));
    x.close('Totals');
  }
  x.close('BoQInfo');

  x.open('BoQBody');
  let ctgyNo = 0, itemId = 0;
  for (const cat of CATEGORIES) {
    const items = r.positions.filter((p) => cat.kinds.includes(p.kind) && p.qty > 0);
    if (!items.length) continue;
    ctgyNo++;
    const rno = String(ctgyNo).padStart(2, '0');
    x.open('BoQCtgy', ` ID="C${ctgyNo}" RNoPart="${rno}"`);
    if (full) x.text('LblTx', cat.label);
    x.open('BoQBody');
    x.open('Itemlist');
    let ctgyTotal = 0;
    items.forEach((p, i) => {
      itemId++;
      x.open('Item', ` ID="I${itemId}" RNoPart="${String((i + 1) * 10).padStart(4, '0')}"`);
      x.el('Qty', qty(p.qty));
      if (full) x.el('QU', (p.unit || 'Stk').slice(0, 20));
      if (priced) {
        // fehlende Preise als 0 (die Oberfläche warnt vorher); X84/X86 erwarten je Position einen EP
        x.el('UP', dec(p.salesPrice ?? 0, 2));
        x.el('IT', dec(p.salesPrice == null ? 0 : p.total, 2));
        if (p.salesPrice != null) ctgyTotal += p.total;
      }
      if (full) {
        x.open('Description');
        x.open('CompleteText');
        x.open('DetailTxt');
        x.text('Text', detail(p));
        x.close('DetailTxt');
        x.open('OutlineText');
        x.open('OutlTxt');
        x.text('TextOutlTxt', outline(p));
        x.close('OutlTxt');
        x.close('OutlineText');
        x.close('CompleteText');
        x.close('Description');
      }
      x.close('Item');
    });
    x.close('Itemlist');
    x.close('BoQBody');
    if (priced) { x.open('Totals'); x.el('Total', dec(ctgyTotal, 2)); x.close('Totals'); }
    x.close('BoQCtgy');
  }
  x.close('BoQBody');
  x.close('BoQ');
  x.close('Award');
  x.close('GAEB');
  return `<?xml version="1.0" encoding="UTF-8"?>\n${x.lines.join('\n')}\n`;
}

export const GAEB_PHASE_LABELS: Record<GaebPhase, string> = {
  83: 'X83 – Leistungsverzeichnis ohne Preise',
  84: 'X84 – Angebotsabgabe (Preise zur X83)',
  86: 'X86 – Auftrag mit Texten und Preisen',
};

/**
 * PDF-Erzeugung im Browser (jsPDF + autotable + svg2pdf) – funktioniert auch offline.
 * Wird nur bei Bedarf geladen (dynamischer Import), damit die App schlank bleibt.
 *
 *   offerPdf()          Angebot im Briefformat (DIN 5008, Anschriftfeld), Seitenzahlen, Fußzeile, Aufbauplan
 *   documentationPdf()  Verteiler-Dokumentation: Aufbauplan, Stromkreisliste, Materialliste (ohne Preise)
 */
import { jsPDF } from 'jspdf';
import autoTable, { type RowInput } from 'jspdf-autotable';
import 'svg2pdf.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  checkMeterCabinet, circuitListRows, CIRCUIT_LIST_COLUMNS, enclosureLabel, fieldTitle, METER_TYPE_LABELS, METER_USAGE_LABELS,
  TAB_EDITION_LABELS, type CalculationResult, type CompanySettings, type Customer,
  type OfferSnapshot, type PlanDocument,
} from '@vp/shared';
import { DistributionDrawing } from '../components/DistributionDrawing';
import { MeterCabinetDrawing } from '../components/MeterCabinetDrawing';
import { fmtHours, fmtIsoDate, fmtMoney, fmtNum } from '../format';

const PRIMARY: [number, number, number] = [31, 58, 95];
const MUTED: [number, number, number] = [95, 107, 122];
const L = 20;          // linker Rand (DIN 5008)
const R = 15;          // rechter Rand

/** jsPDF-Standardschrift kann nur WinAnsi – exotische Zeichen ersetzen */
function t(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/[   ]/g, ' ')
    .replace(/[−]/g, '-')
    .replace(/[≤]/g, '<=').replace(/[≥]/g, '>=')
    .replace(/[^\x00-\xFF€–—‘’‚“”„…•ŒœŠšŸŽž†‡‰‹›™]/g, '?');
}
const eur = (n: number) => `${fmtMoney(n)} €`;

async function imageForPdf(dataUrl: string): Promise<{ data: string; w: number; h: number; fmt: 'PNG' | 'JPEG' }> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  if (/^data:image\/(png|jpeg)/.test(dataUrl)) {
    return { data: dataUrl, w: img.naturalWidth, h: img.naturalHeight, fmt: dataUrl.startsWith('data:image/png') ? 'PNG' : 'JPEG' };
  }
  // WebP u. a. → PNG
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d')!.drawImage(img, 0, 0);
  return { data: c.toDataURL('image/png'), w: c.width, h: c.height, fmt: 'PNG' };
}

/** Aufbauzeichnung als SVG-Element (versteckt im DOM, svg2pdf braucht berechnete Stile) */
function drawingSvg(plan: PlanDocument, meter = false): { el: SVGSVGElement; cleanup: () => void } | null {
  if (meter ? !plan.meterCabinet : !plan.enclosure) return null;
  const html = renderToStaticMarkup(meter
    ? createElement(MeterCabinetDrawing, { plan, mc: plan.meterCabinet! })
    : createElement(DistributionDrawing, { plan, readOnly: true }));
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:1000px;';
  host.innerHTML = html;
  document.body.appendChild(host);
  const el = host.querySelector('svg');
  if (!el) { host.remove(); return null; }
  return { el, cleanup: () => host.remove() };
}

async function placeDrawing(doc: jsPDF, plan: PlanDocument, x: number, y: number, maxW: number, maxH: number, meter = false) {
  const svg = drawingSvg(plan, meter);
  if (!svg) return;
  try {
    const vb = svg.el.viewBox.baseVal;
    const scale = Math.min(maxW / vb.width, maxH / vb.height);
    const w = vb.width * scale, h = vb.height * scale;
    await doc.svg(svg.el, { x: meter ? x : x + (maxW - w) / 2, y, width: w, height: h });
    doc.setFont('helvetica', 'normal');
  } finally {
    svg.cleanup();
  }
}

function footerAll(doc: jsPDF, lines: string[], label: string) {
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    doc.setDrawColor(200);
    doc.line(L, H - 18, W - R, H - 18);
    lines.filter(Boolean).slice(0, 3).forEach((l, k) => doc.text(t(l), L, H - 14 + k * 3.4, { maxWidth: W - L - R - 30 }));
    doc.text(t(`${label} · Seite ${i} von ${n}`), W - R, H - 14, { align: 'right' });
    doc.setTextColor(0);
  }
}

function companyFooter(c: Omit<CompanySettings, 'offerIntro' | 'offerClosing'>): string[] {
  return [
    c.offerFooter?.split('\n')[0] ?? '',
    [c.name, [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '), c.phone && `Tel. ${c.phone}`, c.email, c.web].filter(Boolean).join(' · '),
    [c.taxId && `USt-IdNr./St.-Nr. ${c.taxId}`, c.bank].filter(Boolean).join(' · '),
  ];
}

// ---------------------------------------------------------------------------
// Angebot
// ---------------------------------------------------------------------------

export async function offerPdf(s: OfferSnapshot): Promise<Blob> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  doc.setProperties({ title: `Angebot ${s.number}`, subject: s.title, author: s.company.name, creator: 'Verteilerplaner' });
  const c = s.company;
  const W = 210;
  doc.setFont('helvetica', 'normal');

  // Briefkopf
  if (c.logo) {
    try {
      const img = await imageForPdf(c.logo);
      const h = Math.min(22, (60 * img.h) / img.w);
      const w = (h * img.w) / img.h;
      doc.addImage(img.data, img.fmt, W - R - w, 12, w, h);
    } catch { /* Logo nicht lesbar → ohne */ }
  }
  doc.setFontSize(15); doc.setFont('helvetica', 'bold'); doc.setTextColor(...PRIMARY);
  doc.text(t(c.name), L, 20);
  doc.setFont('helvetica', 'normal'); doc.setTextColor(0);

  // Rücksendeangabe + Anschrift (Anschriftfeld ab 45 mm)
  doc.setFontSize(7); doc.setTextColor(...MUTED);
  doc.text(t([c.name, c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ')), L, 47);
  doc.setTextColor(0); doc.setFontSize(10.5);
  const addr = [s.customer.name, s.customer.street, [s.customer.zip, s.customer.city].filter(Boolean).join(' ')].filter(Boolean);
  addr.forEach((l, i) => doc.text(t(l), L, 55 + i * 5));

  // Infoblock rechts
  const meta: [string, string][] = [['Angebot', s.number], ['Datum', fmtIsoDate(s.date)], ['gültig bis', fmtIsoDate(s.validUntil)], ['Projekt', s.project.number]];
  if (c.phone) meta.push(['Telefon', c.phone]);
  if (c.email) meta.push(['E-Mail', c.email]);
  doc.setFontSize(9);
  meta.forEach(([k, v], i) => {
    doc.setTextColor(...MUTED); doc.text(t(k), 125, 50 + i * 4.8);
    doc.setTextColor(0); doc.text(t(v), 150, 50 + i * 4.8);
  });

  // Betreff, Einleitung
  let y = 98;
  doc.setFontSize(12.5); doc.setFont('helvetica', 'bold');
  const title = doc.splitTextToSize(t(s.title), W - L - R);
  doc.text(title, L, y); y += title.length * 5.6;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  if (s.project.objectName) { doc.setTextColor(...MUTED); doc.text(t(`Objekt: ${s.project.objectName}`), L, y); doc.setTextColor(0); y += 6; }
  y += 2;
  const intro = doc.splitTextToSize(t(s.intro), W - L - R);
  doc.text(intro, L, y, { lineHeightFactor: 1.35 }); y += intro.length * 4.8 + 3;

  // Positionen
  const r = s.calculation;
  const body: RowInput[] = r.positions.map((p, i) => {
    const sub = [[p.manufacturer, p.manufacturerNumber].filter(Boolean).join(' '), p.kind === 'labor' ? p.detail : ''].filter(Boolean).join('\n');
    return [
      String(i + 1), `${fmtNum(p.qty)} ${p.unit}`, t(sub ? `${p.name}\n${sub}` : p.name),
      p.salesPrice != null ? fmtMoney(p.salesPrice) : '–', p.salesPrice != null ? fmtMoney(p.total) : '–',
    ];
  });
  autoTable(doc, {
    startY: y,
    head: [['Pos.', 'Menge', 'Bezeichnung', 'EP €', 'GP €']],
    body,
    margin: { left: L, right: R, bottom: 24, top: 18 },
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: { top: 1.6, bottom: 1.6, left: 1.5, right: 1.5 }, valign: 'top' },
    headStyles: { fillColor: PRIMARY, textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [244, 246, 248] },
    columnStyles: { 0: { cellWidth: 11 }, 1: { cellWidth: 22, halign: 'right' }, 3: { cellWidth: 22, halign: 'right' }, 4: { cellWidth: 24, halign: 'right' } },
    didParseCell: (d) => { if (d.section === 'head' && (d.column.index === 1 || d.column.index >= 3)) d.cell.styles.halign = 'right'; },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 4;

  // Summen
  const sums: RowInput[] = [];
  if (r.discount > 0) {
    sums.push(['Zwischensumme', eur(r.subtotal)]);
    sums.push([`abzüglich ${fmtNum(r.discountPercent)} % Rabatt`, `-${eur(r.discount)}`]);
  }
  sums.push(['Summe netto', eur(r.net)], [`zzgl. ${fmtNum(r.vatPercent)} % MwSt.`, eur(r.vat)], ['Gesamtbetrag', eur(r.gross)]);
  autoTable(doc, {
    startY: y, body: sums.map((row) => (row as string[]).map(t)), theme: 'plain',
    margin: { left: W - R - 85, right: R, bottom: 24, top: 18 }, tableWidth: 85,
    styles: { fontSize: 9.5, cellPadding: 1.3 }, columnStyles: { 1: { halign: 'right' } },
    didParseCell: (d) => { if (d.row.index === sums.length - 1) { d.cell.styles.fontStyle = 'bold'; d.cell.styles.fontSize = 10.5; } },
    didDrawCell: (d) => { if (d.row.index === sums.length - 1 && d.column.index === 0) { doc.setDrawColor(...PRIMARY); doc.line(d.cell.x, d.cell.y, W - R, d.cell.y); } },
  });
  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;

  const tail = [
    r.labor.mode === 'included' ? 'Die Einheitspreise enthalten Montage und Verdrahtung.' : `Enthaltene Arbeitszeit: ${fmtHours(r.labor.hours)}.`,
    '', s.closing, '', 'Mit freundlichen Grüßen', c.name,
  ].join('\n');
  const lines = doc.splitTextToSize(t(tail), W - L - R);
  doc.setFontSize(10);
  for (const line of lines) {
    if (y > 297 - 28) { doc.addPage(); y = 22; }
    doc.text(line, L, y); y += 4.8;
  }

  // Aufbauplan (Querformat)
  if (s.plan.enclosure && s.plan.devices.length) {
    doc.addPage('a4', 'landscape');
    doc.setFontSize(12); doc.setFont('helvetica', 'bold'); doc.text('Aufbauplan', L, 18);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...MUTED);
    doc.text(t(`${enclosureLabel(s.plan.enclosure)} · ${s.plan.devices.length} Geräte · Angebot ${s.number}`), L, 23.5);
    doc.setTextColor(0);
    await placeDrawing(doc, s.plan, L, 28, 297 - L - R, 210 - 28 - 24);
  }

  footerAll(doc, companyFooter(c), `Angebot ${s.number}`);
  return doc.output('blob');
}

// ---------------------------------------------------------------------------
// Dokumentation
// ---------------------------------------------------------------------------

export interface DocumentationInput {
  plan: PlanDocument;
  project: { number: string; name: string; objectName?: string };
  customer: Customer;
  company: Omit<CompanySettings, 'offerIntro' | 'offerClosing'>;
  /** für die Materialliste (Preise werden nicht gedruckt) */
  calculation?: CalculationResult | null;
}

export async function documentationPdf(inp: DocumentationInput): Promise<Blob> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape', compress: true });
  doc.setProperties({ title: `Verteiler ${inp.project.number}`, author: inp.company.name, creator: 'Verteilerplaner' });
  const W = 297, H = 210;
  const head = (title: string) => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(...PRIMARY);
    doc.text(t(title), L, 16);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...MUTED);
    doc.text(t([inp.project.number, inp.project.name, inp.customer.name, inp.project.objectName].filter(Boolean).join(' · ')), L, 21.5);
    doc.text(t(new Date().toLocaleDateString('de-DE')), W - R, 16, { align: 'right' });
    doc.setTextColor(0);
  };
  const enc = inp.plan.enclosure;

  // 0. Zählerschrank (VDE-AR-N 4100)
  const mc = inp.plan.distributionType === 'zs' ? inp.plan.meterCabinet : undefined;
  if (mc) {
    head('Zählerschrank');
    doc.setFontSize(9);
    doc.text(t(`${mc.fields.length} Felder · Bauhöhe ${mc.heightMm} mm · Unterkante ${mc.bottomMm} mm · HA-Sicherung ${mc.mainFuseA} A · ${TAB_EDITION_LABELS[mc.edition]}`), L, 26.5);
    await placeDrawing(doc, inp.plan, L, 30, 140, H - 30 - 24, true);
    autoTable(doc, {
      startY: 30,
      head: [['Feld', 'Art', 'Zähler', 'SLS', 'Hinweis']],
      body: mc.fields.map((f, i) => [
        String(i + 1), t(fieldTitle(f, mc.edition)),
        f.kind === 'meter' || f.kind === 'reserve' ? t(METER_TYPE_LABELS[f.meterType]) : '',
        f.kind === 'meter' || f.kind === 'reserve' ? `${f.slsA} A` : '',
        t(f.kind === 'meter' ? [METER_USAGE_LABELS[f.usage], f.controllable && '§ 14a', f.bidirectional && 'Zweirichtung'].filter(Boolean).join(', ') : f.kind === 'reserve' ? 'Reserve' : ''),
      ]),
      margin: { left: 165, right: R, bottom: 24, top: 26 },
      theme: 'grid',
      styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.2, lineColor: [213, 219, 225] },
      headStyles: { fillColor: PRIMARY, textColor: 255 },
    });
    const notes = checkMeterCabinet(mc, { distributionDevices: inp.plan.devices.length }).filter((h) => h.level !== 'info' || h.code === 'TAB_NB');
    let y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 60) + 6;
    doc.setFontSize(8);
    for (const n of notes) {
      const lines = doc.splitTextToSize(t(`${n.level === 'error' ? 'Fehler' : n.level === 'warn' ? 'Warnung' : 'Hinweis'}: ${n.message}`), W - 165 - R);
      if (y + lines.length * 3.6 > H - 24) break;
      doc.text(lines, 165, y); y += lines.length * 3.6 + 1.2;
    }
    doc.addPage('a4', 'landscape');
  }

  // 1. Aufbauplan
  head(mc ? 'Aufbauplan Verteilerteil' : 'Aufbauplan Verteiler');
  if (enc) {
    doc.setFontSize(9);
    doc.text(t(`${enclosureLabel(enc)} · Netzform ${inp.plan.network.system} · ${inp.plan.devices.length} Geräte`), L, 26.5);
    await placeDrawing(doc, inp.plan, L, 30, W - L - R, H - 30 - 24);
  } else {
    doc.text('Kein Schrank gewählt.', L, 30);
  }

  // 2. Stromkreisliste
  doc.addPage('a4', 'landscape');
  head('Stromkreisliste');
  autoTable(doc, {
    startY: 26,
    head: [[...CIRCUIT_LIST_COLUMNS].map(t)],
    body: circuitListRows(inp.plan).map((row) => row.map((v) => (typeof v === 'number' ? fmtNum(v, 1) : t(v ?? '')))),
    margin: { left: L, right: R, bottom: 24, top: 26 },
    theme: 'grid',
    styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.2, lineColor: [213, 219, 225] },
    headStyles: { fillColor: PRIMARY, textColor: 255 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 14 }, 5: { cellWidth: 55 } },
    didDrawPage: () => { if (doc.getNumberOfPages() > 2) head('Stromkreisliste (Fortsetzung)'); },
  });

  // 3. Materialliste
  if (inp.calculation?.positions.length) {
    doc.addPage('a4', 'landscape');
    head('Materialliste');
    autoTable(doc, {
      startY: 26,
      head: [['Pos.', 'Menge', 'Einheit', 'Bezeichnung', 'Hersteller', 'Hersteller-Nr.', 'Artikel-Nr.']],
      body: inp.calculation.positions.filter((p) => p.kind !== 'labor').map((p, i) => [
        String(i + 1), fmtNum(p.qty), t(p.unit), t(p.name), t(p.manufacturer), t(p.manufacturerNumber), t(p.articleNumber),
      ]),
      margin: { left: L, right: R, bottom: 24, top: 26 },
      theme: 'grid',
      styles: { font: 'helvetica', fontSize: 8.5, cellPadding: 1.3, lineColor: [213, 219, 225] },
      headStyles: { fillColor: PRIMARY, textColor: 255 },
      columnStyles: { 0: { cellWidth: 11 }, 1: { halign: 'right', cellWidth: 16 }, 2: { cellWidth: 16 } },
    });
  }

  footerAll(doc, companyFooter(inp.company), `Verteiler ${inp.project.number}`);
  return doc.output('blob');
}

/**
 * Aufbauzeichnung als DXF (AutoCAD R12, ASCII) – öffnet in AutoCAD, DraftSight, LibreCAD, BricsCAD …
 * Einheit Millimeter, Maßstab 1:1. Ebenen: GEHAEUSE, HUTSCHIENE, GERAETE, BMK, BESCHRIFTUNG, KLEMMEN, LISTE, SCHRIFTFELD.
 * Umlaute werden als \U+XXXX geschrieben (von allen gängigen Programmen verstanden).
 */
import { deviceShortLabel, enclosureLabel } from './catalog.js';
import { DRAWING_MARGIN, drawingGeometry } from './drawing.js';
import { circuitListRows, devicesInOrder } from './exports.js';
import type { PlanDocument } from './plan.js';
import { ROW_HEIGHT_MM } from './catalog.js';

export interface DxfMeta {
  title?: string;
  projectNumber?: string;
  customer?: string;
  company?: string;
  date?: string;
}

const LAYERS: [string, number][] = [
  ['GEHAEUSE', 7], ['HUTSCHIENE', 8], ['GERAETE', 5], ['BMK', 1], ['BESCHRIFTUNG', 7], ['KLEMMEN', 4], ['LISTE', 7], ['SCHRIFTFELD', 7], ['UEBERLAUF', 1],
];

function dxfText(s: string): string {
  return [...s.replace(/[\r\n]+/g, ' ')].map((ch) => {
    const c = ch.codePointAt(0)!;
    return c < 128 ? ch : `\\U+${c.toString(16).toUpperCase().padStart(4, '0')}`;
  }).join('');
}

const n = (v: number) => (Math.round(v * 1000) / 1000).toString();

class Dxf {
  out: string[] = [];
  constructor(private H: number) {}
  pair(code: number, v: string | number) { this.out.push(String(code), typeof v === 'number' ? n(v) : v); }
  y(v: number) { return this.H - v; }
  line(layer: string, x1: number, y1: number, x2: number, y2: number) {
    this.pair(0, 'LINE'); this.pair(8, layer);
    this.pair(10, x1); this.pair(20, this.y(y1)); this.pair(30, 0);
    this.pair(11, x2); this.pair(21, this.y(y2)); this.pair(31, 0);
  }
  rect(layer: string, x: number, y: number, w: number, h: number) {
    this.pair(0, 'POLYLINE'); this.pair(8, layer); this.pair(66, 1); this.pair(70, 1);
    this.pair(10, 0); this.pair(20, 0); this.pair(30, 0);
    for (const [px, py] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as const) {
      this.pair(0, 'VERTEX'); this.pair(8, layer); this.pair(10, px); this.pair(20, this.y(py)); this.pair(30, 0);
    }
    this.pair(0, 'SEQEND'); this.pair(8, layer);
  }
  /** align: 0 links, 1 Mitte; y = Grundlinie (SVG-Koordinaten) */
  text(layer: string, x: number, y: number, h: number, s: string, align: 0 | 1 = 0, rot = 0) {
    if (!s) return;
    this.pair(0, 'TEXT'); this.pair(8, layer);
    this.pair(10, x); this.pair(20, this.y(y)); this.pair(30, 0);
    this.pair(40, h); this.pair(1, dxfText(s));
    if (rot) this.pair(50, rot);
    if (align) { this.pair(72, align); this.pair(11, x); this.pair(21, this.y(y)); this.pair(31, 0); }
  }
}

export function planToDxf(plan: PlanDocument, meta: DxfMeta = {}): string {
  const g = drawingGeometry(plan);
  if (!g) throw new Error('Kein Schrank gewählt');
  const M = DRAWING_MARGIN;
  const { enc } = g;
  // Stromkreisliste rechts neben der Zeichnung
  const listX = g.width + 40;
  const listRows = circuitListRows(plan);
  const rowH = 7;
  const listH = 30 + (listRows.length + 1) * rowH;
  const H = Math.max(g.height + 70, listH + 20);
  const d = new Dxf(H);

  // Gehäuse
  d.rect('GEHAEUSE', M - 6, M - 6, g.boxW + 12, g.boxH + 12);
  d.rect('GEHAEUSE', M, M, g.boxW, g.boxH);
  for (let f = 1; f < enc.fields; f++) d.line('GEHAEUSE', M + f * g.fieldW, M, M + f * g.fieldW, M + g.boxH);
  // Hutschienen
  for (let r = 0; r < enc.rows; r++) {
    for (let f = 0; f < enc.fields; f++) {
      const x = g.railX(f);
      d.rect('HUTSCHIENE', x - 4, g.railY(r) - 3.5, g.pf * 17.5 + 8, 7);
    }
    d.text('BESCHRIFTUNG', M + 3, g.rowTop(r) + 9, 4, `Reihe ${r + 1}`);
  }
  // N/PE
  const ky = M + enc.rows * ROW_HEIGHT_MM + 12;
  d.rect('KLEMMEN', M + 15, ky, g.boxW / 2 - 25, 10);
  d.text('KLEMMEN', M + 20, ky + 7.5, 5, 'N');
  d.rect('KLEMMEN', M + g.boxW / 2 + 10, ky, g.boxW / 2 - 25, 10);
  d.text('KLEMMEN', M + g.boxW / 2 + 15, ky + 7.5, 5, 'PE');
  // Geräte
  for (const dev of devicesInOrder(plan)) {
    const { x, y, w, h } = g.deviceRect(dev);
    const layer = g.isOverflow(dev) ? 'UEBERLAUF' : 'GERAETE';
    d.rect(layer, x + 0.6, y, w - 1.2, h);
    d.line(layer, x + 0.6, y + 11, x + w - 0.6, y + 11);
    d.text('BMK', x + w / 2, y + 8, w < 30 ? 3.5 : 4.5, dev.circuit?.bmk ?? '', 1);
    const short = deviceShortLabel(dev);
    const desig = dev.circuit?.designation || dev.label || '';
    if (w < 30) {
      d.text('BESCHRIFTUNG', x + w / 2, y + 22, 3.5, short.split(' ')[0]!, 1);
      d.text('BESCHRIFTUNG', x + w / 2 + 1.5, y + h - 4, 3, desig.slice(0, 22), 0, 90);
    } else {
      d.text('BESCHRIFTUNG', x + w / 2, y + 23, 4, short, 1);
      d.text('BESCHRIFTUNG', x + w / 2, y + h - 8, 3.2, desig.slice(0, Math.floor(w / 2.2)), 1);
    }
    if (dev.phases?.length) d.text('BESCHRIFTUNG', x + w / 2, y + h - 2, 2.5, dev.phases.join(' '), 1);
  }
  if (g.rows.length > enc.rows) d.text('UEBERLAUF', M, M + g.boxH + 22, 6, 'Passt nicht in den Schrank:');

  // Schriftfeld
  const ty = g.height + 10;
  d.rect('SCHRIFTFELD', M - 6, ty, Math.max(g.boxW + 12, 300), 50);
  d.text('SCHRIFTFELD', M, ty + 12, 7, meta.title || 'Aufbauplan Verteiler');
  d.text('SCHRIFTFELD', M, ty + 24, 4.5, [meta.projectNumber, meta.customer].filter(Boolean).join(' · '));
  d.text('SCHRIFTFELD', M, ty + 34, 4, `${enclosureLabel(enc)} · Rastermaß ${Math.round(g.boxW)} × ${Math.round(g.boxH)} mm · 1 TE = 17,5 mm`);
  d.text('SCHRIFTFELD', M, ty + 44, 3.5, [meta.company, meta.date].filter(Boolean).join(' · '));

  // Stromkreisliste
  const cols = [{ t: 'BMK', w: 22 }, { t: 'Gerät', w: 34 }, { t: 'Stromkreis', w: 70 }, { t: 'Raum', w: 34 }, { t: 'Leitung', w: 34 }, { t: 'Phase', w: 26 }];
  const totalW = cols.reduce((s, c) => s + c.w, 0);
  d.text('LISTE', listX, M + 6, 6, 'Stromkreisliste');
  let yy = M + 18;
  const drawRow = (cells: string[], bold = false) => {
    let x = listX;
    cells.forEach((c, i) => { d.text('LISTE', x + 1.5, yy + 5, bold ? 3.6 : 3.2, c.slice(0, Math.floor(cols[i]!.w / 1.9)), 0); x += cols[i]!.w; });
    d.line('LISTE', listX, yy + rowH, listX + totalW, yy + rowH);
    yy += rowH;
  };
  d.line('LISTE', listX, yy, listX + totalW, yy);
  drawRow(cols.map((c) => c.t), true);
  for (const r of listRows) drawRow([String(r[0] ?? ''), String(r[2] ?? ''), String(r[5] ?? ''), String(r[6] ?? ''), String(r[7] ?? ''), String(r[9] ?? '')]);
  let cx = listX;
  for (const c of [...cols, null]) { d.line('LISTE', cx, M + 18, cx, yy); if (c) cx += c.w; }

  const W = listX + totalW + 20;
  const head = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$INSBASE', '10', '0', '20', '0', '30', '0',
    '9', '$EXTMIN', '10', '0', '20', '0', '30', '0',
    '9', '$EXTMAX', '10', n(W), '20', n(H), '30', '0',
    '9', '$LIMMIN', '10', '0', '20', '0',
    '9', '$LIMMAX', '10', n(W), '20', n(H),
    '9', '$MEASUREMENT', '70', '1',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LTYPE', '70', '1',
    '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'LAYER', '70', String(LAYERS.length + 1),
    '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS',
    ...LAYERS.flatMap(([name, color]) => ['0', 'LAYER', '2', name, '70', '0', '62', String(color), '6', 'CONTINUOUS']),
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'STYLE', '70', '1',
    '0', 'STYLE', '2', 'STANDARD', '70', '0', '40', '0.0', '41', '1.0', '50', '0.0', '71', '0', '42', '2.5', '3', 'txt', '4', '',
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
  ];
  return [...head, ...d.out, '0', 'ENDSEC', '0', 'EOF'].join('\r\n') + '\r\n';
}

/**
 * Geometrie der Aufbauzeichnung (Frontansicht) in Millimetern – gemeinsam für SVG (Web), PDF und DXF.
 * Koordinaten: Ursprung oben links, y nach unten (wie SVG). DXF spiegelt y.
 */
import { DEVICE_HEIGHT_MM, FIELD_WIDTH_MM, ROW_HEIGHT_MM } from './catalog.js';
import { fieldTe, rowsOf } from './layout.js';
import { TE_MM, type Device, type Enclosure, type PlanDocument } from './plan.js';

export const DRAWING_MARGIN = 30;   // Rand um das Gehäuse
export const DRAWING_INNER = 20;    // Innenabstand
export const DRAWING_BARS_H = 50;   // Bereich für N/PE-Klemmen unten

export interface DrawingGeometry {
  enc: Enclosure;
  /** TE je Feld */
  pf: number;
  fieldW: number;
  rows: Device[][];
  boxW: number;
  boxH: number;
  width: number;
  height: number;
  rowTop: (r: number) => number;
  railY: (r: number) => number;
  slotX: (slot: number) => number;
  /** linke Kante der Hutschiene eines Feldes */
  railX: (field: number) => number;
  /** Rechteck eines Geräts (oben links) */
  deviceRect: (d: Device) => { x: number; y: number; w: number; h: number };
  /** Gerät liegt außerhalb des Schranks (Überlaufreihe) */
  isOverflow: (d: Device) => boolean;
}

export function drawingGeometry(plan: PlanDocument): DrawingGeometry | null {
  const enc = plan.enclosure;
  if (!enc) return null;
  const M = DRAWING_MARGIN;
  const pf = fieldTe(enc);
  const fieldW = Math.max(FIELD_WIDTH_MM, pf * TE_MM + 2 * DRAWING_INNER);
  const rows = rowsOf(plan.devices, enc.rows);
  const overflowRows = Math.max(0, rows.length - enc.rows);
  const boxW = enc.fields * fieldW;
  const boxH = enc.rows * ROW_HEIGHT_MM + DRAWING_BARS_H;
  const width = boxW + 2 * M;
  const height = boxH + 2 * M + (overflowRows ? overflowRows * ROW_HEIGHT_MM + 30 : 0) + 20;
  const rowTop = (r: number) => M + (r < enc.rows ? r * ROW_HEIGHT_MM : boxH + 30 + (r - enc.rows) * ROW_HEIGHT_MM);
  const railY = (r: number) => rowTop(r) + ROW_HEIGHT_MM / 2;
  const railX = (f: number) => M + f * fieldW + (fieldW - pf * TE_MM) / 2;
  const slotX = (slot: number) => {
    const f = Math.floor(slot / pf + 1e-9);
    return railX(f) + (slot - f * pf) * TE_MM;
  };
  const deviceRect = (d: Device) => ({
    x: slotX(d.placement?.slot ?? 0), y: railY(d.placement?.row ?? 0) - DEVICE_HEIGHT_MM / 2,
    w: d.teWidth * TE_MM, h: DEVICE_HEIGHT_MM,
  });
  const isOverflow = (d: Device) => (d.placement?.row ?? 0) >= enc.rows;
  return { enc, pf, fieldW, rows, boxW, boxH, width, height, rowTop, railY, slotX, railX, deviceRect, isOverflow };
}

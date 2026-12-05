/**
 * Aufbauzeichnung (Frontansicht) als maßstäbliches SVG. Einheit im viewBox: Millimeter.
 *
 * - 1 TE = 17,5 mm, Feldbreite 250 mm, Reihenabstand 150 mm (Rastermaß, die exakten
 *   Gehäusemaße kommen später aus dem Artikel)
 * - Drag & Drop mit Pointer-Events (Maus, Stift, Touch): Gerät greifen, in eine andere
 *   Position/Reihe ziehen. Kurzes Antippen wählt das Gerät aus.
 * - Geräte außerhalb des Schranks (Überlauf) werden rot unterhalb dargestellt.
 */
import { useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import {
  DEVICE_HEIGHT_MM, deviceShortLabel, enclosureLabel, fieldTe, FIELD_WIDTH_MM, ROW_HEIGHT_MM, rowsOf, TE_MM,
  type Device, type DeviceKind, type PlanDocument,
} from '@vp/shared';

const MARGIN = 30;          // Rand um das Gehäuse
const INNER = 20;           // Innenabstand
const BARS_H = 50;          // Bereich für N/PE-Klemmen unten

const COLORS: Record<DeviceKind, { fill: string; band: string; text: string }> = {
  main_switch: { fill: '#e2e8f0', band: '#c53030', text: '#1a202c' },
  sls: { fill: '#e2e8f0', band: '#9b2c2c', text: '#1a202c' },
  spd: { fill: '#fefcbf', band: '#b7791f', text: '#1a202c' },
  rcd: { fill: '#ebf4ff', band: '#2b6cb0', text: '#1a202c' },
  mcb: { fill: '#ffffff', band: '#4a5568', text: '#1a202c' },
  rcbo: { fill: '#e6fffa', band: '#2c7a7b', text: '#1a202c' },
  afdd: { fill: '#fff5f5', band: '#dd6b20', text: '#1a202c' },
  contactor: { fill: '#f7fafc', band: '#553c9a', text: '#1a202c' },
  bell_transformer: { fill: '#f7fafc', band: '#2f855a', text: '#1a202c' },
  timer: { fill: '#f7fafc', band: '#2f855a', text: '#1a202c' },
  terminal: { fill: '#edf2f7', band: '#718096', text: '#1a202c' },
  other: { fill: '#f7fafc', band: '#718096', text: '#1a202c' },
};

interface Props {
  plan: PlanDocument;
  selectedId?: string | null;
  highlightIds?: Set<string>;
  readOnly?: boolean;
  onSelect?: (id: string | null) => void;
  onMove?: (id: string, row: number, index: number) => void;
}

export function DistributionDrawing({ plan, selectedId, highlightIds, readOnly, onSelect, onMove }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number; x: number; y: number; startX: number; startY: number; moved: boolean } | null>(null);
  const enc = plan.enclosure;

  const geo = useMemo(() => {
    if (!enc) return null;
    const pf = fieldTe(enc);
    const fieldW = Math.max(FIELD_WIDTH_MM, pf * TE_MM + 2 * INNER);
    const rows = rowsOf(plan.devices, enc.rows);
    const overflowRows = Math.max(0, rows.length - enc.rows);
    const boxW = enc.fields * fieldW;
    const boxH = enc.rows * ROW_HEIGHT_MM + BARS_H;
    const width = boxW + 2 * MARGIN;
    const height = boxH + 2 * MARGIN + (overflowRows ? overflowRows * ROW_HEIGHT_MM + 30 : 0) + 20;
    const rowTop = (r: number) => MARGIN + (r < enc.rows ? r * ROW_HEIGHT_MM : boxH + 30 + (r - enc.rows) * ROW_HEIGHT_MM);
    const railY = (r: number) => rowTop(r) + ROW_HEIGHT_MM / 2;
    const slotX = (slot: number) => {
      const f = Math.floor(slot / pf + 1e-9);
      return MARGIN + f * fieldW + (fieldW - pf * TE_MM) / 2 + (slot - f * pf) * TE_MM;
    };
    return { pf, fieldW, rows, boxW, boxH, width, height, rowTop, railY, slotX };
  }, [plan.devices, enc]);

  if (!enc || !geo) {
    return <div className="drawing-empty">Bitte zuerst einen Schrank wählen (Schritt „Schrank“).</div>;
  }

  const toSvg = (e: { clientX: number; clientY: number }) => {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: p.x, y: p.y };
  };

  const onDown = (e: RPointerEvent, d: Device) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = toSvg(e);
    const x0 = geo.slotX(d.placement?.slot ?? 0);
    const y0 = geo.railY(d.placement?.row ?? 0) - DEVICE_HEIGHT_MM / 2;
    setDrag({ id: d.id, dx: p.x - x0, dy: p.y - y0, x: x0, y: y0, startX: p.x, startY: p.y, moved: false });
  };

  const onMoveEvt = (e: RPointerEvent) => {
    if (!drag) return;
    const p = toSvg(e);
    const moved = drag.moved || Math.hypot(p.x - drag.startX, p.y - drag.startY) > 6;
    setDrag({ ...drag, x: p.x - drag.dx, y: p.y - drag.dy, moved });
  };

  const onUp = (e: RPointerEvent) => {
    if (!drag) return;
    const d = plan.devices.find((x) => x.id === drag.id);
    if (!drag.moved || readOnly || !onMove || !d) {
      onSelect?.(drag.id === selectedId ? null : drag.id);
      setDrag(null);
      return;
    }
    const p = toSvg(e);
    // Zielreihe: nächstgelegene Reihe (inkl. Überlaufreihen)
    const rowCount = Math.max(enc.rows, geo.rows.length);
    let row = 0, best = Infinity;
    for (let r = 0; r < rowCount; r++) {
      const dist = Math.abs(geo.railY(r) - p.y);
      if (dist < best) { best = dist; row = r; }
    }
    row = Math.min(row, enc.rows - 1 + (geo.rows.length > enc.rows ? geo.rows.length - enc.rows : 0));
    // Zielindex: Anzahl Geräte dieser Reihe, deren Mitte links vom Zeiger liegt
    const others = (geo.rows[row] ?? []).filter((x) => x.id !== d.id);
    const centerX = drag.x + (d.teWidth * TE_MM) / 2;
    const index = others.filter((x) => geo.slotX(x.placement!.slot) + (x.teWidth * TE_MM) / 2 < centerX).length;
    onMove(d.id, row, index);
    onSelect?.(d.id);
    setDrag(null);
  };

  const renderDevice = (d: Device, x: number, y: number, ghost = false) => {
    const w = d.teWidth * TE_MM;
    const h = DEVICE_HEIGHT_MM;
    const c = COLORS[d.kind];
    const sel = d.id === selectedId;
    const warn = highlightIds?.has(d.id);
    const narrow = w < 30;
    const short = deviceShortLabel(d);
    const designation = d.circuit?.designation || d.label || '';
    return (
      <g
        key={ghost ? `ghost-${d.id}` : d.id}
        transform={`translate(${x},${y})`}
        className={`dev${ghost ? ' dev-ghost' : ''}`}
        onPointerDown={ghost ? undefined : (e) => onDown(e, d)}
        style={{ cursor: readOnly ? 'pointer' : 'grab', touchAction: 'none', opacity: ghost ? 0.85 : 1 }}
        role="button"
        aria-label={`${d.circuit?.bmk ?? ''} ${short} ${designation}`}
      >
        <rect x={0.6} y={0} width={w - 1.2} height={h} rx={2} fill={c.fill}
          stroke={sel ? '#d69e2e' : warn ? '#c53030' : '#4a5568'} strokeWidth={sel || warn ? 1.6 : 0.6} />
        <rect x={0.6} y={0} width={w - 1.2} height={11} rx={2} fill={c.band} />
        <text x={w / 2} y={8} textAnchor="middle" fontSize={narrow ? 4.4 : 5.5} fill="#fff" fontWeight={700}>
          {d.circuit?.bmk || ''}
        </text>
        {/* Schaltgriff */}
        <rect x={w / 2 - Math.min(5, w / 4)} y={h / 2 - 9} width={Math.min(10, w / 2)} height={14} rx={1.5} fill={c.band} opacity={0.85} />
        {narrow ? (
          <>
            <text x={w / 2} y={22} textAnchor="middle" fontSize={4.6} fontWeight={700} fill={c.text}>{short.split(' ')[0]}</text>
            {designation && (
              <text transform={`translate(${w / 2 + 1.6},${h - 4}) rotate(-90)`} fontSize={3.8} fill={c.text}>
                {designation.length > 18 ? designation.slice(0, 17) + '…' : designation}
              </text>
            )}
          </>
        ) : (
          <>
            <text x={w / 2} y={23} textAnchor="middle" fontSize={5} fontWeight={700} fill={c.text}>{short}</text>
            {designation && (
              <text x={w / 2} y={h - 8} textAnchor="middle" fontSize={4.2} fill={c.text}>
                {designation.length > Math.floor(w / 2.4) ? designation.slice(0, Math.floor(w / 2.4) - 1) + '…' : designation}
              </text>
            )}
          </>
        )}
        {d.phases?.length ? (
          <text x={w / 2} y={h - 1.8} textAnchor="middle" fontSize={3.2} fill="#4a5568">{d.phases.join(' ')}</text>
        ) : null}
      </g>
    );
  };

  const draggedDev = drag?.moved ? plan.devices.find((d) => d.id === drag.id) : undefined;
  const widthMm = Math.round(geo.boxW);
  const heightMm = Math.round(geo.boxH);

  return (
    <div className="drawing">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${geo.width} ${geo.height}`}
        className="drawing-svg"
        onPointerMove={onMoveEvt}
        onPointerUp={onUp}
        onPointerCancel={() => setDrag(null)}
        onClick={(e) => { if (e.target === svgRef.current) onSelect?.(null); }}
        xmlns="http://www.w3.org/2000/svg"
        fontFamily="Arial, Helvetica, sans-serif"
      >
        {/* Gehäuse */}
        <rect x={MARGIN - 6} y={MARGIN - 6} width={geo.boxW + 12} height={geo.boxH + 12} rx={6} fill="#cbd5e0" stroke="#2d3748" strokeWidth={1.2} />
        <rect x={MARGIN} y={MARGIN} width={geo.boxW} height={geo.boxH} fill="#f7fafc" stroke="#4a5568" strokeWidth={0.6} />
        {Array.from({ length: enc.fields - 1 }, (_, f) => (
          <line key={f} x1={MARGIN + (f + 1) * geo.fieldW} y1={MARGIN} x2={MARGIN + (f + 1) * geo.fieldW} y2={MARGIN + geo.boxH} stroke="#a0aec0" strokeDasharray="4 3" strokeWidth={0.6} />
        ))}
        {/* Hutschienen + Abdeckstreifen (freie Plätze) */}
        {Array.from({ length: enc.rows }, (_, r) => (
          <g key={r}>
            {Array.from({ length: enc.fields }, (_, f) => {
              const x = MARGIN + f * geo.fieldW + (geo.fieldW - geo.pf * TE_MM) / 2;
              return (
                <g key={f}>
                  <rect x={x} y={geo.railY(r) - DEVICE_HEIGHT_MM / 2} width={geo.pf * TE_MM} height={DEVICE_HEIGHT_MM} fill="#e2e8f0" stroke="#cbd5e0" strokeWidth={0.4} />
                  <rect x={x - 4} y={geo.railY(r) - 3.5} width={geo.pf * TE_MM + 8} height={7} fill="#a0aec0" />
                </g>
              );
            })}
            <text x={MARGIN + 3} y={geo.rowTop(r) + 9} fontSize={5} fill="#718096">Reihe {r + 1}</text>
          </g>
        ))}
        {/* N/PE-Klemmen (schematisch) */}
        <g>
          <rect x={MARGIN + 15} y={MARGIN + enc.rows * ROW_HEIGHT_MM + 12} width={geo.boxW / 2 - 25} height={10} fill="#90cdf4" stroke="#2b6cb0" strokeWidth={0.5} />
          <text x={MARGIN + 20} y={MARGIN + enc.rows * ROW_HEIGHT_MM + 19.5} fontSize={5.5} fill="#1a365d">N</text>
          <rect x={MARGIN + geo.boxW / 2 + 10} y={MARGIN + enc.rows * ROW_HEIGHT_MM + 12} width={geo.boxW / 2 - 25} height={10} fill="#c6f6d5" stroke="#2f855a" strokeWidth={0.5} />
          <text x={MARGIN + geo.boxW / 2 + 15} y={MARGIN + enc.rows * ROW_HEIGHT_MM + 19.5} fontSize={5.5} fill="#22543d">PE</text>
        </g>
        {/* Überlauf */}
        {geo.rows.length > enc.rows && (
          <g>
            <text x={MARGIN} y={MARGIN + geo.boxH + 22} fontSize={7} fill="#c53030" fontWeight={700}>Passt nicht in den Schrank:</text>
            {geo.rows.slice(enc.rows).map((_, i) => (
              <rect key={i} x={MARGIN} y={geo.rowTop(enc.rows + i) + (ROW_HEIGHT_MM - DEVICE_HEIGHT_MM) / 2 - 4} width={geo.boxW} height={DEVICE_HEIGHT_MM + 8} fill="#fff5f5" stroke="#c53030" strokeDasharray="5 3" strokeWidth={0.8} />
            ))}
          </g>
        )}
        {/* Geräte */}
        {plan.devices.map((d) => {
          if (drag?.moved && drag.id === d.id) {
            return (
              <rect key={d.id} x={geo.slotX(d.placement?.slot ?? 0)} y={geo.railY(d.placement?.row ?? 0) - DEVICE_HEIGHT_MM / 2}
                width={d.teWidth * TE_MM} height={DEVICE_HEIGHT_MM} fill="none" stroke="#d69e2e" strokeDasharray="3 2" />
            );
          }
          return renderDevice(d, geo.slotX(d.placement?.slot ?? 0), geo.railY(d.placement?.row ?? 0) - DEVICE_HEIGHT_MM / 2);
        })}
        {draggedDev && drag && renderDevice(draggedDev, drag.x, drag.y, true)}
        {/* Maße */}
        <text x={MARGIN} y={geo.height - 6} fontSize={6} fill="#4a5568">
          {enclosureLabel(enc)} · Rastermaß ca. {widthMm} × {heightMm} mm · 1 TE = 17,5 mm
        </text>
      </svg>
    </div>
  );
}

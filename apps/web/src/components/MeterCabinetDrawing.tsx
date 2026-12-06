/**
 * Frontansicht des Zählerschranks nach VDE-AR-N 4100 (SVG, Einheit mm).
 * Zählerplätze mit NAR / Zählerfeld / RfZ / AAR, APZ- bzw. SG-Feld und Verteilerfelder mit den Geräten
 * aus dem Verteilerteil. Die Anordnung der Geräte bearbeitet man in der Aufbauzeichnung darunter.
 */
import {
  deviceShortLabel, distributionDeviceRect, fieldTitle, meterGeometry, METER_TYPE_LABELS,
  type MeterArea, type MeterCabinet, type PlanDocument,
} from '@vp/shared';

const TONES: Record<MeterArea['tone'], { fill: string; stroke: string }> = {
  nar: { fill: '#fde8e8', stroke: '#c53030' },
  zf: { fill: '#ffffff', stroke: '#2d3748' },
  rfz: { fill: '#edf2f7', stroke: '#4a5568' },
  aar: { fill: '#e6fffa', stroke: '#2c7a7b' },
  vf: { fill: '#f7fafc', stroke: '#718096' },
  apz: { fill: '#fefcbf', stroke: '#b7791f' },
  dist: { fill: '#f7fafc', stroke: '#a0aec0' },
  free: { fill: '#f7fafc', stroke: '#cbd5e0' },
};

export function MeterCabinetDrawing({ plan, mc, highlightFieldIds }: { plan: PlanDocument; mc: MeterCabinet; highlightFieldIds?: Set<string> }) {
  if (!mc.fields.length) return <div className="drawing-empty">Noch keine Felder im Zählerschrank.</div>;
  const g = meterGeometry(mc);
  const top = 60; // Platz für Beschriftung
  const left = 90; // Platz für Höhenmaß
  const W = g.width + left + 20;
  const H = g.height + top + 110;
  const firstMeter = g.columns.find((c) => c.field.kind === 'meter');
  const centerY = firstMeter ? g.height - g.meterCenterFromBottom(firstMeter.field) : null;

  return (
    <svg className="meter-drawing" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={`Zählerschrank ${mc.fields.length}-feldig, Bauhöhe ${mc.heightMm} mm`} style={{ width: '100%', height: 'auto', maxHeight: '70vh' }}>
      <g transform={`translate(${left}, ${top})`} fontFamily="system-ui, sans-serif">
        <rect x={0} y={-10} width={g.width} height={g.height + 20} rx={8} fill="#e2e8f0" stroke="#2d3748" strokeWidth={3} />
        {g.columns.map((c) => {
          const hl = highlightFieldIds?.has(c.field.id);
          return (
            <g key={c.field.id} data-field={c.field.kind}>
              <text x={c.x + 125} y={-22} textAnchor="middle" fontSize={22} fontWeight={600} fill={hl ? '#c53030' : '#1a202c'}>
                {(c.field.kind === 'apz' ? (mc.edition === '2019' ? 'APZ' : 'SG-Feld') : fieldTitle(c.field, mc.edition)).slice(0, 20)}
              </text>
              {c.areas.map((a) => {
                const t = TONES[a.tone];
                return (
                  <g key={a.key}>
                    <rect x={c.x + 4} y={a.y + 2} width={242} height={a.h - 4} fill={t.fill} stroke={hl ? '#c53030' : t.stroke} strokeWidth={hl ? 4 : 2} rx={3} />
                    {a.tone !== 'dist' && a.tone !== 'free' && (
                      <text x={c.x + 14} y={a.y + 28} fontSize={18} fill={t.stroke} fontWeight={600}>{a.label}</text>
                    )}
                    {a.tone === 'zf' && c.field.kind === 'meter' && (
                      <g>
                        <rect x={c.x + 55} y={a.y + 45} width={140} height={a.h - 80} rx={8} fill="#f7fafc" stroke="#2d3748" strokeWidth={2} />
                        <rect x={c.x + 75} y={a.y + 70} width={100} height={36} fill="#c6f6d5" stroke="#2f855a" />
                        <text x={c.x + 125} y={a.y + 94} textAnchor="middle" fontSize={18} fontFamily="monospace">kWh</text>
                        <text x={c.x + 125} y={a.y + a.h - 50} textAnchor="middle" fontSize={15} fill="#4a5568">{METER_TYPE_LABELS[c.field.meterType]}</text>
                        {c.field.bidirectional && <text x={c.x + 125} y={a.y + 130} textAnchor="middle" fontSize={15} fill="#2f855a">⇄ Zweirichtung</text>}
                        {c.field.controllable && <text x={c.x + 125} y={a.y + (c.field.bidirectional ? 152 : 130)} textAnchor="middle" fontSize={15} fill="#b7791f">§ 14a steuerbar</text>}
                      </g>
                    )}
                    {a.tone === 'nar' && (c.field.kind === 'meter' || c.field.kind === 'reserve') && (
                      <g>
                        <line x1={c.x + 20} x2={c.x + 230} y1={a.y + 245} y2={a.y + 245} stroke="#c53030" strokeWidth={6} />
                        <rect x={c.x + 86} y={a.y + 60} width={78} height={90} fill="#e2e8f0" stroke="#9b2c2c" strokeWidth={2} />
                        <text x={c.x + 125} y={a.y + 112} textAnchor="middle" fontSize={17}>SLS {c.field.slsA} A</text>
                        <text x={c.x + 125} y={a.y + 275} textAnchor="middle" fontSize={14} fill="#9b2c2c">Sammelschiene 5-pol.</text>
                      </g>
                    )}
                    {a.tone === 'aar' && c.field.kind === 'meter' && c.field.meterType === '3pt' && (
                      <g>
                        <rect x={c.x + 98} y={a.y + 120} width={54} height={90} fill="#e2e8f0" stroke="#c53030" strokeWidth={2} />
                        <text x={c.x + 125} y={a.y + 230} textAnchor="middle" fontSize={14}>Hauptschalter</text>
                      </g>
                    )}
                  </g>
                );
              })}
              {c.field.kind === 'distribution' && Array.from({ length: (mc.heightMm - 300) / 150 }, (_, r) => (
                <line key={r} x1={c.x + 15} x2={c.x + 235} y1={150 + r * 150 + 75} y2={150 + r * 150 + 75} stroke="#a0aec0" strokeWidth={6} />
              ))}
            </g>
          );
        })}
        {plan.devices.map((d) => {
          const r = distributionDeviceRect(mc, d);
          if (!r) return null;
          return (
            <g key={d.id}>
              <rect x={r.x + 0.5} y={r.y} width={r.w - 1} height={r.h} fill="#fff" stroke="#4a5568" strokeWidth={1.5} />
              {r.w >= 17 && <text x={r.x + r.w / 2} y={r.y + r.h / 2 + 5} textAnchor="middle" fontSize={11}>{deviceShortLabel(d).slice(0, Math.max(2, Math.floor(r.w / 7)))}</text>}
            </g>
          );
        })}
        {/* Maße */}
        <g stroke="#4a5568" strokeWidth={1.5} fill="#4a5568" fontSize={18}>
          <line x1={-50} x2={-50} y1={0} y2={g.height} />
          <line x1={-60} x2={-40} y1={0} y2={0} />
          <line x1={-60} x2={-40} y1={g.height} y2={g.height} />
          <text x={-58} y={g.height / 2} transform={`rotate(-90 -58 ${g.height / 2})`} textAnchor="middle" stroke="none">{mc.heightMm} mm</text>
          <line x1={0} x2={g.width} y1={g.height + 45} y2={g.height + 45} />
          <text x={g.width / 2} y={g.height + 72} textAnchor="middle" stroke="none">{mc.fields.length} × 250 mm (+ Gehäuse)</text>
          {centerY !== null && (
            <g>
              <line x1={-30} x2={g.width} y1={centerY} y2={centerY} strokeDasharray="10 8" stroke="#2b6cb0" />
              <text x={g.width - 6} y={centerY - 8} textAnchor="end" fill="#2b6cb0" stroke="none" fontSize={16}>
                Zählermitte {((mc.bottomMm + g.meterCenterFromBottom(firstMeter!.field)) / 1000).toFixed(2).replace('.', ',')} m ü. FFB
              </text>
            </g>
          )}
          <text x={0} y={g.height + 100} stroke="none" fontSize={16}>Unterkante {(mc.bottomMm / 1000).toFixed(2).replace('.', ',')} m über Fußboden</text>
        </g>
      </g>
    </svg>
  );
}

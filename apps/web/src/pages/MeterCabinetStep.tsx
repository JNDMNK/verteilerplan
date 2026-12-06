/**
 * Schritt „Zählerschrank" (Etappe 7): Bauhöhe, Montage, TAB-Ausgabe, Hausanschluss, Überspannungsschutz
 * und die Feldbelegung (Zählerplätze, APZ-/SG-Feld, Verteilerfelder, Reserve).
 */
import {
  APZ_LABEL, checkMeterCabinet, defaultMeterCabinet, distributionRows, FIELD_WIDTH, MAIN_FUSES, METER_PRESETS, METER_TYPE_LABELS,
  METER_USAGE_LABELS, METER_USAGES, meterField, MOUNTING_LABELS, setMeterCabinet, SLS_CURRENTS, TAB_EDITION_LABELS,
  type MeterCabinet, type MeterField, type MeterFieldKind, type PlanDocument,
} from '@vp/shared';
import { NumSelect, Segmented } from '../components/ui';

const KIND_LABELS: Record<MeterFieldKind, string> = { meter: 'Zählerplatz', apz: 'APZ / SG-Feld', distribution: 'Verteilerfeld', reserve: 'Reserve-Zählerplatz' };

export function StepMeterCabinet({ plan, set }: { plan: PlanDocument; set: (p: PlanDocument) => void }) {
  const mc = plan.meterCabinet ?? defaultMeterCabinet();
  const upd = (patch: Partial<MeterCabinet>) => set(setMeterCabinet(plan, { ...mc, ...patch }));
  const setFields = (fields: MeterField[]) => upd({ fields });
  const updField = (id: string, patch: Partial<MeterField>) => setFields(mc.fields.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= mc.fields.length) return;
    const next = [...mc.fields];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setFields(next);
  };
  const add = (kind: MeterFieldKind) => setFields([...mc.fields, meterField(kind)]);
  const errors = checkMeterCabinet(mc, { distributionDevices: plan.devices.length }).filter((h) => h.level === 'error');
  const errFields = new Set(errors.flatMap((h) => h.fieldIds ?? []));

  return (
    <div className="form-grid">
      <h2>Zählerschrank</h2>
      <div className="field">
        <span className="field-label">Vorlage</span>
        <div className="template-list">
          {METER_PRESETS.map((p) => (
            <button type="button" key={p.id} className="template-card" onClick={() => {
              if (mc.fields.length && !confirm('Die Vorlage ersetzt die Feldbelegung. Fortfahren?')) return;
              setFields(p.build());
            }}>
              <strong>{p.name}</strong><span className="small muted">{p.description}</span>
            </button>
          ))}
        </div>
      </div>

      <Segmented label="Regelwerk" value={mc.edition} options={(['2026', '2019'] as const).map((e) => ({ value: e, label: TAB_EDITION_LABELS[e] }))}
        onChange={(v) => upd({ edition: v })} />
      <Segmented label="Bauhöhe" value={mc.heightMm} options={[{ value: 1050, label: '1050 mm (7 RE)' }, { value: 1350, label: '1350 mm (9 RE)' }]}
        onChange={(v) => upd({ heightMm: v as MeterCabinet['heightMm'] })} />
      <p className="hint">Verteilerfeld: {distributionRows(mc.heightMm)} Reihen à 12 TE. Bei 1350 mm liegt über jedem Zählerplatz zusätzlich ein Verteilerfeld (VF, 300 mm).</p>
      <Segmented label="Montage" value={mc.mounting} options={(['AP', 'UP', 'HW'] as const).map((m) => ({ value: m, label: MOUNTING_LABELS[m] }))}
        onChange={(v) => upd({ mounting: v })} />
      <div className="field">
        <label htmlFor="mc-bottom">Unterkante über Fußboden (mm)</label>
        <input id="mc-bottom" type="number" min={0} max={2500} step={50} value={mc.bottomMm}
          onChange={(e) => upd({ bottomMm: Math.max(0, Math.min(2500, Number(e.target.value) || 0)) })} />
        <div className="hint">Mitte der Messeinrichtung muss zwischen 0,80 m und 1,80 m liegen.</div>
      </div>
      <div className="field">
        <span className="field-label">Hausanschlusssicherung</span>
        <NumSelect ariaLabel="Hausanschlusssicherung" value={mc.mainFuseA} values={[...MAIN_FUSES]} onChange={(v) => upd({ mainFuseA: v })} />
      </div>
      <label className="check"><input type="checkbox" checked={mc.lightningProtection} onChange={(e) => upd({ lightningProtection: e.target.checked })} /> Gebäude mit äußerem Blitzschutz</label>
      <label className="check"><input type="checkbox" checked={mc.spdType1} onChange={(e) => upd({ spdType1: e.target.checked })} /> Kombiableiter Typ 1+2 im NAR</label>

      <h3>Felder ({mc.fields.length} × {FIELD_WIDTH} mm)</h3>
      <div className="meter-fields">
        {mc.fields.map((f, i) => (
          <div key={f.id} className={`group-card${errFields.has(f.id) ? ' has-error' : ''}`} data-testid="meter-field">
            <div className="group-head">
              <strong>{i + 1}. {f.kind === 'apz' ? APZ_LABEL[mc.edition] : KIND_LABELS[f.kind]}</strong>
              <span className="actions">
                <button type="button" className="btn btn-small" aria-label="nach links" disabled={i === 0} onClick={() => move(i, -1)}>←</button>
                <button type="button" className="btn btn-small" aria-label="nach rechts" disabled={i === mc.fields.length - 1} onClick={() => move(i, 1)}>→</button>
                <button type="button" className="btn btn-small btn-danger" aria-label="Feld entfernen" onClick={() => setFields(mc.fields.filter((x) => x.id !== f.id))}>✕</button>
              </span>
            </div>
            {(f.kind === 'meter' || f.kind === 'reserve' || f.kind === 'distribution') && (
              <input aria-label="Bezeichnung" placeholder={f.kind === 'meter' ? 'z. B. WE 1 EG links' : 'Bezeichnung'} value={f.label}
                onChange={(e) => updField(f.id, { label: e.target.value })} />
            )}
            {(f.kind === 'meter' || f.kind === 'reserve') && (
              <div className="row-fields">
                {f.kind === 'meter' && (
                  <select className="compact" aria-label="Verwendung" value={f.usage} onChange={(e) => updField(f.id, { usage: e.target.value as MeterField['usage'] })}>
                    {METER_USAGES.map((u) => <option key={u} value={u}>{METER_USAGE_LABELS[u]}</option>)}
                  </select>
                )}
                <select className="compact" aria-label="Zählerart" value={f.meterType} onChange={(e) => updField(f.id, { meterType: e.target.value as MeterField['meterType'] })}>
                  {(['ehz', '3pt'] as const).map((t) => <option key={t} value={t}>{METER_TYPE_LABELS[t]}</option>)}
                </select>
                <label className="small">SLS <NumSelect ariaLabel="SLS Bemessungsstrom" value={f.slsA} values={[...SLS_CURRENTS]} onChange={(v) => updField(f.id, { slsA: v })} /></label>
                {f.kind === 'meter' && (
                  <>
                    <label className="check small"><input type="checkbox" checked={f.controllable} onChange={(e) => updField(f.id, { controllable: e.target.checked })} /> § 14a steuerbar</label>
                    <label className="check small"><input type="checkbox" checked={f.bidirectional} onChange={(e) => updField(f.id, { bidirectional: e.target.checked })} /> Zweirichtung</label>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={() => add('meter')} disabled={mc.fields.length >= 10}>+ Zählerplatz</button>
        <button type="button" className="btn" onClick={() => add('apz')} disabled={mc.fields.length >= 10}>+ {APZ_LABEL[mc.edition]}</button>
        <button type="button" className="btn" onClick={() => add('distribution')} disabled={mc.fields.length >= 10}>+ Verteilerfeld</button>
        <button type="button" className="btn" onClick={() => add('reserve')} disabled={mc.fields.length >= 10}>+ Reserve</button>
      </div>
      {errors.length > 0 && (
        <div className="alert alert-error" role="status">
          {errors.map((e) => <div key={e.code}>{e.message}</div>)}
        </div>
      )}
      <p className="hint">Regeln nach VDE-AR-N 4100 in Grundzügen. Die TAB des Netzbetreibers gehen vor.</p>
    </div>
  );
}

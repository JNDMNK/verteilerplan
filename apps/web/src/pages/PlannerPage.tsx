/**
 * Planungsassistent Unterverteiler (Etappe 2).
 *
 * Schritte: Grundlagen → Schrank → Einspeisung → Überspannungsschutz → Schutzgeräte → Reserve & Prüfung.
 * Rechts (bzw. am Handy im Reiter „Zeichnung") die Aufbauzeichnung mit Drag & Drop
 * und die Plausibilitätshinweise. Alles läuft lokal (offline), gespeichert wird automatisch.
 */
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  addDevices, assignBmk, autoEnclosure, BUILTIN_TEMPLATES, checkPlan, createDevice, DEVICE_KIND_LABELS, distributePhases,
  ENCLOSURE_SERIES, enclosureCapacityTe, makeEnclosure, MAX_CIRCUITS_PER_RCD, MOUNTING_LABELS, moveDevice, NETWORK_SYSTEMS,
  removeDevice, requiredTeWithReserve, setEnclosure, suggestEnclosure, updateDevice, usedTe,
  defaultMeterCabinet, setMeterCabinet,
  type Device, type DeviceKind, type Hint, type PlanDocument,
} from '@vp/shared';
import { get, post } from '../api';
import { useAuth } from '../auth';
import { fetchProject } from '../offline/cached';
import { usePlanEditor, type PlanEditor } from '../offline/sync';
import { DistributionDrawing } from '../components/DistributionDrawing';
import { MeterCabinetDrawing } from '../components/MeterCabinetDrawing';
import { StepMeterCabinet } from './MeterCabinetStep';
import { ErrorBox, Modal, NumSelect, Segmented, TextField } from '../components/ui';
import type { Project } from '../types';

const STEPS = ['Grundlagen', 'Schrank', 'Einspeisung', 'Überspannung', 'Schutzgeräte', 'Reserve & Prüfung'] as const;
const CURRENTS_LS = [6, 10, 13, 16, 20, 25, 32, 40, 50, 63];
const CURRENTS_RCD = [25, 40, 63, 80, 100];
const CURRENTS_MAIN = [25, 32, 35, 40, 50, 63, 80, 100, 125];

export function PlannerPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['project', id], queryFn: () => fetchProject(id), staleTime: Infinity });
  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('Projekt nicht gefunden')} />;
  return <Planner key={q.data.data.id} project={q.data.data} />;
}

function Planner({ project }: { project: Project }) {
  const { me } = useAuth();
  const canWrite = !!me?.permissions.projectsWrite;
  const ed = usePlanEditor(project, !canWrite);
  const [step, setStep] = useState(0);
  const [view, setView] = useState<'form' | 'drawing'>('form');
  const [selected, setSelected] = useState<string | null>(null);
  const [showSaveTpl, setShowSaveTpl] = useState(false);
  const plan = ed.plan;
  const hints = useMemo(() => checkPlan(plan), [plan]);
  const highlight = useMemo(() => new Set(hints.filter((h) => h.level !== 'info').flatMap((h) => h.deviceIds ?? [])), [hints]);
  const set = (p: PlanDocument) => ed.change(p);

  const onMove = (devId: string, row: number, index: number) => {
    if (!plan.enclosure) return;
    set({ ...plan, devices: moveDevice(plan.devices, devId, row, index, plan.enclosure).devices });
  };

  const counts = { err: hints.filter((h) => h.level === 'error').length, warn: hints.filter((h) => h.level === 'warn').length };

  return (
    <div className="planner">
      <div className="page-head">
        <div>
          <Link to={`/projekte/${project.id}`} className="muted small">← {project.number} · {project.name}</Link>
          <h1>Planung</h1>
        </div>
        <div className="actions">
          <SaveBadge ed={ed} />
          {canWrite && <button className="btn btn-small" onClick={() => setShowSaveTpl(true)}>Als Vorlage speichern</button>}
        </div>
      </div>
      {!canWrite && <div className="alert alert-warn">Nur-Lesen-Zugriff.</div>}
      {ed.error && <div className="alert alert-error">{ed.error}</div>}

      <div className="view-switch" role="tablist">
        <button role="tab" aria-selected={view === 'form'} onClick={() => setView('form')}>Eingabe</button>
        <button role="tab" aria-selected={view === 'drawing'} onClick={() => setView('drawing')}>
          Zeichnung {counts.err ? <span className="badge badge-error">{counts.err}</span> : counts.warn ? <span className="badge badge-warn">{counts.warn}</span> : null}
        </button>
      </div>

      <div className={`planner-grid view-${view}`}>
        <section className="planner-form card">
          <nav className="stepper" aria-label="Schritte">
            {STEPS.map((s0, i) => { const s = i === 1 && plan.distributionType === 'zs' ? 'Zählerschrank' : s0; return (
              <button key={s} aria-label={`Schritt ${i + 1}: ${s}`} className={i === step ? 'active' : ''} onClick={() => setStep(i)} aria-current={i === step ? 'step' : undefined}>
                <span className="step-no">{i + 1}</span><span className="step-label">{s}</span>
              </button>
            ); })}
          </nav>
          <fieldset disabled={!canWrite} className="step-body">
            {step === 0 && <StepBasics plan={plan} set={set} />}
            {step === 1 && (plan.distributionType === 'zs' ? <StepMeterCabinet plan={plan} set={set} /> : <StepEnclosure plan={plan} set={set} />)}
            {step === 2 && <StepInfeed plan={plan} set={set} />}
            {step === 3 && <StepSpd plan={plan} set={set} />}
            {step === 4 && <StepProtection plan={plan} set={set} selected={selected} onSelect={setSelected} />}
            {step === 5 && <StepReserve plan={plan} set={set} hints={hints} />}
          </fieldset>
          <div className="step-nav">
            <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}>← Zurück</button>
            {step < STEPS.length - 1
              ? <button className="btn btn-primary" onClick={() => setStep(step + 1)}>Weiter →</button>
              : <button className="btn btn-primary" onClick={() => setView('drawing')}>Zur Zeichnung</button>}
          </div>
        </section>

        <section className="planner-drawing">
          {plan.distributionType === 'zs' && plan.meterCabinet && (
            <div className="card">
              <h2>Zählerschrank (Frontansicht)</h2>
              <MeterCabinetDrawing plan={plan} mc={plan.meterCabinet} />
            </div>
          )}
          <div className="card">
            <div className="section-head">
              <h2>{plan.distributionType === 'zs' ? 'Verteilerteil' : 'Aufbauzeichnung'}</h2>
              {canWrite && plan.enclosure && (
                <div className="actions">
                  <button className="btn btn-small" onClick={() => set(setEnclosure(plan, plan.enclosure))} title="Alle Geräte neu anordnen">Automatisch anordnen</button>
                  <button className="btn btn-small" onClick={() => set(assignBmk(plan))}>BMK vergeben</button>
                </div>
              )}
            </div>
            <CapacityBar plan={plan} />
            <DistributionDrawing plan={plan} selectedId={selected} highlightIds={highlight} readOnly={!canWrite}
              onSelect={setSelected} onMove={canWrite ? onMove : undefined} />
            <p className="muted small">Geräte zum Umsortieren ziehen, antippen zum Bearbeiten. LS bleiben immer direkt hinter ihrem FI, jeder 4-polige FI hat eine eigene Reihe. Ein LS, der in die Gruppe eines anderen FI gezogen wird, gehört danach zu diesem FI.</p>
            {selected && <SelectedDevice plan={plan} id={selected} set={set} readOnly={!canWrite} onClose={() => setSelected(null)} />}
          </div>
          <HintList hints={hints} plan={plan} set={set} onSelect={setSelected} canWrite={canWrite} />
        </section>
      </div>

      <ConflictDialog ed={ed} />
      {showSaveTpl && <SaveTemplateDialog plan={plan} onClose={() => setShowSaveTpl(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Kleine Bausteine
// ---------------------------------------------------------------------------

function SaveBadge({ ed }: { ed: PlanEditor }) {
  const map = {
    saved: ['ok', '✓ gespeichert'],
    pending: ['neutral', '… Änderungen'],
    saving: ['neutral', 'speichert …'],
    offline: ['warn', 'offline – lokal gesichert'],
    conflict: ['error', 'Konflikt'],
    error: ['error', 'Fehler beim Speichern'],
  } as const;
  const [tone, label] = map[ed.status];
  return <span className={`badge badge-${tone}`} aria-live="polite">{label}</span>;
}

function CapacityBar({ plan }: { plan: PlanDocument }) {
  if (!plan.enclosure) return null;
  const cap = enclosureCapacityTe(plan.enclosure);
  const used = usedTe(plan.devices);
  const need = requiredTeWithReserve(plan);
  const pct = Math.min(100, (used / cap) * 100);
  const tone = used > cap ? 'error' : need > cap ? 'warn' : 'ok';
  return (
    <div className="capacity" title={`${used} von ${cap} TE belegt, benötigt inkl. Reserve ${need} TE`}>
      <div className="capacity-bar"><div className={`capacity-fill cap-${tone}`} style={{ width: `${pct}%` }} />
        <div className="capacity-mark" style={{ left: `${Math.min(100, (need / cap) * 100)}%` }} /></div>
      <div className="small">
        <strong>{used}</strong> / {cap} TE belegt · frei {Math.max(0, cap - used)} TE · Bedarf inkl. {plan.reservePercent} % Reserve: {need} TE
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Schritte
// ---------------------------------------------------------------------------

interface StepProps { plan: PlanDocument; set: (p: PlanDocument) => void }

function StepBasics({ plan, set }: StepProps) {
  const tpls = useQuery({ queryKey: ['templates'], queryFn: () => get<{ id: string; name: string; description: string; plan: PlanDocument }[]>('/api/templates'), retry: false });
  const apply = (p: PlanDocument) => {
    if (plan.devices.length && !confirm('Die Vorlage ersetzt den aktuellen Plan. Fortfahren?')) return;
    if (plan.distributionType === 'zs') set(setMeterCabinet({ ...p, distributionType: 'zs', enclosure: null }, plan.meterCabinet ?? defaultMeterCabinet()));
    else set({ ...p, distributionType: plan.distributionType });
  };
  return (
    <div className="form-grid">
      <h2>Grundlagen</h2>
      <Segmented label="Verteilerart" value={plan.distributionType}
        options={[{ value: 'uv', label: 'Unterverteiler' }, { value: 'zs', label: 'Zählerschrank' }]}
        onChange={(v) => {
          if (v === plan.distributionType) return;
          if (v === 'zs') set(setMeterCabinet({ ...plan, distributionType: 'zs' }, plan.meterCabinet ?? defaultMeterCabinet()));
          else set(setEnclosure({ ...plan, distributionType: 'uv' }, plan.enclosure ? makeEnclosure(plan.enclosure.fields, Math.min(plan.enclosure.rows, 4), { mounting: plan.enclosure.mounting }) : null));
        }} />
      {plan.distributionType === 'zs' && (
        <p className="hint">Zählerschrank nach VDE-AR-N 4100 mit Zählerplätzen, APZ-/Steuergerätefeld und Verteilerfeldern. Felder legst du im Schritt „Zählerschrank" fest, die Geräte im Verteilerteil wie gewohnt.</p>
      )}
      <Segmented label="Netzform" value={plan.network.system}
        options={NETWORK_SYSTEMS.map((n) => ({ value: n, label: n }))}
        onChange={(v) => set({ ...plan, network: { system: v } })} />
      <h3>Vorlage übernehmen</h3>
      <div className="template-list">
        {BUILTIN_TEMPLATES.map((t) => (
          <button type="button" key={t.id} className="template-card" onClick={() => apply(t.build())}>
            <strong>{t.name}</strong><span className="small muted">{t.description}</span>
          </button>
        ))}
        {tpls.data?.map((t) => (
          <button type="button" key={t.id} className="template-card own" onClick={() => apply(t.plan)}>
            <strong>{t.name}</strong><span className="small muted">{t.description || `${t.plan.devices.length} Geräte`} · eigene Vorlage</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function StepEnclosure({ plan, set }: StepProps) {
  const enc = plan.enclosure;
  const series = ENCLOSURE_SERIES.find((s) => s.manufacturer === (enc?.manufacturer ?? '') && s.series === (enc?.series ?? 'Universal')) ?? ENCLOSURE_SERIES[0]!;
  const base = enc ?? makeEnclosure(2, 3, { mounting: 'UP' });
  const update = (patch: Partial<typeof base>) => {
    const next = makeEnclosure(patch.fields ?? base.fields, patch.rows ?? base.rows, { ...base, ...patch });
    set(setEnclosure(plan, next));
  };
  const sugg = suggestEnclosure(plan, enc);
  return (
    <div className="form-grid">
      <h2>Schrank</h2>
      <div className="field">
        <label htmlFor="series">Hersteller / Serie</label>
        <select id="series" value={series.id} onChange={(e) => {
          const s = ENCLOSURE_SERIES.find((x) => x.id === e.target.value)!;
          update({ manufacturer: s.manufacturer || undefined, series: s.series, ipRating: s.ipRating,
            mounting: s.mountings.includes(base.mounting) ? base.mounting : s.mountings[0],
            fields: Math.min(base.fields, s.maxFields), rows: Math.min(base.rows, s.maxRows) });
        }}>
          {ENCLOSURE_SERIES.map((s) => <option key={s.id} value={s.id}>{s.manufacturer ? `${s.manufacturer} – ${s.series}` : 'Herstellerneutral'}</option>)}
        </select>
        <div className="hint">Konkrete Artikel mit Artikelnummer und Preis kommen ab Etappe 3/4 aus dem Artikelstamm bzw. dem Hersteller-Import.</div>
      </div>
      <Segmented label="Montage" value={base.mounting}
        options={series.mountings.map((m) => ({ value: m, label: MOUNTING_LABELS[m] }))} onChange={(v) => update({ mounting: v })} />
      <Segmented label="Felder (je 12 TE)" value={base.fields}
        options={Array.from({ length: series.maxFields }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} onChange={(v) => update({ fields: v })} />
      <Segmented label="Reihen" value={base.rows}
        options={Array.from({ length: series.maxRows }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} onChange={(v) => update({ rows: v })} />
      <Segmented label="Schutzart" value={base.ipRating}
        options={['IP30', 'IP31', 'IP41', 'IP44', 'IP54', 'IP65'].map((v) => ({ value: v, label: v }))} onChange={(v) => update({ ipRating: v })} />
      {!enc && <button type="button" className="btn btn-primary" onClick={() => set(setEnclosure(plan, base))}>Diesen Schrank übernehmen</button>}
      <div className="actions">
        <button type="button" className="btn" onClick={() => set(autoEnclosure(plan, base))} disabled={!plan.devices.length}>
          Passenden Schrank automatisch wählen
        </button>
        {sugg && enc && enclosureCapacityTe(sugg.enclosure) !== enclosureCapacityTe(enc) && (
          <span className="small muted">Vorschlag: {sugg.enclosure.fields} Felder × {sugg.enclosure.rows} Reihen ({sugg.capacityTe} TE)</span>
        )}
      </div>
      <CapacityBar plan={plan} />
    </div>
  );
}

function StepInfeed({ plan, set }: StepProps) {
  const main = plan.devices.find((d) => d.kind === 'main_switch' || d.kind === 'sls');
  const kind = (main?.kind ?? 'none') as 'none' | 'main_switch' | 'sls';
  const setKind = (k: 'none' | 'main_switch' | 'sls') => {
    if (k === kind) return;
    let p = plan;
    if (main) p = removeDevice(p, main.id);
    if (k !== 'none') {
      const d = createDevice({ kind: k, poles: (main?.poles ?? 3) as Device['poles'], ratedCurrent: main?.ratedCurrent ?? (k === 'sls' ? 35 : 63) });
      // FI und ÜSS am neuen Einspeisegerät anschließen
      p = { ...p, devices: p.devices.map((x) => (['rcd', 'spd', 'rcbo'].includes(x.kind) && !x.upstreamId ? { ...x, upstreamId: d.id } : x)) };
      p = addDevices(p, [d]);
    }
    set(p);
  };
  return (
    <div className="form-grid">
      <h2>Hauptschalter / SLS</h2>
      {plan.distributionType === 'zs' && <p className="hint">Im Zählerschrank sitzt die SLS je Zählerplatz im NAR (Schritt „Zählerschrank"). Hier nur ein zusätzlicher Hauptschalter im Verteilerteil, falls gewünscht.</p>}
      <Segmented label="Typ" value={kind}
        options={[{ value: 'none', label: 'keiner' }, { value: 'main_switch', label: 'Hauptschalter' }, { value: 'sls', label: 'SLS' }]}
        onChange={setKind} />
      {main && (
        <>
          <Segmented label="Polzahl" value={main.poles} options={[{ value: 3, label: '3-polig' }, { value: 4, label: '4-polig' }]}
            onChange={(v) => set(updateDevice(plan, main.id, { poles: v as Device['poles'] }))} />
          <div className="field">
            <span className="field-label">Nennstrom</span>
            <NumSelect ariaLabel="Nennstrom" value={main.ratedCurrent} values={CURRENTS_MAIN} onChange={(v) => set(updateDevice(plan, main.id, { ratedCurrent: v }))} />
          </div>
          <p className="hint">{main.kind === 'sls'
            ? 'Selektiver Hauptleitungsschutzschalter: selektiv zu den nachgeschalteten LS (Charakteristik E).'
            : 'Lasttrennschalter ohne Schutzfunktion. Die Vorsicherung schützt.'}</p>
        </>
      )}
    </div>
  );
}

function StepSpd({ plan, set }: StepProps) {
  const spd = plan.devices.find((d) => d.kind === 'spd');
  const main = plan.devices.find((d) => d.kind === 'main_switch' || d.kind === 'sls');
  const poles = plan.network.system === 'TN-C' ? 3 : 4;
  const setType = (t: 'none' | '1' | '2' | '1+2') => {
    if (t === 'none') { if (spd) set(removeDevice(plan, spd.id)); return; }
    if (spd) set(updateDevice(plan, spd.id, { spdType: t }));
    else set(addDevices(plan, [createDevice({ kind: 'spd', spdType: t, poles, upstreamId: main?.id })]));
  };
  return (
    <div className="form-grid">
      <h2>Überspannungsschutz</h2>
      {plan.distributionType === 'zs' && <p className="hint">{plan.meterCabinet?.spdType1
        ? 'Kombiableiter Typ 1+2 ist im NAR des Zählerschranks eingeplant. Im Verteilerteil ist dann meist kein weiterer ÜSS nötig (Ausnahme: lange Leitungswege > 10 m zu Endgeräten).'
        : 'Überspannungsschutz für die Hauptstromversorgung im Schritt „Zählerschrank" wählen.'}</p>}
      <Segmented label="Typ" value={spd?.spdType ?? 'none'}
        options={[{ value: 'none', label: 'keiner' }, { value: '2', label: 'Typ 2' }, { value: '1', label: 'Typ 1' }, { value: '1+2', label: 'Kombi 1+2' }]}
        onChange={(v) => setType(v as 'none' | '1' | '2' | '1+2')} />
      <Segmented label="Netzform" value={plan.network.system}
        options={NETWORK_SYSTEMS.map((n) => ({ value: n, label: n }))}
        onChange={(v) => {
          let p: PlanDocument = { ...plan, network: { system: v } };
          if (spd) p = updateDevice(p, spd.id, { poles: v === 'TN-C' ? 3 : 4 });
          set(p);
        }} />
      {spd && (
        <Segmented label="Schaltung" value={spd.poles}
          options={[{ value: 3, label: '3+0 (TN-C)' }, { value: 4, label: plan.network.system === 'TT' ? '3+1 (TT)' : '4+0 (TN-S)' }]}
          onChange={(v) => set(updateDevice(plan, spd.id, { poles: v as Device['poles'] }))} />
      )}
      <p className="hint">Typ 1 bzw. Kombi 1+2 ist nötig bei äußerem Blitzschutz oder Freileitungseinspeisung, meist im Zählerschrank (Hauptverteiler).
        Im Unterverteiler ist Typ 2 üblich, wenn er mehr als 10 m Leitungslänge vom Typ-1-Ableiter entfernt ist.</p>
    </div>
  );
}

function StepProtection({ plan, set, selected, onSelect }: StepProps & { selected: string | null; onSelect: (id: string | null) => void }) {
  const main = plan.devices.find((d) => d.kind === 'main_switch' || d.kind === 'sls');
  const rcds = plan.devices.filter((d) => d.kind === 'rcd');
  const rcbos = plan.devices.filter((d) => d.kind === 'rcbo');
  const rcdIds = new Set(rcds.map((r) => r.id));
  const loose = plan.devices.filter((d) => (d.kind === 'mcb' || d.kind === 'afdd') && !(d.upstreamId && rcdIds.has(d.upstreamId)));
  const others = plan.devices.filter((d) => ['contactor', 'bell_transformer', 'timer', 'other', 'terminal'].includes(d.kind));
  const upd = (id: string, patch: Partial<Device>) => set(updateDevice(plan, id, patch));
  const add = (devs: Device[]) => set(addDevices(plan, devs));

  return (
    <div className="form-grid">
      <h2>Schutzgeräte</h2>
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={() => add([createDevice({ kind: 'rcd', upstreamId: main?.id })])}>+ FI</button>
        <button type="button" className="btn" onClick={() => add([createDevice({ kind: 'rcbo', upstreamId: main?.id })])}>+ FI/LS</button>
        <button type="button" className="btn" onClick={() => add([createDevice({ kind: 'mcb', upstreamId: main?.id })])}>+ LS ohne FI</button>
        <AddOther add={add} upstreamId={main?.id} />
      </div>

      {rcds.map((rcd, i) => {
        const kids = plan.devices.filter((d) => d.upstreamId === rcd.id && d.kind !== 'rcd');
        return (
          <div key={rcd.id} className={`group-card${selected === rcd.id ? ' selected' : ''}`}>
            <div className="group-head">
              <button type="button" className="link-btn" onClick={() => onSelect(rcd.id)}><strong>{rcd.circuit?.bmk || `FI ${i + 1}`}</strong></button>
              <select className="compact" aria-label="FI-Typ" value={rcd.rcdType} onChange={(e) => upd(rcd.id, { rcdType: e.target.value as Device['rcdType'] })}>
                {['A', 'F', 'B', 'B+'].map((t) => <option key={t} value={t}>Typ {t}</option>)}
              </select>
              <NumSelect ariaLabel="Bemessungsstrom FI" value={rcd.ratedCurrent} values={CURRENTS_RCD} onChange={(v) => upd(rcd.id, { ratedCurrent: v })} />
              <select className="compact" aria-label="Fehlerstrom" value={rcd.residualCurrentMa} onChange={(e) => upd(rcd.id, { residualCurrentMa: Number(e.target.value) })}>
                {[10, 30, 100, 300].map((v) => <option key={v} value={v}>{v} mA</option>)}
              </select>
              <select className="compact" aria-label="Polzahl FI" value={rcd.poles} onChange={(e) => upd(rcd.id, { poles: Number(e.target.value) as Device['poles'] })}>
                <option value={2}>2-polig</option><option value={4}>4-polig</option>
              </select>
              <button type="button" className="btn-icon danger" aria-label="FI entfernen" onClick={() => {
                if (!kids.length || confirm('FI entfernen? Die Stromkreise bleiben als „LS ohne FI“ erhalten.')) set(removeDevice(plan, rcd.id));
              }}>🗑</button>
            </div>
            {kids.length > MAX_CIRCUITS_PER_RCD && (rcd.residualCurrentMa ?? 30) <= 30 && (
              <div className="small warn-text">{kids.length} Kreise. Empfohlen sind höchstens {MAX_CIRCUITS_PER_RCD}.</div>
            )}
            <CircuitTable devices={kids} upd={upd} remove={(id) => set(removeDevice(plan, id))} selected={selected} onSelect={onSelect} rcds={rcds} />
            <div className="actions">
              <button type="button" className="btn btn-small" onClick={() => add([createDevice({ kind: 'mcb', upstreamId: rcd.id })])}>+ LS B16</button>
              <button type="button" className="btn btn-small" onClick={() => add(Array.from({ length: 3 }, () => createDevice({ kind: 'mcb', upstreamId: rcd.id })))}>+ 3× B16</button>
              <button type="button" className="btn btn-small" onClick={() => add([createDevice({ kind: 'mcb', upstreamId: rcd.id, ratedCurrent: 10 })])}>+ B10 Licht</button>
              <button type="button" className="btn btn-small" onClick={() => add([createDevice({ kind: 'mcb', upstreamId: rcd.id, poles: 3, ratedCurrent: 16, circuit: { bmk: '', designation: 'Herd' } })])}>+ 3p Herd</button>
              <button type="button" className="btn btn-small" onClick={() => add([createDevice({ kind: 'afdd', upstreamId: rcd.id })])}>+ AFDD</button>
            </div>
          </div>
        );
      })}

      {rcbos.length > 0 && (
        <div className="group-card">
          <div className="group-head"><strong>FI/LS-Kombinationen</strong></div>
          <CircuitTable devices={rcbos} upd={upd} remove={(id) => set(removeDevice(plan, id))} selected={selected} onSelect={onSelect} rcds={rcds} />
        </div>
      )}
      {loose.length > 0 && (
        <div className="group-card warn">
          <div className="group-head"><strong>LS ohne FI</strong></div>
          <CircuitTable devices={loose} upd={upd} remove={(id) => set(removeDevice(plan, id))} selected={selected} onSelect={onSelect} rcds={rcds} />
        </div>
      )}
      {others.length > 0 && (
        <div className="group-card">
          <div className="group-head"><strong>Sonstige Reiheneinbaugeräte</strong></div>
          <table className="circuits">
            <tbody>
              {others.map((d) => (
                <tr key={d.id} className={selected === d.id ? 'selected' : ''}>
                  <td><button type="button" className="link-btn" onClick={() => onSelect(d.id)}>{d.circuit?.bmk || '–'}</button></td>
                  <td>{DEVICE_KIND_LABELS[d.kind]}</td>
                  <td><input aria-label="Bezeichnung" value={d.label} placeholder="Bezeichnung" onChange={(e) => upd(d.id, { label: e.target.value })} /></td>
                  <td><input aria-label="Breite TE" className="te-input" type="number" min={0.5} step={0.5} value={d.teWidth} onChange={(e) => upd(d.id, { teWidth: Math.max(0.5, Number(e.target.value) || 1) })} /> TE</td>
                  <td><button type="button" className="btn-icon danger" aria-label="Entfernen" onClick={() => set(removeDevice(plan, d.id))}>🗑</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="actions">
        <button type="button" className="btn" onClick={() => set(assignBmk(plan))}>BMK neu vergeben</button>
        <button type="button" className="btn" onClick={() => set(distributePhases(plan))}>Phasen verteilen (L1/L2/L3)</button>
      </div>
    </div>
  );
}

function AddOther({ add, upstreamId }: { add: (d: Device[]) => void; upstreamId?: string }) {
  const kinds: DeviceKind[] = ['contactor', 'bell_transformer', 'timer', 'other'];
  return (
    <select className="btn" value="" aria-label="Sonstiges hinzufügen" onChange={(e) => {
      if (e.target.value) add([createDevice({ kind: e.target.value as DeviceKind, upstreamId, label: DEVICE_KIND_LABELS[e.target.value as DeviceKind] })]);
    }}>
      <option value="">+ Sonstiges …</option>
      {kinds.map((k) => <option key={k} value={k}>{DEVICE_KIND_LABELS[k]}</option>)}
    </select>
  );
}

function CircuitTable({ devices, upd, remove, selected, onSelect, rcds }: {
  devices: Device[]; upd: (id: string, p: Partial<Device>) => void; remove: (id: string) => void;
  selected: string | null; onSelect: (id: string) => void; rcds: Device[];
}) {
  if (!devices.length) return <p className="small muted">Noch keine Stromkreise.</p>;
  return (
    <table className="circuits">
      <tbody>
        {devices.map((d) => (
          <tr key={d.id} className={selected === d.id ? 'selected' : ''}>
            <td className="bmk"><button type="button" className="link-btn" onClick={() => onSelect(d.id)}>{d.circuit?.bmk || '–'}</button></td>
            <td>
              <select className="compact" aria-label="Gerät" value={d.kind} onChange={(e) => upd(d.id, { kind: e.target.value as DeviceKind })}>
                <option value="mcb">LS</option><option value="afdd">AFDD</option><option value="rcbo">FI/LS</option>
              </select>
            </td>
            <td>
              <select className="compact" aria-label="Charakteristik" value={d.characteristic} onChange={(e) => upd(d.id, { characteristic: e.target.value as Device['characteristic'] })}>
                {['B', 'C', 'D'].map((c) => <option key={c}>{c}</option>)}
              </select>
              <NumSelect ariaLabel="Nennstrom" value={d.ratedCurrent} values={CURRENTS_LS} suffix="" onChange={(v) => upd(d.id, { ratedCurrent: v })} />
            </td>
            <td>
              <select className="compact" aria-label="Polzahl" value={d.poles} onChange={(e) => upd(d.id, { poles: Number(e.target.value) as Device['poles'] })}>
                <option value={1}>1p</option><option value={2}>1p+N</option><option value={3}>3p</option>
              </select>
            </td>
            <td className="grow">
              <input aria-label="Stromkreisbezeichnung" value={d.circuit?.designation ?? ''} placeholder="Bezeichnung, z. B. Küche"
                onChange={(e) => upd(d.id, { circuit: { bmk: d.circuit?.bmk ?? '', ...d.circuit, designation: e.target.value } })} />
            </td>
            {d.kind !== 'rcbo' && rcds.length > 1 && (
              <td>
                <select className="compact" aria-label="FI-Zuordnung" value={d.upstreamId && rcds.some((r) => r.id === d.upstreamId) ? d.upstreamId : ''}
                  onChange={(e) => upd(d.id, { upstreamId: e.target.value || undefined, placement: undefined })}>
                  <option value="">ohne FI</option>
                  {rcds.map((r, i) => <option key={r.id} value={r.id}>{r.circuit?.bmk || `FI ${i + 1}`}</option>)}
                </select>
              </td>
            )}
            <td><button type="button" className="btn-icon danger" aria-label="Stromkreis entfernen" onClick={() => remove(d.id)}>🗑</button></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StepReserve({ plan, set, hints }: StepProps & { hints: Hint[] }) {
  const prot = plan.devices.filter((d) => ['mcb', 'rcbo', 'afdd'].includes(d.kind)).length;
  return (
    <div className="form-grid">
      <h2>Reserve & Prüfung</h2>
      <div className="field">
        <label htmlFor="reserve">Reservefläche: <strong>{plan.reservePercent} %</strong></label>
        <input id="reserve" type="range" min={0} max={60} step={5} value={plan.reservePercent}
          onChange={(e) => set({ ...plan, reservePercent: Number(e.target.value) })} />
      </div>
      <CapacityBar plan={plan} />
      <dl className="dl">
        <dt>Geräte</dt><dd>{plan.devices.length}</dd>
        <dt>Stromkreise</dt><dd>{prot}</dd>
        <dt>FI</dt><dd>{plan.devices.filter((d) => d.kind === 'rcd').length}</dd>
        <dt>Hinweise</dt><dd>{hints.filter((h) => h.level === 'error').length} Fehler, {hints.filter((h) => h.level === 'warn').length} Warnungen, {hints.filter((h) => h.level === 'info').length} Infos</dd>
      </dl>
      <p className="hint">Stückliste, Kalkulation und Angebot folgen in Etappe 3.</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Rechte Spalte
// ---------------------------------------------------------------------------

function HintList({ hints, plan, set, onSelect, canWrite }: {
  hints: Hint[]; plan: PlanDocument; set: (p: PlanDocument) => void; onSelect: (id: string) => void; canWrite: boolean;
}) {
  if (!hints.length) return <div className="card"><div className="alert alert-ok">Keine Hinweise. Die Planung ist plausibel.</div></div>;
  const order = { error: 0, warn: 1, info: 2 } as const;
  return (
    <div className="card">
      <h2>Hinweise</h2>
      <ul className="hints">
        {[...hints].sort((a, b) => order[a.level] - order[b.level]).map((h, i) => (
          <li key={`${h.code}-${i}`} className={`hint-item hint-${h.level}`}>
            <span className="hint-icon" aria-hidden>{h.level === 'error' ? '⛔' : h.level === 'warn' ? '⚠️' : 'ℹ️'}</span>
            <div>
              <div>{h.message}</div>
              <div className="actions">
                {h.deviceIds?.length ? (
                  <button type="button" className="link-btn small" onClick={() => onSelect(h.deviceIds![0]!)}>Gerät zeigen</button>
                ) : null}
                {canWrite && h.action?.type === 'suggest_enclosure' && (
                  <button type="button" className="btn btn-small" onClick={() => {
                    const s = suggestEnclosure(plan, plan.enclosure);
                    if (s) set(setEnclosure(plan, s.enclosure));
                  }}>{h.action.label}</button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SelectedDevice({ plan, id, set, readOnly, onClose }: { plan: PlanDocument; id: string; set: (p: PlanDocument) => void; readOnly: boolean; onClose: () => void }) {
  const d = plan.devices.find((x) => x.id === id);
  if (!d) return null;
  const upd = (patch: Partial<Device>) => set(updateDevice(plan, id, patch));
  const upstream = d.upstreamId ? plan.devices.find((x) => x.id === d.upstreamId) : undefined;
  return (
    <div className="selected-device">
      <div className="section-head">
        <strong>{DEVICE_KIND_LABELS[d.kind]}</strong>
        <button type="button" className="btn-icon" onClick={onClose} aria-label="Schließen">✕</button>
      </div>
      <fieldset disabled={readOnly} className="row-3">
        <TextField label="BMK" value={d.circuit?.bmk ?? ''} onChange={(e) => upd({ circuit: { designation: '', ...d.circuit, bmk: e.target.value } })} />
        <TextField label="Bezeichnung" value={d.circuit?.designation ?? d.label}
          onChange={(e) => (d.circuit ? upd({ circuit: { ...d.circuit, designation: e.target.value } }) : upd({ label: e.target.value }))} />
        <TextField label="Leitung" value={d.circuit?.cable ?? ''} placeholder="NYM-J 3×2,5"
          onChange={(e) => upd({ circuit: { bmk: '', designation: '', ...d.circuit, cable: e.target.value } })} />
      </fieldset>
      <div className="small muted">
        {d.teWidth} TE · {d.poles}-polig{d.phases?.length ? ` · ${d.phases.join('/')}` : ''}{upstream ? ` · gespeist von ${upstream.circuit?.bmk || DEVICE_KIND_LABELS[upstream.kind]}` : ''}
      </div>
      {!readOnly && <button type="button" className="btn btn-small btn-danger" onClick={() => { set(removeDevice(plan, id)); onClose(); }}>Gerät entfernen</button>}
    </div>
  );
}

function ConflictDialog({ ed }: { ed: PlanEditor }) {
  return (
    <Modal title="Bearbeitungskonflikt" open={ed.status === 'conflict'} onClose={() => undefined} footer={
      <>
        <button className="btn" onClick={() => { if (confirm('Ihre lokalen Änderungen werden verworfen. Fortfahren?')) void ed.resolveConflict('server'); }}>Serverstand übernehmen</button>
        <button className="btn btn-primary" onClick={() => void ed.resolveConflict('mine')}>Meine Version speichern</button>
      </>
    }>
      <p>Dieses Projekt wurde zwischenzeitlich {ed.conflictServer?.updatedByName ? `von ${ed.conflictServer.updatedByName} ` : ''}geändert.</p>
      <p className="muted small">„Meine Version speichern“ sichert den Serverstand vorher automatisch als Version. Er geht also nicht verloren.</p>
    </Modal>
  );
}

function SaveTemplateDialog({ plan, onClose }: { plan: PlanDocument; onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const m = useMutation({ mutationFn: () => post('/api/templates', { name, description, plan }), onSuccess: onClose });
  return (
    <Modal title="Als Vorlage speichern" open onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn-primary" disabled={!name.trim() || m.isPending} onClick={() => m.mutate()}>Speichern</button>
      </>
    }>
      <div className="form-grid">
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. EFH Standard" autoFocus />
        <TextField label="Beschreibung" value={description} onChange={(e) => setDescription(e.target.value)} />
        <ErrorBox error={m.error} />
      </div>
    </Modal>
  );
}

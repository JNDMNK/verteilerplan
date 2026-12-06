/**
 * Exporte eines Projekts: Dokumentation (PDF), Aufbauplan (DXF), Stromkreis-/Materialliste und Kalkulation (CSV),
 * Leistungsverzeichnis als GAEB DA XML (X83/X84/X86) für Streit V.1 und andere Programme.
 */
import { useState } from 'react';
import {
  calculationCsv, calculationToGaeb, circuitListCsv, GAEB_PHASE_LABELS, planToDxf, safeFileName,
  type CalculationResult, type CompanySettings, type GaebPhase,
} from '@vp/shared';
import { get, isNetworkError } from '../api';
import { useAuth } from '../auth';
import type { Project } from '../types';
import { loadPdf, saveBlob, saveText } from '../exports/download';
import { ErrorBox } from './ui';

type Settings = { company: CompanySettings };

export function ExportPanel({ project, offline }: { project: Project; offline: boolean }) {
  const { me } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [phase, setPhase] = useState<GaebPhase>(83);
  const plan = project.plan;
  const base = safeFileName(`${project.number}_${project.name}`);
  const hasPlan = plan.devices.length > 0;
  const ek = !!me?.permissions.pricesPurchase;

  const calculation = async (): Promise<CalculationResult> => {
    try {
      return (await get<{ calculation: CalculationResult }>(`/api/projects/${project.id}/calculation`)).calculation;
    } catch (err) {
      // offline: letzte Kalkulation aus dem Zwischenspeicher der Kalkulationsseite
      const cached = localStorage.getItem(`vp.calc.${project.id}`);
      if (cached && isNetworkError(err)) return (JSON.parse(cached) as { calculation: CalculationResult }).calculation;
      throw err;
    }
  };
  const company = async () => (await get<Settings>('/api/settings')).company;

  const run = (key: string, fn: () => Promise<void> | void) => async () => {
    setBusy(key); setError(null);
    try { await fn(); } catch (err) { setError(err); } finally { setBusy(null); }
  };

  const items: { key: string; label: string; hint: string; disabled?: boolean; fn: () => Promise<void> | void }[] = [
    {
      key: 'doc', label: 'Dokumentation (PDF)', hint: 'Aufbauplan, Stromkreisliste, Materialliste – ohne Preise, z. B. für die Verteilertür',
      disabled: !hasPlan || offline,
      fn: async () => {
        const [{ documentationPdf }, c, calc] = await Promise.all([loadPdf(), company(), calculation().catch(() => null)]);
        const blob = await documentationPdf({ plan, project: { number: project.number, name: project.name, objectName: project.objectName }, customer: project.customer, company: c, calculation: calc });
        saveBlob(`${base}_Dokumentation.pdf`, blob);
      },
    },
    {
      key: 'dxf', label: 'Aufbauplan (DXF)', hint: 'CAD-Zeichnung 1:1 in mm mit Stromkreisliste (AutoCAD, LibreCAD, DraftSight …)',
      disabled: !plan.enclosure,
      fn: () => saveText(`${base}_Aufbauplan.dxf`, planToDxf(plan, {
        title: `Aufbauplan ${project.name}`, projectNumber: project.number, customer: project.customer.name,
        company: me?.companyName, date: new Date().toLocaleDateString('de-DE'),
      }), 'application/dxf'),
    },
    { key: 'circ', label: 'Stromkreisliste (CSV)', hint: 'BMK, Stromkreis, Raum, Leitung, Phase – für Excel', disabled: !hasPlan, fn: () => saveText(`${base}_Stromkreisliste.csv`, circuitListCsv(plan), 'text/csv') },
    {
      key: 'mat', label: 'Materialliste (CSV)', hint: 'Stückliste ohne Preise, z. B. für die Bestellung', disabled: !hasPlan,
      fn: async () => saveText(`${base}_Materialliste.csv`, calculationCsv(await calculation(), { prices: false }), 'text/csv'),
    },
    {
      key: 'calc', label: ek ? 'Kalkulation mit EK (CSV)' : 'Kalkulation (CSV)', hint: ek ? 'Alle Positionen mit EK, Faktor, VK und Summen' : 'Alle Positionen mit VK und Summen',
      disabled: !hasPlan,
      fn: async () => saveText(`${base}_Kalkulation.csv`, calculationCsv(await calculation(), { withPurchase: ek }), 'text/csv'),
    },
  ];

  const gaeb = run('gaeb', async () => {
    const [calc, c] = await Promise.all([calculation(), company()]);
    if (phase !== 83 && !calc.complete && !confirm('In der Kalkulation fehlen Preise – diese Positionen werden mit 0,00 € exportiert. Trotzdem exportieren?')) return;
    const xml = calculationToGaeb({
      phase, number: project.number, title: `Elektroverteilung ${project.name}`, date: new Date().toISOString(),
      project: { number: project.number, name: project.name, objectName: project.objectName },
      company: { name: c.name, street: c.street, zip: c.zip, city: c.city, phone: c.phone, email: c.email },
      customer: { name: project.customer.name, street: project.customer.street, zip: project.customer.zip, city: project.customer.city },
      calculation: calc, progName: `Verteilerplaner ${me?.version ?? ''}`.trim(),
    });
    saveText(`${base}.X${phase}`, xml, 'application/xml');
  });

  return (
    <section className="card">
      <h2>Export</h2>
      <ul className="export-list">
        {items.map((it) => (
          <li key={it.key}>
            <button className="btn btn-small" disabled={it.disabled || !!busy} onClick={run(it.key, it.fn)}>{busy === it.key ? 'Wird erstellt …' : it.label}</button>
            <span className="hint">{it.hint}</span>
          </li>
        ))}
        <li>
          <div className="export-gaeb">
            <select value={phase} onChange={(e) => setPhase(Number(e.target.value) as GaebPhase)} aria-label="GAEB-Phase">
              {([83, 84, 86] as const).map((p) => <option key={p} value={p}>{GAEB_PHASE_LABELS[p]}</option>)}
            </select>
            <button className="btn btn-small" disabled={!hasPlan || !!busy} onClick={gaeb}>{busy === 'gaeb' ? 'Wird erstellt …' : 'GAEB exportieren'}</button>
          </div>
          <span className="hint">Leistungsverzeichnis als GAEB DA XML 3.2 – Import z. B. in Streit V.1 oder ein AVA-Programm. X83 + X84 ergeben zusammen LV und Angebot.</span>
        </li>
      </ul>
      {offline && <p className="hint">Offline: PDF-Dokumentation braucht die Firmendaten vom Server.</p>}
      <ErrorBox error={error} />
    </section>
  );
}

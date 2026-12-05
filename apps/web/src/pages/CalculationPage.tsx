/**
 * Kalkulation eines Projekts: Stückliste mit EK/VK, Arbeitszeit, Zusatzpositionen,
 * Faktor/Rabatt und Summen. „Kundenansicht" blendet EK, Faktor und Marge aus.
 * Gerechnet wird auf dem Server (packages/shared/calculation.ts), damit EK nie an
 * Benutzer ohne Recht geht. Der letzte Stand bleibt offline lesbar.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  isDeviceKind, LABOR_MODE_LABELS, LABOR_MODES, newId, type ArticleKind, type CalcPosition, type CalculationResult,
  type ExtraItem, type ProjectCalc,
} from '@vp/shared';
import { get, isNetworkError, post, put } from '../api';
import { useAuth } from '../auth';
import { fetchProject } from '../offline/cached';
import { ArticlePicker } from '../components/ArticlePicker';
import { Badge, DecimalField, DecimalInput, ErrorBox, Select } from '../components/ui';
import { fmtEur, fmtHours, fmtNum } from '../format';

interface CalcResponse { revision: number; calculation: CalculationResult }

const cacheKey = (id: string) => `vp.calc.${id}`;

async function fetchCalculation(id: string): Promise<CalcResponse & { offline?: boolean }> {
  try {
    const r = await get<CalcResponse>(`/api/projects/${id}/calculation`);
    localStorage.setItem(cacheKey(id), JSON.stringify(r));
    return r;
  } catch (err) {
    const cached = localStorage.getItem(cacheKey(id));
    if (isNetworkError(err) && cached) return { ...(JSON.parse(cached) as CalcResponse), offline: true };
    throw err;
  }
}

/** Artikeltyp zur Stücklistenposition (für die Artikelauswahl) */
function pickerKind(p: CalcPosition): ArticleKind | undefined {
  if (p.kind === 'enclosure') return 'enclosure';
  if (p.kind === 'accessory') return 'accessory';
  if (p.kind === 'device') {
    const k = p.key.startsWith('dev:') ? p.key.slice(4).split('|')[0]! : '';
    return isDeviceKind(k) ? k : undefined;
  }
  return undefined;
}

export function CalculationPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ek = !!me?.permissions.pricesPurchase;
  const canWrite = !!me?.permissions.projectsWrite;
  const [customerView, setCustomerView] = useState(!ek);
  const project = useQuery({ queryKey: ['project', id], queryFn: () => fetchProject(id) });
  const calcQ = useQuery({ queryKey: ['calc', id], queryFn: () => get<ProjectCalc>(`/api/projects/${id}/calc`) });
  const result = useQuery({ queryKey: ['calculation', id], queryFn: () => fetchCalculation(id) });

  // Kalkulationseinstellungen lokal bearbeiten, verzögert speichern
  const [calc, setCalc] = useState<ProjectCalc | null>(null);
  useEffect(() => { if (calcQ.data && !calc) setCalc(calcQ.data); }, [calcQ.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const save = useMutation({
    mutationFn: (c: ProjectCalc) => put<ProjectCalc>(`/api/projects/${id}/calc`, c),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['calculation', id] }),
  });
  const change = (next: ProjectCalc, delay = 600) => {
    setCalc(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save.mutate(next), delay);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const createOffer = useMutation({
    mutationFn: async () => {
      if (timer.current) { clearTimeout(timer.current); await save.mutateAsync(calc!); }
      return post<{ id: string }>(`/api/projects/${id}/offers`, {});
    },
    onSuccess: (o) => { void qc.invalidateQueries({ queryKey: ['offers'] }); navigate(`/angebote/${o.id}`); },
  });

  const [picker, setPicker] = useState<{ pos?: CalcPosition; extra?: boolean } | null>(null);

  const p = project.data?.data;
  const r = result.data?.calculation;
  const offline = !!result.data?.offline;
  const ro = !canWrite || offline;
  const showEk = ek && !customerView;
  const planNewer = p && result.data && p.revision !== result.data.revision;

  useEffect(() => { if (planNewer && !offline) void result.refetch(); }, [planNewer]); // eslint-disable-line react-hooks/exhaustive-deps

  if (project.isLoading || result.isLoading) return <p className="muted">Lädt …</p>;
  if (!p || !r) return <ErrorBox error={project.error ?? result.error ?? new Error('Projekt nicht gefunden')} />;

  const setChoice = (key: string, articleId?: string) => {
    if (!calc) return;
    const articleChoice = { ...calc.articleChoice };
    if (articleId) articleChoice[key] = articleId; else delete articleChoice[key];
    change({ ...calc, articleChoice }, 0);
    setPicker(null);
  };
  const setItem = (itemId: string, patch: Partial<ExtraItem>) => calc && change({ ...calc, items: calc.items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)) });

  let pos = 0;
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted small"><Link to={`/projekte/${p.id}`}>{p.number} · {p.name}</Link></div>
          <h1>Kalkulation</h1>
          <div className="chips">
            {r.complete ? <Badge tone="ok">vollständig</Badge> : <Badge tone="warn">Preise fehlen</Badge>}
            {save.isPending && <span className="muted small">speichert …</span>}
          </div>
        </div>
        <div className="actions">
          {ek && (
            <label className="check small"><input type="checkbox" checked={customerView} onChange={(e) => setCustomerView(e.target.checked)} /> Kundenansicht</label>
          )}
          <Link className="btn" to={`/projekte/${p.id}/planung`}>Planung</Link>
          {canWrite && !offline && (
            <button className="btn btn-primary" onClick={() => createOffer.mutate()} disabled={createOffer.isPending}>Angebot erstellen</button>
          )}
        </div>
      </div>
      {offline && <div className="alert alert-warn">Offline – letzter berechneter Stand. Änderungen sind erst wieder online möglich.</div>}
      <ErrorBox error={save.error ?? createOffer.error ?? calcQ.error} />
      {!customerView && r.warnings.length > 0 && (
        <div className="alert alert-warn">{r.warnings.map((w) => <div key={w}>{w}</div>)}</div>
      )}

      <section className="card">
        <div className="table-wrap">
          <table className="table calc-table">
            <thead>
              <tr>
                <th>Pos.</th><th className="right">Menge</th><th>Bezeichnung</th>
                {showEk && <th className="right">EK</th>}{showEk && <th className="right">Faktor</th>}
                <th className="right">EP</th><th className="right">GP</th>
              </tr>
            </thead>
            <tbody>
              {r.positions.map((x) => {
                pos++;
                const kind = pickerKind(x);
                return (
                  <tr key={x.key} className={x.salesPrice === null ? 'missing' : ''}>
                    <td data-label="Pos." className="mono">{pos}</td>
                    <td data-label="Menge" className="right">{fmtNum(x.qty)} {x.unit}</td>
                    <td data-label="Bezeichnung">
                      <div>{x.name}</div>
                      <div className="muted small">
                        {[x.manufacturer, x.articleNumber ?? x.manufacturerNumber, x.detail].filter(Boolean).join(' · ')}
                      </div>
                      {!customerView && x.warnings.map((w) => <div key={w} className="small warn-text">⚠ {w}</div>)}
                      {!ro && kind && !customerView && (
                        <button className="link-btn small" onClick={() => setPicker({ pos: x })}>
                          {x.articleId ? (x.articleAuto ? 'anderen Artikel wählen' : 'Artikel fest gewählt – ändern') : 'Artikel wählen'}
                        </button>
                      )}
                    </td>
                    {showEk && <td data-label="EK" className="right">{x.purchasePrice != null ? fmtEur(x.purchasePrice) : '–'}</td>}
                    {showEk && <td data-label="Faktor" className="right">{x.factor != null ? fmtNum(x.factor, 3) : ''}</td>}
                    <td data-label="EP" className="right">{x.salesPrice != null ? fmtEur(x.salesPrice) : '–'}</td>
                    <td data-label="GP" className="right"><strong>{x.salesPrice != null ? fmtEur(x.total) : '–'}</strong></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>Summen</h2>
          <dl className="dl totals">
            <dt>Material</dt><dd className="right">{fmtEur(r.materialSales)}</dd>
            <dt>Arbeitszeit ({fmtHours(r.labor.hours)} à {fmtEur(r.labor.rate)})</dt><dd className="right">{fmtEur(r.laborTotal)}</dd>
            {r.discount > 0 && <><dt>Zwischensumme</dt><dd className="right">{fmtEur(r.subtotal)}</dd></>}
            {r.discount > 0 && <><dt>Rabatt {fmtNum(r.discountPercent)} %</dt><dd className="right">−{fmtEur(r.discount)}</dd></>}
            <dt><strong>Summe netto</strong></dt><dd className="right"><strong>{fmtEur(r.net)}</strong></dd>
            <dt>MwSt. {fmtNum(r.vatPercent)} %</dt><dd className="right">{fmtEur(r.vat)}</dd>
            <dt><strong>Summe brutto</strong></dt><dd className="right"><strong>{fmtEur(r.gross)}</strong></dd>
            {showEk && r.materialPurchase != null && (
              <>
                <dt className="sep">Material-EK</dt><dd className="right sep">{fmtEur(r.materialPurchase)}</dd>
                <dt>Rohertrag Material</dt>
                <dd className="right">{fmtEur(r.materialMargin ?? 0)}{r.materialSales > 0 && ` (${fmtNum((r.materialMargin ?? 0) / r.materialSales * 100, 1)} %)`}</dd>
              </>
            )}
          </dl>
          {r.labor.mode === 'included' && <p className="muted small">Montageanteile sind in den Einheitspreisen enthalten.</p>}
        </section>

        <section className="card">
          <h2>Arbeitszeit</h2>
          <table className="table">
            <tbody>
              {r.labor.breakdown.map((l) => <tr key={l.label}><td>{l.label}</td><td className="right">{fmtNum(l.minutes, 0)} min</td></tr>)}
              <tr><td><strong>Summe (auf ¼ Std. gerundet)</strong></td><td className="right"><strong>{fmtHours(r.labor.hours)}</strong></td></tr>
            </tbody>
          </table>
          <p className="muted small">Richtwerte je Gerät und Stromkreis stehen unter Einstellungen → Kalkulation; je Artikel im Artikelstamm.</p>
        </section>
      </div>

      {calc && !customerView && (
        <div className="grid-2">
          <section className="card">
            <h2>Kalkulation dieses Projekts</h2>
            <fieldset className="form-grid" disabled={ro}>
              {ek && <DecimalField label="Projektfaktor" hint="leer = Standard-/Warengruppenfaktor" value={calc.factor} onValue={(v) => change({ ...calc, factor: v })} />}
              <DecimalField label="Rabatt (%)" value={calc.discountPercent} onValue={(v) => change({ ...calc, discountPercent: v ?? 0 })} />
              <Select label="Arbeitszeit im Angebot" value={calc.laborMode} onChange={(e) => change({ ...calc, laborMode: e.target.value as ProjectCalc['laborMode'] }, 0)}>
                {LABOR_MODES.map((m) => <option key={m} value={m}>{LABOR_MODE_LABELS[m]}</option>)}
              </Select>
              <div className="row-2" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <DecimalField label="Stundensatz (€)" hint="leer = Standard" value={calc.hourlyRate} onValue={(v) => change({ ...calc, hourlyRate: v })} />
                <DecimalField label="Zuschlag Arbeitszeit (min)" hint="z. B. Erschwernis; negativ = Abzug" value={calc.laborExtraMinutes} onValue={(v) => change({ ...calc, laborExtraMinutes: v ?? 0 })} />
              </div>
              <label className="check"><input type="checkbox" checked={calc.autoAccessories} onChange={(e) => change({ ...calc, autoAccessories: e.target.checked }, 0)} /> Zubehör automatisch (Phasenschienen, Abdeckstreifen, N/PE-Klemmen, Einspeiseklemmen)</label>
              <label className="check"><input type="checkbox" checked={calc.smallMaterial} onChange={(e) => change({ ...calc, smallMaterial: e.target.checked }, 0)} /> Kleinmaterial-Pauschale</label>
            </fieldset>
          </section>

          <section className="card">
            <div className="section-head">
              <h2>Zusatzpositionen</h2>
              {!ro && (
                <div className="actions">
                  <button className="btn btn-small" onClick={() => setPicker({ extra: true })}>+ aus Artikelstamm</button>
                  <button className="btn btn-small" onClick={() => change({ ...calc, items: [...calc.items, { id: newId(), name: 'Neue Position', qty: 1, unit: 'Stk' }] }, 0)}>+ frei</button>
                </div>
              )}
            </div>
            {calc.items.length === 0 && <p className="muted small">z. B. Anfahrt, Zuleitung, Hauptleitungsabzweig, Demontage Altverteiler.</p>}
            <fieldset className="form-grid" disabled={ro}>
              {calc.items.map((it) => (
                <div key={it.id} className="extra-item">
                  <input value={it.name} onChange={(e) => setItem(it.id, { name: e.target.value })} aria-label="Bezeichnung" />
                  <div className="extra-row">
                    <label>Menge<DecimalInput value={it.qty} onValue={(v) => setItem(it.id, { qty: v ?? 0 })} /></label>
                    <label>Einheit<input value={it.unit} onChange={(e) => setItem(it.id, { unit: e.target.value })} /></label>
                    {ek && !it.articleId && <label>EK €<DecimalInput value={it.purchasePrice} onValue={(v) => setItem(it.id, { purchasePrice: v })} /></label>}
                    <label>VK fest €<DecimalInput value={it.salesPrice} onValue={(v) => setItem(it.id, { salesPrice: v })} placeholder={it.articleId ? 'aus Artikel' : ''} /></label>
                    <label>Min.<DecimalInput value={it.minutes} onValue={(v) => setItem(it.id, { minutes: v })} /></label>
                    <button type="button" className="btn-icon danger" aria-label="Position entfernen" onClick={() => change({ ...calc, items: calc.items.filter((i) => i.id !== it.id) }, 0)}>✕</button>
                  </div>
                </div>
              ))}
            </fieldset>
          </section>
        </div>
      )}

      <ArticlePicker
        open={!!picker}
        kind={picker?.pos ? pickerKind(picker.pos) : undefined}
        currentId={picker?.pos?.articleId}
        title={picker?.extra ? 'Zusatzposition aus Artikelstamm' : `Artikel für „${picker?.pos?.name ?? ''}"`}
        onClose={() => setPicker(null)}
        onAuto={picker?.pos ? () => setChoice(picker.pos!.key) : undefined}
        onPick={(a) => {
          if (picker?.pos) setChoice(picker.pos.key, a.id);
          else if (calc) {
            change({ ...calc, items: [...calc.items, { id: newId(), articleId: a.id, name: a.name, qty: 1, unit: a.unit }] }, 0);
            setPicker(null);
          }
        }}
      />
    </div>
  );
}

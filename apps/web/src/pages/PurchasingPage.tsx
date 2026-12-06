/**
 * Einkauf: Großhändlervergleich je Projekt, Shop-Anbindung (IDS-Connect / OCI) und empfangene Warenkörbe.
 */
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  IDS_VERSIONS, PUNCHOUT_ACTION_LABELS, SHOP_TYPE_LABELS, SHOP_TYPES, safeFileName, supplierOrderItems, toCsv,
  type PunchoutAction, type PunchoutApplyResult, type PunchoutDetail, type PunchoutForm, type ShopConfig, type ShopConfigInput,
  type Supplier, type SupplierComparison,
} from '@vp/shared';
import { get, post, put } from '../api';
import { useAuth } from '../auth';
import { Badge, ErrorBox, Select, TextArea, TextField } from '../components/ui';
import { fmtDateTime, fmtEur, fmtIsoDate, fmtNum } from '../format';
import { saveText } from '../exports/download';

// ---------------------------------------------------------------------------
// Punchout im Browser auslösen
// ---------------------------------------------------------------------------

/**
 * Öffnet sofort (noch im Klick) einen Tab, damit kein Popup-Blocker greift, holt dann das Formular vom Server
 * und sendet es per POST an den Shop. Die Zugangsdaten stehen nur kurz im unsichtbaren Formular.
 */
export async function runPunchout(supplierId: string, body: { action: PunchoutAction; projectId?: string; articleNumber?: string }): Promise<PunchoutForm> {
  const name = `shop-${Date.now()}`;
  const w = window.open('about:blank', name);
  try {
    const form = await post<PunchoutForm>(`/api/suppliers/${supplierId}/punchout`, body);
    if (w) { try { w.opener = null; } catch { /* egal */ } }
    const f = document.createElement('form');
    f.method = form.method;
    f.action = form.url;
    f.enctype = form.enctype;
    f.acceptCharset = 'utf-8';
    f.target = w ? name : '_blank';
    f.style.display = 'none';
    for (const fld of form.fields) {
      const el = fld.multiline ? document.createElement('textarea') : document.createElement('input');
      if (el instanceof HTMLInputElement) el.type = 'hidden';
      el.name = fld.name;
      el.value = fld.value;
      f.appendChild(el);
    }
    document.body.appendChild(f);
    f.submit();
    f.remove();
    return form;
  } catch (e) {
    w?.close();
    throw e;
  }
}

function PunchoutNotice({ form }: { form: PunchoutForm | null }) {
  if (!form) return null;
  return (
    <div className={`alert ${form.warnings.length ? 'alert-warn' : 'alert-ok'}`} role="status">
      Der Shop wurde in einem neuen Tab geöffnet{form.itemCount ? ` (${form.itemCount} Positionen übergeben)` : ''}.
      {form.id && <> Nach „Warenkorb übertragen" im Shop erscheint er unter <Link to={`/einkauf/${form.id}`}>Einkauf</Link>.</>}
      {form.warnings.length > 0 && <ul className="hint">{form.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shop-Einstellungen (Tab auf der Großhändler-Seite)
// ---------------------------------------------------------------------------

export function ShopSettings({ supplier }: { supplier: Supplier }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['supplier', supplier.id, 'shop'], queryFn: () => get<ShopConfig>(`/api/suppliers/${supplier.id}/shop`) });
  const [v, setV] = useState<ShopConfigInput | null>(null);
  const [clearPw, setClearPw] = useState(false);
  const [started, setStarted] = useState<PunchoutForm | null>(null);
  useEffect(() => {
    if (q.data) setV({ shopType: q.data.shopType, shopUrl: q.data.shopUrl, shopUser: q.data.shopUser, idsVersion: q.data.idsVersion, ociFields: q.data.ociFields });
  }, [q.data]);
  const save = useMutation({
    mutationFn: (b: ShopConfigInput) => put<ShopConfig>(`/api/suppliers/${supplier.id}/shop`, b),
    onSuccess: (d) => { qc.setQueryData(['supplier', supplier.id, 'shop'], d); setClearPw(false); },
  });
  const test = useMutation({
    mutationFn: () => runPunchout(supplier.id, { action: v?.shopType === 'oci' ? 'OCI' : 'WKE' }),
    onSuccess: setStarted,
  });
  if (!v || !q.data) return <section className="card"><ErrorBox error={q.error} />{q.isLoading && <p className="muted">Lädt …</p>}</section>;
  const set = (p: Partial<ShopConfigInput>) => setV({ ...v, ...p });
  const hook = q.data.hookBase;
  return (
    <section className="card form-grid">
      <h2>Shop-Anbindung</h2>
      <p className="muted small">
        Über IDS-Connect oder OCI öffnen Sie den Online-Shop des Händlers direkt aus dem Projekt, übergeben die Stückliste als Warenkorb
        und holen den Warenkorb mit Ihren Netto-Preisen zurück. Die Zugangsdaten erhalten Sie vom Händler (oft „IDS-Zugang" oder „Schnittstellen-Login").
      </p>
      {!hook ? (
        <div className="alert alert-warn">PUBLIC_URL ist nicht gesetzt. Der Shop braucht eine öffentlich erreichbare https-Adresse für die Rückgabe des Warenkorbs (siehe README, „Shop-Anbindung").</div>
      ) : !hook.startsWith('https://') ? (
        <div className="alert alert-warn">PUBLIC_URL ({hook}) ist nicht https – die meisten Shops lehnen die Rückgabe dann ab.</div>
      ) : (
        <p className="hint ok">Rücksprungadresse: {hook}/api/public/punchout/… (Einmal-Link je Vorgang, 4 Stunden gültig)</p>
      )}
      <ErrorBox error={save.error ?? test.error} />
      <Select label="Schnittstelle" value={v.shopType} onChange={(e) => set({ shopType: e.target.value as ShopConfigInput['shopType'] })}>
        {SHOP_TYPES.map((t) => <option key={t} value={t}>{SHOP_TYPE_LABELS[t]}</option>)}
      </Select>
      {v.shopType !== 'none' && (
        <>
          <TextField label="Adresse der Schnittstelle (https)" value={v.shopUrl} onChange={(e) => set({ shopUrl: e.target.value })} placeholder="https://shop.haendler.de/ids" inputMode="url" />
          {v.shopType === 'ids' && (
            <p className="hint">Kundennummer (kndnr): {q.data.customerNumber || <strong>fehlt – bitte in den Stammdaten eintragen</strong>}</p>
          )}
          <TextField label="Benutzername" value={v.shopUser} onChange={(e) => set({ shopUser: e.target.value })} autoComplete="off" />
          <TextField
            label="Passwort" type="password" autoComplete="new-password" value={v.shopPassword ?? ''}
            onChange={(e) => set({ shopPassword: e.target.value })}
            placeholder={q.data.hasPassword ? 'gespeichert – leer lassen = unverändert' : ''}
            hint="Wird verschlüsselt gespeichert und nur beim Öffnen des Shops an Ihren Browser übergeben."
          />
          {q.data.hasPassword && (
            <label className="check"><input type="checkbox" checked={clearPw} onChange={(e) => setClearPw(e.target.checked)} /> gespeichertes Passwort löschen</label>
          )}
          {v.shopType === 'ids' && (
            <Select label="IDS-Version" value={v.idsVersion} onChange={(e) => set({ idsVersion: e.target.value as ShopConfigInput['idsVersion'] })}>
              {IDS_VERSIONS.map((x) => <option key={x} value={x}>{x}</option>)}
            </Select>
          )}
          {v.shopType === 'oci' && (
            <TextArea
              label="OCI-Felder (Name=Wert, je Zeile)" rows={6} value={v.ociFields} onChange={(e) => set({ ociFields: e.target.value })}
              hint={<>Die Login-Feldnamen gibt der Händler vor, z. B. <code>USERNAME={'{USER}'}</code> und <code>PASSWORD={'{PASSWORD}'}</code>. Platzhalter: {'{USER}'}, {'{PASSWORD}'}, {'{CUSTOMER}'}. HOOK_URL wird automatisch ergänzt.</>}
            />
          )}
        </>
      )}
      <div className="actions">
        <button
          className="btn btn-primary" disabled={save.isPending}
          onClick={() => save.mutate({ ...v, shopPassword: clearPw ? '' : v.shopPassword || undefined })}
        >Speichern</button>
        {save.isSuccess && <span className="muted small">Gespeichert ✓</span>}
        {q.data.shopType !== 'none' && (
          <button className="btn" disabled={test.isPending} onClick={() => test.mutate()}>Shop testweise öffnen</button>
        )}
      </div>
      <PunchoutNotice form={started} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Großhändlervergleich im Projekt
// ---------------------------------------------------------------------------

export function ProjectPurchasePage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const project = useQuery({ queryKey: ['project', id], queryFn: () => get(`/api/projects/${id}`) });
  const cmp = useQuery({
    queryKey: ['project', id, 'supplier-comparison'],
    queryFn: () => get<SupplierComparison>(`/api/projects/${id}/supplier-comparison`),
    enabled: !!me?.permissions.pricesPurchase,
  });
  const [started, setStarted] = useState<PunchoutForm | null>(null);
  const [onlyCheapest, setOnlyCheapest] = useState(false);
  const start = useMutation({
    mutationFn: (b: { supplierId: string; action: PunchoutAction; articleNumber?: string }) =>
      runPunchout(b.supplierId, { action: b.action, projectId: b.action === 'ADL' ? undefined : id, articleNumber: b.articleNumber }),
    onSuccess: setStarted,
  });
  if (!me?.permissions.pricesPurchase) return <div className="alert alert-warn">Der Großhändlervergleich zeigt Einkaufspreise und ist nur mit EK-Recht sichtbar.</div>;
  const p = project.data;
  const c = cmp.data;

  function orderCsv(supplierId: string, name: string) {
    if (!c) return;
    const items = supplierOrderItems(c, supplierId, onlyCheapest);
    const prices = new Map(c.lines.flatMap((l) => l.offers.filter((o) => o.supplierId === supplierId).map((o) => [o.number, o.unitPrice] as const)));
    const rows = [['Artikelnummer', 'EAN', 'Bezeichnung', 'Menge', 'Einheit', 'EK netto je Einheit', 'Summe'],
      ...items.map((i) => {
        const up = prices.get(i.number) ?? null;
        return [i.number, i.ean ?? '', i.name, i.qty, i.unit, up, up == null ? null : Math.round(up * i.qty * 100) / 100];
      })];
    saveText(safeFileName(`Bestellliste ${name} ${p?.number ?? ''}.csv`), toCsv(rows), 'text/csv');
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted small"><Link to={`/projekte/${id}`}>{p ? `${p.number} · ${p.name}` : 'Projekt'}</Link></div>
          <h1>Einkauf &amp; Großhändlervergleich</h1>
          <div className="muted small">Netto-EK aus DATANORM bzw. zurückgeholten Shop-Warenkörben; je Händler das günstigste zugeordnete Angebot.</div>
        </div>
        <div className="actions">
          <Link className="btn" to={`/projekte/${id}/kalkulation`}>Kalkulation</Link>
          <Link className="btn" to="/einkauf">Warenkörbe</Link>
        </div>
      </div>
      <ErrorBox error={project.error ?? cmp.error ?? start.error} />
      <PunchoutNotice form={started} />
      {cmp.isLoading && <p className="muted">Vergleich wird berechnet …</p>}
      {c && (c.needs === 0 ? (
        <section className="card">
          <p>In der Stückliste ist noch kein Artikel aus dem Artikelstamm gewählt{c.unlinkedPositions ? ` (${c.unlinkedPositions} Positionen ohne Artikel)` : ''}.</p>
          <p className="muted small">Erst wenn Stücklistenpositionen Artikeln zugeordnet sind und diese Artikel mit Händlerartikeln verknüpft sind (Artikelstamm → Großhändler), lässt sich vergleichen.</p>
        </section>
      ) : (
        <>
          <div className="grid-2">
            <section className="card">
              <h2>Summen Material (EK netto)</h2>
              <dl className="totals">
                <dt>Aktueller EK im Artikelstamm</dt>
                <dd className="right">{fmtEur(c.currentTotal)} <span className="muted small">({c.currentCovered}/{c.needs} mit Preis)</span></dd>
                <dt>Bestmix (jede Position beim günstigsten Händler)</dt>
                <dd className="right"><strong>{fmtEur(c.bestMix.total)}</strong> <span className="muted small">({c.bestMix.covered}/{c.needs})</span></dd>
                {c.bestMix.covered === c.currentCovered && c.currentTotal > c.bestMix.total && (
                  <><dt className="sep">Ersparnis gegenüber Artikelstamm</dt><dd className="sep right">{fmtEur(c.currentTotal - c.bestMix.total)}</dd></>
                )}
              </dl>
              {c.unlinkedPositions > 0 && <p className="hint warn">{c.unlinkedPositions} Stücklistenposition(en) ohne Artikel aus dem Stamm sind nicht im Vergleich.</p>}
            </section>
            <section className="card">
              <h2>So geht's</h2>
              <ul className="hint">
                <li>„Warenkorb senden" übergibt die Positionen per IDS-Connect an den Shop; dort prüfen, ggf. bestellen und „zurück übertragen".</li>
                <li>Zurückgeholte Warenkörbe aktualisieren auf Wunsch die Händlerpreise (Preisstand heute).</li>
                <li>Den EK in den Artikelstamm übernehmen Sie beim Großhändler unter „EK übernehmen".</li>
              </ul>
              <label className="check"><input type="checkbox" checked={onlyCheapest} onChange={(e) => setOnlyCheapest(e.target.checked)} /> Bestellliste je Händler nur mit den Positionen, bei denen er am günstigsten ist</label>
            </section>
          </div>

          <section className="card">
            <h2>Händler</h2>
            {c.suppliers.length === 0 ? <p className="muted">Keiner der Artikel ist einem Händlerartikel zugeordnet.</p> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Großhändler</th><th className="right">Abdeckung</th><th className="right">Summe EK</th><th className="right">günstigste Pos.</th><th>ältester Preis</th><th /></tr></thead>
                  <tbody>
                    {c.suppliers.map((s) => (
                      <tr key={s.id}>
                        <td>
                          {me.permissions.articlesManage ? <Link to={`/artikel/grosshaendler/${s.id}`}>{s.name}</Link> : s.name}
                          {s.shopType !== 'none' && <> <Badge tone="info">{SHOP_TYPE_LABELS[s.shopType]}</Badge></>}
                        </td>
                        <td data-label="Abdeckung" className="right">{s.covered}/{c.needs}{s.covered < c.needs && <div className="muted small">{c.needs - s.covered} fehlen</div>}</td>
                        <td data-label="Summe EK" className="right">{fmtEur(s.total)}</td>
                        <td data-label="günstigste Positionen" className="right">{s.cheapestCount}</td>
                        <td data-label="ältester Preis">{fmtIsoDate(s.oldestPriceDate)}</td>
                        <td><div className="actions" style={{ justifyContent: 'flex-end' }}>
                          {s.shopType === 'ids' && <button className="btn btn-small btn-primary" disabled={start.isPending} onClick={() => start.mutate({ supplierId: s.id, action: 'WKS' })} title={PUNCHOUT_ACTION_LABELS.WKS}>Warenkorb senden</button>}
                          {s.shopType !== 'none' && <button className="btn btn-small" disabled={start.isPending} onClick={() => start.mutate({ supplierId: s.id, action: s.shopType === 'oci' ? 'OCI' : 'WKE' })}>Shop öffnen</button>}
                          <button className="btn btn-small" onClick={() => orderCsv(s.id, s.name)}>Bestellliste CSV</button>
                        </div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="card">
            <h2>Positionen</h2>
            <div className="table-wrap">
              <table className="table compare-table">
                <thead>
                  <tr>
                    <th>Artikel</th><th className="right">Menge</th><th className="right">EK Stamm</th>
                    {c.suppliers.map((s) => <th key={s.id} className="right">{s.name}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {c.lines.map((l) => (
                    <tr key={l.articleId}>
                      <td>{l.name}<div className="muted small">{l.articleNumber}</div></td>
                      <td data-label="Menge" className="right nowrap">{fmtNum(l.qty)} {l.unit}</td>
                      <td data-label="EK Stamm" className="right">{l.currentPrice == null ? '–' : fmtEur(l.currentPrice)}</td>
                      {c.suppliers.map((s) => {
                        const o = l.offers.find((x) => x.supplierId === s.id);
                        const best = l.bestSupplierId === s.id;
                        return (
                          <td key={s.id} data-label={s.name} className={`right${best ? ' best' : ''}`}>
                            {!o ? <span className="muted">–</span> : (
                              <>
                                {o.unitPrice == null ? <span className="muted">kein Preis</span> : fmtEur(o.unitPrice)}
                                <div className="muted small">
                                  {s.shopType === 'ids'
                                    ? <button className="btn-link" title={PUNCHOUT_ACTION_LABELS.ADL} onClick={() => start.mutate({ supplierId: s.id, action: 'ADL', articleNumber: o.number })}>{o.number}</button>
                                    : o.number}
                                  {o.priceDate ? ` · ${fmtIsoDate(o.priceDate)}` : ''}
                                </div>
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empfangene Warenkörbe
// ---------------------------------------------------------------------------

interface PunchoutRow {
  id: string; supplierId: string; supplierName: string; projectId: string | null; projectName: string | null; userName: string | null;
  action: PunchoutAction; status: PunchoutDetail['status']; itemCount: number; error: string; createdAt: string; receivedAt: string | null; appliedAt: string | null;
}

const STATUS_LABEL: Record<PunchoutDetail['status'], [string, 'neutral' | 'ok' | 'warn' | 'error' | 'info']> = {
  offen: ['wartet auf Shop', 'neutral'], empfangen: ['empfangen', 'info'], uebernommen: ['übernommen', 'ok'], abgelaufen: ['abgelaufen', 'warn'],
};
const FEHLER: Record<string, string> = {
  link: 'Der Rücksprung-Link des Shops ist ungültig. Bitte den Shop erneut aus dem Verteilerplaner öffnen.',
  abgelaufen: 'Der Rücksprung-Link ist abgelaufen (4 Stunden). Bitte den Shop erneut aus dem Verteilerplaner öffnen.',
};

export function PunchoutListPage() {
  const [sp] = useSearchParams();
  const fehler = sp.get('fehler');
  const q = useQuery({ queryKey: ['punchouts'], queryFn: () => get<PunchoutRow[]>('/api/punchouts') });
  return (
    <div>
      <div className="page-head"><div><h1>Einkauf · Warenkörbe</h1><div className="muted small">Aus Händler-Shops zurückgeholte Warenkörbe (IDS-Connect / OCI)</div></div></div>
      {fehler && <div className="alert alert-error">{FEHLER[fehler] ?? 'Der Warenkorb konnte nicht angenommen werden.'}</div>}
      <ErrorBox error={q.error} />
      <section className="card">
        {q.data && !q.data.length && <p className="muted">Noch keine Shop-Vorgänge. Den Shop öffnen Sie im Projekt unter „Einkauf" oder beim Großhändler unter „Shop-Anbindung".</p>}
        {!!q.data?.length && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Gestartet</th><th>Großhändler</th><th>Projekt</th><th>Vorgang</th><th className="right">Positionen</th><th>Status</th></tr></thead>
              <tbody>
                {q.data.map((r) => (
                  <tr key={r.id}>
                    <td><Link to={`/einkauf/${r.id}`}>{fmtDateTime(r.createdAt)}</Link><div className="muted small">{r.userName}</div></td>
                    <td data-label="Großhändler">{r.supplierName}</td>
                    <td data-label="Projekt">{r.projectName ?? '–'}</td>
                    <td data-label="Vorgang">{r.action}</td>
                    <td data-label="Positionen" className="right">{r.itemCount || '–'}</td>
                    <td><Badge tone={r.error ? 'error' : STATUS_LABEL[r.status][1]}>{r.error ? 'Fehler' : STATUS_LABEL[r.status][0]}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function PunchoutPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['punchout', id],
    queryFn: () => get<PunchoutDetail & { error: string }>(`/api/punchouts/${id}`),
    refetchInterval: (query) => (query.state.data?.status === 'offen' ? 3000 : false),
  });
  const projects = useQuery({ queryKey: ['projects', 'all'], queryFn: () => get<{ id: string; number: string; name: string }[]>('/api/projects') });
  const [sel, setSel] = useState<Set<number> | null>(null);
  const [updatePrices, setUpdatePrices] = useState(true);
  const [createSa, setCreateSa] = useState(true);
  const [projectId, setProjectId] = useState<string>('');
  useEffect(() => {
    if (q.data?.lines && sel === null && q.data.cart) setSel(new Set(q.data.lines.map((_, i) => i)));
  }, [q.data, sel]);
  const apply = useMutation({
    mutationFn: () => post<PunchoutApplyResult>(`/api/punchouts/${id}/apply`, {
      updatePrices, createSupplierArticles: createSa, addToProjectId: projectId || null, lines: [...(sel ?? [])],
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['punchout', id] }); void qc.invalidateQueries({ queryKey: ['punchouts'] }); },
  });
  const d = q.data;
  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (!d) return <ErrorBox error={q.error} />;
  const st = STATUS_LABEL[d.status];
  const lines = d.lines;
  const total = lines.reduce((s, l, i) => s + ((sel?.has(i) && l.unitPrice != null) ? l.unitPrice * l.qty : 0), 0);
  const canApply = me?.permissions.articlesManage && d.cart && d.status !== 'uebernommen';
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted small"><Link to="/einkauf">Einkauf · Warenkörbe</Link></div>
          <h1>Warenkorb {d.supplierName}</h1>
          <div className="muted small">
            gestartet {fmtDateTime(d.createdAt)}{d.receivedAt && <> · empfangen {fmtDateTime(d.receivedAt)}</>}
            {d.projectId && <> · Projekt <Link to={`/projekte/${d.projectId}/einkauf`}>{d.projectName}</Link></>}
          </div>
        </div>
        <div className="actions"><Badge tone={st[1]}>{st[0]}</Badge></div>
      </div>
      {d.status === 'offen' && !d.error && (
        <div className="alert alert-warn" role="status">Warte auf den Warenkorb aus dem Shop … Im Shop „Warenkorb übertragen" bzw. „zurück zur Software" wählen. Diese Seite aktualisiert sich selbst.</div>
      )}
      {d.error && <div className="alert alert-error">Die Rückgabe des Shops war nicht lesbar: {d.error}{d.status === 'offen' && ' – der Shop kann es erneut versuchen.'}</div>}
      {d.cart?.ordered && <div className="alert alert-warn">Der Shop meldet „Warenkorbrückgabe mit Bestellung": Diese Positionen wurden beim Händler bereits bestellt.</div>}
      {!!d.cart?.warnings.length && <div className="alert alert-warn"><ul className="hint">{d.cart.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
      <ErrorBox error={apply.error} />
      {apply.data && (
        <div className="alert alert-ok" role="status">
          Übernommen: {apply.data.pricesUpdated} Preise aktualisiert, {apply.data.supplierArticlesCreated} Händlerartikel angelegt
          {apply.data.itemsAdded > 0 && <>, {apply.data.itemsAdded} Positionen in die Kalkulation übernommen</>}.
          {projectId && <> <Link to={`/projekte/${projectId}/kalkulation`}>Zur Kalkulation</Link></>}
        </div>
      )}
      {d.cart && (
        <section className="card">
          <div className="section-head">
            <h2>{lines.length} Positionen{d.cart.kommission ? ` · Kommission ${d.cart.kommission}` : ''}</h2>
            <span className="muted small">{d.cart.format === 'ids' ? `IDS-Connect ${d.cart.version}` : 'OCI'} · Summe Auswahl {fmtEur(total)}</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  {canApply && <th><input type="checkbox" aria-label="alle auswählen" checked={sel?.size === lines.length} onChange={(e) => setSel(new Set(e.target.checked ? lines.map((_, i) => i) : []))} /></th>}
                  <th>Artikel</th><th className="right">Menge</th><th className="right">EK netto/Einheit</th><th className="right">bisher</th><th>Zuordnung</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const diff = l.unitPrice != null && l.currentPrice != null && l.currentPrice > 0 ? (l.unitPrice / l.currentPrice - 1) * 100 : null;
                  return (
                    <tr key={i}>
                      {canApply && <td><input type="checkbox" aria-label={`Position ${i + 1} übernehmen`} checked={!!sel?.has(i)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(i); else n.delete(i); setSel(n); }} /></td>}
                      <td>{l.name || <span className="muted">ohne Bezeichnung</span>}<div className="muted small">{l.number}{l.ean ? ` · EAN ${l.ean}` : ''}{l.note ? ` · ${l.note}` : ''}</div>{l.error && <div className="hint warn">{l.error}</div>}</td>
                      <td data-label="Menge" className="right nowrap">{fmtNum(l.qty)} {l.unit}</td>
                      <td data-label="EK netto/Einheit" className="right">{l.unitPrice == null ? '–' : fmtEur(l.unitPrice)}{l.priceBasis !== 1 && l.netPrice != null && <div className="muted small">{fmtEur(l.netPrice)} / {fmtNum(l.priceBasis, 0)}</div>}</td>
                      <td data-label="bisher" className="right">{l.currentPrice == null ? '–' : fmtEur(l.currentPrice)}{diff != null && Math.abs(diff) >= 0.5 && <div className={`small ${diff > 0 ? 'hint warn' : 'hint ok'}`}>{diff > 0 ? '+' : ''}{fmtNum(diff, 1)} %</div>}</td>
                      <td>
                        {l.supplierArticleId ? <Badge tone="ok">bekannt</Badge> : <Badge tone="info">neu</Badge>}
                        {l.articleName && <div className="muted small">{l.articleName}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {canApply && (
        <section className="card form-grid">
          <h2>Übernehmen</h2>
          <label className="check"><input type="checkbox" checked={updatePrices} onChange={(e) => setUpdatePrices(e.target.checked)} /> Preise der bekannten Händlerartikel aktualisieren (Netto, Preisstand heute)</label>
          <label className="check"><input type="checkbox" checked={createSa} onChange={(e) => setCreateSa(e.target.checked)} /> unbekannte Artikel als Händlerartikel anlegen</label>
          <Select label="Positionen zusätzlich in die Kalkulation eines Projekts übernehmen" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">– nicht übernehmen –</option>
            {d.projectId && <option value={d.projectId}>{d.projectName} (aus diesem Vorgang)</option>}
            {projects.data?.filter((p) => p.id !== d.projectId).map((p) => <option key={p.id} value={p.id}>{p.number} · {p.name}</option>)}
          </Select>
          {projectId && <p className="hint">Die Positionen werden als Zusatzpositionen mit dem Shop-Preis als EK angelegt – Geräte aus der Planung stehen schon in der Stückliste.</p>}
          <div className="actions">
            <button className="btn btn-primary" disabled={apply.isPending || !sel?.size} onClick={() => apply.mutate()}>{sel?.size ?? 0} Positionen übernehmen</button>
          </div>
        </section>
      )}
    </div>
  );
}

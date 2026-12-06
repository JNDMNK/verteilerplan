/**
 * Großhändler: Liste (Tab im Artikelstamm) und Detailseite mit DATANORM-Import (Vorschau → übernehmen),
 * Rabattgruppen, Zuordnung zum eigenen Artikelstamm und EK-Übernahme.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ARTICLE_KIND_LABELS, guessArticleFromText,
  type ApplyPricesResult, type Article, type DatanormImportResult, type DatanormJob, type Supplier, type SupplierArticle, type SupplierInput,
} from '@vp/shared';
import { del, get, isNetworkError, post, put } from '../api';
import { ArticlePicker } from '../components/ArticlePicker';
import { Badge, DecimalInput, ErrorBox, Field, Modal, TextArea, TextField } from '../components/ui';
import { fmtDateTime, fmtEur, fmtIsoDate, fmtNum } from '../format';
import { isPriceOld, useArticleGroups } from './ArticlesPage';
import { ShopSettings } from './PurchasingPage';

const EMPTY: SupplierInput = { name: '', customerNumber: '', contact: '', notes: '', active: true };

export function useSuppliers() {
  return useQuery({ queryKey: ['suppliers'], queryFn: () => get<Supplier[]>('/api/suppliers') });
}

export function SupplierList() {
  const q = useSuppliers();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState<SupplierInput | null>(null);
  const create = useMutation({
    mutationFn: (b: SupplierInput) => post<{ id: string }>('/api/suppliers', b),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['suppliers'] }); setForm(null); navigate(`/artikel/grosshaendler/${r.id}`); },
  });
  return (
    <section>
      <div className="actions" style={{ marginBottom: '0.75rem' }}>
        <button className="btn btn-primary" onClick={() => setForm({ ...EMPTY })}>Großhändler anlegen</button>
      </div>
      <p className="muted small">
        Je Großhändler die DATANORM-Dateien (Version 4 oder 5) einlesen, eigene Rabatte je Rabattgruppe hinterlegen und die Händlerartikel
        mit dem Artikelstamm verknüpfen. Der Netto-EK lässt sich dann mit einem Klick in den Artikelstamm übernehmen.
      </p>
      <ErrorBox error={q.error} />
      {q.data?.length === 0 && <div className="empty card">Noch keine Großhändler angelegt.</div>}
      <ul className="project-list">
        {q.data?.map((s) => (
          <li key={s.id}>
            <Link to={`/artikel/grosshaendler/${s.id}`} className="project-card">
              <div>
                <div className="pc-title">{s.name}{s.customerNumber && <span className="muted"> · Kd.-Nr. {s.customerNumber}</span>}</div>
                <div className="pc-sub">
                  {fmtNum(s.articleCount, 0)} Artikel · {fmtNum(s.linkedCount, 0)} zugeordnet
                  {s.lastImport ? ` · Preisstand ${fmtIsoDate(s.lastImport.priceDate)}` : ' · noch kein Import'}
                </div>
              </div>
              <div className="pc-meta">
                {!s.active && <Badge>inaktiv</Badge>}
                {s.lastImport && isPriceOld(s.lastImport.priceDate, 120) && <Badge tone="warn">Preise alt</Badge>}
              </div>
            </Link>
          </li>
        ))}
      </ul>
      <SupplierForm value={form} onClose={() => setForm(null)} onSave={(b) => create.mutate(b)} error={create.error} pending={create.isPending} />
    </section>
  );
}

function SupplierForm({ value, onClose, onSave, error, pending }: {
  value: SupplierInput | null; onClose: () => void; onSave: (b: SupplierInput) => void; error: unknown; pending: boolean;
}) {
  const [f, setF] = useState<SupplierInput>(EMPTY);
  useEffect(() => { if (value) setF(value); }, [value]);
  return (
    <Modal title="Großhändler" open={!!value} onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn-primary" disabled={pending || !f.name.trim()} onClick={() => onSave(f)}>Speichern</button>
      </>
    }>
      <div className="form-grid">
        <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus />
        <TextField label="Kundennummer" value={f.customerNumber} onChange={(e) => setF({ ...f, customerNumber: e.target.value })} />
        <TextArea label="Ansprechpartner / Kontakt" value={f.contact} onChange={(e) => setF({ ...f, contact: e.target.value })} rows={2} />
        <TextArea label="Notizen" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={2} />
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> aktiv</label>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}

type Tab = 'import' | 'artikel' | 'rabatte' | 'shop' | 'protokoll';

export function SupplierPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const list = useSuppliers();
  const s = list.data?.find((x) => x.id === id);
  const [tab, setTab] = useState<Tab>('import');
  const [edit, setEdit] = useState<SupplierInput | null>(null);
  const save = useMutation({
    mutationFn: (b: SupplierInput) => put(`/api/suppliers/${id}`, b),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['suppliers'] }); setEdit(null); },
  });
  const remove = useMutation({
    mutationFn: () => del(`/api/suppliers/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['suppliers'] }); navigate('/artikel?tab=grosshaendler'); },
  });
  if (list.isLoading) return <p className="muted">Lädt …</p>;
  if (!s) return <ErrorBox error={list.error ?? new Error('Großhändler nicht gefunden')} />;
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted small"><Link to="/artikel?tab=grosshaendler">Artikelstamm · Großhändler</Link></div>
          <h1>{s.name}</h1>
          <div className="muted small">
            {fmtNum(s.articleCount, 0)} Artikel · {fmtNum(s.linkedCount, 0)} zugeordnet
            {s.lastImport && <> · letzter Import {fmtDateTime(s.lastImport.at)} · Preisstand {fmtIsoDate(s.lastImport.priceDate)}</>}
          </div>
        </div>
        <div className="actions">
          <button className="btn" onClick={() => setEdit({ name: s.name, customerNumber: s.customerNumber, contact: s.contact, notes: s.notes, active: s.active })}>Bearbeiten</button>
          <button className="btn btn-danger" onClick={() => { if (confirm(`${s.name} mit allen ${s.articleCount} Händlerartikeln löschen? Der eigene Artikelstamm bleibt erhalten.`)) remove.mutate(); }}>Löschen</button>
        </div>
      </div>
      <ErrorBox error={remove.error} />
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'import'} onClick={() => setTab('import')}>DATANORM-Import</button>
        <button role="tab" aria-selected={tab === 'artikel'} onClick={() => setTab('artikel')}>Artikel &amp; Zuordnung</button>
        <button role="tab" aria-selected={tab === 'rabatte'} onClick={() => setTab('rabatte')}>Rabattgruppen</button>
        <button role="tab" aria-selected={tab === 'shop'} onClick={() => setTab('shop')}>Shop-Anbindung</button>
        <button role="tab" aria-selected={tab === 'protokoll'} onClick={() => setTab('protokoll')}>Protokoll</button>
      </div>
      {tab === 'import' && <DatanormImport supplier={s} onDone={() => setTab('artikel')} />}
      {tab === 'artikel' && <SupplierArticles supplier={s} />}
      {tab === 'rabatte' && <Discounts supplierId={s.id} />}
      {tab === 'shop' && <ShopSettings supplier={s} />}
      {tab === 'protokoll' && <ImportLog supplierId={s.id} />}
      <SupplierForm value={edit} onClose={() => setEdit(null)} onSave={(b) => save.mutate(b)} error={save.error} pending={save.isPending} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// DATANORM-Import
// ---------------------------------------------------------------------------

async function toBase64(buf: ArrayBuffer): Promise<string> {
  const blob = new Blob([buf]);
  const url: string = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(',') + 1);
}

async function packFile(f: File): Promise<{ name: string; data: string; gzip: boolean }> {
  if (typeof CompressionStream !== 'undefined') {
    const gz = await new Response(f.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    return { name: f.name, data: await toBase64(gz), gzip: true };
  }
  return { name: f.name, data: await toBase64(await f.arrayBuffer()), gzip: false };
}

function DatanormImport({ supplier, onDone }: { supplier: Supplier; onDone: () => void }) {
  const qc = useQueryClient();
  const [files, setFiles] = useState<{ name: string; data: string; gzip: boolean }[]>([]);
  const [opts, setOpts] = useState({ replaceAll: false, importDiscounts: supplier.articleCount === 0, autoLink: true });
  const [result, setResult] = useState<DatanormImportResult | null>(null);
  const [packing, setPacking] = useState(false);
  const [job, setJob] = useState<DatanormJob | null>(null);
  const run = useMutation({
    // läuft im Hintergrund: große Kataloge dauern länger als das Zeitlimit üblicher Reverse-Proxys (NPM: 60 s → 504)
    mutationFn: async (dryRun: boolean) => {
      let j = await post<DatanormJob>(`/api/suppliers/${supplier.id}/datanorm`, { files, dryRun, ...opts, background: true });
      setJob(j);
      while (j.status === 'running') {
        await new Promise((res) => setTimeout(res, 1500));
        try { j = await get<DatanormJob>(`/api/datanorm-jobs/${j.id}`); setJob(j); }
        catch (e) { if (!isNetworkError(e)) throw e; } // kurzer Aussetzer: weiter abfragen
      }
      if (j.status === 'error' || !j.result) throw new Error(j.error ?? 'Import fehlgeschlagen.');
      return j.result;
    },
    onSettled: () => setJob(null),
    onSuccess: (r) => {
      setResult(r);
      if (!r.dryRun) {
        void qc.invalidateQueries({ queryKey: ['suppliers'] });
        void qc.invalidateQueries({ queryKey: ['supplier'] });
      }
    },
  });
  useEffect(() => { if (files.length) { setResult(null); run.mutate(true); } }, [files, opts]); // eslint-disable-line react-hooks/exhaustive-deps

  async function choose(list: FileList | null) {
    if (!list?.length) return;
    setPacking(true);
    try { setFiles(await Promise.all([...list].map(packFile))); } finally { setPacking(false); }
  }

  const r = result;
  return (
    <section className="card form-grid">
      <h2>DATANORM-Dateien einlesen</h2>
      <p className="muted small">
        DATANORM 4 oder 5 vom Großhändler (z. B. <code>DATANORM.001</code>, <code>.RAB</code>, <code>.WRG</code> – ZIP vorher entpacken).
        Es werden Artikel (A/B-Sätze), Preisänderungen (P), Rabattgruppen (R) und Warengruppen (S) gelesen. Am besten alle Dateien zusammen wählen. Zuerst erscheint eine <b>Vorschau</b>;
        gespeichert wird erst nach Bestätigung. Prüfen Sie beim ersten Import einige Preise gegen die Händlerpreisliste – vor allem die Preiseinheit (je 1/10/100 Stück).
      </p>
      <Field label="Dateien">{(fid) => <input id={fid} type="file" multiple onChange={(e) => void choose(e.target.files)} />}</Field>
      <div className="check-list">
        <label className="check"><input type="checkbox" checked={opts.autoLink} onChange={(e) => setOpts({ ...opts, autoLink: e.target.checked })} /> neue Artikel per EAN mit dem Artikelstamm verknüpfen</label>
        <label className="check"><input type="checkbox" checked={opts.importDiscounts} onChange={(e) => setOpts({ ...opts, importDiscounts: e.target.checked })} /> Rabatte aus der Datei übernehmen (überschreibt eigene Konditionen gleicher Rabattgruppe)</label>
        <label className="check"><input type="checkbox" checked={opts.replaceAll} onChange={(e) => setOpts({ ...opts, replaceAll: e.target.checked })} /> Vollbestand: Händlerartikel, die nicht in der Datei stehen, entfernen</label>
      </div>
      {packing && <p className="muted">Dateien werden vorbereitet …</p>}
      {run.isPending && (
        <div role="status">
          <p className="muted">{job ? `${job.phase}${job.total ? ` – ${Math.min(100, Math.round((job.done / job.total) * 100))} %` : ''} …` : 'Wird hochgeladen …'}</p>
          {job && job.total > 0 && <progress max={job.total} value={job.done} style={{ width: '100%' }} />}
          <p className="hint">Große Kataloge brauchen einige Minuten. Die Seite kann offen bleiben, der Import läuft auf dem Server.</p>
        </div>
      )}
      <ErrorBox error={run.error} />
      {r && (
        <>
          <div className={`alert ${r.dryRun ? 'alert-warn' : 'alert-ok'}`}>
            {r.dryRun ? 'Vorschau – noch nichts gespeichert. ' : 'Import gespeichert. '}
            DATANORM {r.version ?? '?'} · Preisstand {fmtIsoDate(r.priceDate)} · {fmtNum(r.articles, 0)} Artikel:
            {' '}{fmtNum(r.created, 0)} neu, {fmtNum(r.changed, 0)} geändert, {fmtNum(r.unchanged, 0)} unverändert
            {r.removed ? `, ${fmtNum(r.removed, 0)} entfernt` : ''}
            {r.autoLinked ? ` · ${fmtNum(r.autoLinked, 0)} per EAN verknüpft` : ''}.
          </div>
          <dl className="dl small">
            {r.supplierText && <><dt>Kopfzeile</dt><dd>{r.supplierText}</dd></>}
            <dt>Sätze</dt><dd>{Object.entries(r.records).map(([k, v]) => `${k}: ${fmtNum(v, 0)}`).join(' · ')}</dd>
            <dt>Zeichensatz</dt><dd>{r.encoding}</dd>
            {r.productGroups > 0 && <><dt>Warengruppen</dt><dd>{fmtNum(r.productGroups, 0)} Bezeichnungen</dd></>}
            {r.discounts.length > 0 && <><dt>Rabattgruppen</dt><dd>{r.discounts.length} in der Datei{!opts.importDiscounts && ' (werden nicht übernommen)'}</dd></>}
          </dl>
          {r.warnings.map((w) => <div key={w} className="alert alert-warn">{w}</div>)}
          {r.errorCount > 0 && (
            <details>
              <summary>{r.errorCount} Zeilen nicht lesbar</summary>
              <ul className="hint warn">{r.errors.slice(0, 50).map((e, i) => <li key={i}>{e.file} Zeile {e.line}: {e.message}</li>)}</ul>
            </details>
          )}
          {r.priceChanges.length > 0 && (
            <details open={r.priceChanges.some((c) => Math.abs(c.changePercent) >= 50)}>
              <summary>Größte Preisänderungen (Preis je Einheit)</summary>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Art.-Nr.</th><th>Bezeichnung</th><th className="right">alt</th><th className="right">neu</th><th className="right">%</th></tr></thead>
                  <tbody>
                    {r.priceChanges.slice(0, 30).map((c) => (
                      <tr key={c.number} className={Math.abs(c.changePercent) >= 50 ? 'row-warn' : ''}>
                        <td>{c.number}</td><td>{c.name}</td><td className="right">{fmtEur(c.old)}</td><td className="right">{fmtEur(c.new)}</td>
                        <td className="right">{c.changePercent > 0 ? '+' : ''}{fmtNum(c.changePercent, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          {r.dryRun ? (
            <div className="actions">
              <button className="btn btn-primary" onClick={() => run.mutate(false)} disabled={run.isPending}>Import übernehmen</button>
              <button className="btn" onClick={() => { setFiles([]); setResult(null); }}>Verwerfen</button>
            </div>
          ) : (
            <div className="actions"><button className="btn btn-primary" onClick={onDone}>Weiter zur Zuordnung</button></div>
          )}
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Händlerartikel, Zuordnung, EK-Übernahme
// ---------------------------------------------------------------------------

function SupplierArticles({ supplier }: { supplier: Supplier }) {
  const qc = useQueryClient();
  const groups = useArticleGroups();
  const [q, setQ] = useState('');
  const [linked, setLinked] = useState<'all' | 'yes' | 'no'>('all');
  const [offset, setOffset] = useState(0);
  const [picking, setPicking] = useState<SupplierArticle | null>(null);
  const [creating, setCreating] = useState<SupplierArticle | null>(null);
  const [apply, setApply] = useState<{ mode: 'all' | 'cheaper' | 'missing'; result: ApplyPricesResult | null } | null>(null);
  const LIMIT = 100;
  useEffect(() => setOffset(0), [q, linked]);
  const list = useQuery({
    queryKey: ['supplier', supplier.id, 'articles', q, linked, offset],
    queryFn: () => get<{ total: number; items: SupplierArticle[] }>(`/api/suppliers/${supplier.id}/articles?q=${encodeURIComponent(q)}&linked=${linked}&limit=${LIMIT}&offset=${offset}`),
    placeholderData: (prev) => prev,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['supplier', supplier.id] });
    void qc.invalidateQueries({ queryKey: ['suppliers'] });
  };
  const link = useMutation({
    mutationFn: ({ id, articleId }: { id: string; articleId: string | null }) => put(`/api/supplier-articles/${id}/link`, { articleId }),
    onSuccess: () => { setPicking(null); refresh(); },
  });
  const autoLink = useMutation({ mutationFn: () => post<{ linked: number }>(`/api/suppliers/${supplier.id}/auto-link`), onSuccess: refresh });
  const applyRun = useMutation({
    mutationFn: (v: { mode: 'all' | 'cheaper' | 'missing'; dryRun: boolean }) => post<ApplyPricesResult>(`/api/suppliers/${supplier.id}/apply-prices`, v),
    onSuccess: (r, v) => {
      setApply({ mode: v.mode, result: r });
      if (!r.dryRun) { void qc.invalidateQueries({ queryKey: ['articles'] }); refresh(); }
    },
  });
  const openApply = (mode: 'all' | 'cheaper' | 'missing') => { setApply({ mode, result: null }); applyRun.mutate({ mode, dryRun: true }); };
  const total = list.data?.total ?? 0;

  return (
    <section>
      <div className="toolbar">
        <input type="search" placeholder="Art.-Nr., EAN oder Text …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Händlerartikel suchen" />
        <div className="segmented">
          {(['all', 'no', 'yes'] as const).map((v) => (
            <button key={v} className={linked === v ? 'on' : ''} onClick={() => setLinked(v)}>{{ all: 'Alle', no: 'Nicht zugeordnet', yes: 'Zugeordnet' }[v]}</button>
          ))}
        </div>
        <div className="actions">
          <button className="btn btn-small" onClick={() => autoLink.mutate()} disabled={autoLink.isPending}>Per EAN verknüpfen</button>
          <button className="btn btn-small btn-primary" onClick={() => openApply('all')} disabled={!supplier.linkedCount}>EK in Artikelstamm übernehmen</button>
        </div>
      </div>
      {autoLink.data && <div className="alert alert-ok">{autoLink.data.linked} Artikel per EAN verknüpft.</div>}
      <ErrorBox error={list.error ?? link.error ?? autoLink.error} />
      {total === 0 && !list.isLoading && <div className="empty card">{supplier.articleCount ? 'Keine Treffer.' : 'Noch keine Händlerartikel – zuerst DATANORM einlesen.'}</div>}
      {total > 0 && (
        <div className="table-wrap">
          <table className="table supplier-table">
            <thead>
              <tr><th>Art.-Nr.</th><th>Bezeichnung</th><th className="right">Preis</th><th>RG</th><th className="right">Netto-EK</th><th>Eigener Artikel</th></tr>
            </thead>
            <tbody>
              {list.data!.items.map((a) => (
                <tr key={a.id}>
                  <td className="nowrap">{a.number}{a.ean && <div className="small muted">{a.ean}</div>}</td>
                  <td>{a.name}<div className="small muted">{[a.unit, a.productGroup && `WG ${a.productGroup}${a.productGroupName ? ` ${a.productGroupName}` : ""}`, a.priceDate && `Stand ${fmtIsoDate(a.priceDate)}`].filter(Boolean).join(' · ')}</div></td>
                  <td className="right nowrap">
                    {a.price == null ? '–' : fmtEur(a.price)}
                    <div className="small muted">{a.priceKind === 'net' ? 'netto' : 'Liste'}{a.priceUnit > 1 ? ` je ${a.priceUnit}` : ''}</div>
                  </td>
                  <td className="nowrap">{a.discountGroup}{a.priceKind === 'list' && a.discountGroup && <div className="small muted">{a.discountPercent == null ? 'kein Rabatt' : `−${fmtNum(a.discountPercent)} %`}</div>}</td>
                  <td className="right nowrap"><b>{a.netUnitPrice == null ? '–' : fmtEur(a.netUnitPrice)}</b></td>
                  <td>
                    {a.articleId ? (
                      <div className="linked">
                        <span>{a.articleName}{a.articleNumber && <span className="muted small"> · {a.articleNumber}</span>}</span>
                        <button className="btn btn-small btn-link" onClick={() => setPicking(a)}>ändern</button>
                        <button className="btn btn-small btn-link" onClick={() => link.mutate({ id: a.id, articleId: null })} aria-label="Zuordnung lösen">lösen</button>
                      </div>
                    ) : (
                      <div className="actions">
                        <button className="btn btn-small" onClick={() => setPicking(a)}>Zuordnen</button>
                        <button className="btn btn-small" onClick={() => setCreating(a)}>Als Artikel anlegen</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > LIMIT && (
        <div className="actions pager">
          <button className="btn btn-small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>‹ zurück</button>
          <span className="muted small">{offset + 1}–{Math.min(offset + LIMIT, total)} von {fmtNum(total, 0)}</span>
          <button className="btn btn-small" disabled={offset + LIMIT >= total} onClick={() => setOffset(offset + LIMIT)}>weiter ›</button>
        </div>
      )}

      <ArticlePicker open={!!picking} title={picking ? `Zuordnen: ${picking.name}` : ''} currentId={picking?.articleId ?? undefined}
        onPick={(art: Article) => picking && link.mutate({ id: picking.id, articleId: art.id })} onClose={() => setPicking(null)} />
      <CreateFromSupplier sa={creating} groups={groups.data ?? []} onClose={() => setCreating(null)} onDone={() => { setCreating(null); refresh(); void qc.invalidateQueries({ queryKey: ['articles'] }); }} />

      <Modal title="EK in Artikelstamm übernehmen" open={!!apply} onClose={() => setApply(null)} footer={
        <>
          <button className="btn" onClick={() => setApply(null)}>{apply?.result && !apply.result.dryRun ? 'Schließen' : 'Abbrechen'}</button>
          {apply?.result?.dryRun && apply.result.updated > 0 && (
            <button className="btn btn-primary" onClick={() => applyRun.mutate({ mode: apply.mode, dryRun: false })} disabled={applyRun.isPending}>
              {apply.result.updated} Preise übernehmen
            </button>
          )}
        </>
      }>
        {apply && (
          <div className="form-grid">
            <div className="segmented">
              {(['all', 'cheaper', 'missing'] as const).map((m) => (
                <button key={m} className={apply.mode === m ? 'on' : ''} onClick={() => openApply(m)}>{{ all: 'Alle zugeordneten', cheaper: 'Nur wenn günstiger', missing: 'Nur ohne EK' }[m]}</button>
              ))}
            </div>
            <p className="hint">Übernommen wird der Netto-EK (Listenpreis abzüglich Rabattgruppe) mit Preisstand. Ist ein eigener Artikel mehreren Händlerartikeln zugeordnet, gilt der günstigste.</p>
            <ErrorBox error={applyRun.error} />
            {applyRun.isPending && <p className="muted">Wird berechnet …</p>}
            {apply.result && (
              <>
                <div className={`alert ${apply.result.dryRun ? 'alert-warn' : 'alert-ok'}`}>
                  {apply.result.dryRun ? 'Vorschau: ' : 'Übernommen: '}{apply.result.updated} Artikel{apply.result.dryRun ? ' würden aktualisiert' : ' aktualisiert'},
                  {' '}{apply.result.skipped} unverändert/übersprungen{apply.result.noPrice ? `, ${apply.result.noPrice} ohne Händlerpreis` : ''}.
                </div>
                {apply.result.changes.length > 0 && (
                  <div className="table-wrap">
                    <table className="table">
                      <thead><tr><th>Artikel</th><th className="right">EK alt</th><th className="right">EK neu</th></tr></thead>
                      <tbody>
                        {apply.result.changes.slice(0, 50).map((c) => (
                          <tr key={c.articleId}><td>{c.name}<div className="small muted">Händler-Nr. {c.supplierNumber}</div></td>
                            <td className="right">{c.old == null ? '–' : fmtEur(c.old)}</td><td className="right">{fmtEur(c.new)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </Modal>
    </section>
  );
}

function CreateFromSupplier({ sa, groups, onClose, onDone }: {
  sa: SupplierArticle | null; groups: { id: string; name: string }[]; onClose: () => void; onDone: () => void;
}) {
  const [f, setF] = useState({ kind: '', groupId: '', manufacturer: '', manufacturerNumber: '' });
  const guess = sa ? guessArticleFromText(sa.name) : null;
  useEffect(() => { if (sa) setF({ kind: guessArticleFromText(sa.name).kind ?? 'material', groupId: '', manufacturer: '', manufacturerNumber: '' }); }, [sa]);
  const create = useMutation({
    mutationFn: () => post(`/api/supplier-articles/${sa!.id}/create-article`, { kind: f.kind || undefined, groupId: f.groupId || null, manufacturer: f.manufacturer, manufacturerNumber: f.manufacturerNumber }),
    onSuccess: onDone,
  });
  const attrs = guess ? Object.entries(guess.attributes).map(([k, v]) => `${k}: ${String(v)}`).join(', ') : '';
  return (
    <Modal title="Als eigenen Artikel anlegen" open={!!sa} onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn-primary" onClick={() => create.mutate()} disabled={create.isPending}>Anlegen und zuordnen</button>
      </>
    }>
      {sa && (
        <div className="form-grid">
          <p><b>{sa.name}</b><br /><span className="muted small">Händler-Nr. {sa.number}{sa.ean && ` · EAN ${sa.ean}`} · Netto-EK {sa.netUnitPrice == null ? '–' : fmtEur(sa.netUnitPrice)}</span></p>
          <Field label="Typ" hint={attrs ? `Aus dem Text erkannt: ${attrs}. Merkmale später im Artikelstamm prüfen.` : 'Merkmale (Pole, Nennstrom …) bitte im Artikelstamm ergänzen, damit die Kalkulation den Artikel findet.'}>
            {(fid) => (
              <select id={fid} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
                {Object.entries(ARTICLE_KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            )}
          </Field>
          <Field label="Warengruppe">
            {(fid) => (
              <select id={fid} value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}>
                <option value="">– keine –</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            )}
          </Field>
          <div className="grid-2">
            <TextField label="Hersteller" value={f.manufacturer} onChange={(e) => setF({ ...f, manufacturer: e.target.value })} />
            <TextField label="Hersteller-Nr." value={f.manufacturerNumber} onChange={(e) => setF({ ...f, manufacturerNumber: e.target.value })} />
          </div>
          <ErrorBox error={create.error} />
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rabattgruppen
// ---------------------------------------------------------------------------

interface DiscountRow { code: string; percent: number | null; name: string; articleCount: number }

function Discounts({ supplierId }: { supplierId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['supplier', supplierId, 'discounts'], queryFn: () => get<DiscountRow[]>(`/api/suppliers/${supplierId}/discounts`) });
  const [rows, setRows] = useState<DiscountRow[]>([]);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (q.data) { setRows(q.data); setDirty(false); } }, [q.data]);
  const save = useMutation({
    mutationFn: () => put(`/api/suppliers/${supplierId}/discounts`, rows.filter((r) => r.code.trim() && r.percent != null).map((r) => ({ code: r.code.trim(), percent: r.percent, name: r.name }))),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['supplier', supplierId] }); },
  });
  const upd = (i: number, p: Partial<DiscountRow>) => { setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r))); setDirty(true); };
  return (
    <section className="card form-grid">
      <h2>Rabattgruppen</h2>
      <p className="muted small">Ihre Konditionen beim Händler. Listenpreise werden um den Rabatt ihrer Rabattgruppe gemindert; Nettopreise bleiben unverändert. Gruppen ohne Rabatt (leer) zählen mit 0 %.</p>
      <ErrorBox error={q.error ?? save.error} />
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Rabattgruppe</th><th>Bezeichnung</th><th className="right">Rabatt %</th><th className="right">Artikel</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td><input value={r.code} onChange={(e) => upd(i, { code: e.target.value })} aria-label="Rabattgruppe" style={{ width: '7rem' }} /></td>
                <td><input value={r.name} onChange={(e) => upd(i, { name: e.target.value })} aria-label="Bezeichnung" /></td>
                <td className="right"><DecimalInput value={r.percent} onValue={(v) => upd(i, { percent: v })} aria-label="Rabatt in Prozent" style={{ width: '5.5rem' }} /></td>
                <td className="right">{fmtNum(r.articleCount, 0)}</td>
                <td><button className="btn btn-small btn-link" onClick={() => { setRows(rows.filter((_, j) => j !== i)); setDirty(true); }} aria-label="Zeile entfernen">✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="actions">
        <button className="btn btn-small" onClick={() => { setRows([...rows, { code: '', percent: 0, name: '', articleCount: 0 }]); setDirty(true); }}>Zeile hinzufügen</button>
        <button className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Speichern</button>
        {save.isSuccess && !dirty && <span className="muted small">Gespeichert ✓</span>}
      </div>
    </section>
  );
}

function ImportLog({ supplierId }: { supplierId: string }) {
  const q = useQuery({
    queryKey: ['supplier', supplierId, 'imports'],
    queryFn: () => get<{ id: string; fileName: string; priceDate: string | null; createdAt: string; createdByName: string | null; stats: Record<string, any> }[]>(`/api/suppliers/${supplierId}/imports`),
  });
  return (
    <section className="card">
      <h2>Importprotokoll</h2>
      <ErrorBox error={q.error} />
      {q.data?.length === 0 && <p className="muted">Noch keine Importe.</p>}
      {!!q.data?.length && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Zeitpunkt</th><th>Dateien</th><th>Preisstand</th><th className="right">Artikel</th><th className="right">neu / geändert / entfernt</th></tr></thead>
            <tbody>
              {q.data.map((i) => (
                <tr key={i.id}>
                  <td className="nowrap">{fmtDateTime(i.createdAt)}<div className="small muted">{i.createdByName}</div></td>
                  <td>{i.fileName}<div className="small muted">DATANORM {i.stats.version ?? '?'}{i.stats.errors ? ` · ${i.stats.errors} Fehler` : ''}</div></td>
                  <td>{fmtIsoDate(i.priceDate)}</td>
                  <td className="right">{fmtNum(i.stats.articles ?? 0, 0)}</td>
                  <td className="right">{i.stats.created ?? 0} / {i.stats.changed ?? 0} / {i.stats.removed ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

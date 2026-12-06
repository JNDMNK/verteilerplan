/**
 * Artikelstamm: Artikel suchen/pflegen, Warengruppen mit Faktor, CSV-Import.
 * EK und Faktoren nur mit Recht „EK-Preise sehen"; Pflege mit Recht „Artikel pflegen".
 */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACCESSORY_KEYS, ACCESSORY_LABELS, ARTICLE_CSV_COLUMNS, ARTICLE_KIND_LABELS, ARTICLE_KINDS, ArticleInputSchema, MOUNTING_LABELS,
  MOUNTING_TYPES, type Article, type SupplierArticle, type ArticleGroup, type ArticleInput, type ArticleKind,
} from '@vp/shared';
import { del, get, post, put } from '../api';
import { useAuth } from '../auth';
import { Badge, DecimalField, ErrorBox, Field, Modal, Select, TextArea, TextField } from '../components/ui';
import { fmtEur, fmtIsoDate } from '../format';
import { SupplierList } from './SuppliersPage';

type Tab = 'artikel' | 'gruppen' | 'grosshaendler' | 'import';
const TABS: Tab[] = ['artikel', 'gruppen', 'grosshaendler', 'import'];

export function attributeSummary(a: Pick<Article, 'kind' | 'attributes' | 'teWidth'>): string {
  const t = a.attributes;
  const parts: string[] = [];
  if (t.characteristic || t.ratedCurrent) parts.push(`${t.characteristic ?? ''}${t.ratedCurrent ?? ''}${t.characteristic ? '' : ' A'}`);
  if (t.residualCurrentMa) parts.push(`${t.residualCurrentMa} mA`);
  if (t.rcdType) parts.push(`Typ ${t.rcdType}`);
  if (t.spdType) parts.push(`T${t.spdType}`);
  if (t.poles) parts.push(`${t.poles}p`);
  if (t.fields) parts.push(`${t.fields} Feld${t.fields > 1 ? 'er' : ''} × ${t.rows ?? '?'} Reihen`);
  if (t.mounting) parts.push(MOUNTING_LABELS[t.mounting]);
  if (t.accessoryKey) parts.push(ACCESSORY_LABELS[t.accessoryKey]);
  if (a.teWidth) parts.push(`${String(a.teWidth).replace('.', ',')} TE`);
  return parts.join(' · ');
}

export function isPriceOld(date: string | null | undefined, maxDays = 90): boolean {
  if (!date) return true;
  return Date.now() - Date.parse(date) > maxDays * 86_400_000;
}

export function ArticlesPage() {
  const { me } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'artikel';
  const setTab = (t: Tab) => setParams(t === 'artikel' ? {} : { tab: t }, { replace: true });
  const manage = !!me?.permissions.articlesManage;
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Artikelstamm</h1>
          <p className="muted small">Geräte, Schränke und Zubehör mit EK, Montagezeit und Merkmalen. Die Kalkulation sucht passende Artikel automatisch über Typ und Merkmale.</p>
        </div>
        <div className="actions"><a className="btn" href="/api/articles/export.csv" download>CSV exportieren</a></div>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'artikel'} onClick={() => setTab('artikel')}>Artikel</button>
        <button role="tab" aria-selected={tab === 'gruppen'} onClick={() => setTab('gruppen')}>Warengruppen</button>
        {manage && <button role="tab" aria-selected={tab === 'grosshaendler'} onClick={() => setTab('grosshaendler')}>Großhändler</button>}
        {manage && <button role="tab" aria-selected={tab === 'import'} onClick={() => setTab('import')}>CSV-Import</button>}
      </div>
      {tab === 'artikel' && <ArticleList manage={manage} />}
      {tab === 'gruppen' && <GroupList manage={manage} />}
      {tab === 'grosshaendler' && manage && <SupplierList />}
      {tab === 'import' && manage && <ImportTab />}
    </div>
  );
}

export function useArticleGroups() {
  return useQuery({ queryKey: ['article-groups'], queryFn: () => get<ArticleGroup[]>('/api/article-groups') });
}

function ArticleList({ manage }: { manage: boolean }) {
  const { me } = useAuth();
  const ek = !!me?.permissions.pricesPurchase;
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [inactive, setInactive] = useState(false);
  const [edit, setEdit] = useState<Article | 'new' | null>(null);
  const list = useQuery({
    queryKey: ['articles', q, kind, inactive],
    queryFn: () => get<Article[]>(`/api/articles?q=${encodeURIComponent(q)}&kind=${kind}&inactive=${inactive}`),
    placeholderData: (prev) => prev,
  });
  return (
    <>
      <div className="toolbar" style={{ flexWrap: 'wrap' }}>
        <input type="search" placeholder="Suche: Bezeichnung, Artikel-Nr., Hersteller, EAN" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Artikel suchen" style={{ minWidth: 200 }} />
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Typ" style={{ width: 'auto' }}>
          <option value="">alle Typen</option>
          {ARTICLE_KINDS.map((k) => <option key={k} value={k}>{ARTICLE_KIND_LABELS[k]}</option>)}
        </select>
        <label className="check small"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> inaktive</label>
        {manage && <button className="btn btn-primary" onClick={() => setEdit('new')}>+ Artikel</button>}
      </div>
      <ErrorBox error={list.error} />
      {list.data?.length === 0 ? (
        <div className="empty card">
          Keine Artikel gefunden.{manage && ' Legen Sie Artikel an oder laden Sie im Reiter „CSV-Import" den Beispiel-Artikelstamm.'}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Typ</th><th>Bezeichnung</th><th>Merkmale</th>{ek && <th className="right">EK</th>}<th className="right">VK</th><th>Preisstand</th></tr></thead>
            <tbody>
              {list.data?.map((a) => (
                <tr key={a.id} className={a.active ? '' : 'inactive'} onClick={() => setEdit(a)} style={{ cursor: 'pointer' }}>
                  <td data-label="Typ" className="small">{ARTICLE_KIND_LABELS[a.kind]}</td>
                  <td data-label="Bezeichnung">
                    <strong>{a.name}</strong>
                    <div className="muted small">{[a.number, a.manufacturer, a.manufacturerNumber].filter(Boolean).join(' · ')}{a.groupName ? ` · ${a.groupName}` : ''}</div>
                  </td>
                  <td data-label="Merkmale" className="small">{attributeSummary(a)}</td>
                  {ek && <td data-label="EK" className="right">{a.purchasePrice == null ? '–' : `${fmtEur(a.purchasePrice)}${a.priceUnit > 1 ? ` / ${a.priceUnit}` : ''}`}</td>}
                  <td data-label="VK" className="right">{a.salesPrice == null ? '–' : fmtEur(a.salesPrice)}</td>
                  <td data-label="Preisstand" className="small">{a.priceDate ? fmtIsoDate(a.priceDate) : '–'} {isPriceOld(a.priceDate) && <Badge tone="warn">alt</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <ArticleDialog article={edit === 'new' ? null : edit} readOnly={!manage} onClose={() => setEdit(null)} />}
    </>
  );
}

const emptyArticle = (): ArticleInput => ({ ...ArticleInputSchema.parse({ name: 'x', kind: 'mcb' }), name: '' });

const ATTR_FIELDS: Partial<Record<ArticleKind, ('poles' | 'ratedCurrent' | 'characteristic' | 'rcdType' | 'residualCurrentMa' | 'spdType' | 'enclosure' | 'accessoryKey')[]>> = {
  main_switch: ['poles', 'ratedCurrent'], sls: ['poles', 'ratedCurrent'], spd: ['poles', 'spdType'],
  rcd: ['poles', 'ratedCurrent', 'residualCurrentMa', 'rcdType'], mcb: ['poles', 'ratedCurrent', 'characteristic'],
  rcbo: ['poles', 'ratedCurrent', 'characteristic', 'residualCurrentMa', 'rcdType'], afdd: ['poles', 'ratedCurrent', 'characteristic'],
  contactor: ['poles', 'ratedCurrent'], enclosure: ['enclosure'], accessory: ['accessoryKey'],
};

function ArticleDialog({ article, readOnly, onClose }: { article: Article | null; readOnly: boolean; onClose: () => void }) {
  const { me } = useAuth();
  const ek = !!me?.permissions.pricesPurchase;
  const qc = useQueryClient();
  const groups = useArticleGroups();
  const [f, setF] = useState<ArticleInput>(() => {
    if (!article) return emptyArticle();
    const { id: _i, salesPrice: _s, groupName: _g, updatedAt: _u, ...rest } = article;
    return { ...rest, purchasePrice: article.purchasePrice ?? null };
  });
  const set = <K extends keyof ArticleInput>(k: K, v: ArticleInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const setAttr = (k: string, v: unknown) => setF((x) => {
    const attributes: Record<string, unknown> = { ...x.attributes, [k]: v };
    if (v === undefined || v === '') delete attributes[k];
    return { ...x, attributes };
  });
  const done = () => { void qc.invalidateQueries({ queryKey: ['articles'] }); void qc.invalidateQueries({ queryKey: ['calculation'] }); onClose(); };
  const save = useMutation({
    mutationFn: () => {
      const body = ArticleInputSchema.parse(f);
      return article ? put(`/api/articles/${article.id}`, body) : post('/api/articles', body);
    },
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => del(`/api/articles/${article!.id}`), onSuccess: done });
  const fields = ATTR_FIELDS[f.kind] ?? [];
  const a = f.attributes;
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Modal title={article ? (readOnly ? 'Artikel' : 'Artikel bearbeiten') : 'Neuer Artikel'} open onClose={onClose} footer={readOnly ? <button className="btn" onClick={onClose}>Schließen</button> : (
      <>
        {article && <button className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={() => { if (confirm('Artikel löschen? Besser: „aktiv" abwählen, dann bleibt er in alten Angeboten nachvollziehbar.')) remove.mutate(); }}>Löschen</button>}
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn-primary" onClick={() => save.mutate()} disabled={save.isPending || !f.name.trim()}>Speichern</button>
      </>
    )}>
      <fieldset className="form-grid" disabled={readOnly}>
        <TextField label="Bezeichnung" value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus={!article} />
        <div className="row-2">
          <Select label="Typ" value={f.kind} onChange={(e) => set('kind', e.target.value as ArticleKind)}>
            {ARTICLE_KINDS.map((k) => <option key={k} value={k}>{ARTICLE_KIND_LABELS[k]}</option>)}
          </Select>
          <Select label="Warengruppe" value={f.groupId ?? ''} onChange={(e) => set('groupId', e.target.value || null)}>
            <option value="">– keine –</option>
            {groups.data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </Select>
        </div>
        <div className="row-2">
          <TextField label="Eigene Artikel-Nr." value={f.number} onChange={(e) => set('number', e.target.value)} />
          <TextField label="EAN" inputMode="numeric" value={f.ean} onChange={(e) => set('ean', e.target.value)} />
        </div>
        <div className="row-2">
          <TextField label="Hersteller" value={f.manufacturer} onChange={(e) => set('manufacturer', e.target.value)} />
          <TextField label="Hersteller-Artikel-Nr." value={f.manufacturerNumber} onChange={(e) => set('manufacturerNumber', e.target.value)} />
        </div>

        {fields.length > 0 && <h3>Merkmale für die automatische Zuordnung</h3>}
        <div className="row-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
          {fields.includes('poles') && (
            <Select label="Pole" value={a.poles ?? ''} onChange={(e) => setAttr('poles', e.target.value ? Number(e.target.value) : undefined)}>
              <option value="">egal</option>{[1, 2, 3, 4].map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
          )}
          {fields.includes('ratedCurrent') && <DecimalField label="Nennstrom (A)" value={a.ratedCurrent} onValue={(v) => setAttr('ratedCurrent', v)} />}
          {fields.includes('characteristic') && (
            <Select label="Charakteristik" value={a.characteristic ?? ''} onChange={(e) => setAttr('characteristic', e.target.value || undefined)}>
              <option value="">egal</option>{['B', 'C', 'D', 'K', 'Z'].map((c) => <option key={c}>{c}</option>)}
            </Select>
          )}
          {fields.includes('residualCurrentMa') && (
            <Select label="Fehlerstrom" value={a.residualCurrentMa ?? ''} onChange={(e) => setAttr('residualCurrentMa', e.target.value ? Number(e.target.value) : undefined)}>
              <option value="">egal</option>{[10, 30, 100, 300, 500].map((c) => <option key={c} value={c}>{c} mA</option>)}
            </Select>
          )}
          {fields.includes('rcdType') && (
            <Select label="FI-Typ" value={a.rcdType ?? ''} onChange={(e) => setAttr('rcdType', e.target.value || undefined)}>
              <option value="">egal</option>{['A', 'F', 'B', 'B+', 'AC'].map((c) => <option key={c}>{c}</option>)}
            </Select>
          )}
          {fields.includes('spdType') && (
            <Select label="ÜSS-Typ" value={a.spdType ?? ''} onChange={(e) => setAttr('spdType', e.target.value || undefined)}>
              <option value="">egal</option>{['1', '2', '3', '1+2'].map((c) => <option key={c} value={c}>Typ {c}</option>)}
            </Select>
          )}
          {fields.includes('enclosure') && (
            <>
              <Select label="Felder" value={a.fields ?? ''} onChange={(e) => setAttr('fields', e.target.value ? Number(e.target.value) : undefined)}>
                <option value="">–</option>{[1, 2, 3, 4, 5].map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
              <Select label="Reihen" value={a.rows ?? ''} onChange={(e) => setAttr('rows', e.target.value ? Number(e.target.value) : undefined)}>
                <option value="">–</option>{[1, 2, 3, 4, 5, 6, 7, 8].map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
              <Select label="Montage" value={a.mounting ?? ''} onChange={(e) => setAttr('mounting', e.target.value || undefined)}>
                <option value="">egal</option>{MOUNTING_TYPES.map((m) => <option key={m} value={m}>{MOUNTING_LABELS[m]}</option>)}
              </Select>
            </>
          )}
          {fields.includes('accessoryKey') && (
            <Select label="Automatisches Zubehör für" value={a.accessoryKey ?? ''} onChange={(e) => setAttr('accessoryKey', e.target.value || undefined)}>
              <option value="">– nur manuell –</option>{ACCESSORY_KEYS.map((k) => <option key={k} value={k}>{ACCESSORY_LABELS[k]}</option>)}
            </Select>
          )}
        </div>

        <h3>Preis und Montage</h3>
        <div className="row-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
          {ek && <DecimalField label="EK netto (€)" value={f.purchasePrice} onValue={(v) => set('purchasePrice', v ?? null)} />}
          {ek && (
            <Select label="Preiseinheit" value={f.priceUnit} onChange={(e) => set('priceUnit', Number(e.target.value))}>
              {[1, 10, 100, 1000].map((p) => <option key={p} value={p}>je {p}</option>)}
            </Select>
          )}
          {ek && (
            <Field label="Preisstand">{(id) => (
              <div style={{ display: 'flex', gap: 4 }}>
                <input id={id} type="date" value={f.priceDate ?? ''} onChange={(e) => set('priceDate', e.target.value || null)} />
                {!readOnly && <button type="button" className="btn btn-small" onClick={() => set('priceDate', today)} title="Heute">heute</button>}
              </div>
            )}</Field>
          )}
          {!ek && article && <Field label="VK netto">{() => <div>{article.salesPrice == null ? '–' : fmtEur(article.salesPrice)}</div>}</Field>}
          <TextField label="Einheit" value={f.unit} onChange={(e) => set('unit', e.target.value)} />
          <DecimalField label="Breite (TE)" value={f.teWidth} onValue={(v) => set('teWidth', v ?? null)} />
          <DecimalField label="Montagezeit (min)" hint="leer = Standard aus den Einstellungen" value={f.mountingMinutes} onValue={(v) => set('mountingMinutes', v ?? null)} />
        </div>
        <TextArea label="Notiz" value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> aktiv (wird in der Kalkulation verwendet)</label>
      </fieldset>
      {ek && article && <SupplierPrices article={article} onUse={readOnly ? undefined : (p) => { set('purchasePrice', p.price); set('priceUnit', p.unit); set('priceDate', p.date); }} />}
      <ErrorBox error={save.error ?? remove.error} />
    </Modal>
  );
}

function GroupList({ manage }: { manage: boolean }) {
  const { me } = useAuth();
  const ek = !!me?.permissions.pricesPurchase;
  const qc = useQueryClient();
  const groups = useArticleGroups();
  const [edit, setEdit] = useState<{ id?: string; name: string; factor: number | null; sort: number } | null>(null);
  const done = () => { void qc.invalidateQueries({ queryKey: ['article-groups'] }); void qc.invalidateQueries({ queryKey: ['articles'] }); setEdit(null); };
  const save = useMutation({
    mutationFn: () => (edit!.id ? put(`/api/article-groups/${edit!.id}`, edit) : post('/api/article-groups', edit)),
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/article-groups/${id}`), onSuccess: done });
  return (
    <section className="card">
      <div className="section-head">
        <p className="muted small" style={{ margin: 0 }}>Warengruppen bündeln Artikel. Ein Gruppenfaktor ersetzt den Standardfaktor für diese Artikel (z. B. Schränke 1,2 · Kleinteile 1,6). Ein Projektfaktor hat Vorrang.</p>
        {manage && <button className="btn btn-primary btn-small" onClick={() => setEdit({ name: '', factor: null, sort: 0 })}>+ Gruppe</button>}
      </div>
      <ErrorBox error={groups.error ?? remove.error} />
      <table className="table">
        <thead><tr><th>Name</th>{ek && <th>Faktor</th>}<th className="right">Artikel</th><th /></tr></thead>
        <tbody>
          {groups.data?.map((g) => (
            <tr key={g.id}>
              <td>{g.name}</td>
              {ek && <td>{g.factor == null ? <span className="muted">Standard</span> : String(g.factor).replace('.', ',')}</td>}
              <td className="right">{g.articleCount}</td>
              <td className="right">
                {manage && <button className="btn btn-small" onClick={() => setEdit({ id: g.id, name: g.name, factor: g.factor, sort: g.sort })}>Bearbeiten</button>}
                {manage && <button className="btn btn-small btn-danger" onClick={() => { if (confirm(`Gruppe „${g.name}" löschen? Die Artikel bleiben erhalten.`)) remove.mutate(g.id); }}>Löschen</button>}
              </td>
            </tr>
          ))}
          {groups.data?.length === 0 && <tr><td colSpan={4} className="muted">Noch keine Warengruppen.</td></tr>}
        </tbody>
      </table>
      {edit && (
        <Modal title={edit.id ? 'Warengruppe bearbeiten' : 'Neue Warengruppe'} open onClose={() => setEdit(null)} footer={
          <>
            <button className="btn" onClick={() => setEdit(null)}>Abbrechen</button>
            <button className="btn btn-primary" onClick={() => save.mutate()} disabled={!edit.name.trim() || save.isPending}>Speichern</button>
          </>
        }>
          <div className="form-grid">
            <TextField label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus />
            {ek && <DecimalField label="Faktor" hint="leer = Standardfaktor aus den Einstellungen" value={edit.factor} onValue={(v) => setEdit({ ...edit, factor: v ?? null })} />}
            <ErrorBox error={save.error} />
          </div>
        </Modal>
      )}
    </section>
  );
}

interface ImportResult { dryRun: boolean; created: number; updated: number; groupsCreated: number; errors: { line: number; message: string }[]; errorCount: number }

function ImportTab() {
  const qc = useQueryClient();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const run = useMutation({
    mutationFn: (dryRun: boolean) => post<ImportResult>('/api/articles/import', { csv, dryRun }),
    onSuccess: (r) => {
      setResult(r);
      if (!r.dryRun) { void qc.invalidateQueries({ queryKey: ['articles'] }); void qc.invalidateQueries({ queryKey: ['article-groups'] }); }
    },
  });
  useEffect(() => { if (csv) run.mutate(true); }, [csv]); // eslint-disable-line react-hooks/exhaustive-deps

  async function readFile(file: File) {
    const buf = await file.arrayBuffer();
    // Excel speichert CSV oft als Windows-1252 → bei ungültigem UTF-8 umschalten
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf);
    setFileName(file.name);
    setResult(null);
    setCsv(text);
  }

  async function loadExample() {
    const res = await fetch('/beispiel-artikel.csv');
    setFileName('Beispiel-Artikelstamm (Beispielpreise!)');
    setResult(null);
    setCsv(await res.text());
  }

  const template = '﻿' + ARTICLE_CSV_COLUMNS.join(';') + '\nLS-B16;Hersteller;123456;;LS-Schalter B16 1-polig;LS;Stk;1;;3,45;1;01.12.2026;Schutzgeräte;1;16;B;;;;;;;\n';

  return (
    <section className="card form-grid narrow">
      <h2>Artikel aus CSV importieren</h2>
      <p className="muted small">
        Semikolon-getrennt, deutsche Zahlen (3,45), erste Zeile mit Spaltennamen. Pflicht: <b>Bezeichnung</b> und <b>Typ</b>
        (LS, FI, FI/LS, AFDD, HS, SLS, ÜSS, Schütz, Schrank, Zubehör …). Vorhandene Artikel werden über Artikelnummer, Hersteller + Hersteller-Nr.
        oder EAN erkannt und aktualisiert. DATANORM-Dateien der Großhändler im Tab „Großhändler" einlesen.
      </p>
      <div className="actions">
        <a className="btn btn-small" download="artikel-vorlage.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(template)}`}>Vorlage herunterladen</a>
        <button className="btn btn-small" onClick={() => void loadExample()}>Beispiel-Artikelstamm laden</button>
      </div>
      <Field label="CSV-Datei">{(id) => <input id={id} type="file" accept=".csv,.txt,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void readFile(f); }} />}</Field>
      {fileName && <p className="small">Datei: <b>{fileName}</b></p>}
      <ErrorBox error={run.error} />
      {result && (
        <div className={`alert ${result.dryRun ? 'alert-warn' : 'alert-ok'}`}>
          {result.dryRun ? 'Vorschau (noch nichts gespeichert): ' : 'Import abgeschlossen: '}
          {result.created} neu, {result.updated} aktualisiert{result.groupsCreated ? `, ${result.groupsCreated} Warengruppen neu` : ''}
          {result.errorCount ? `, ${result.errorCount} Zeilen fehlerhaft` : ''}.
        </div>
      )}
      {!!result?.errors.length && (
        <ul className="hint warn">{result.errors.slice(0, 30).map((e) => <li key={e.line}>Zeile {e.line}: {e.message}</li>)}</ul>
      )}
      {result?.dryRun && (result.created + result.updated > 0) && (
        <button className="btn btn-primary" onClick={() => run.mutate(false)} disabled={run.isPending}>
          {result.created + result.updated} Artikel jetzt importieren
        </button>
      )}
    </section>
  );
}

/** Händlerpreise eines Artikels (aus DATANORM), günstigster zuerst */
function SupplierPrices({ article, onUse }: { article: Article; onUse?: (p: { price: number; unit: number; date: string | null }) => void }) {
  const q = useQuery({
    queryKey: ['articles', article.id, 'supplier-prices'],
    queryFn: () => get<(SupplierArticle & { supplierName: string })[]>(`/api/articles/${article.id}/supplier-prices`),
  });
  if (!q.data?.length) return article.priceSource ? <p className="hint">EK-Herkunft: {article.priceSource}</p> : null;
  const list = [...q.data].sort((a, b) => (a.netUnitPrice ?? Infinity) - (b.netUnitPrice ?? Infinity));
  return (
    <section className="supplier-prices">
      <h3>Großhändlerpreise</h3>
      {article.priceSource && <p className="hint">EK-Herkunft: {article.priceSource}</p>}
      <table className="table">
        <tbody>
          {list.map((p) => (
            <tr key={p.id}>
              <td>{p.supplierName}<div className="small muted">Nr. {p.number}{p.priceDate && ` · Stand ${fmtIsoDate(p.priceDate)}`}</div></td>
              <td className="right"><b>{p.netUnitPrice == null ? '–' : fmtEur(p.netUnitPrice)}</b>
                <div className="small muted">{p.priceKind === 'net' ? 'netto' : `Liste ${p.price == null ? '–' : fmtEur(p.price / (p.priceUnit || 1))}${p.discountPercent ? ` −${p.discountPercent} %` : ''}`}</div></td>
              {onUse && <td className="right">{p.netUnitPrice != null && <button type="button" className="btn btn-small" onClick={() => onUse({ price: Math.round(p.netUnitPrice! * p.priceUnit * 10000) / 10000, unit: p.priceUnit, date: p.priceDate })}>übernehmen</button>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

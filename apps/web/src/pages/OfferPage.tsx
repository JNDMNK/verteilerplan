/**
 * Angebot: Dokument ansehen/drucken, Texte bearbeiten (nur Entwurf), neu berechnen,
 * Freigabelink für den Kunden erzeugen/widerrufen, Status setzen.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { calculationCsv, calculationToGaeb, OFFER_STATUS, OFFER_STATUS_LABELS, safeFileName, type GaebPhase, type CalculationResult, type OfferSnapshot, type OfferStatus } from '@vp/shared';
import { del, get, patch, post } from '../api';
import { useAuth } from '../auth';
import { OfferDocument } from '../components/OfferDocument';
import { Badge, ErrorBox, Modal, TextArea, TextField } from '../components/ui';
import { fmtDateTime, fmtEur, fmtIsoDate } from '../format';
import { loadPdf, saveBlob, saveText } from '../exports/download';

export interface OfferListItem {
  id: string; projectId: string; number: string; title: string; status: OfferStatus; validUntil: string;
  net: number; gross: number; planRevision: number; projectRevision: number | null; projectNumber: string | null; projectName: string | null;
  share: { active: boolean; expiresAt: string | null; createdAt: string | null; viewedAt: string | null };
  response: { at: string; name: string; comment: string } | null;
  createdAt: string; createdByName: string | null;
}
export interface Offer extends OfferListItem { snapshot: OfferSnapshot; internal?: CalculationResult }

export const STATUS_TONE: Record<OfferStatus, 'neutral' | 'ok' | 'warn' | 'error' | 'info'> = {
  entwurf: 'neutral', versendet: 'info', angenommen: 'ok', abgelehnt: 'error', zurueckgezogen: 'warn',
};

export function OfferPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canWrite = !!me?.permissions.projectsWrite;
  const q = useQuery({ queryKey: ['offer', id], queryFn: () => get<Offer>(`/api/offers/${id}`) });
  const set = (o: Offer) => { qc.setQueryData(['offer', id], o); void qc.invalidateQueries({ queryKey: ['offers'] }); };
  const update = useMutation({ mutationFn: (body: object) => patch<Offer>(`/api/offers/${id}`, body), onSuccess: (o) => { set(o); setEditing(false); } });
  const recalc = useMutation({ mutationFn: () => post<Offer>(`/api/offers/${id}/recalculate`), onSuccess: set });
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const share = useMutation({
    mutationFn: () => post<{ url: string; expiresAt: string }>(`/api/offers/${id}/share`, {}),
    onSuccess: (r) => { setLink(r); void q.refetch(); },
  });
  const unshare = useMutation({ mutationFn: () => del(`/api/offers/${id}/share`), onSuccess: () => void q.refetch() });
  const remove = useMutation({
    mutationFn: () => del(`/api/offers/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['offers'] }); navigate(o ? `/projekte/${o.projectId}` : '/angebote'); },
  });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ title: '', intro: '', closing: '', validUntil: '' });
  const [copied, setCopied] = useState(false);

  const [pdfBusy, setPdfBusy] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const o = q.data;
  const fileBase = o ? safeFileName(`Angebot_${o.number}_${o.snapshot.customer.name}`) : '';
  async function downloadPdf() {
    if (!o) return;
    setPdfBusy(true); setExportError(null);
    try { saveBlob(`${fileBase}.pdf`, await (await loadPdf()).offerPdf(o.snapshot)); }
    catch (err) { setExportError(err); }
    finally { setPdfBusy(false); }
  }
  function exportGaeb(phase: GaebPhase) {
    if (!o) return;
    const s = o.snapshot;
    saveText(`${fileBase}.X${phase}`, calculationToGaeb({
      phase, number: s.number, title: s.title, date: s.date, project: s.project,
      company: { name: s.company.name, street: s.company.street, zip: s.company.zip, city: s.company.city, phone: s.company.phone, email: s.company.email },
      customer: { name: s.customer.name, street: s.customer.street, zip: s.customer.zip, city: s.customer.city },
      calculation: s.calculation, progName: `Verteilerplaner ${me?.version ?? ''}`.trim(),
    }), 'application/xml');
  }
  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (!o) return <ErrorBox error={q.error ?? new Error('Angebot nicht gefunden')} />;
  const draft = o.status === 'entwurf';
  const outdated = o.projectRevision !== null && o.projectRevision !== o.planRevision;

  return (
    <div>
      <div className="page-head no-print">
        <div>
          <div className="muted small"><Link to={`/projekte/${o.projectId}`}>{o.projectNumber} · {o.projectName}</Link></div>
          <h1>Angebot {o.number}</h1>
          <div className="chips">
            <Badge tone={STATUS_TONE[o.status]}>{OFFER_STATUS_LABELS[o.status]}</Badge>
            <span className="muted small">{fmtEur(o.net)} netto · {fmtEur(o.gross)} brutto · erstellt {fmtDateTime(o.createdAt)}{o.createdByName ? ` von ${o.createdByName}` : ''}</span>
          </div>
        </div>
        <div className="actions">
          <button className="btn btn-primary" onClick={() => void downloadPdf()} disabled={pdfBusy}>{pdfBusy ? 'PDF wird erstellt …' : 'PDF herunterladen'}</button>
          <button className="btn" onClick={() => window.print()}>Drucken</button>
          {canWrite && draft && <button className="btn" onClick={() => { setForm({ title: o.snapshot.title, intro: o.snapshot.intro, closing: o.snapshot.closing, validUntil: o.validUntil }); setEditing(true); }}>Texte bearbeiten</button>}
          {canWrite && draft && <button className="btn" onClick={() => recalc.mutate()} disabled={recalc.isPending}>Neu berechnen</button>}
        </div>
      </div>
      <ErrorBox error={update.error ?? recalc.error ?? share.error ?? unshare.error ?? remove.error ?? exportError} />
      {outdated && (
        <div className="alert alert-warn no-print">
          Die Planung wurde nach Erstellung dieses Angebots geändert.
          {draft ? ' „Neu berechnen" übernimmt den aktuellen Stand.' : ' Für den neuen Stand ein neues Angebot erstellen.'}
        </div>
      )}
      {!o.snapshot.calculation.complete && <div className="alert alert-warn no-print">Achtung: Im Angebot fehlen Preise. Bitte Artikelstamm/Kalkulation prüfen.</div>}

      <div className="offer-layout">
        <div className="offer-paper"><OfferDocument s={o.snapshot} /></div>

        <aside className="no-print">
          <section className="card">
            <h2>Kunde freigeben</h2>
            {o.response && (
              <div className={`alert ${o.status === 'angenommen' ? 'alert-ok' : 'alert-error'}`}>
                {o.status === 'angenommen' ? 'Angenommen' : 'Abgelehnt'} von <b>{o.response.name}</b> am {fmtDateTime(o.response.at)}
                {o.response.comment && <div className="pre small">„{o.response.comment}"</div>}
              </div>
            )}
            {o.share.active ? (
              <p className="small">Link aktiv bis {fmtDateTime(o.share.expiresAt)}.{' '}
                {o.share.viewedAt ? <>Zuletzt angesehen {fmtDateTime(o.share.viewedAt)}.</> : 'Noch nicht angesehen.'}</p>
            ) : <p className="muted small">Der Kunde sieht das Angebot ohne Anmeldung über einen geheimen Link und kann es online annehmen.</p>}
            {link && (
              <div className="share-link">
                <input readOnly value={link.url} onFocus={(e) => e.target.select()} aria-label="Freigabelink" />
                <div className="actions">
                  <button className="btn btn-small" onClick={() => { void navigator.clipboard?.writeText(link.url).then(() => setCopied(true)); }}>{copied ? 'Kopiert ✓' : 'Kopieren'}</button>
                  <a className="btn btn-small" href={`mailto:${o.snapshot.customer.email}?subject=${encodeURIComponent(`Angebot ${o.number}`)}&body=${encodeURIComponent(`Guten Tag,\n\nIhr Angebot ${o.number} finden Sie hier:\n${link.url}\n\nMit freundlichen Grüßen\n${o.snapshot.company.name}`)}`}>Per E-Mail</a>
                </div>
                <p className="hint">Der Link wird nur jetzt angezeigt. Neu erzeugen macht den alten ungültig.</p>
              </div>
            )}
            {canWrite && (o.status === 'entwurf' || o.status === 'versendet') && (
              <div className="actions">
                <button className="btn btn-primary btn-small" onClick={() => { setCopied(false); share.mutate(); }} disabled={share.isPending}>
                  {o.share.active ? 'Neuen Link erzeugen' : 'Freigabelink erzeugen'}
                </button>
                {o.share.active && <button className="btn btn-small btn-danger" onClick={() => unshare.mutate()}>Link widerrufen</button>}
              </div>
            )}
            {draft && <p className="hint">Mit dem Link wird das Angebot „versendet" und ist danach nicht mehr änderbar.</p>}
          </section>

          {canWrite && (
            <section className="card">
              <h2>Status</h2>
              <div className="segmented">
                {OFFER_STATUS.map((s) => (
                  <button key={s} className={o.status === s ? 'on' : ''} onClick={() => { if (s !== o.status) update.mutate({ status: s }); }}>{OFFER_STATUS_LABELS[s]}</button>
                ))}
              </div>
              <p className="hint">„Angenommen" setzt das Projekt auf „Auftrag".</p>
              <button className="btn btn-small btn-danger" style={{ marginTop: '0.75rem' }} onClick={() => { if (confirm(`Angebot ${o.number} löschen?`)) remove.mutate(); }}>Angebot löschen</button>
            </section>
          )}

          <section className="card">
            <h2>Export</h2>
            <div className="actions">
              <button className="btn btn-small" onClick={() => exportGaeb(86)}>GAEB X86</button>
              <button className="btn btn-small" onClick={() => exportGaeb(83)}>GAEB X83</button>
              <button className="btn btn-small" onClick={() => exportGaeb(84)}>GAEB X84</button>
              <button className="btn btn-small" onClick={() => saveText(`${fileBase}.csv`, calculationCsv(o.snapshot.calculation), 'text/csv')}>Positionen (CSV)</button>
            </div>
            <p className="hint">GAEB DA XML 3.2 für Streit V.1 o. ä.: X86 = Texte und Preise in einer Datei; X83 (Texte) + X84 (Preise) für Programme, die die Angebotsphasen getrennt einlesen.</p>
          </section>

          {o.internal && (
            <section className="card">
              <h2>Intern</h2>
              <dl className="dl">
                <dt>Material-EK</dt><dd className="right">{fmtEur(o.internal.materialPurchase ?? 0)}</dd>
                <dt>Material-VK</dt><dd className="right">{fmtEur(o.internal.materialSales)}</dd>
                <dt>Rohertrag Material</dt><dd className="right">{fmtEur(o.internal.materialMargin ?? 0)}</dd>
                <dt>Arbeitszeit</dt><dd className="right">{fmtEur(o.internal.laborTotal)}</dd>
                <dt>gültig bis</dt><dd className="right">{fmtIsoDate(o.validUntil)}</dd>
              </dl>
            </section>
          )}
        </aside>
      </div>

      <Modal title="Angebotstexte" open={editing} onClose={() => setEditing(false)} footer={
        <>
          <button className="btn" onClick={() => setEditing(false)}>Abbrechen</button>
          <button className="btn btn-primary" onClick={() => update.mutate(form)} disabled={update.isPending}>Speichern</button>
        </>
      }>
        <div className="form-grid">
          <TextField label="Betreff" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <TextField label="Gültig bis" type="date" value={form.validUntil} onChange={(e) => setForm({ ...form, validUntil: e.target.value })} />
          <TextArea label="Einleitung" rows={5} value={form.intro} onChange={(e) => setForm({ ...form, intro: e.target.value })} />
          <TextArea label="Schluss" rows={4} value={form.closing} onChange={(e) => setForm({ ...form, closing: e.target.value })} />
          <ErrorBox error={update.error} />
        </div>
      </Modal>
    </div>
  );
}

export function OffersPage() {
  const q = useQuery({ queryKey: ['offers'], queryFn: () => get<OfferListItem[]>('/api/offers') });
  return (
    <div>
      <h1>Angebote</h1>
      <ErrorBox error={q.error} />
      {q.data?.length === 0 && <div className="empty card">Noch keine Angebote. Angebote entstehen im Projekt über „Kalkulation → Angebot erstellen".</div>}
      <OfferList offers={q.data ?? []} showProject />
    </div>
  );
}

export function OfferList({ offers, showProject }: { offers: OfferListItem[]; showProject?: boolean }) {
  return (
    <ul className="project-list">
      {offers.map((o) => (
        <li key={o.id}>
          <Link to={`/angebote/${o.id}`} className="project-card">
            <div>
              <div className="pc-title">{o.number} · {o.title}</div>
              <div className="pc-sub">{showProject && `${o.projectNumber} · `}{fmtEur(o.gross)} brutto · gültig bis {fmtIsoDate(o.validUntil)}</div>
            </div>
            <div className="pc-meta">
              <Badge tone={STATUS_TONE[o.status]}>{OFFER_STATUS_LABELS[o.status]}</Badge>
              {o.share.active && <Badge tone="info">Link aktiv</Badge>}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

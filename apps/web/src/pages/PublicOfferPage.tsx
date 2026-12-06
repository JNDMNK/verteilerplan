/**
 * Kundenansicht über den Freigabelink /angebot/<token> – ohne Anmeldung.
 * Zeigt das Angebot und erlaubt Annahme oder Ablehnung.
 */
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { safeFileName, type PublicOffer } from '@vp/shared';
import { loadPdf, saveBlob } from '../exports/download';
import { ApiError, get, post } from '../api';
import { OfferDocument } from '../components/OfferDocument';
import { ErrorBox, TextArea, TextField } from '../components/ui';
import { fmtDateTime } from '../format';

export function PublicOfferPage() {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['public-offer', token], queryFn: () => get<PublicOffer>(`/api/public/offers/${token}`), retry: false });
  const [decision, setDecision] = useState<'accept' | 'decline' | null>(null);
  const [form, setForm] = useState({ name: '', comment: '', confirm: false });
  const [pdfBusy, setPdfBusy] = useState(false);
  const respond = useMutation({
    mutationFn: () => post<PublicOffer>(`/api/public/offers/${token}/respond`, { decision, name: form.name, comment: form.comment, ...(decision === 'accept' ? { confirm: form.confirm } : {}) }),
    onSuccess: (d) => { qc.setQueryData(['public-offer', token], d); setDecision(null); },
  });

  if (q.isLoading) return <div className="splash">Lädt …</div>;
  if (q.error || !q.data) {
    const gone = q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 410);
    return (
      <div className="public-page">
        <div className="card">
          <h1>Angebot nicht verfügbar</h1>
          <p>{gone ? 'Dieser Link ist ungültig oder abgelaufen. Bitte wenden Sie sich an Ihren Elektrofachbetrieb.' : 'Das Angebot konnte nicht geladen werden. Bitte später erneut versuchen.'}</p>
        </div>
      </div>
    );
  }
  const o = q.data;
  async function downloadPdf() {
    setPdfBusy(true);
    try { saveBlob(`Angebot_${safeFileName(o.snapshot.number)}.pdf`, await (await loadPdf()).offerPdf(o.snapshot)); }
    catch { window.print(); }
    finally { setPdfBusy(false); }
  }
  const open = o.status === 'versendet' && !o.expired;
  return (
    <div className="public-page">
      <div className="public-bar no-print">
        <strong>{o.snapshot.company.name}</strong>
        <div className="actions">
          <button className="btn btn-small btn-primary" disabled={pdfBusy} onClick={() => void downloadPdf()}>{pdfBusy ? 'PDF …' : 'PDF herunterladen'}</button>
          <button className="btn btn-small" onClick={() => window.print()}>Drucken</button>
        </div>
      </div>
      {o.status === 'angenommen' && <div className="alert alert-ok no-print">Vielen Dank! Sie haben das Angebot am {fmtDateTime(o.respondedAt)} angenommen ({o.respondedName}). Wir melden uns bei Ihnen.</div>}
      {o.status === 'abgelehnt' && <div className="alert alert-warn no-print">Sie haben das Angebot am {fmtDateTime(o.respondedAt)} abgelehnt. Vielen Dank für Ihre Rückmeldung.</div>}
      {o.status === 'versendet' && o.expired && <div className="alert alert-warn no-print">Die Gültigkeit dieses Angebots ist abgelaufen. Bitte fordern Sie bei uns ein aktuelles Angebot an.</div>}

      <div className="offer-paper"><OfferDocument s={o.snapshot} /></div>

      {open && (
        <section className="card no-print public-respond">
          {!decision ? (
            <div className="actions">
              <button className="btn btn-primary" onClick={() => setDecision('accept')}>Angebot annehmen</button>
              <button className="btn" onClick={() => setDecision('decline')}>Ablehnen</button>
            </div>
          ) : (
            <form className="form-grid" onSubmit={(e) => { e.preventDefault(); respond.mutate(); }}>
              <h2>{decision === 'accept' ? 'Angebot annehmen' : 'Angebot ablehnen'}</h2>
              <TextField label="Ihr Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" required autoFocus />
              <TextArea label={decision === 'accept' ? 'Anmerkung (optional, z. B. Wunschtermin)' : 'Grund (optional)'} value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
              {decision === 'accept' && (
                <label className="check"><input type="checkbox" checked={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.checked })} required /> Ich nehme das Angebot {o.snapshot.number} verbindlich an.</label>
              )}
              <ErrorBox error={respond.error} />
              <div className="actions">
                <button className="btn" type="button" onClick={() => setDecision(null)}>Zurück</button>
                <button className="btn btn-primary" disabled={respond.isPending || form.name.trim().length < 2 || (decision === 'accept' && !form.confirm)}>
                  {decision === 'accept' ? 'Verbindlich annehmen' : 'Ablehnen'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

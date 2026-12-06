/**
 * Projektdetail: Stammdaten bearbeiten, Status, Versionen, Duplizieren, Archivieren.
 * Von hier aus: Planung (Assistent + Zeichnung), Kalkulation und Angebote.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { checkPlan, DISTRIBUTION_TYPE_LABELS, enclosureLabel, PROJECT_STATUS, PROJECT_STATUS_LABELS, usedTe, type Customer } from '@vp/shared';
import { DistributionDrawing } from '../components/DistributionDrawing';
import { MeterCabinetDrawing } from '../components/MeterCabinetDrawing';
import { del, get, patch, post } from '../api';
import { useAuth } from '../auth';
import { fetchProject } from '../offline/cached';
import { ExportPanel } from '../components/ExportPanel';
import { Badge, ErrorBox, Modal, Select, TextArea, TextField } from '../components/ui';
import { fmtDateTime } from '../format';
import type { Project, ProjectVersion } from '../types';
import { OfferList, type OfferListItem } from './OfferPage';

export function ProjectPage() {
  const { id = '' } = useParams();
  const { me } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canWrite = !!me?.permissions.projectsWrite;
  const q = useQuery({ queryKey: ['project', id], queryFn: () => fetchProject(id) });
  const offers = useQuery({ queryKey: ['offers', 'project', id], queryFn: () => get<OfferListItem[]>(`/api/projects/${id}/offers`), enabled: !q.data?.offline });
  const versions = useQuery({ queryKey: ['versions', id], queryFn: () => get<ProjectVersion[]>(`/api/projects/${id}/versions`), enabled: !q.data?.offline });

  const p = q.data?.data;
  const [form, setForm] = useState<{ name: string; objectName: string; remark: string; customer: Customer } | null>(null);
  useEffect(() => {
    if (p) setForm({ name: p.name, objectName: p.objectName, remark: p.remark, customer: { ...p.customer } });
  }, [p?.id, p?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = (data: Project) => {
    qc.setQueryData(['project', id], { data, offline: false });
    void qc.invalidateQueries({ queryKey: ['projects'] });
  };

  const save = useMutation({ mutationFn: (body: object) => patch<Project>(`/api/projects/${id}`, body), onSuccess: refresh });
  const duplicate = useMutation({
    mutationFn: () => post<Project>(`/api/projects/${id}/duplicate`),
    onSuccess: (np) => { void qc.invalidateQueries({ queryKey: ['projects'] }); navigate(`/projekte/${np.id}`); },
  });
  const remove = useMutation({
    mutationFn: () => del(`/api/projects/${id}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['projects'] }); navigate('/'); },
  });
  const [versionComment, setVersionComment] = useState('');
  const [showVersion, setShowVersion] = useState(false);
  const createVersion = useMutation({
    mutationFn: () => post(`/api/projects/${id}/versions`, { comment: versionComment }),
    onSuccess: () => { setShowVersion(false); setVersionComment(''); void versions.refetch(); },
  });
  const restore = useMutation({
    mutationFn: (vid: string) => post<Project>(`/api/projects/${id}/versions/${vid}/restore`),
    onSuccess: (data) => { refresh(data); void versions.refetch(); },
  });

  if (q.isLoading) return <p className="muted">Lädt …</p>;
  if (q.error || !p || !form) return <ErrorBox error={q.error ?? new Error('Projekt nicht gefunden')} />;

  const offline = q.data!.offline;
  const ro = !canWrite || offline;
  const dirty = form.name !== p.name || form.objectName !== p.objectName || form.remark !== p.remark ||
    JSON.stringify(form.customer) !== JSON.stringify(p.customer);
  const setC = (k: keyof Customer) => (e: { target: { value: string } }) => setForm({ ...form, customer: { ...form.customer, [k]: e.target.value } });

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="muted mono">{p.number}</div>
          <h1>{p.name}</h1>
          <div className="chips">
            <Badge tone="info">{DISTRIBUTION_TYPE_LABELS[p.distributionType]}</Badge>
            {p.archived && <Badge tone="warn">archiviert</Badge>}
            <span className="muted small">Rev. {p.revision} · geändert {fmtDateTime(p.updatedAt)}{p.updatedByName ? ` von ${p.updatedByName}` : ''}</span>
          </div>
        </div>
        {canWrite && !offline && (
          <div className="actions">
            <button className="btn" onClick={() => duplicate.mutate()} disabled={duplicate.isPending}>Duplizieren</button>
            <button className="btn" onClick={() => save.mutate({ archived: !p.archived })}>{p.archived ? 'Wiederherstellen' : 'Archivieren'}</button>
            {me?.permissions.usersManage && (
              <button className="btn btn-danger" onClick={() => { if (confirm(`Projekt ${p.number} endgültig löschen?`)) remove.mutate(); }}>Löschen</button>
            )}
          </div>
        )}
      </div>
      {offline && <div className="alert alert-warn">Offline – nur Lesen (Stand {fmtDateTime(q.data!.cachedAt)}).</div>}
      <ErrorBox error={save.error ?? duplicate.error ?? remove.error ?? restore.error} />

      <div className="grid-2">
        <section className="card">
          <h2>Projektdaten</h2>
          <fieldset disabled={ro} className="form-grid">
            <TextField label="Projektbezeichnung" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <TextField label="Objekt / Baustelle" value={form.objectName} onChange={(e) => setForm({ ...form, objectName: e.target.value })} />
            <Select label="Status" value={p.status} onChange={(e) => save.mutate({ status: e.target.value })}>
              {PROJECT_STATUS.map((s) => <option key={s} value={s}>{PROJECT_STATUS_LABELS[s]}</option>)}
            </Select>
            <TextArea label="Bemerkung" value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
          </fieldset>
        </section>
        <section className="card">
          <h2>Kunde</h2>
          <fieldset disabled={ro} className="form-grid">
            <TextField label="Name" value={form.customer.name} onChange={setC('name')} />
            <TextField label="Straße" value={form.customer.street} onChange={setC('street')} />
            <div className="row-2">
              <TextField label="PLZ" value={form.customer.zip} onChange={setC('zip')} />
              <TextField label="Ort" value={form.customer.city} onChange={setC('city')} />
            </div>
            <div className="row-2">
              <TextField label="Telefon" type="tel" value={form.customer.phone} onChange={setC('phone')} />
              <TextField label="E-Mail" type="email" value={form.customer.email} onChange={setC('email')} />
            </div>
          </fieldset>
        </section>
      </div>
      {!ro && dirty && (
        <div className="sticky-save">
          <span>Ungespeicherte Änderungen</span>
          <button className="btn" onClick={() => setForm({ name: p.name, objectName: p.objectName, remark: p.remark, customer: { ...p.customer } })}>Verwerfen</button>
          <button className="btn btn-primary" onClick={() => save.mutate(form)} disabled={save.isPending}>Speichern</button>
        </div>
      )}

      <section className="card">
        <div className="section-head">
          <h2>Planung</h2>
          <Link to={`/projekte/${p.id}/planung`} className="btn btn-primary">{p.plan.devices.length ? 'Planung öffnen' : 'Planung starten'}</Link>
        </div>
        {p.plan.devices.length ? (
          <>
            <p className="muted small">
              {p.plan.enclosure ? enclosureLabel(p.plan.enclosure) : 'kein Schrank gewählt'} · {p.plan.devices.length} Geräte · {usedTe(p.plan.devices)} TE ·
              {' '}{checkPlan(p.plan).filter((h) => h.level !== 'info').length} Warnungen
            </p>
            <Link to={`/projekte/${p.id}/planung`} className="drawing-preview" aria-label="Zur Planung">
              {p.plan.distributionType === 'zs' && p.plan.meterCabinet && <MeterCabinetDrawing plan={p.plan} mc={p.plan.meterCabinet} />}
              <DistributionDrawing plan={p.plan} readOnly />
            </Link>
          </>
        ) : (
          <p className="muted">Noch nichts geplant. Der Assistent führt durch Schrank, Hauptschalter, ÜSS, Schutzgeräte und Reserve.</p>
        )}
      </section>

      <section className="card">
        <div className="section-head">
          <h2>Kalkulation &amp; Angebote</h2>
          {p.plan.devices.length > 0 && (
            <div className="actions">
              {me?.permissions.pricesPurchase && <Link to={`/projekte/${p.id}/einkauf`} className="btn">Einkauf &amp; Händlervergleich</Link>}
              <Link to={`/projekte/${p.id}/kalkulation`} className="btn btn-primary">Kalkulation öffnen</Link>
            </div>
          )}
        </div>
        {!p.plan.devices.length ? <p className="muted">Nach der Planung entstehen hier Stückliste, Kalkulation und Angebot.</p>
          : offers.data?.length ? <OfferList offers={offers.data} />
          : <p className="muted">Noch kein Angebot. In der Kalkulation Preise prüfen und „Angebot erstellen" wählen.</p>}
      </section>

      <ExportPanel project={p} offline={offline} />

      <section className="card">
        <div className="section-head">
          <h2>Versionen</h2>
          {canWrite && !offline && <button className="btn btn-small" onClick={() => setShowVersion(true)}>Version sichern</button>}
        </div>
        {offline ? <p className="muted">Offline nicht verfügbar.</p> : versions.data?.length === 0 ? (
          <p className="muted">Noch keine Versionen. Sichern Sie z. B. den Stand bei Angebotsabgabe.</p>
        ) : (
          <table className="table">
            <thead><tr><th>Nr.</th><th>Kommentar</th><th>Erstellt</th><th /></tr></thead>
            <tbody>
              {versions.data?.map((v) => (
                <tr key={v.id}>
                  <td>V{v.versionNo}</td>
                  <td>{v.comment || <span className="muted">—</span>}</td>
                  <td className="small">{fmtDateTime(v.createdAt)}{v.createdByName ? ` · ${v.createdByName}` : ''}</td>
                  <td className="right">
                    {canWrite && (
                      <button className="btn btn-small" onClick={() => { if (confirm(`Version V${v.versionNo} wiederherstellen? Der aktuelle Stand wird vorher automatisch gesichert.`)) restore.mutate(v.id); }}>
                        Wiederherstellen
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <Modal title="Version sichern" open={showVersion} onClose={() => setShowVersion(false)} footer={
        <>
          <button className="btn" onClick={() => setShowVersion(false)}>Abbrechen</button>
          <button className="btn btn-primary" onClick={() => createVersion.mutate()} disabled={createVersion.isPending}>Sichern</button>
        </>
      }>
        <TextField label="Kommentar" value={versionComment} onChange={(e) => setVersionComment(e.target.value)} placeholder="z. B. Angebot 1 an Kunden" autoFocus />
        <ErrorBox error={createVersion.error} />
      </Modal>
    </div>
  );
}

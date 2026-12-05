import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { DISTRIBUTION_TYPE_LABELS, PROJECT_STATUS_LABELS } from '@vp/shared';
import { post } from '../api';
import { useAuth } from '../auth';
import { fetchProjectList } from '../offline/cached';
import { Badge, ErrorBox, Modal, Select, TextArea, TextField } from '../components/ui';
import { fmtDate, fmtDateTime } from '../format';
import type { Project } from '../types';

export function ProjectsPage() {
  const { me } = useAuth();
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const list = useQuery({ queryKey: ['projects', q, archived], queryFn: () => fetchProjectList(q, archived) });

  return (
    <div>
      <div className="page-head">
        <h1>Projekte</h1>
        {me?.permissions.projectsWrite && (
          <button className="btn btn-primary" onClick={() => setShowNew(true)}>+ Neues Projekt</button>
        )}
      </div>
      <div className="toolbar">
        <input type="search" placeholder="Suchen: Kunde, Objekt, Nummer …" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Suche" />
        <label className="check">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Archiv
        </label>
      </div>
      {list.data?.offline && (
        <div className="alert alert-warn">Offline – Stand vom {fmtDateTime(list.data.cachedAt)}.</div>
      )}
      <ErrorBox error={list.error} />
      {list.isLoading && <p className="muted">Lädt …</p>}
      {list.data && list.data.data.length === 0 && (
        <div className="empty">
          <p>Noch keine Projekte{q ? ' für diese Suche' : ''}.</p>
          {me?.permissions.projectsWrite && !q && <button className="btn btn-primary" onClick={() => setShowNew(true)}>Erstes Projekt anlegen</button>}
        </div>
      )}
      <ul className="project-list">
        {list.data?.data.map((p) => (
          <li key={p.id}>
            <Link to={`/projekte/${p.id}`} className="project-card">
              <div className="pc-main">
                <div className="pc-title">{p.name}</div>
                <div className="pc-sub">{[p.customerName, p.objectName].filter(Boolean).join(' · ') || '—'}</div>
              </div>
              <div className="pc-meta">
                <span className="mono">{p.number}</span>
                <Badge tone="info">{DISTRIBUTION_TYPE_LABELS[p.distributionType]}</Badge>
                <Badge tone={p.status === 'auftrag' ? 'ok' : p.status === 'angebot' ? 'warn' : 'neutral'}>{PROJECT_STATUS_LABELS[p.status]}</Badge>
                <span className="muted small">{fmtDate(p.updatedAt)}{p.updatedByName ? ` · ${p.updatedByName}` : ''}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
      <NewProjectDialog open={showNew} onClose={() => setShowNew(false)} />
    </div>
  );
}

/** Schritt 1 des Planungsassistenten: Projekt anlegen */
function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const empty = { name: '', customerName: '', street: '', zip: '', city: '', phone: '', email: '', objectName: '', remark: '', distributionType: 'uv' as 'uv' | 'zs' };
  const [f, setF] = useState(empty);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const create = useMutation({
    mutationFn: () => post<Project>('/api/projects', {
      name: f.name,
      customer: { name: f.customerName, street: f.street, zip: f.zip, city: f.city, phone: f.phone, email: f.email },
      objectName: f.objectName,
      remark: f.remark,
      distributionType: f.distributionType,
    }),
    onSuccess: (p) => {
      setF(empty);
      onClose();
      navigate(`/projekte/${p.id}`);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };

  return (
    <Modal
      title="Neues Projekt"
      open={open}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Abbrechen</button>
          <button type="submit" form="new-project" className="btn btn-primary" disabled={create.isPending || !f.name.trim()}>Anlegen</button>
        </>
      }
    >
      <form id="new-project" onSubmit={submit} className="form-grid">
        <TextField label="Projektbezeichnung *" value={f.name} onChange={set('name')} required autoFocus placeholder="z. B. UV Obergeschoss" />
        <Select label="Verteilerart" value={f.distributionType} onChange={set('distributionType')}>
          <option value="uv">Unterverteiler</option>
          <option value="zs">Zählerschrank</option>
        </Select>
        <TextField label="Kunde" value={f.customerName} onChange={set('customerName')} autoComplete="off" />
        <TextField label="Straße" value={f.street} onChange={set('street')} />
        <div className="row-2">
          <TextField label="PLZ" value={f.zip} onChange={set('zip')} inputMode="numeric" />
          <TextField label="Ort" value={f.city} onChange={set('city')} />
        </div>
        <div className="row-2">
          <TextField label="Telefon" type="tel" value={f.phone} onChange={set('phone')} />
          <TextField label="E-Mail" type="email" value={f.email} onChange={set('email')} />
        </div>
        <TextField label="Objekt / Baustelle" value={f.objectName} onChange={set('objectName')} placeholder="z. B. Neubau EFH, Musterweg 5" />
        <TextArea label="Bemerkung" value={f.remark} onChange={set('remark')} />
        <ErrorBox error={create.error} />
      </form>
    </Modal>
  );
}

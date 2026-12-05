import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ROLE_LABELS, ROLES, type Role } from '@vp/shared';
import { get, patch, post } from '../api';
import { useAuth } from '../auth';
import { Badge, ErrorBox, Modal, Select, TextField } from '../components/ui';
import { PasswordHints } from '../components/PasswordHints';
import { fmtDateTime } from '../format';
import type { UserRow } from '../types';

export function UsersPage() {
  const { me } = useAuth();
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => get<UserRow[]>('/api/users') });
  const [showNew, setShowNew] = useState(false);
  const [edit, setEdit] = useState<UserRow | null>(null);
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => patch(`/api/users/${id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });

  return (
    <div>
      <div className="page-head">
        <h1>Benutzer</h1>
        <button className="btn btn-primary" onClick={() => setShowNew(true)}>+ Benutzer anlegen</button>
      </div>
      <ErrorBox error={users.error ?? update.error} />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th>Name</th><th>Rolle</th><th>EK sichtbar</th><th>Status</th><th>Letzte Anmeldung</th><th /></tr>
          </thead>
          <tbody>
            {users.data?.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'inactive'}>
                <td data-label="Name"><strong>{u.name}</strong><div className="small muted">{u.email}</div></td>
                <td data-label="Rolle">{ROLE_LABELS[u.role]}</td>
                <td data-label="EK sichtbar">{u.role === 'admin' || u.canSeePurchasePrices ? 'ja' : 'nein'}</td>
                <td data-label="Status">
                  {!u.active && <Badge tone="neutral">deaktiviert</Badge>}
                  {u.locked && <Badge tone="error">gesperrt</Badge>}
                  {u.totpEnabled && <Badge tone="ok">2FA</Badge>}
                  {u.active && !u.locked && !u.totpEnabled && <Badge tone="warn">ohne 2FA</Badge>}
                </td>
                <td data-label="Letzte Anmeldung" className="small">{fmtDateTime(u.lastLoginAt)}</td>
                <td className="right">
                  {u.locked && <button className="btn btn-small" onClick={() => update.mutate({ id: u.id, body: { unlock: true } })}>Entsperren</button>}
                  <button className="btn btn-small" onClick={() => setEdit(u)}>Bearbeiten</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <NewUserDialog open={showNew} onClose={() => setShowNew(false)} />
      {edit && <EditUserDialog user={edit} isSelf={edit.id === me?.id} onClose={() => setEdit(null)} />}
    </div>
  );
}

function NewUserDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const empty = { name: '', email: '', role: 'planer' as Role, canSeePurchasePrices: false, password: '' };
  const [f, setF] = useState(empty);
  const m = useMutation({
    mutationFn: () => post('/api/users', f),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['users'] }); setF(empty); onClose(); },
  });
  return (
    <Modal title="Benutzer anlegen" open={open} onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn-primary" form="new-user" disabled={m.isPending}>Anlegen</button>
      </>
    }>
      <form id="new-user" className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); m.mutate(); }}>
        <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <TextField label="E-Mail" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required autoComplete="off" />
        <RoleFields role={f.role} purchase={f.canSeePurchasePrices} onChange={(role, canSeePurchasePrices) => setF({ ...f, role, canSeePurchasePrices })} />
        <TextField label="Start-Passwort" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required autoComplete="new-password"
          hint="Dem Mitarbeiter persönlich mitteilen; er kann es unter Einstellungen ändern." />
        <PasswordHints password={f.password} email={f.email} />
        <ErrorBox error={m.error} />
      </form>
    </Modal>
  );
}

function RoleFields({ role, purchase, onChange }: { role: Role; purchase: boolean; onChange: (r: Role, p: boolean) => void }) {
  return (
    <>
      <Select label="Rolle" value={role} onChange={(e) => onChange(e.target.value as Role, purchase)}>
        {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
      </Select>
      {role !== 'admin' && (
        <label className="check">
          <input type="checkbox" checked={purchase} onChange={(e) => onChange(role, e.target.checked)} />
          darf EK-Preise, Händler und Faktoren sehen
        </label>
      )}
    </>
  );
}

function EditUserDialog({ user, isSelf, onClose }: { user: UserRow; isSelf: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: user.name, role: user.role, canSeePurchasePrices: user.canSeePurchasePrices, active: user.active, password: '', resetTotp: false });
  const m = useMutation({
    mutationFn: () => patch(`/api/users/${user.id}`, {
      name: f.name, role: f.role, canSeePurchasePrices: f.canSeePurchasePrices, active: f.active,
      ...(f.password ? { password: f.password } : {}), ...(f.resetTotp ? { resetTotp: true } : {}),
    }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['users'] }); onClose(); },
  });
  return (
    <Modal title={`Benutzer: ${user.email}`} open onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>Abbrechen</button>
        <button className="btn btn-primary" form="edit-user" disabled={m.isPending}>Speichern</button>
      </>
    }>
      <form id="edit-user" className="form-grid" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <TextField label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        <RoleFields role={f.role} purchase={f.canSeePurchasePrices} onChange={(role, canSeePurchasePrices) => setF({ ...f, role, canSeePurchasePrices })} />
        {!isSelf && (
          <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> aktiv (darf sich anmelden)</label>
        )}
        <TextField label="Neues Passwort setzen (optional)" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
        <PasswordHints password={f.password} email={user.email} />
        {user.totpEnabled && (
          <label className="check"><input type="checkbox" checked={f.resetTotp} onChange={(e) => setF({ ...f, resetTotp: e.target.checked })} /> 2FA zurücksetzen (Handy verloren)</label>
        )}
        <ErrorBox error={m.error} />
      </form>
    </Modal>
  );
}

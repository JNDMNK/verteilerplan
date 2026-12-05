/**
 * Ersteinrichtung: nur sichtbar, solange kein Benutzer existiert.
 * Erfordert das SETUP_TOKEN aus der .env → kein Fremder kann die Instanz übernehmen.
 */
import { useState, type FormEvent } from 'react';
import { checkPassword } from '@vp/shared';
import { post } from '../api';
import { ErrorBox, TextField } from '../components/ui';
import { PasswordHints } from '../components/PasswordHints';

export function SetupPage({ tokenConfigured }: { tokenConfigured: boolean }) {
  const [f, setF] = useState({ setupToken: '', companyName: '', name: '', email: '', password: '', password2: '' });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (f.password !== f.password2) return setError(new Error('Die Passwörter stimmen nicht überein.'));
    setBusy(true);
    try {
      const { password2: _, ...payload } = f;
      await post('/api/setup', payload);
      window.location.href = '/';
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={submit}>
        <img src="/icons/icon.svg" alt="" width={56} height={56} />
        <h1>Ersteinrichtung</h1>
        <p className="muted">Legen Sie den Betrieb und das erste Administrator-Konto an.</p>
        {!tokenConfigured && (
          <div className="alert alert-warn">
            In der <code>.env</code> ist kein <code>SETUP_TOKEN</code> gesetzt. Bitte eintragen und den API-Container neu starten.
          </div>
        )}
        <TextField label="Setup-Token (aus der .env)" value={f.setupToken} onChange={set('setupToken')} required autoComplete="off" />
        <TextField label="Firmenname" value={f.companyName} onChange={set('companyName')} required autoComplete="organization" />
        <TextField label="Ihr Name" value={f.name} onChange={set('name')} required autoComplete="name" />
        <TextField label="E-Mail (Anmeldename)" type="email" value={f.email} onChange={set('email')} required autoComplete="email" />
        <TextField label="Passwort" type="password" value={f.password} onChange={set('password')} required autoComplete="new-password" />
        <PasswordHints password={f.password} email={f.email} />
        <TextField label="Passwort wiederholen" type="password" value={f.password2} onChange={set('password2')} required autoComplete="new-password" />
        <ErrorBox error={error} />
        <button className="btn btn-primary btn-block" disabled={busy || !checkPassword(f.password, { email: f.email }).ok}>
          {busy ? 'Wird eingerichtet …' : 'Einrichtung abschließen'}
        </button>
      </form>
    </div>
  );
}

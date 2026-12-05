import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { ApiError, post } from '../api';
import { ErrorBox, TextField } from '../components/ui';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needTotp, setNeedTotp] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/api/auth/login', { email, password, ...(needTotp ? { totp } : {}) });
      await qc.invalidateQueries({ queryKey: ['me'] });
      navigate((location.state as { from?: string } | null)?.from ?? '/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TOTP_REQUIRED') {
        setNeedTotp(true);
      } else {
        setError(err);
        if (err instanceof ApiError && err.code === 'TOTP_INVALID') setTotp('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={submit}>
        <img src="/icons/icon.svg" alt="" width={56} height={56} />
        <h1>Anmelden</h1>
        {!needTotp ? (
          <>
            <TextField label="E-Mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" autoFocus />
            <TextField label="Passwort" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
          </>
        ) : (
          <>
            <p className="muted">Bitte den 6-stelligen Code aus Ihrer Authenticator-App eingeben.</p>
            <TextField
              label="Code"
              autoFocus
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              autoComplete="one-time-code"
              value={totp}
              onChange={(e) => setTotp(e.target.value.replace(/\D/g, ''))}
              required
              className="code-input"
            />
          </>
        )}
        <ErrorBox error={error} />
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Anmelden …' : 'Anmelden'}</button>
        {needTotp && (
          <button type="button" className="btn btn-ghost btn-block" onClick={() => { setNeedTotp(false); setTotp(''); }}>
            Zurück
          </button>
        )}
      </form>
    </div>
  );
}

import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { CalculationSettingsSchema, CompanySettingsSchema, DEVICE_KIND_LABELS, DEVICE_KINDS, ROLE_LABELS, type CalculationSettings, type CompanySettings } from '@vp/shared';
import { Link } from 'react-router-dom';
import { get, post, put } from '../api';
import { useAuth } from '../auth';
import { DecimalField, ErrorBox, Field, TextArea, TextField } from '../components/ui';
import { PasswordHints } from '../components/PasswordHints';

type Tab = 'profil' | 'firma' | 'kalkulation';

export function SettingsPage() {
  const { me } = useAuth();
  const [tab, setTab] = useState<Tab>('profil');
  const admin = !!me?.permissions.settingsManage;
  return (
    <div>
      <h1>Einstellungen</h1>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'profil'} onClick={() => setTab('profil')}>Mein Konto</button>
        {admin && <button role="tab" aria-selected={tab === 'firma'} onClick={() => setTab('firma')}>Firma &amp; Briefkopf</button>}
        {admin && <button role="tab" aria-selected={tab === 'kalkulation'} onClick={() => setTab('kalkulation')}>Kalkulation</button>}
      </div>
      {tab === 'profil' && <ProfileTab />}
      {tab === 'firma' && admin && <CompanyTab />}
      {tab === 'kalkulation' && admin && <CalculationTab />}
    </div>
  );
}

function ProfileTab() {
  const { me } = useAuth();
  return (
    <div className="grid-2">
      <section className="card">
        <h2>Konto</h2>
        <dl className="dl">
          <dt>Name</dt><dd>{me?.name}</dd>
          <dt>E-Mail</dt><dd>{me?.email}</dd>
          <dt>Rolle</dt><dd>{me ? ROLE_LABELS[me.role] : ''}</dd>
          <dt>EK-Preise sichtbar</dt><dd>{me?.permissions.pricesPurchase ? 'ja' : 'nein'}</dd>
          <dt>Version</dt><dd>{me?.version}</dd>
        </dl>
        {me?.permissions.usersManage && <p><Link to="/benutzer" className="btn btn-small">Benutzer verwalten</Link></p>}
        <PasswordForm />
      </section>
      <TotpSection />
    </div>
  );
}

function PasswordForm() {
  const { me } = useAuth();
  const [f, setF] = useState({ currentPassword: '', newPassword: '', repeat: '' });
  const [done, setDone] = useState(false);
  const m = useMutation({
    mutationFn: () => {
      if (f.newPassword !== f.repeat) throw new Error('Die neuen Passwörter stimmen nicht überein.');
      return post('/api/auth/password', { currentPassword: f.currentPassword, newPassword: f.newPassword });
    },
    onSuccess: () => { setDone(true); setF({ currentPassword: '', newPassword: '', repeat: '' }); },
  });
  return (
    <form className="form-grid" onSubmit={(e: FormEvent) => { e.preventDefault(); setDone(false); m.mutate(); }}>
      <h3>Passwort ändern</h3>
      <TextField label="Aktuelles Passwort" type="password" autoComplete="current-password" value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} required />
      <TextField label="Neues Passwort" type="password" autoComplete="new-password" value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} required />
      <PasswordHints password={f.newPassword} email={me?.email} />
      <TextField label="Neues Passwort wiederholen" type="password" autoComplete="new-password" value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} required />
      <ErrorBox error={m.error} />
      {done && <div className="alert alert-ok">Passwort geändert. Andere Sitzungen wurden abgemeldet.</div>}
      <button className="btn btn-primary" disabled={m.isPending}>Passwort ändern</button>
    </form>
  );
}

function TotpSection() {
  const { me, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const start = useMutation({
    mutationFn: () => post<{ secret: string; otpauthUri: string }>('/api/auth/totp/setup'),
    onSuccess: async (r) => setSetup({ ...r, qr: await QRCode.toDataURL(r.otpauthUri, { width: 220, margin: 1 }) }),
  });
  const enable = useMutation({
    mutationFn: () => post('/api/auth/totp/enable', { code }),
    onSuccess: async () => { setSetup(null); setCode(''); await refresh(); },
  });
  const disable = useMutation({
    mutationFn: () => post('/api/auth/totp/disable', { code }),
    onSuccess: async () => { setCode(''); await refresh(); },
  });

  return (
    <section className="card">
      <h2>Zwei-Faktor-Anmeldung (2FA)</h2>
      {me?.totpEnabled ? (
        <form className="form-grid" onSubmit={(e) => { e.preventDefault(); disable.mutate(); }}>
          <div className="alert alert-ok">2FA ist aktiv.</div>
          <TextField label="Code zum Deaktivieren" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <ErrorBox error={disable.error} />
          <button className="btn btn-danger" disabled={code.length !== 6 || disable.isPending}>2FA deaktivieren</button>
        </form>
      ) : setup ? (
        <form className="form-grid" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }}>
          <p>1. QR-Code mit einer Authenticator-App scannen (z. B. Microsoft/Google Authenticator, 2FAS, Aegis).</p>
          <img src={setup.qr} alt="QR-Code für die Authenticator-App" className="qr" width={220} height={220} />
          <details><summary>Code manuell eingeben</summary><code className="secret">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code></details>
          <p>2. Angezeigten 6-stelligen Code eingeben:</p>
          <TextField label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
          <ErrorBox error={enable.error} />
          <button className="btn btn-primary" disabled={code.length !== 6 || enable.isPending}>Aktivieren</button>
        </form>
      ) : (
        <>
          <p className="muted">Schützt Ihr Konto zusätzlich mit einem Code vom Smartphone. Empfohlen bei Zugriff über das Internet.</p>
          <ErrorBox error={start.error} />
          <button className="btn btn-primary" onClick={() => start.mutate()} disabled={start.isPending}>2FA einrichten</button>
        </>
      )}
    </section>
  );
}

function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => get<{ company: CompanySettings; calculation: Partial<CalculationSettings> }>('/api/settings'),
  });
}

function CompanyTab() {
  const s = useSettings();
  const qc = useQueryClient();
  const [f, setF] = useState<CompanySettings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (s.data) setF(s.data.company); }, [s.data]);
  const m = useMutation({
    mutationFn: () => put('/api/settings/company', CompanySettingsSchema.parse(f)),
    onSuccess: () => { setSaved(true); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['me'] }); },
  });
  if (!f) return <ErrorBox error={s.error} />;
  const set = (k: keyof CompanySettings) => (e: { target: { value: string } }) => { setSaved(false); setF({ ...f, [k]: e.target.value }); };
  return (
    <form className="card form-grid narrow" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <h2>Firma &amp; Briefkopf</h2>
      <TextField label="Firmenname" value={f.name} onChange={set('name')} />
      <TextField label="Straße" value={f.street} onChange={set('street')} />
      <div className="row-2">
        <TextField label="PLZ" value={f.zip} onChange={set('zip')} />
        <TextField label="Ort" value={f.city} onChange={set('city')} />
      </div>
      <div className="row-2">
        <TextField label="Telefon" value={f.phone} onChange={set('phone')} />
        <TextField label="E-Mail" value={f.email} onChange={set('email')} />
      </div>
      <TextField label="Webseite" value={f.web} onChange={set('web')} />
      <TextField label="USt-IdNr. / Steuernummer" value={f.taxId} onChange={set('taxId')} />
      <TextField label="Bankverbindung" value={f.bank} onChange={set('bank')} />
      <Field label="Logo (PNG, JPEG oder WebP, max. 300 KB)">{(id) => (
        <div className="actions">
          {f.logo && <img src={f.logo} alt="Logo" style={{ maxHeight: 60, maxWidth: 220, border: '1px solid var(--c-border)', borderRadius: 6, padding: 4 }} />}
          <input id={id} type="file" accept="image/png,image/jpeg,image/webp" style={{ maxWidth: 260 }} onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 300_000) { alert('Das Logo ist größer als 300 KB. Bitte verkleinern.'); return; }
            const rd = new FileReader();
            rd.onload = () => { setSaved(false); setF({ ...f, logo: String(rd.result) }); };
            rd.readAsDataURL(file);
          }} />
          {f.logo && <button type="button" className="btn btn-small" onClick={() => setF({ ...f, logo: '' })}>Logo entfernen</button>}
        </div>
      )}</Field>
      <TextArea label="Angebot: Einleitung" rows={4} value={f.offerIntro} onChange={set('offerIntro')} hint="Standardtext, im einzelnen Angebot änderbar." />
      <TextArea label="Angebot: Schlusstext" value={f.offerClosing} onChange={set('offerClosing')} />
      <TextArea label="Angebots-Fußtext" value={f.offerFooter} onChange={set('offerFooter')} hint="Erscheint unter jedem Angebot (Zahlungsbedingungen, Gewährleistung etc.)." />
      <ErrorBox error={m.error} />
      {saved && <div className="alert alert-ok">Gespeichert.</div>}
      <button className="btn btn-primary" disabled={m.isPending}>Speichern</button>
    </form>
  );
}

function CalculationTab() {
  const s = useSettings();
  const qc = useQueryClient();
  const [f, setF] = useState<CalculationSettings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (s.data) setF(CalculationSettingsSchema.parse(s.data.calculation)); }, [s.data]);
  const m = useMutation({
    mutationFn: () => put('/api/settings/calculation', CalculationSettingsSchema.parse(f)),
    onSuccess: () => { setSaved(true); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['calculation'] }); },
  });
  if (!f) return <ErrorBox error={s.error} />;
  const num = (k: 'defaultFactor' | 'hourlyRate' | 'vatPercent' | 'offerValidityDays' | 'priceMaxAgeDays' | 'smallMaterialPercent', label: string, hint?: string) => (
    <DecimalField label={label} hint={hint} value={f[k]} onValue={(v) => { setSaved(false); setF({ ...f, [k]: v ?? 0 }); }} />
  );
  const lab = (k: Exclude<keyof CalculationSettings['labor'], 'perDevice'>, label: string) => (
    <DecimalField label={label} value={f.labor[k]} onValue={(v) => { setSaved(false); setF({ ...f, labor: { ...f.labor, [k]: v ?? 0 } }); }} />
  );
  return (
    <form className="form-grid" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <div className="grid-2">
        <section className="card form-grid">
          <h2>Preise</h2>
          {num('defaultFactor', 'Kalkulationsfaktor (VK = EK × Faktor)', 'Standard. Warengruppen und Projekte können eigene Faktoren haben.')}
          {num('hourlyRate', 'Stundensatz netto (€)')}
          {num('vatPercent', 'Mehrwertsteuer (%)')}
          {num('smallMaterialPercent', 'Kleinmaterial-Pauschale (% vom Material-EK)', '0 = keine Pauschale')}
          {num('priceMaxAgeDays', 'Preisstand gilt als veraltet nach (Tagen)')}
          {num('offerValidityDays', 'Angebotsgültigkeit (Tage)')}
          <TextField label="Präfix Angebotsnummer" value={f.offerNumberPrefix} onChange={(e) => { setSaved(false); setF({ ...f, offerNumberPrefix: e.target.value }); }} hint={`Beispiel: ${f.offerNumberPrefix ? f.offerNumberPrefix + '-' : ''}${new Date().getFullYear()}-0001`} />
        </section>
        <section className="card form-grid">
          <h2>Arbeitszeit (Richtwerte in Minuten)</h2>
          <p className="muted small" style={{ margin: 0 }}>Montage und Verdrahtung je Gerät. Hat ein Artikel eine eigene Montagezeit, gilt diese.</p>
          <div className="row-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            {DEVICE_KINDS.map((k) => (
              <DecimalField key={k} label={DEVICE_KIND_LABELS[k]} value={f.labor.perDevice[k]} onValue={(v) => { setSaved(false); setF({ ...f, labor: { ...f.labor, perDevice: { ...f.labor.perDevice, [k]: v ?? 0 } } }); }} />
            ))}
          </div>
          <div className="row-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            {lab('enclosureBase', 'Verteiler: Grundzeit')}
            {lab('enclosurePerField', 'Verteiler: je Feld')}
            {lab('flushPerField', 'Zuschlag UP/HW je Feld')}
            {lab('perCircuit', 'Stromkreis anschließen')}
            {lab('testingBase', 'Prüfung: Grundzeit')}
            {lab('testingPerCircuit', 'Prüfung: je Stromkreis')}
          </div>
        </section>
      </div>
      <ErrorBox error={m.error} />
      {saved && <div className="alert alert-ok">Gespeichert.</div>}
      <div><button className="btn btn-primary" disabled={m.isPending}>Speichern</button></div>
    </form>
  );
}

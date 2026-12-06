import { useEffect } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { flushOutbox } from '../offline/sync';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useAuth } from '../auth';
import { useOnline } from './ui';
import { ROLE_LABELS } from '@vp/shared';

export function Layout() {
  const { me, logout } = useAuth();
  const online = useOnline();
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW();
  // Server wurde aktualisiert, der Browser zeigt aber noch die zwischengespeicherte alte Oberfläche
  const stale = !!me?.version && me.version !== 'dev' && __APP_VERSION__ !== me.version;
  async function refresh() {
    try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch { /* egal */ }
    if (needRefresh) await updateServiceWorker(true);
    setTimeout(() => window.location.reload(), 800);
  }

  // Offline gesammelte Planänderungen beim Start und bei Wiederverbindung übertragen
  useEffect(() => {
    if (online) void flushOutbox();
  }, [online]);

  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand">
          <img src="/icons/icon.svg" alt="" width={32} height={32} />
          <span>
            <strong>Verteilerplaner</strong>
            {me?.companyName && <small>{me.companyName}</small>}
          </span>
        </NavLink>
        <nav className="mainnav">
          <NavLink to="/" end>Projekte</NavLink>
          <NavLink to="/angebote">Angebote</NavLink>
          <NavLink to="/artikel">Artikel</NavLink>
          {me?.permissions.pricesPurchase && <NavLink to="/einkauf">Einkauf</NavLink>}
          {me?.permissions.usersManage && <NavLink to="/benutzer">Benutzer</NavLink>}
          <NavLink to="/einstellungen">Einstellungen</NavLink>
        </nav>
        <div className="userbox">
          {!online && <span className="badge badge-warn" title="Keine Verbindung – lokale Daten">offline</span>}
          <span className="username" title={me ? ROLE_LABELS[me.role] : ''}>{me?.name}</span>
          <button className="btn btn-ghost" onClick={() => void logout()}>Abmelden</button>
        </div>
      </header>
      {(needRefresh || stale) && (
        <div className="update-bar">
          Neue Version verfügbar{stale ? ` (Server ${me?.version}, diese Seite ${__APP_VERSION__})` : ''}.
          <button className="btn btn-small" onClick={() => void refresh()}>Jetzt aktualisieren</button>
        </div>
      )}
      <main className="content">
        <Outlet />
      </main>
      <nav className="bottomnav" aria-label="Hauptnavigation">
        <NavLink to="/" end><span aria-hidden>▦</span>Projekte</NavLink>
        <NavLink to="/angebote"><span aria-hidden>€</span>Angebote</NavLink>
        <NavLink to="/artikel"><span aria-hidden>☰</span>Artikel</NavLink>
        <NavLink to="/einstellungen"><span aria-hidden>⚙</span>Mehr</NavLink>
      </nav>
    </div>
  );
}

import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { SetupPage } from './pages/SetupPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectPage } from './pages/ProjectPage';
import { PlannerPage } from './pages/PlannerPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsersPage } from './pages/UsersPage';
import { ArticlesPage } from './pages/ArticlesPage';
import { SupplierPage } from './pages/SuppliersPage';
import { ProjectPurchasePage, PunchoutListPage, PunchoutPage } from './pages/PurchasingPage';
import { CalculationPage } from './pages/CalculationPage';
import { OfferPage, OffersPage } from './pages/OfferPage';
import { PublicOfferPage } from './pages/PublicOfferPage';

export function App() {
  const { me, loading } = useAuth();
  const location = useLocation();
  const setup = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => get<{ needsSetup: boolean; setupTokenConfigured: boolean }>('/api/setup/status'),
    retry: false,
    staleTime: Infinity,
  });

  // Kundenansicht über Freigabelink: ohne Anmeldung
  if (location.pathname.startsWith('/angebot/')) {
    return (
      <Routes>
        <Route path="/angebot/:token" element={<PublicOfferPage />} />
      </Routes>
    );
  }

  if (loading || (setup.isLoading && !me)) return <div className="splash">Lädt …</div>;

  if (setup.data?.needsSetup) {
    return (
      <Routes>
        <Route path="*" element={<SetupPage tokenConfigured={setup.data.setupTokenConfigured} />} />
      </Routes>
    );
  }

  if (!me) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname }} />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route element={<Layout />}>
        <Route index element={<ProjectsPage />} />
        <Route path="projekte/:id" element={<ProjectPage />} />
        <Route path="projekte/:id/planung" element={<PlannerPage />} />
        <Route path="projekte/:id/kalkulation" element={<CalculationPage />} />
        <Route path="angebote" element={<OffersPage />} />
        <Route path="angebote/:id" element={<OfferPage />} />
        <Route path="artikel" element={<ArticlesPage />} />
        <Route path="artikel/grosshaendler/:id" element={<SupplierPage />} />
        <Route path="projekte/:id/einkauf" element={<ProjectPurchasePage />} />
        <Route path="einkauf" element={<PunchoutListPage />} />
        <Route path="einkauf/:id" element={<PunchoutPage />} />
        <Route path="einstellungen" element={<SettingsPage />} />
        {me.permissions.usersManage && <Route path="benutzer" element={<UsersPage />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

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

export function App() {
  const { me, loading } = useAuth();
  const location = useLocation();
  const setup = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => get<{ needsSetup: boolean; setupTokenConfigured: boolean }>('/api/setup/status'),
    retry: false,
    staleTime: Infinity,
  });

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
        <Route path="einstellungen" element={<SettingsPage />} />
        {me.permissions.usersManage && <Route path="benutzer" element={<UsersPage />} />}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

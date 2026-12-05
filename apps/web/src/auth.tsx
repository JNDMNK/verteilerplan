/**
 * Anmeldestatus für die ganze App. Lädt /api/auth/me; 401 → nicht angemeldet.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post } from './api';
import type { Me } from './types';
import { clearLocalData } from './offline/db';

interface AuthState {
  me: Me | null;
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const me = await get<Me>('/api/auth/me');
        localStorage.setItem('vp.lastMe', JSON.stringify(me));
        return me;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          localStorage.removeItem('vp.lastMe');
          return null;
        }
        // offline: letzten bekannten Benutzer verwenden, damit die App lesbar bleibt
        const last = localStorage.getItem('vp.lastMe');
        if (last) return JSON.parse(last) as Me;
        throw err;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  const value: AuthState = {
    me: q.data ?? null,
    loading: q.isLoading,
    refresh: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
    logout: async () => {
      await post('/api/auth/logout').catch(() => undefined);
      localStorage.removeItem('vp.lastMe');
      await clearLocalData();
      qc.clear();
      window.location.href = '/login';
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth außerhalb des AuthProvider');
  return ctx;
}

/**
 * Speichern des Plandokuments mit Offline-Unterstützung.
 *
 * Jede Änderung wird sofort lokal in der Outbox (IndexedDB) abgelegt – sie überlebt
 * also Neuladen, Funkloch und Akku leer. Danach wird (verzögert) an den Server
 * gesendet. Klappt das nicht (offline), bleibt der Eintrag liegen und wird beim
 * nächsten „online"-Ereignis oder App-Start übertragen.
 *
 * Konflikt (jemand anderes hat zwischenzeitlich gespeichert): Server antwortet 409,
 * der Anwender entscheidet „meine Version" (force, Serverstand wird als Version
 * gesichert) oder „Serverstand übernehmen" (lokale Änderungen werden verworfen).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PlanDocument } from '@vp/shared';
import { ApiError, isNetworkError, put } from '../api';
import type { Project } from '../types';
import { localDb, type OutboxEntry } from './db';

/** Projekte, die gerade in einem Editor offen sind – der Editor sendet selbst */
const activeEditors = new Set<string>();

export type SaveStatus = 'saved' | 'pending' | 'saving' | 'offline' | 'conflict' | 'error';

async function writeOutbox(projectId: string, baseRevision: number, plan: PlanDocument) {
  await localDb.transaction('rw', localDb.outbox, async () => {
    await localDb.outbox.where('projectId').equals(projectId).delete();
    await localDb.outbox.add({ projectId, baseRevision, plan, createdAt: Date.now() });
  });
}

async function clearOutbox(projectId: string) {
  await localDb.outbox.where('projectId').equals(projectId).delete();
}

export async function getOutbox(projectId: string): Promise<OutboxEntry | undefined> {
  return localDb.outbox.where('projectId').equals(projectId).last();
}

export async function pendingCount(): Promise<number> {
  return localDb.outbox.count();
}

/** Alle wartenden Änderungen senden (ohne Konfliktauflösung – Konflikte bleiben liegen) */
export async function flushOutbox(): Promise<{ sent: number; conflicts: number }> {
  let sent = 0, conflicts = 0;
  for (const e of await localDb.outbox.toArray()) {
    if (activeEditors.has(e.projectId)) continue;
    try {
      const p = await put<Project>(`/api/projects/${e.projectId}/plan`, { baseRevision: e.baseRevision, plan: e.plan });
      await clearOutbox(e.projectId);
      await localDb.projects.put({ id: p.id, data: p, cachedAt: Date.now() });
      sent++;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) conflicts++;
      else if (isNetworkError(err)) break;
    }
  }
  return { sent, conflicts };
}

export interface PlanEditor {
  plan: PlanDocument;
  revision: number;
  status: SaveStatus;
  error: string | null;
  conflictServer: Project | null;
  change: (plan: PlanDocument) => void;
  saveNow: () => Promise<void>;
  resolveConflict: (choice: 'mine' | 'server') => Promise<void>;
}

/** Bearbeitungszustand eines Plans mit Autosave (1,5 s nach der letzten Änderung) */
export function usePlanEditor(project: Project, readOnly: boolean): PlanEditor {
  const qc = useQueryClient();
  const [plan, setPlan] = useState<PlanDocument>(project.plan);
  const [revision, setRevision] = useState(project.revision);
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [error, setError] = useState<string | null>(null);
  const [conflictServer, setConflictServer] = useState<Project | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ plan, revision });
  latest.current = { plan, revision };

  useEffect(() => {
    activeEditors.add(project.id);
    return () => { activeEditors.delete(project.id); };
  }, [project.id]);

  // Beim Öffnen: liegt eine lokale, noch nicht gesendete Änderung vor?
  useEffect(() => {
    let cancelled = false;
    void getOutbox(project.id).then((e) => {
      if (cancelled || !e) return;
      setPlan(e.plan as PlanDocument);
      setRevision(e.baseRevision);
      if (e.baseRevision === project.revision) {
        setStatus('pending');
        schedule(0);
      } else {
        setStatus('conflict');
        setConflictServer(project);
      }
    });
    return () => { cancelled = true; };
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyServer = useCallback((p: Project) => {
    qc.setQueryData(['project', p.id], { data: p, offline: false });
    void localDb.projects.put({ id: p.id, data: p, cachedAt: Date.now() });
    void qc.invalidateQueries({ queryKey: ['projects'] });
  }, [qc]);

  const send = useCallback(async (force = false) => {
    const { plan: pl, revision: rev } = latest.current;
    setStatus('saving');
    try {
      const p = await put<Project>(`/api/projects/${project.id}/plan`, { baseRevision: rev, plan: pl, force });
      // nur übernehmen, wenn währenddessen nichts geändert wurde
      if (latest.current.plan === pl) {
        await clearOutbox(project.id);
        setStatus('saved');
      } else {
        await writeOutbox(project.id, p.revision, latest.current.plan);
        setStatus('pending');
        schedule(500);
      }
      setRevision(p.revision);
      latest.current.revision = p.revision;
      setConflictServer(null);
      setError(null);
      applyServer(p);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setStatus('conflict');
        setConflictServer(err.body?.server ?? null);
      } else if (isNetworkError(err)) {
        setStatus('offline');
      } else {
        setStatus('error');
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [project.id, applyServer]); // eslint-disable-line react-hooks/exhaustive-deps

  function schedule(ms: number) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void send(), ms);
  }

  // bei Wiederverbindung erneut senden
  useEffect(() => {
    const on = () => { if (['offline', 'pending'].includes(statusRef.current)) schedule(300); };
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const statusRef = useRef(status);
  statusRef.current = status;

  // ungesicherte Änderungen beim Verlassen sofort senden
  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current);
      void flushOutbox();
    }
  }, []);

  const change = useCallback((next: PlanDocument) => {
    if (readOnly) return;
    setPlan(next);
    latest.current.plan = next;
    void writeOutbox(project.id, latest.current.revision, next);
    if (statusRef.current !== 'conflict') {
      setStatus('pending');
      schedule(1500);
    }
  }, [readOnly, project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const resolveConflict = useCallback(async (choice: 'mine' | 'server') => {
    if (choice === 'mine') {
      await send(true);
    } else if (conflictServer) {
      await clearOutbox(project.id);
      setPlan(conflictServer.plan);
      setRevision(conflictServer.revision);
      latest.current = { plan: conflictServer.plan, revision: conflictServer.revision };
      setConflictServer(null);
      setStatus('saved');
      applyServer(conflictServer);
    }
  }, [send, conflictServer, project.id, applyServer]);

  return {
    plan, revision, status, error, conflictServer, change,
    saveNow: async () => { if (timer.current) clearTimeout(timer.current); await send(); },
    resolveConflict,
  };
}

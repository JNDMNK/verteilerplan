/**
 * Netz-zuerst mit Offline-Fallback: Daten werden vom Server geladen und lokal
 * gespiegelt; ohne Verbindung wird der lokale Stand zurückgegeben.
 */
import { get, isNetworkError } from '../api';
import type { Project, ProjectListItem } from '../types';
import { localDb } from './db';

export interface WithSource<T> {
  data: T;
  offline: boolean;
  cachedAt?: number;
}

export async function fetchProjectList(q: string, archived: boolean): Promise<WithSource<ProjectListItem[]>> {
  const key = `list:${archived}:${q}`;
  try {
    const data = await get<ProjectListItem[]>(`/api/projects?q=${encodeURIComponent(q)}&archived=${archived}`);
    await localDb.lists.put({ key, items: data, cachedAt: Date.now() });
    return { data, offline: false };
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    const cached = (await localDb.lists.get(key)) ?? (await localDb.lists.get(`list:${archived}:`));
    if (!cached) throw err;
    const ql = q.toLowerCase();
    const items = ql
      ? cached.items.filter((p) => [p.name, p.number, p.customerName, p.objectName].some((s) => s.toLowerCase().includes(ql)))
      : cached.items;
    return { data: items, offline: true, cachedAt: cached.cachedAt };
  }
}

export async function fetchProject(id: string): Promise<WithSource<Project>> {
  try {
    const data = await get<Project>(`/api/projects/${id}`);
    await localDb.projects.put({ id, data, cachedAt: Date.now() });
    return { data, offline: false };
  } catch (err) {
    if (!isNetworkError(err)) throw err;
    const cached = await localDb.projects.get(id);
    if (!cached) throw err;
    return { data: cached.data, offline: true, cachedAt: cached.cachedAt };
  }
}

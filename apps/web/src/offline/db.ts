/**
 * Lokaler Offline-Speicher (IndexedDB über Dexie).
 *
 * Etappe 1: Spiegel der Projektliste und geöffneter Projekte → offline lesbar.
 * Ab Etappe 2: Tabelle `outbox` für Planänderungen, die bei Verbindung
 * mit baseRevision an PUT /api/projects/:id/plan geschickt werden.
 */
import Dexie, { type Table } from 'dexie';
import type { Project, ProjectListItem } from '../types';

export interface CachedProject {
  id: string;
  data: Project;
  cachedAt: number;
}

export interface CachedList {
  key: string;
  items: ProjectListItem[];
  cachedAt: number;
}

export interface OutboxEntry {
  id?: number;
  projectId: string;
  baseRevision: number;
  plan: unknown;
  createdAt: number;
}

class VpDb extends Dexie {
  projects!: Table<CachedProject, string>;
  lists!: Table<CachedList, string>;
  outbox!: Table<OutboxEntry, number>;

  constructor() {
    super('verteilerplaner');
    this.version(1).stores({
      projects: 'id, cachedAt',
      lists: 'key',
      outbox: '++id, projectId, createdAt',
    });
  }
}

export const localDb = new VpDb();

/** Beim Abmelden: alle lokalen Daten löschen (Gerät kann geteilt sein). */
export async function clearLocalData(): Promise<void> {
  await Promise.all([localDb.projects.clear(), localDb.lists.clear(), localDb.outbox.clear()]);
  // zwischengespeicherte Kalkulationen (enthalten ggf. EK) entfernen
  Object.keys(localStorage).filter((k) => k.startsWith('vp.calc.')).forEach((k) => localStorage.removeItem(k));
}

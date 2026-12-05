/**
 * Rollen und Rechte.
 *
 * Die Prüfung findet IMMER im Backend statt; das Frontend nutzt dieselben
 * Funktionen nur, um Bedienelemente auszublenden.
 */
export const ROLES = ['admin', 'planer', 'leser'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Administrator',
  planer: 'Planer',
  leser: 'Nur Lesen',
};

export type Permission =
  | 'projects.read'
  | 'projects.write'
  | 'users.manage'
  | 'settings.manage'
  /** EK-Preise, Händler, Rabatte und Kalkulationsfaktoren sehen */
  | 'prices.purchase'
  /** Artikelstamm und Warengruppen pflegen (Admin; Planer nur mit EK-Recht) */
  | 'articles.manage';

export interface PermissionSubject {
  role: Role;
  canSeePurchasePrices: boolean;
}

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  admin: ['projects.read', 'projects.write', 'users.manage', 'settings.manage', 'prices.purchase', 'articles.manage'],
  planer: ['projects.read', 'projects.write'],
  leser: ['projects.read'],
};

/** Prüft ein Recht. EK-Sichtbarkeit kann Nicht-Admins per Flag gegeben werden. */
export function hasPermission(user: PermissionSubject, permission: Permission): boolean {
  if (ROLE_PERMISSIONS[user.role].includes(permission)) return true;
  if (permission === 'prices.purchase') return user.canSeePurchasePrices;
  if (permission === 'articles.manage') return user.role === 'planer' && user.canSeePurchasePrices;
  return false;
}

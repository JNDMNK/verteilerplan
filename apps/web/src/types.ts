import type { Customer, PlanDocument, Role } from '@vp/shared';

export interface Me {
  id: string;
  email: string;
  name: string;
  role: Role;
  canSeePurchasePrices: boolean;
  totpEnabled: boolean;
  permissions: { projectsWrite: boolean; usersManage: boolean; settingsManage: boolean; pricesPurchase: boolean; articlesManage: boolean };
  companyName: string;
  version: string;
}

export interface ProjectListItem {
  id: string;
  number: string;
  name: string;
  customerName: string;
  objectName: string;
  distributionType: 'uv' | 'zs';
  status: 'entwurf' | 'angebot' | 'auftrag' | 'erledigt';
  archived: boolean;
  revision: number;
  updatedAt: string;
  updatedByName: string | null;
}

export interface Project extends ProjectListItem {
  customer: Customer;
  remark: string;
  plan: PlanDocument;
  createdAt: string;
  createdByName: string | null;
}

export interface ProjectVersion {
  id: string;
  versionNo: number;
  comment: string;
  revision: number;
  createdAt: string;
  createdByName: string | null;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  canSeePurchasePrices: boolean;
  active: boolean;
  totpEnabled: boolean;
  locked: boolean;
  failedLogins: number;
  lastLoginAt: string | null;
}

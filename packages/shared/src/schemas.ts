/**
 * zod-Schemas für API-Anfragen. Werden im Backend zur Validierung und im
 * Frontend für Formulare verwendet.
 */
import { z } from 'zod';
import { ROLES } from './roles.js';
import { PlanDocumentSchema } from './plan.js';
import { LaborSettingsSchema } from './calculation.js';

export const EmailSchema = z.string().trim().toLowerCase().email('Ungültige E-Mail-Adresse').max(200);

export const LoginRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(200),
  totp: z.string().regex(/^\d{6}$/, '6-stelliger Code').optional(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const SetupRequestSchema = z.object({
  setupToken: z.string().min(1),
  companyName: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  email: EmailSchema,
  password: z.string().min(1).max(200),
});
export type SetupRequest = z.infer<typeof SetupRequestSchema>;

export const UserCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: EmailSchema,
  role: z.enum(ROLES),
  canSeePurchasePrices: z.boolean().default(false),
  password: z.string().min(1).max(200),
});
export type UserCreate = z.infer<typeof UserCreateSchema>;

export const UserUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  role: z.enum(ROLES).optional(),
  canSeePurchasePrices: z.boolean().optional(),
  active: z.boolean().optional(),
  password: z.string().min(1).max(200).optional(),
  resetTotp: z.boolean().optional(),
  unlock: z.boolean().optional(),
});
export type UserUpdate = z.infer<typeof UserUpdateSchema>;

export const PasswordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});

export const TotpCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/, '6-stelliger Code') });

export const CustomerSchema = z.object({
  name: z.string().trim().max(200).default(''),
  street: z.string().trim().max(200).default(''),
  zip: z.string().trim().max(20).default(''),
  city: z.string().trim().max(100).default(''),
  phone: z.string().trim().max(50).default(''),
  email: z.string().trim().max(200).default(''),
});
export type Customer = z.infer<typeof CustomerSchema>;

export const DISTRIBUTION_TYPES = ['uv', 'zs'] as const;
export const DISTRIBUTION_TYPE_LABELS = { uv: 'Unterverteiler', zs: 'Zählerschrank' } as const;
export const PROJECT_STATUS = ['entwurf', 'angebot', 'auftrag', 'erledigt'] as const;
export const PROJECT_STATUS_LABELS = {
  entwurf: 'Entwurf', angebot: 'Angebot', auftrag: 'Auftrag', erledigt: 'Erledigt',
} as const;

export const ProjectCreateSchema = z.object({
  name: z.string().trim().min(1, 'Bezeichnung fehlt').max(200),
  customer: CustomerSchema.default({ name: '', street: '', zip: '', city: '', phone: '', email: '' }),
  objectName: z.string().trim().max(300).default(''),
  remark: z.string().trim().max(5000).default(''),
  distributionType: z.enum(DISTRIBUTION_TYPES).default('uv'),
  /** optional: Startplan, z. B. aus einer Vorlage */
  plan: PlanDocumentSchema.optional(),
});
export type ProjectCreate = z.infer<typeof ProjectCreateSchema>;

export const ProjectUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  customer: CustomerSchema.optional(),
  objectName: z.string().trim().max(300).optional(),
  remark: z.string().trim().max(5000).optional(),
  status: z.enum(PROJECT_STATUS).optional(),
  archived: z.boolean().optional(),
});
export type ProjectUpdate = z.infer<typeof ProjectUpdateSchema>;

export const PlanSaveSchema = z.object({
  baseRevision: z.number().int().min(0),
  plan: PlanDocumentSchema,
  /** true = Konflikt ignorieren und überschreiben (Serverstand wird vorher als Version gesichert) */
  force: z.boolean().optional(),
});

export const VersionCreateSchema = z.object({ comment: z.string().trim().max(500).default('') });

export const CompanySettingsSchema = z.object({
  name: z.string().trim().max(200).default(''),
  street: z.string().trim().max(200).default(''),
  zip: z.string().trim().max(20).default(''),
  city: z.string().trim().max(100).default(''),
  phone: z.string().trim().max(50).default(''),
  email: z.string().trim().max(200).default(''),
  web: z.string().trim().max(200).default(''),
  taxId: z.string().trim().max(50).default(''),
  bank: z.string().trim().max(300).default(''),
  offerFooter: z.string().trim().max(2000).default(''),
  offerIntro: z.string().trim().max(2000).default('Sehr geehrte Damen und Herren,\n\nvielen Dank für Ihre Anfrage. Gerne bieten wir Ihnen die folgenden Leistungen an:'),
  offerClosing: z.string().trim().max(2000).default('Wir würden uns über Ihren Auftrag freuen. Bei Fragen stehen wir Ihnen gerne zur Verfügung.'),
  /** Logo als Data-URL (PNG/JPEG/WebP, max. ca. 300 KB) */
  logo: z.string().max(420_000).regex(/^(data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+)?$/, 'Logo: PNG, JPEG oder WebP').default(''),
});
export type CompanySettings = z.infer<typeof CompanySettingsSchema>;

export const CalculationSettingsSchema = z.object({
  /** Kalkulationsfaktor VK = EK × Faktor */
  defaultFactor: z.number().min(0.1).max(20).default(1.3),
  /** Stundensatz netto in EUR */
  hourlyRate: z.number().min(0).max(1000).default(68),
  vatPercent: z.number().min(0).max(100).default(19),
  offerValidityDays: z.number().int().min(1).max(365).default(30),
  /** Ab wie vielen Tagen ein Preisstand als veraltet gilt */
  priceMaxAgeDays: z.number().int().min(1).max(3650).default(90),
  /** Kleinmaterial-Pauschale in % vom Material-EK (0 = aus) */
  smallMaterialPercent: z.number().min(0).max(50).default(3),
  /** Präfix der Angebotsnummer, z. B. A → A-2026-0001 */
  offerNumberPrefix: z.string().trim().regex(/^[A-Za-z0-9-]{0,10}$/, 'nur Buchstaben, Ziffern, -').default('A'),
  labor: LaborSettingsSchema.default(LaborSettingsSchema.parse({})),
});
export type CalculationSettings = z.infer<typeof CalculationSettingsSchema>;

export const TemplateCreateSchema = z.object({
  name: z.string().trim().min(1, 'Name fehlt').max(100),
  description: z.string().trim().max(500).default(''),
  plan: PlanDocumentSchema,
});
export type TemplateCreate = z.infer<typeof TemplateCreateSchema>;

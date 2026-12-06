/** Großhändler, Großhändler-Artikel (aus DATANORM) und Rabattgruppen. */
import { z } from 'zod';
import { ARTICLE_KINDS } from './articles.js';

export const SupplierInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  customerNumber: z.string().trim().max(60).default(''),
  contact: z.string().trim().max(500).default(''),
  notes: z.string().trim().max(2000).default(''),
  active: z.boolean().default(true),
});
export type SupplierInput = z.infer<typeof SupplierInputSchema>;

export interface Supplier extends SupplierInput {
  id: string;
  articleCount: number;
  linkedCount: number;
  lastImport: { at: string; priceDate: string | null; fileName: string } | null;
}

export const DiscountGroupSchema = z.object({
  code: z.string().trim().min(1).max(30),
  percent: z.number().min(0).max(100),
  name: z.string().trim().max(120).default(''),
});
export const DiscountListSchema = z.array(DiscountGroupSchema).max(5000);
export type DiscountGroup = z.infer<typeof DiscountGroupSchema>;

export const DatanormImportSchema = z.object({
  files: z.array(z.object({
    name: z.string().max(200),
    /** Base64, mit gzip: Inhalt per CompressionStream('gzip') gepackt */
    data: z.string().min(1),
    gzip: z.boolean().default(false),
  })).min(1).max(20),
  dryRun: z.boolean().default(true),
  /** Vollbestand: Artikel des Händlers, die nicht in der Datei stehen, werden entfernt */
  replaceAll: z.boolean().default(false),
  /** Rabattgruppen aus der Datei übernehmen (eigene Konditionen werden überschrieben) */
  importDiscounts: z.boolean().default(false),
  /** neue Artikel per EAN mit dem eigenen Artikelstamm verknüpfen */
  autoLink: z.boolean().default(true),
  /** im Hintergrund ausführen: Antwort sofort mit Job-ID, Fortschritt über GET /api/datanorm-jobs/:id */
  background: z.boolean().default(false),
});
export type DatanormImportInput = z.infer<typeof DatanormImportSchema>;

export interface DatanormPriceChange { number: string; name: string; old: number; new: number; changePercent: number }

export interface DatanormImportResult {
  dryRun: boolean;
  version: 4 | 5 | null;
  priceDate: string | null;
  supplierText: string;
  encoding: string;
  records: Record<string, number>;
  articles: number;
  created: number;
  changed: number;
  unchanged: number;
  removed: number;
  priceChanges: DatanormPriceChange[];
  discounts: DiscountGroup[];
  /** Warengruppen aus S-Sätzen */
  productGroups: number;
  autoLinked: number;
  warnings: string[];
  errors: { file: string; line: number; message: string }[];
  errorCount: number;
}

/** Hintergrund-Import (große Kataloge laufen länger als übliche Proxy-Zeitlimits) */
export interface DatanormJob {
  id: string;
  supplierId: string;
  status: 'running' | 'done' | 'error';
  phase: string;
  done: number;
  total: number;
  startedAt: string;
  finishedAt: string | null;
  result: DatanormImportResult | null;
  error: string | null;
}

export interface SupplierArticle {
  id: string;
  supplierId: string;
  number: string;
  name: string;
  unit: string;
  ean: string;
  matchcode: string;
  priceKind: 'list' | 'net';
  price: number | null;
  priceUnit: number;
  discountGroup: string;
  productGroup: string;
  /** Bezeichnung der Warengruppe (aus DATANORM.WRG), falls bekannt */
  productGroupName?: string | null;
  priceDate: string | null;
  /** Rabatt der Rabattgruppe (null = keine Kondition hinterlegt) */
  discountPercent: number | null;
  /** Netto-EK je Mengeneinheit */
  netUnitPrice: number | null;
  articleId: string | null;
  articleName: string | null;
  articleNumber: string | null;
}

/** Netto-EK je Mengeneinheit: Nettopreise direkt, Listenpreise abzüglich Rabattgruppe. */
export function netUnitPrice(p: { price: number | null | undefined; priceKind: 'list' | 'net'; priceUnit: number }, discountPercent: number | null | undefined): number | null {
  if (p.price == null) return null;
  const perUnit = p.price / (p.priceUnit || 1);
  const v = p.priceKind === 'net' ? perUnit : perUnit * (1 - (discountPercent ?? 0) / 100);
  return Math.round(v * 10000) / 10000;
}

export const SupplierLinkSchema = z.object({ articleId: z.string().uuid().nullable() });

export const CreateFromSupplierSchema = z.object({
  kind: z.enum(ARTICLE_KINDS).optional(),
  groupId: z.string().uuid().nullable().default(null),
  manufacturer: z.string().trim().max(120).default(''),
  manufacturerNumber: z.string().trim().max(80).default(''),
});

export const ApplyPricesSchema = z.object({
  /** all = alle verknüpften Artikel, cheaper = nur wenn günstiger als der aktuelle EK, missing = nur Artikel ohne EK */
  mode: z.enum(['all', 'cheaper', 'missing']).default('all'),
  dryRun: z.boolean().default(true),
});

export interface ApplyPricesResult {
  dryRun: boolean;
  updated: number;
  skipped: number;
  noPrice: number;
  changes: { articleId: string; name: string; old: number | null; new: number; supplierNumber: string }[];
}

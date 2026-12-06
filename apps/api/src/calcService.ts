/**
 * Lädt alles, was die Kalkulation braucht (Artikel, Warengruppen, Einstellungen),
 * und rechnet über `calculate()` aus packages/shared.
 */
import {
  netUnitPrice, type SupplierArticle,
  calculate, migratePlan, ProjectCalcSchema, type Article, type CalcContext, type CalculationResult, type ProjectCalc,
} from '@vp/shared';
import type { Queryable } from './db.js';
import { getCalculation } from './settingsStore.js';

export function rowToArticle(r: Record<string, any>, defaultFactor: number, withPurchase: boolean): Article {
  const unitEk = r.purchase_price == null ? null : Number(r.purchase_price) / (r.price_unit || 1);
  const factor = r.group_factor ?? defaultFactor;
  const a: Article = {
    id: r.id, number: r.number, manufacturer: r.manufacturer, manufacturerNumber: r.manufacturer_number, ean: r.ean,
    name: r.name, kind: r.kind, unit: r.unit, teWidth: r.te_width, mountingMinutes: r.mounting_minutes,
    priceUnit: r.price_unit, priceDate: r.price_date ? toIsoDate(r.price_date) : null, groupId: r.group_id,
    attributes: r.attributes ?? {}, notes: r.notes, active: r.active,
    salesPrice: unitEk == null ? null : Math.round(unitEk * factor * 100) / 100,
    groupName: r.group_name ?? null, updatedAt: r.updated_at,
  };
  if (withPurchase) { a.purchasePrice = r.purchase_price; a.priceSource = r.price_source ?? ''; }
  return a;
}

export function toIsoDate(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  // pg liefert date als lokale Mitternacht → lokale Komponenten verwenden
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const SELECT_ARTICLES = `SELECT a.*, g.name AS group_name, g.factor AS group_factor
  FROM articles a LEFT JOIN article_groups g ON g.id = a.group_id`;

export async function loadCalcContext(db: Queryable): Promise<CalcContext> {
  const settings = await getCalculation(db);
  const [arts, groups] = await Promise.all([
    db.query(`${SELECT_ARTICLES} WHERE a.active`),
    db.query('SELECT id, factor FROM article_groups'),
  ]);
  return {
    articles: arts.rows.map((r) => rowToArticle(r, settings.defaultFactor, true)),
    groupFactors: Object.fromEntries(groups.rows.map((g) => [g.id, g.factor])),
    settings: {
      defaultFactor: settings.defaultFactor, hourlyRate: settings.hourlyRate, vatPercent: settings.vatPercent,
      priceMaxAgeDays: settings.priceMaxAgeDays, smallMaterialPercent: settings.smallMaterialPercent, labor: settings.labor,
    },
    today: toIsoDate(new Date()),
  };
}

export function parseCalc(raw: unknown): ProjectCalc {
  const r = ProjectCalcSchema.safeParse(raw ?? {});
  return r.success ? r.data : ProjectCalcSchema.parse({});
}

export async function calculateProject(db: Queryable, project: { plan: unknown; calc: unknown }): Promise<CalculationResult> {
  return calculate(migratePlan(project.plan), parseCalc(project.calc), await loadCalcContext(db));
}

export const SELECT_SUPPLIER_ARTICLES = `SELECT sa.*, d.percent AS discount_percent, a.name AS article_name, a.number AS article_number,
       s.name AS supplier_name, pg.name AS product_group_name
  FROM supplier_articles sa
  JOIN suppliers s ON s.id = sa.supplier_id
  LEFT JOIN supplier_product_groups pg ON pg.supplier_id = sa.supplier_id AND pg.code = sa.product_group
  LEFT JOIN supplier_discounts d ON d.supplier_id = sa.supplier_id AND d.code = sa.discount_group
  LEFT JOIN articles a ON a.id = sa.article_id`;

export function rowToSupplierArticle(r: Record<string, any>): SupplierArticle & { supplierName: string } {
  const discount = r.discount_percent ?? null;
  return {
    id: r.id, supplierId: r.supplier_id, supplierName: r.supplier_name, number: r.number, name: r.name, unit: r.unit, ean: r.ean,
    matchcode: r.matchcode, priceKind: r.price_kind, price: r.price, priceUnit: r.price_unit, discountGroup: r.discount_group,
    productGroup: r.product_group, productGroupName: r.product_group_name ?? null, priceDate: r.price_date ? toIsoDate(r.price_date) : null, discountPercent: discount,
    netUnitPrice: netUnitPrice({ price: r.price, priceKind: r.price_kind, priceUnit: r.price_unit }, discount),
    articleId: r.article_id, articleName: r.article_name ?? null, articleNumber: r.article_number ?? null,
  };
}

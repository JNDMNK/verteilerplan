import { describe, expect, it } from 'vitest';
import {
  BUILTIN_TEMPLATES, calculate, CalculationSettingsSchema, createDevice, emptyPlan, findArticleForDevice,
  mergeProtectedCalc, parseArticleCsv, redactCalculation, redactProjectCalc, setEnclosure, makeEnclosure,
  addDevices, type Article, type CalcContext,
} from './index.js';

let n = 0;
function art(p: Partial<Article> & Pick<Article, 'kind' | 'name'>): Article {
  return {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, number: '', manufacturer: '', manufacturerNumber: '', ean: '',
    unit: 'Stk', teWidth: null, mountingMinutes: null, purchasePrice: null, priceUnit: 1, priceDate: '2026-11-01',
    groupId: null, attributes: {}, notes: '', active: true, salesPrice: null, groupName: null, updatedAt: '', ...p,
  };
}

const settings = CalculationSettingsSchema.parse({});
const ARTICLES: Article[] = [
  art({ kind: 'mcb', name: 'LS B16 1p', purchasePrice: 3.5, attributes: { poles: 1, ratedCurrent: 16, characteristic: 'B' } }),
  art({ kind: 'mcb', name: 'LS B10 1p', purchasePrice: 3.4, attributes: { poles: 1, ratedCurrent: 10, characteristic: 'B' } }),
  art({ kind: 'mcb', name: 'LS B16 3p', purchasePrice: 12, attributes: { poles: 3, ratedCurrent: 16, characteristic: 'B' } }),
  art({ kind: 'rcd', name: 'FI 40/30 A 4p', purchasePrice: 30, attributes: { poles: 4, ratedCurrent: 40, residualCurrentMa: 30, rcdType: 'A' } }),
  art({ kind: 'main_switch', name: 'HS 63 3p', purchasePrice: 25, attributes: { poles: 3, ratedCurrent: 63 } }),
  art({ kind: 'spd', name: 'ÜSS T2 4p', purchasePrice: 120, attributes: { poles: 4, spdType: '2' } }),
  art({ kind: 'bell_transformer', name: 'Klingeltrafo 8/12V', purchasePrice: 20 }),
  art({ kind: 'enclosure', name: 'KV UP 2x4', purchasePrice: 150, attributes: { fields: 2, rows: 4, mounting: 'UP' } }),
  art({ kind: 'accessory', name: 'Phasenschiene', purchasePrice: 4, priceUnit: 1, attributes: { accessoryKey: 'busbar_3p' } }),
];

function ctx(over: Partial<CalcContext> = {}): CalcContext {
  return {
    articles: ARTICLES,
    groupFactors: {},
    settings: { ...settings, defaultFactor: 1.5, hourlyRate: 60, smallMaterialPercent: 0 },
    today: '2026-12-01',
    ...over,
  };
}

describe('Artikelzuordnung', () => {
  it('findet den passenden LS über Merkmale', () => {
    expect(findArticleForDevice(createDevice({ kind: 'mcb', ratedCurrent: 16 }), ARTICLES)?.name).toBe('LS B16 1p');
    expect(findArticleForDevice(createDevice({ kind: 'mcb', ratedCurrent: 16, poles: 3 }), ARTICLES)?.name).toBe('LS B16 3p');
    expect(findArticleForDevice(createDevice({ kind: 'mcb', ratedCurrent: 20 }), ARTICLES)).toBeUndefined();
    expect(findArticleForDevice(createDevice({ kind: 'mcb', ratedCurrent: 16, characteristic: 'C' }), ARTICLES)).toBeUndefined();
  });
});

describe('Kalkulation', () => {
  const plan = BUILTIN_TEMPLATES.find((t) => t.id === 'efh-standard')!.build();

  it('Stückliste fasst gleiche Geräte zusammen und rechnet VK = EK × Faktor', () => {
    const r = calculate(plan, {}, ctx());
    const b16 = r.positions.find((p) => p.name === 'LS B16 1p')!;
    expect(b16.qty).toBe(16); // 4 FI × 5 Kreise, davon 3× Licht B10 und 1× Herd 3p
    expect(b16.purchasePrice).toBe(3.5);
    expect(b16.salesPrice).toBe(5.25);
    expect(b16.total).toBe(84);
    expect(r.positions.find((p) => p.name === 'FI 40/30 A 4p')!.qty).toBe(4);
    // Schrank-Artikel nur bei passender Größe
    const enc = r.positions.find((p) => p.kind === 'enclosure')!;
    expect(enc.qty).toBe(1);
  });

  it('Projektfaktor schlägt Standardfaktor, Gruppenfaktor im Projekt schlägt beides', () => {
    const g = '11111111-1111-4111-8111-111111111111';
    const articles = ARTICLES.map((a) => (a.kind === 'spd' ? { ...a, groupId: g } : a));
    const r1 = calculate(plan, { factor: 2 }, ctx({ articles, groupFactors: { [g]: 1.2 } }));
    expect(r1.positions.find((p) => p.name === 'LS B16 1p')!.factor).toBe(2);
    expect(r1.positions.find((p) => p.name === 'ÜSS T2 4p')!.factor).toBe(2);
    const r2 = calculate(plan, {}, ctx({ articles, groupFactors: { [g]: 1.2 } }));
    expect(r2.positions.find((p) => p.name === 'ÜSS T2 4p')!.factor).toBe(1.2);
    const r3 = calculate(plan, { factor: 2, groupFactors: { [g]: 1.1 } }, ctx({ articles }));
    expect(r3.positions.find((p) => p.name === 'ÜSS T2 4p')!.factor).toBe(1.1);
  });

  it('Arbeitszeit, Summen, Rabatt und MwSt', () => {
    const r = calculate(plan, { discountPercent: 10 }, ctx());
    expect(r.labor.minutes).toBeGreaterThan(0);
    expect(r.labor.hours * 4).toBe(Math.round(r.labor.hours * 4)); // Viertelstunden
    const labor = r.positions.find((p) => p.kind === 'labor')!;
    expect(labor.salesPrice).toBe(60);
    expect(r.subtotal).toBeCloseTo(r.materialSales + r.laborTotal, 2);
    expect(r.discount).toBeCloseTo(r.subtotal * 0.1, 2);
    expect(r.gross).toBeCloseTo(r.net * 1.19, 1);
  });

  it('fehlende Artikel werden gemeldet, Summe ist dann unvollständig', () => {
    const r = calculate(plan, {}, ctx());
    expect(r.complete).toBe(false); // Schrank 2x? und Klemmen fehlen im Stamm
    expect(r.positions.some((p) => p.salesPrice === null && p.warnings.length)).toBe(true);
  });

  it('Montage im Einheitspreis: gleiche Arbeitszeit, andere Verteilung', () => {
    let p = emptyPlan('uv');
    p = addDevices(setEnclosure(p, makeEnclosure(2, 4, { mounting: 'UP' })), [createDevice({ kind: 'mcb', ratedCurrent: 16 })]);
    const sep = calculate(p, { autoAccessories: false }, ctx());
    const inc = calculate(p, { autoAccessories: false, laborMode: 'included' }, ctx());
    const ls = inc.positions.find((x) => x.name === 'LS B16 1p')!;
    expect(ls.salesPrice).toBe(5.25 + 10); // 10 min à 60 €/h
    expect(inc.positions.find((x) => x.kind === 'labor')!.name).toMatch(/Prüfung/);
    expect(Math.abs(inc.net - sep.net)).toBeLessThan(60); // Rundung auf Viertelstunden
  });

  it('veralteter Preisstand wird markiert', () => {
    const articles = ARTICLES.map((a) => ({ ...a, priceDate: '2025-01-01' }));
    const r = calculate(plan, {}, ctx({ articles }));
    expect(r.warnings.some((w) => w.includes('veraltet'))).toBe(true);
  });

  it('Kleinmaterial als Prozent vom Material-EK', () => {
    const r = calculate(plan, {}, ctx({ settings: { ...ctx().settings, smallMaterialPercent: 5 } }));
    const sm = r.positions.find((p) => p.kind === 'small_material')!;
    const ek = r.positions.filter((p) => p.kind !== 'small_material' && p.kind !== 'labor').reduce((s, p) => s + (p.purchasePrice ?? 0) * p.qty, 0);
    expect(sm.purchasePrice).toBeCloseTo(ek * 0.05, 1);
  });

  it('Kundenansicht enthält keine EK und Faktoren', () => {
    const r = redactCalculation(calculate(plan, { items: [{ id: 'x', name: 'Fahrt', qty: 1, unit: 'psch', purchasePrice: 10 }] }, ctx()));
    const json = JSON.stringify(r);
    expect(json).not.toContain('purchasePrice');
    expect(json).not.toContain('"factor"');
    expect(json).not.toContain('materialMargin');
  });

  it('Benutzer ohne EK-Recht können EK und Faktor nicht ändern', () => {
    const existing = { factor: 2, groupFactors: { a: 1.4 }, discountPercent: 0, laborMode: 'separate' as const, laborExtraMinutes: 0, autoAccessories: true, smallMaterial: true, articleChoice: {}, items: [{ id: 'i1', name: 'X', qty: 1, unit: 'Stk', purchasePrice: 50 }] };
    const seen = redactProjectCalc(existing);
    expect(seen.factor).toBeUndefined();
    expect(seen.items[0]!.purchasePrice).toBeUndefined();
    const incoming = { ...seen, factor: 0.5, discountPercent: 5, items: [{ ...seen.items[0]!, purchasePrice: 1, qty: 3 }] };
    const merged = mergeProtectedCalc(incoming, existing);
    expect(merged.factor).toBe(2);
    expect(merged.items[0]!.purchasePrice).toBe(50);
    expect(merged.items[0]!.qty).toBe(3);
    expect(merged.discountPercent).toBe(5);
  });
});

describe('CSV-Import', () => {
  it('liest Semikolon-CSV mit deutschen Zahlen', () => {
    const csv = 'Artikelnummer;Hersteller;Bezeichnung;Typ;EK;Preiseinheit;Preisstand;Pole;Nennstrom;Charakteristik;TE\n' +
      'A1;Beispiel;"LS B16; 1-polig";LS;3,45;1;01.11.2026;1;16;b;1\n' +
      'A2;Beispiel;Unbekannt;Toaster;1;1;;;;;\n' +
      'A3;Beispiel;Phasenschiene;Zubehör;1.234,50;100;2026-10-01;;;;\n';
    const r = parseArticleCsv(csv);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.line).toBe(3);
    expect(r.rows[0]!.article).toMatchObject({ number: 'A1', name: 'LS B16; 1-polig', kind: 'mcb', purchasePrice: 3.45, priceDate: '2026-11-01', teWidth: 1, attributes: { poles: 1, ratedCurrent: 16, characteristic: 'B' } });
    expect(r.rows[1]!.article).toMatchObject({ kind: 'accessory', purchasePrice: 1234.5, priceUnit: 100 });
  });
});

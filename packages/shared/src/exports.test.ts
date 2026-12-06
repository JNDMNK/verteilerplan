import { describe, expect, it } from 'vitest';
import {
  articlesCsv, BUILTIN_TEMPLATES, calculate, calculationCsv, calculationToGaeb, CalculationSettingsSchema, circuitListCsv,
  csvCell, drawingGeometry, parseArticleCsv, planToDxf, safeFileName, splitCsv, type Article, type CalcContext,
} from './index.js';

const plan = BUILTIN_TEMPLATES[0]!.build();
const settings = CalculationSettingsSchema.parse({});
const art = (p: Partial<Article> & Pick<Article, 'kind' | 'name'>): Article => ({
  id: `00000000-0000-4000-8000-00000000000${p.name.length % 10}`, number: 'N-1', manufacturer: 'Beispiel', manufacturerNumber: 'X1', ean: '',
  unit: 'Stk', teWidth: 1, mountingMinutes: null, purchasePrice: 3.5, priceUnit: 1, priceDate: '2026-11-01',
  groupId: null, attributes: {}, notes: '', active: true, salesPrice: 5.25, groupName: 'Schutzgeräte', updatedAt: '', ...p,
});
const ctx: CalcContext = {
  articles: [art({ kind: 'mcb', name: 'LS B16 1p', attributes: { poles: 1, ratedCurrent: 16, characteristic: 'B' } })],
  groupFactors: {}, settings: { ...settings, defaultFactor: 1.5, hourlyRate: 60, smallMaterialPercent: 0 }, today: '2026-12-01',
};
const calc = calculate(plan, { discountPercent: 5 }, ctx);

describe('CSV', () => {
  it('maskiert Zellen', () => {
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('Er sagte "x"')).toBe('"Er sagte ""x"""');
    expect(csvCell('x"y;')).toBe('"x""y;"');
    expect(csvCell('=HYPERLINK(1)')).toBe("'=HYPERLINK(1)");
    expect(csvCell(-3.5)).toBe('-3,5');
    expect(csvCell(1234.5)).toBe('1234,5');
    expect(safeFileName('Angebot A-2026/001 Müller')).toBe('Angebot_A-2026_001_Muller');
  });

  it('Stromkreisliste und Kalkulation', () => {
    const rows = splitCsv(circuitListCsv(plan));
    expect(rows[0]![0]).toBe('BMK');
    expect(rows.length).toBeGreaterThan(plan.devices.length);
    const withEk = splitCsv(calculationCsv(calc, { withPurchase: true }));
    expect(withEk[0]).toContain('EK je Einheit');
    expect(withEk.some((r) => r[3] === 'Summe netto')).toBe(true);
    const noPrice = splitCsv(calculationCsv(calc, { prices: false }));
    expect(noPrice[0]).not.toContain('EP netto');
    expect(noPrice[0]).not.toContain('EK je Einheit');
  });

  it('Artikelstamm-Export lässt sich wieder importieren', () => {
    const a = art({ kind: 'rcd', name: 'FI 40A 30mA "Typ A"; 4p', attributes: { poles: 4, ratedCurrent: 40, residualCurrentMa: 30, rcdType: 'A' } });
    const back = parseArticleCsv(articlesCsv([a], true));
    expect(back.errors).toEqual([]);
    expect(back.rows[0]!.article).toMatchObject({ name: a.name, kind: 'rcd', purchasePrice: 3.5, priceDate: '2026-11-01', attributes: a.attributes });
    expect(back.rows[0]!.groupName).toBe('Schutzgeräte');
    expect(articlesCsv([a], false)).not.toContain('3,5');
  });
});

describe('DXF', () => {
  it('erzeugt gültige R12-Struktur mit allen Geräten', () => {
    const dxf = planToDxf(plan, { title: 'Aufbauplan Küche/Bad', customer: 'Familie Müller' });
    const lines = dxf.split('\r\n');
    expect(lines.slice(0, 4)).toEqual(['0', 'SECTION', '2', 'HEADER']);
    expect(dxf).toContain('AC1009');
    expect(dxf.trimEnd().endsWith('0\r\nEOF')).toBe(true);
    // Gruppencode/Wert-Paare: gerade Anzahl Zeilen (ohne letzte Leerzeile)
    expect((lines.length - 1) % 2).toBe(0);
    expect(dxf).toContain('Familie M\\U+00FCller');
    expect((dxf.match(/\r\nPOLYLINE\r\n/g) ?? []).length).toBeGreaterThanOrEqual(plan.devices.length + 2);
    for (const d of plan.devices) if (d.circuit?.bmk) expect(dxf).toContain(`\r\n${d.circuit.bmk}\r\n`);
    expect(/[^\x00-\x7f]/.test(dxf)).toBe(false);
  });

  it('Geometrie liegt im Schrank', () => {
    const g = drawingGeometry(plan)!;
    for (const d of plan.devices) {
      const r = g.deviceRect(d);
      expect(r.x).toBeGreaterThanOrEqual(30);
      expect(r.x + r.w).toBeLessThanOrEqual(30 + g.boxW + 0.01);
    }
  });
});

describe('GAEB', () => {
  const base = {
    number: 'A-2026-001', title: 'Unterverteilung <EG> & Keller', date: '2026-12-05',
    project: { number: 'P-1', name: 'EFH', objectName: 'Gartenweg 3' },
    company: { name: 'Elektro Muster GmbH', street: 'Hauptstr. 1', zip: '12345', city: 'Musterstadt' },
    customer: { name: 'Familie Müller' }, calculation: calc,
  };
  it('X83 ohne Preise, mit Texten', () => {
    const x = calculationToGaeb({ ...base, phase: 83 });
    expect(x).toContain('xmlns="http://www.gaeb.de/GAEB_DA_XML/DA83/3.2"');
    expect(x).toContain('<DP>83</DP>');
    expect(x).not.toContain('<UP>');
    expect(x).not.toContain('<CTR>');
    expect(x).toContain('<OutlineText>');
    expect(x).toContain('Unterverteilung &lt;EG&gt; &amp; Keller');
    expect(x).toContain('RNoPart="0010"');
  });
  it('X84 nur Preise, Summen stimmen', () => {
    const x = calculationToGaeb({ ...base, phase: 84 });
    expect(x).not.toContain('<Description>');
    expect(x).not.toContain('<LblTx>');
    expect(x).toContain('<CTR>');
    const its = [...x.matchAll(/<IT>([\d.]+)<\/IT>/g)].reduce((s, m) => s + Number(m[1]), 0);
    expect(Math.round(its * 100) / 100).toBe(calc.subtotal);
    expect(x).toContain(`<TotalGross>${calc.gross.toFixed(2)}</TotalGross>`);
    expect(x).toContain('<DiscountPcnt>5.00</DiscountPcnt>');
  });
  it('X86 vollständig; Kategorien gleich nummeriert wie X83', () => {
    const x86 = calculationToGaeb({ ...base, phase: 86 });
    const x83 = calculationToGaeb({ ...base, phase: 83 });
    expect(x86).toContain('<OWN>');
    expect(x86).toContain('<UP>');
    const ids = (s: string) => [...s.matchAll(/<Item ID="(I\d+)" RNoPart="(\d+)"/g)].map((m) => m[1] + m[2]);
    expect(ids(x86)).toEqual(ids(x83));
  });
});

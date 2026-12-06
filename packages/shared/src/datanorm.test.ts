import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodeDatanorm, guessArticleFromText, isGtin, parseDatanorm, parseDnPrice, parseDnPriceUnit } from './datanorm.js';

const sample = readFileSync(fileURLToPath(new URL('../../../testdata/beispiel-datanorm4.001', import.meta.url)));

describe('DATANORM', () => {
  it('erkennt Zeichensatz und Hilfsfunktionen', () => {
    expect(decodeDatanorm(new Uint8Array([0x47, 0x81, 0x74, 0x65])).text).toBe('Güte');
    expect(decodeDatanorm(new Uint8Array([0x47, 0xfc, 0x74, 0x65])).text).toBe('Güte');
    expect(decodeDatanorm(new TextEncoder().encode('Güte')).encoding).toBe('utf-8');
    expect(isGtin('4012345678901')).toBe(true);
    expect(isGtin('4012345678902')).toBe(false);
    expect(parseDnPrice('000012345')).toBe(123.45);
    expect(parseDnPrice('12,50')).toBe(12.5);
    expect(parseDnPriceUnit('2')).toBe(100);
    expect(parseDnPriceUnit('100')).toBe(100);
  });

  it('liest Beispieldatei DN4', () => {
    const { text, encoding } = decodeDatanorm(sample);
    expect(encoding).toBe('cp850');
    const r = parseDatanorm(text);
    expect(r.version).toBe(4);
    expect(r.date).toBe('2026-12-05');
    expect(r.supplierText).toContain('Beispiel-Großhandel');
    expect(r.articles.size).toBe(5);
    expect(r.deleted.has('100006')).toBe(true);
    const ls = r.articles.get('100001')!;
    expect(ls).toMatchObject({ name: 'LS-Schalter B16 1-polig 6kA', price: 8.9, priceKind: 'list', priceUnit: 1, unit: 'Stck', discountGroup: 'LS1', productGroup: '101', ean: '4012345678901', matchcode: 'LSB16' });
    expect(r.articles.get('100002')!.price).toBe(32.9); // P-Satz überschreibt
    expect(r.articles.get('100003')!.price).toBe(43.9);
    expect(r.articles.get('100004')!.priceKind).toBe('net');
    expect(r.articles.get('100005')!.priceUnit).toBe(100);
    expect(r.discounts).toEqual([
      { code: 'LS1', percent: 35, name: 'Leitungsschutz' },
      { code: 'FI1', percent: 30, name: 'FI-Schutz' },
      { code: 'ZU', percent: 40, name: 'Zubehör Multiplikator' },
    ]);
    expect(r.errors).toEqual([]);
  });

  it('liest DN5-artige A-Sätze mit EAN', () => {
    const r = parseDatanorm('V;050;20261201;Test GH\nA;N;X1;00;FI/LS B16 30mA Typ A;;1;0;Stk;1999;R1;W1;;4012345678901\n');
    expect(r.version).toBe(5);
    expect(r.date).toBe('2026-12-01');
    expect(r.articles.get('X1')).toMatchObject({ price: 19.99, ean: '4012345678901' });
  });

  it('errät Typ und Merkmale', () => {
    expect(guessArticleFromText('LS-Schalter B16 1-polig 6kA')).toMatchObject({ kind: 'mcb', attributes: { characteristic: 'B', ratedCurrent: 16, poles: 1 }, teWidth: 1 });
    expect(guessArticleFromText('Fehlerstrom-Schutzschalter 4-polig 40A 30mA Typ A')).toMatchObject({ kind: 'rcd', attributes: { poles: 4, ratedCurrent: 40, residualCurrentMa: 30, rcdType: 'A' } });
    expect(guessArticleFromText('Kleinverteiler Aufputz 3-reihig')).toMatchObject({ kind: 'enclosure', attributes: { rows: 3, mounting: 'AP' } });
    expect(guessArticleFromText('Phasenschiene 3-polig 12 TE')).toMatchObject({ kind: 'accessory', attributes: { accessoryKey: 'busbar_3p' } });
    expect(guessArticleFromText('Kabelbinder 200 mm').kind).toBeUndefined();
  });
});

describe('DATANORM Warengruppen (S-Sätze)', () => {
  it('liest DATANORM.WRG mit CP850-Umlauten', () => {
    const head = 'V 051226DATANORM 4  WARENGRUPPEN                                                        COPYRIGHT TEST                     04EUR\r\n';
    const body = 'S;;05;Rohre und Schutzschl\x84uche;;;\r\nS;;56;Z\x84hlerplatz- und Verteilersysteme;;;\r\nS;;57;Si-Automaten;571;LS-Schalter;\r\nS;;;;;\r\n';
    const bytes = Uint8Array.from([...head, ...body].map((c) => c.charCodeAt(0)));
    const d = decodeDatanorm(bytes);
    expect(d.encoding).toBe('cp850');
    const r = parseDatanorm(d.text);
    expect(r.version).toBe(4);
    expect(r.productGroups.get('05')).toBe('Rohre und Schutzschläuche');
    expect(r.productGroups.get('56')).toBe('Zählerplatz- und Verteilersysteme');
    expect(r.productGroups.get('571')).toBe('LS-Schalter');
    expect(r.errors).toHaveLength(1);
  });
});

describe('DATANORM in Abschnitten (große Kataloge)', () => {
  it('liefert dasselbe Ergebnis wie am Stück, inkl. Zeilennummern', async () => {
    const { datanormChunks, detectDatanormEncoding } = await import('./datanorm.js');
    const bytes = new Uint8Array(readFileSync(fileURLToPath(new URL('../../../testdata/beispiel-datanorm4.001', import.meta.url))));
    const whole = parseDatanorm(decodeDatanorm(bytes).text + 'X;kaputt\r\n');
    const enc = detectDatanormEncoding(bytes);
    expect(enc).toBe('cp850');
    let r: ReturnType<typeof parseDatanorm> | undefined;
    const withBad = new Uint8Array([...bytes, ...new TextEncoder().encode('X;kaputt\r\n')]);
    for (const c of datanormChunks(withBad, enc, 200)) r = parseDatanorm(c.text, r, c.lineOffset);
    expect([...r!.articles.values()]).toEqual([...whole.articles.values()]);
    expect(r!.discounts).toEqual(whole.discounts);
    expect(r!.errors).toEqual(whole.errors);
    expect(r!.version).toBe(whole.version);
  });
});

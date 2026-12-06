import { describe, expect, it } from 'vitest';
import {
  buildIdsCart, compareSuppliers, decodeShopBytes, parseIdsCart, parseLooseNumber, parseMultipartRaw, parseOciCart,
  parseOciFieldLines, parseShopReturn, parseUrlEncodedRaw, rawField, repairXmlHead, supplierOrderItems, unitToQu,
} from './punchout.js';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<Warenkorb xmlns="http://www.itek.de/Shop-Anbindung/Warenkorb/">
 <WarenkorbInfo><Date>2026-12-06</Date><Time>10:00:00</Time><RueckgabeKZ>Warenkorbrückgabe</RueckgabeKZ><Version>2.5</Version></WarenkorbInfo>
 <Order>
  <OrderInfo><ModeOfShipment>Lieferung</ModeOfShipment><Cur>EUR</Cur><Kommission>P-2026-0001 Müller</Kommission></OrderInfo>
  <OrderItem>
   <ItemChara>normal</ItemChara><EAN>4011209365117</EAN><ArtNo>1234567</ArtNo><Qty>3.00</Qty><QU>PCE</QU>
   <Kurztext>LS-Schalter B16 1-polig &amp; Zubehör</Kurztext><Langtext>Leitungsschutzschalter</Langtext>
   <NetPrice>254.0000</NetPrice><PriceBasis>100</PriceBasis><VAT>19</VAT>
  </OrderItem>
  <OrderItem><ArtNo>NYM-3x1,5</ArtNo><Qty>50</Qty><QU>MTR</QU><Kurztext>NYM-J 3x1,5</Kurztext><NetPrice>0,89</NetPrice></OrderItem>
 </Order>
</Warenkorb>`;

describe('IDS-Connect Warenkorb', () => {
  it('liest Positionen, Preise je Preiseinheit und Einheiten', () => {
    const c = parseIdsCart(SAMPLE);
    expect(c.format).toBe('ids');
    expect(c.version).toBe('2.5');
    expect(c.ordered).toBe(false);
    expect(c.kommission).toBe('P-2026-0001 Müller');
    expect(c.items).toHaveLength(2);
    expect(c.items[0]).toMatchObject({ number: '1234567', ean: '4011209365117', qty: 3, unit: 'Stk', netPrice: 254, priceBasis: 100, name: 'LS-Schalter B16 1-polig & Zubehör' });
    expect(c.items[1]).toMatchObject({ number: 'NYM-3x1,5', qty: 50, unit: 'm', netPrice: 0.89, priceBasis: 1 });
  });

  it('erkennt Rückgabe mit Bestellung und einzelne Order ohne Array', () => {
    const c = parseIdsCart(SAMPLE.replace('Warenkorbrückgabe<', 'Warenkorbrückgabe mit Bestellung<'));
    expect(c.ordered).toBe(true);
  });

  it('repariert Köpfe ohne Anführungszeichen', () => {
    const bad = SAMPLE.replace('<?xml version="1.0" encoding="UTF-8"?>', '<?xml version=1.0 encoding=ISO-8859-1?>')
      .replace('xmlns="http://www.itek.de/Shop-Anbindung/Warenkorb/"', 'xmlns=http://www.itek.de/Shop-Anbindung/Warenkorb/');
    expect(repairXmlHead(bad).startsWith('<?xml version="1.0" encoding="ISO-8859-1"?>')).toBe(true);
    expect(parseIdsCart(bad).items).toHaveLength(2);
  });

  it('lehnt DOCTYPE/ENTITY ab', () => {
    const evil = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Warenkorb/>';
    expect(() => parseIdsCart(evil)).toThrow(/DOCTYPE/);
  });

  it('wirft bei fremdem XML', () => {
    expect(() => parseIdsCart('<foo/>')).toThrow(/Warenkorb/);
  });

  it('korrigiert falsch deklarierten Zeichensatz (Windows-1252 statt UTF-8)', () => {
    const latin = Uint8Array.from([...SAMPLE].map((ch) => ch.charCodeAt(0) > 255 ? 63 : ch.charCodeAt(0)));
    const fields = new Map([['warenkorb', [latin]]]);
    const c = parseShopReturn(fields);
    expect(c.kommission).toBe('P-2026-0001 Müller');
    expect(c.warnings.join(' ')).toMatch(/Zeichensatz/);
  });

  it('baut einen Warenkorb zum Senden, der sich wieder lesen lässt', () => {
    const xml = buildIdsCart({
      items: [{ number: '1234567', ean: '4011209365117', name: 'LS <B16>', qty: 3, unit: 'Stk' }, { number: 'K1', name: 'Kabel', qty: 12.5, unit: 'm' }],
      kommission: 'Projekt Müller', now: new Date(2026, 11, 6, 9, 5, 7),
    });
    expect(xml).toContain('<Date>2026-12-06</Date>');
    expect(xml).toContain('<Time>09:05:07</Time>');
    expect(xml).toContain('<Kurztext>LS &lt;B16&gt;</Kurztext>');
    expect(xml).toContain('<QU>MTR</QU>');
    const back = parseIdsCart(xml);
    expect(back.items.map((i) => [i.number, i.qty, i.unit])).toEqual([['1234567', 3, 'Stk'], ['K1', 12.5, 'm']]);
    expect(back.kommission).toBe('Projekt Müller');
  });
});

describe('Formulardaten', () => {
  it('urlencoded mit Latin-1-Bytes', () => {
    const m = parseUrlEncodedRaw(new TextEncoder().encode('a=1&NEW_ITEM-DESCRIPTION%5B1%5D=Schalter+gro%DF&x'));
    expect(rawField(m, 'new_item-description[1]')).toBe('Schalter groß');
    expect(rawField(m, 'x')).toBe('');
  });

  it('multipart mit Text- und Datei-Teil', () => {
    const b = 'XyZ';
    const body = new TextEncoder().encode(
      `--${b}\r\nContent-Disposition: form-data; name="kndnr"\r\n\r\n4711\r\n` +
      `--${b}\r\nContent-Disposition: form-data; name="warenkorb"; filename="wk.xml"\r\nContent-Type: text/xml\r\n\r\n<a>ü</a>\r\n` +
      `--${b}--\r\n`);
    const m = parseMultipartRaw(body, `multipart/form-data; boundary=${b}`);
    expect(rawField(m, 'kndnr')).toBe('4711');
    expect(rawField(m, 'warenkorb')).toBe('<a>ü</a>');
  });

  it('decodeShopBytes', () => {
    expect(decodeShopBytes(Uint8Array.from([0xfc])).text).toBe('ü');
    expect(decodeShopBytes(new TextEncoder().encode('ü')).encoding).toBe('utf-8');
  });
});

describe('OCI', () => {
  it('liest NEW_ITEM-Felder inkl. Langtext und Preiseinheit', () => {
    const c = parseOciCart(new Map([
      ['NEW_ITEM-DESCRIPTION[1]', 'FI-Schalter 40A'], ['NEW_ITEM-QUANTITY[1]', '2'], ['NEW_ITEM-UNIT[1]', 'PCE'],
      ['NEW_ITEM-PRICE[1]', '3.580,00'], ['NEW_ITEM-PRICEUNIT[1]', '100'], ['NEW_ITEM-CURRENCY[1]', 'EUR'],
      ['NEW_ITEM-VENDORMAT[1]', 'FI40'], ['NEW_ITEM-EXT_PRODUCT_ID[1]', '4011209365117'], ['NEW_ITEM-LONGTEXT_1:132[]', 'Fehlerstromschutzschalter'],
      ['new_item-description[2]', 'Ohne Nummer'], ['NEW_ITEM-QUANTITY[2]', '1'],
    ]));
    expect(c.items[0]).toMatchObject({ number: 'FI40', ean: '4011209365117', qty: 2, unit: 'Stk', netPrice: 3580, priceBasis: 100, longText: 'Fehlerstromschutzschalter' });
    expect(c.items[1]!.name).toBe('Ohne Nummer');
    expect(c.warnings).toHaveLength(1);
  });

  it('Zusatzfelder mit Platzhaltern', () => {
    expect(parseOciFieldLines('~OkCode=ADDI\n# Kommentar\nUSERNAME={USER}\nkaputt\n', { USER: 'max' }))
      .toEqual([{ name: '~OkCode', value: 'ADDI' }, { name: 'USERNAME', value: 'max' }]);
  });

  it('Shop-Rückgabe ohne Warenkorb', () => {
    expect(() => parseShopReturn(new Map([['foo', [new Uint8Array()]]]))).toThrow(/keinen Warenkorb/);
  });
});

describe('Hilfen', () => {
  it('Zahlen und Einheiten', () => {
    expect(parseLooseNumber('1.234,56')).toBe(1234.56);
    expect(parseLooseNumber('1,234.56')).toBe(1234.56);
    expect(parseLooseNumber('')).toBeNull();
    expect(unitToQu('Stk')).toBe('PCE');
    expect(unitToQu('m')).toBe('MTR');
    expect(unitToQu('Karton?')).toBe('PCE');
  });
});

describe('Großhändlervergleich', () => {
  const suppliers = [
    { id: 's1', name: 'Händler A', shopType: 'ids' as const, customerNumber: '1' },
    { id: 's2', name: 'Händler B', shopType: 'none' as const, customerNumber: '' },
  ];
  const needs = [
    { articleId: 'a1', name: 'LS B16', articleNumber: 'LS16', qty: 10, unit: 'Stk', currentPrice: 3 },
    { articleId: 'a2', name: 'FI 40A', articleNumber: 'FI40', qty: 1, unit: 'Stk', currentPrice: null },
    { articleId: 'a1', name: 'LS B16', articleNumber: 'LS16', qty: 2, unit: 'Stk', currentPrice: 3 },
  ];
  const offers = [
    { articleId: 'a1', supplierId: 's1', supplierArticleId: 'x1', number: 'A-LS', ean: '', name: 'LS', unit: 'Stk', unitPrice: 2.5, priceDate: '2026-01-01' },
    { articleId: 'a1', supplierId: 's1', supplierArticleId: 'x1b', number: 'A-LS2', ean: '', name: 'LS', unit: 'Stk', unitPrice: 2.4, priceDate: '2026-02-01' },
    { articleId: 'a1', supplierId: 's2', supplierArticleId: 'x2', number: 'B-LS', ean: '', name: 'LS', unit: 'Stk', unitPrice: 2.6, priceDate: '2025-06-01' },
    { articleId: 'a2', supplierId: 's2', supplierArticleId: 'x3', number: 'B-FI', ean: '', name: 'FI', unit: 'Stk', unitPrice: 30, priceDate: '2026-03-01' },
    { articleId: 'a2', supplierId: 's1', supplierArticleId: 'x4', number: 'A-FI', ean: '', name: 'FI', unit: 'Stk', unitPrice: null, priceDate: null },
  ];
  const cmp = compareSuppliers(needs, offers, suppliers, 2);

  it('fasst Mengen zusammen und nimmt je Händler das günstigste Angebot', () => {
    expect(cmp.needs).toBe(2);
    const a = cmp.suppliers.find((s) => s.id === 's1')!;
    const b = cmp.suppliers.find((s) => s.id === 's2')!;
    expect(a).toMatchObject({ total: 28.8, covered: 1, missing: 1, cheapestCount: 1 });
    expect(b).toMatchObject({ total: 61.2, covered: 2, missing: 0, oldestPriceDate: '2025-06-01', cheapestCount: 1 });
    expect(cmp.suppliers[0]!.id).toBe('s2'); // mehr Abdeckung zuerst
  });

  it('Bestmix, aktueller EK und Bestellliste', () => {
    expect(cmp.bestMix).toEqual({ total: 58.8, covered: 2 });
    expect(cmp.currentTotal).toBe(36);
    expect(cmp.currentCovered).toBe(1);
    expect(cmp.unlinkedPositions).toBe(2);
    expect(supplierOrderItems(cmp, 's1').map((i) => [i.number, i.qty])).toEqual([['A-FI', 1], ['A-LS2', 12]]);
    expect(supplierOrderItems(cmp, 's2', true).map((i) => i.number)).toEqual(['B-FI']);
  });
});

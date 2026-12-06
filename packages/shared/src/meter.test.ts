import { describe, expect, it } from 'vitest';
import {
  checkMeterCabinet, defaultMeterCabinet, distributionDeviceRect, METER_PRESETS, MeterCabinetSchema, meterCabinetBom,
  meterCabinetDevices, meterDistributionEnclosure, meterField, meterGeometry, setMeterCabinet,
} from './meter.js';
import { emptyPlan, migratePlan } from './plan.js';
import { checkPlan } from './rules.js';
import { calculate } from './calculation.js';
import { CalculationSettingsSchema } from './schemas.js';
import { autoLayout } from './layout.js';
import { createDevice } from './planOps.js';
const makeDevice = (k: Parameters<typeof createDevice>[0]) => createDevice({ kind: k });

const codes = (mc: Parameters<typeof checkMeterCabinet>[0], o?: Parameters<typeof checkMeterCabinet>[1]) => checkMeterCabinet(mc, o).map((h) => h.code);

describe('Zählerschrank-Modell', () => {
  it('altes leeres Objekt bleibt lesbar und bekommt Vorgaben', () => {
    const mc = MeterCabinetSchema.parse({});
    expect(mc).toMatchObject({ edition: '2026', heightMm: 1050, mounting: 'AP', mainFuseA: 63, spdType1: true, fields: [] });
    const p = migratePlan({ ...emptyPlan('zs'), meterCabinet: {} });
    expect(p.meterCabinet!.fields).toEqual([]);
  });

  it('neuer ZS-Plan hat EFH-Vorlage und passenden Verteilerteil', () => {
    const p = emptyPlan('zs');
    expect(p.meterCabinet!.fields.map((f) => f.kind)).toEqual(['meter', 'apz', 'distribution', 'distribution']);
    expect(p.enclosure).toMatchObject({ fields: 2, rows: 5, tePerRow: 24 });
    expect(emptyPlan('uv').meterCabinet).toBeUndefined();
  });

  it('1350 mm ergibt 7 Reihen im Verteilerfeld und ein VF über dem Zählerplatz', () => {
    const mc = { ...defaultMeterCabinet(), heightMm: 1350 as const };
    expect(meterDistributionEnclosure(mc)!.rows).toBe(7);
    const g = meterGeometry(mc);
    expect(g.columns[0]!.areas.map((a) => [a.key, a.h])).toEqual([['vf', 300], ['aar', 300], ['zf', 300], ['rfz', 150], ['nar', 300]]);
    expect(g.columns[0]!.areas.reduce((n, a) => n + a.h, 0)).toBe(1350);
    expect(g.width).toBe(4 * 250 + 50);
  });

  it('setMeterCabinet passt den Verteilerteil an und gibt Plätze frei', () => {
    let p = emptyPlan('zs');
    p = { ...p, devices: [{ ...makeDevice('mcb'), id: 'd1', placement: { row: 0, slot: 0 } }] };
    const same = setMeterCabinet(p, { ...p.meterCabinet!, bottomMm: 900 });
    expect(same.devices[0]!.placement).toBeDefined();
    const more = setMeterCabinet(p, { ...p.meterCabinet!, fields: [...p.meterCabinet!.fields, meterField('distribution')] });
    expect(more.enclosure!.fields).toBe(3);
    expect(more.devices[0]!.placement).toEqual({ row: 0, slot: 0 });
    const none = setMeterCabinet(p, { ...p.meterCabinet!, fields: p.meterCabinet!.fields.filter((f) => f.kind !== 'distribution') });
    expect(none.enclosure).toBeNull();
    expect(none.devices[0]!.placement).toBeUndefined();
  });

  it('Geräteposition im Verteilerfeld', () => {
    const mc = defaultMeterCabinet();
    const enc = meterDistributionEnclosure(mc)!;
    const d = { ...makeDevice('mcb'), id: 'x' };
    const { devices } = autoLayout(Array.from({ length: 14 }, (_, i) => ({ ...d, id: `x${i}` })), enc);
    const r = distributionDeviceRect(mc, devices.find((x) => x.id === 'x13')!)!;
    expect(r.x).toBeGreaterThan(25 + 2 * 250); // zweites Verteilerfeld (Spalte 4)
  });
});

describe('TAB-Prüfungen', () => {
  it('Vorlagen sind fehlerfrei', () => {
    for (const pr of METER_PRESETS) {
      const mc = MeterCabinetSchema.parse({ fields: pr.build() });
      expect(checkMeterCabinet(mc).filter((h) => h.level === 'error'), pr.id).toEqual([]);
    }
  });

  it('fehlender Zählerplatz, APZ, Höhe, Direktmessung', () => {
    const mc = MeterCabinetSchema.parse({ fields: [meterField('distribution')], bottomMm: 100 });
    expect(codes(mc)).toEqual(expect.arrayContaining(['TAB_NO_METER', 'TAB_APZ']));
    const m = MeterCabinetSchema.parse({ fields: [meterField('meter', { slsA: 80 }), meterField('apz')], bottomMm: 100, mainFuseA: 100 });
    expect(codes(m)).toEqual(expect.arrayContaining(['TAB_DIRECT_63', 'TAB_HEIGHT']));
    // eHZ-Mitte bei Unterkante 1000 mm: 1000 + 300 + 150 + 150 = 1600 mm → ok
    expect(codes({ ...m, bottomMm: 1000 })).not.toContain('TAB_HEIGHT');
    expect(codes({ ...m, bottomMm: 1300 })).toContain('TAB_HEIGHT');
  });

  it('Selektivität, Allgemeinstrom, § 14a, Blitzschutz', () => {
    const mc = MeterCabinetSchema.parse({ fields: [meterField('meter'), meterField('meter'), meterField('apz')], mainFuseA: 63 });
    expect(codes(mc)).toEqual(expect.arrayContaining(['TAB_SELECTIVITY', 'TAB_COMMON', 'TAB_RESERVE']));
    const wp = MeterCabinetSchema.parse({ fields: [meterField('meter', { usage: 'waermepumpe', slsA: 35 }), meterField('apz')] });
    expect(codes(wp)).toContain('TAB_14A_MISSING');
    wp.fields[0]!.controllable = true;
    expect(codes(wp)).toContain('TAB_14A');
    expect(codes({ ...wp, lightningProtection: true, spdType1: false })).toContain('TAB_SPD1');
    expect(codes({ ...wp, spdType1: false })).toContain('TAB_SPD');
    expect(codes(MeterCabinetSchema.parse({ fields: [meterField('meter'), meterField('apz')] }), { distributionDevices: 3 })).toContain('TAB_NO_DIST');
  });

  it('checkPlan bindet die TAB-Prüfung ein und unterdrückt UV-Hinweise', () => {
    const c = checkPlan(emptyPlan('zs')).map((h) => h.code);
    expect(c).toContain('TAB_NB');
    expect(c).not.toContain('NO_ENCLOSURE');
    expect(c).not.toContain('NO_MAIN');
    expect(c).not.toContain('NO_SPD');
  });
});

describe('Kalkulation Zählerschrank', () => {
  it('Bauteile, SLS und Kombiableiter', () => {
    const mc = MeterCabinetSchema.parse({ fields: [meterField('meter'), meterField('meter', { meterType: '3pt', slsA: 35 }), meterField('reserve'), meterField('apz'), meterField('distribution')] });
    expect(meterCabinetBom(mc).map((b) => [b.key, b.qty])).toEqual([
      ['zs_cabinet', 1], ['zs_meter_ehz', 1], ['zs_meter_3pt', 1], ['zs_reserve', 1], ['zs_apz', 1], ['zs_distribution', 1],
    ]);
    const devs = meterCabinetDevices(mc);
    expect(devs.filter((d) => d.kind === 'sls').map((d) => d.ratedCurrent)).toEqual([63, 35, 63]);
    expect(devs.filter((d) => d.kind === 'main_switch')).toHaveLength(1);
    expect(devs.filter((d) => d.kind === 'spd')[0]!.spdType).toBe('1+2');

    const plan = setMeterCabinet(emptyPlan('zs'), mc);
    const cab = { id: 'a1', active: true, name: 'ZS 5-feldig', number: 'ZS5', purchasePrice: 400, priceUnit: 1, priceDate: '2026-11-01', groupId: null, mountingMinutes: null, unit: 'Stk', kind: 'accessory', attributes: { accessoryKey: 'zs_cabinet', fields: 5 } };
    const wrong = { ...cab, id: 'a2', purchasePrice: 100, attributes: { accessoryKey: 'zs_cabinet', fields: 3 } };
    const r = calculate(plan, {}, { settings: CalculationSettingsSchema.parse({}), articles: [cab, wrong] as never, groupFactors: {}, today: '2026-12-06' });
    const pos = r.positions.find((p) => p.key === 'zs:zs_cabinet')!;
    expect(pos.purchasePrice).toBe(400);
    expect(r.positions.some((p) => p.key.startsWith('dev:sls'))).toBe(true);
    expect(r.labor.breakdown.some((l) => l.label.startsWith('Zählerschrank'))).toBe(true);
  });
});

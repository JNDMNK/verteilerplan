import { describe, expect, it } from 'vitest';
import {
  addDevices, assignBmk, autoLayout, BUILTIN_TEMPLATES, checkPlan, createDevice, distributePhases, emptyPlan,
  makeEnclosure, moveDevice, packRowSlots, PlanDocumentSchema, removeDevice, rowsOf, setEnclosure, suggestEnclosure, usedTe,
} from './index.js';

function samplePlan() {
  let p = emptyPlan('uv');
  const hs = createDevice({ kind: 'main_switch' });
  const spd = createDevice({ kind: 'spd', upstreamId: hs.id });
  const fi1 = createDevice({ kind: 'rcd', upstreamId: hs.id });
  const fi2 = createDevice({ kind: 'rcd', upstreamId: hs.id });
  const ls = (fi: string, n: number) => Array.from({ length: n }, (_, i) => createDevice({ kind: 'mcb', upstreamId: fi, circuit: { bmk: '', designation: `K${i}` } }));
  p = { ...p, devices: [hs, spd, fi1, ...ls(fi1.id, 5), fi2, ...ls(fi2.id, 5)] };
  return p;
}

describe('TE und Anordnung', () => {
  it('Standardbreiten', () => {
    expect(createDevice({ kind: 'mcb' }).teWidth).toBe(1);
    expect(createDevice({ kind: 'rcd', poles: 4 }).teWidth).toBe(4);
    expect(createDevice({ kind: 'rcd', poles: 2 }).teWidth).toBe(2);
    expect(createDevice({ kind: 'main_switch', poles: 3 }).teWidth).toBe(3);
    expect(createDevice({ kind: 'mcb', poles: 3 }).teWidth).toBe(3);
  });

  it('Einspeisung oben, FI-Gruppen bleiben zusammen', () => {
    const p = samplePlan();
    const enc = makeEnclosure(1, 4); // 12 TE je Reihe
    const { devices, overflowIds } = autoLayout(p.devices, enc);
    expect(overflowIds).toHaveLength(0);
    const rows = rowsOf(devices, 4);
    expect(rows[0]!.map((d) => d.kind)).toEqual(['main_switch', 'spd']);
    // FI (4 TE) + 5 LS (5 TE) = 9 TE → je Gruppe eine Reihe
    expect(rows[1]!.map((d) => d.kind)).toEqual(['rcd', 'mcb', 'mcb', 'mcb', 'mcb', 'mcb']);
    expect(rows[2]![0]!.kind).toBe('rcd');
    // Slots lückenlos
    expect(rows[1]!.map((d) => d.placement!.slot)).toEqual([0, 4, 5, 6, 7, 8]);
  });

  it('kein Gerät über eine Feldgrenze', () => {
    const fi = createDevice({ kind: 'rcd' });
    const ls = Array.from({ length: 10 }, () => createDevice({ kind: 'mcb' })); // 10 TE ohne FI → Einzelgruppen
    const fi2 = createDevice({ kind: 'rcd' });
    const { devices } = autoLayout([...ls, fi2, fi], makeEnclosure(2, 2));
    // nach 10 TE passt kein 4-TE-Gerät mehr ins erste Feld → Slot 12
    expect(packRowSlots([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 4], 12).slots[10]).toBe(12);
    for (const d of devices) {
      const f1 = Math.floor(d.placement!.slot / 12), f2 = Math.floor((d.placement!.slot + d.teWidth - 0.001) / 12);
      expect(f1).toBe(f2);
    }
  });

  it('Überlauf wird erkannt und größerer Schrank vorgeschlagen', () => {
    let p = setEnclosure(samplePlan(), makeEnclosure(1, 2));
    const hints = checkPlan(p);
    const space = hints.find((h) => h.code === 'SPACE');
    expect(space?.level).toBe('error');
    const s = suggestEnclosure(p, p.enclosure);
    expect(s).not.toBeNull();
    expect(s!.capacityTe).toBeGreaterThanOrEqual(Math.ceil(usedTe(p.devices) * 1.2));
    p = setEnclosure(p, s!.enclosure);
    expect(checkPlan(p).some((h) => h.code === 'SPACE')).toBe(false);
  });

  it('Drag & Drop: Gerät in andere Reihe verschieben', () => {
    const p = addDevices(setEnclosure(samplePlan(), makeEnclosure(2, 4)), [createDevice({ kind: 'mcb' })]);
    const ls = p.devices[p.devices.length - 1]!; // LS ohne FI
    const r = moveDevice(p.devices, ls.id, 3, 0, p.enclosure!);
    const moved = r.devices.find((d) => d.id === ls.id)!;
    expect(moved.placement).toEqual({ row: 3, slot: 0 });
    // Reihenfolge des Arrays bleibt erhalten
    expect(r.devices.map((d) => d.id)).toEqual(p.devices.map((d) => d.id));
  });

  it('neues Gerät wird hinter seine FI-Gruppe gesetzt, manuelle Positionen bleiben', () => {
    let p = setEnclosure(samplePlan(), makeEnclosure(2, 3));
    const fi1 = p.devices.find((d) => d.kind === 'rcd')!;
    const before = p.devices.find((d) => d.kind === 'main_switch')!.placement;
    const extra = createDevice({ kind: 'mcb', upstreamId: fi1.id });
    p = addDevices(p, [extra]);
    const placed = p.devices.find((d) => d.id === extra.id)!.placement!;
    const groupLast = p.devices.filter((d) => d.upstreamId === fi1.id && d.id !== extra.id)
      .reduce((m, d) => Math.max(m, d.placement!.slot + d.teWidth), 0);
    expect(placed.slot).toBe(groupLast);
    expect(p.devices.find((d) => d.kind === 'main_switch')!.placement).toEqual(before);
  });

  it('Entfernen eines FI löst Zuordnung der LS', () => {
    let p = setEnclosure(samplePlan(), makeEnclosure(2, 3));
    const fi1 = p.devices.find((d) => d.kind === 'rcd')!;
    p = removeDevice(p, fi1.id);
    expect(p.devices.some((d) => d.upstreamId === fi1.id)).toBe(false);
    expect(checkPlan(p).find((h) => h.code === 'NO_RCD')?.deviceIds).toHaveLength(5);
  });
});

describe('Plausibilität', () => {
  it('zu viele LS je FI, fehlender ÜSS, Selektivität', () => {
    let p = emptyPlan('uv');
    const hs = createDevice({ kind: 'main_switch', ratedCurrent: 32 });
    const fi = createDevice({ kind: 'rcd', ratedCurrent: 25, upstreamId: hs.id });
    const kids = Array.from({ length: 8 }, () => createDevice({ kind: 'mcb', upstreamId: fi.id }));
    kids[0]!.ratedCurrent = 32;
    p = setEnclosure({ ...p, devices: [hs, fi, ...kids] }, makeEnclosure(2, 3));
    const codes = checkPlan(p).map((h) => h.code);
    expect(codes).toContain('RCD_TOO_MANY');
    expect(codes).toContain('NO_SPD');
    expect(codes).toContain('SELECTIVITY');
    expect(codes).toContain('RCD_RATING');
  });

  it('TN-C mit FI ist ein Fehler, ÜSS-Polzahl passend zur Netzform', () => {
    let p = samplePlan();
    p = setEnclosure({ ...p, network: { system: 'TN-C' } }, makeEnclosure(2, 3));
    const hints = checkPlan(p);
    expect(hints.find((h) => h.code === 'RCD_TNC')?.level).toBe('error');
    expect(hints.some((h) => h.code === 'SPD_NET')).toBe(true);
  });
});

describe('BMK, Phasen, Vorlagen', () => {
  it('BMK fortlaufend in Einbaureihenfolge', () => {
    const p = assignBmk(setEnclosure(samplePlan(), makeEnclosure(2, 3)));
    const ordered = rowsOf(p.devices, 3).flat();
    expect(ordered[0]!.circuit?.bmk).toBe('-Q1');
    expect(ordered.slice(1).map((d) => d.circuit?.bmk)).toEqual(ordered.slice(1).map((_, i) => `-F${i + 1}`));
  });

  it('Phasen reihum', () => {
    const p = distributePhases(setEnclosure(samplePlan(), makeEnclosure(2, 3)));
    const ph = rowsOf(p.devices, 3).flat().filter((d) => d.kind === 'mcb').map((d) => d.phases![0]);
    expect(ph.slice(0, 4)).toEqual(['L1', 'L2', 'L3', 'L1']);
  });

  it('mitgelieferte Vorlagen sind gültig und passen in ihren Schrank', () => {
    for (const t of BUILTIN_TEMPLATES) {
      const p = t.build();
      expect(PlanDocumentSchema.safeParse(p).success, t.name).toBe(true);
      expect(p.enclosure, t.name).not.toBeNull();
      expect(checkPlan(p).filter((h) => h.level === 'error'), t.name).toHaveLength(0);
    }
  });
});

import { describe, expect, it } from 'vitest';
import {
  addDevices, createDevice, emptyPlan, enforceRcdGroups, makeEnclosure, moveDevice, rcdGroupsIntact, rowsOf, setEnclosure,
  updateDevice, type Device, type PlanDocument,
} from './index.js';

/** Einbaureihenfolge (Reihe für Reihe) als Bezeichnungen */
function order(plan: PlanDocument): string[] {
  return rowsOf(plan.devices, plan.enclosure!.rows).flat().map((d) => d.label);
}
const rows = (plan: PlanDocument) => rowsOf(plan.devices, plan.enclosure!.rows).map((r) => r.map((d) => d.label));

function build(): { plan: PlanDocument; fi1: Device; fi2: Device } {
  const fi1 = createDevice({ kind: 'rcd', label: 'FI1' });
  const fi2 = createDevice({ kind: 'rcd', label: 'FI2' });
  let plan = setEnclosure(emptyPlan('uv'), makeEnclosure(1, 4));
  plan = addDevices(plan, [
    fi1, ...[1, 2, 3].map((i) => createDevice({ kind: 'mcb', upstreamId: fi1.id, label: `a${i}` })),
    fi2, ...[1, 2].map((i) => createDevice({ kind: 'mcb', upstreamId: fi2.id, label: `b${i}` })),
    createDevice({ kind: 'mcb', label: 'frei' }),
  ]);
  return { plan, fi1, fi2 };
}

describe('LS stehen immer direkt hinter ihrem FI', () => {
  it('automatische Anordnung', () => {
    const { plan } = build();
    expect(order(plan)).toEqual(['FI1', 'a1', 'a2', 'a3', 'FI2', 'b1', 'b2', 'frei']);
    expect(rcdGroupsIntact(plan.devices, 4)).toBe(true);
  });

  it('LS nachträglich ergänzen, obwohl die Reihe des FI voll ist → kommt trotzdem hinter den FI', () => {
    let { plan, fi1 } = build();
    // Reihe 1 (12 TE): FI1(4) a1 a2 a3 = 7 TE; FI2-Gruppe (6 TE) passt nicht mehr → Reihe 2
    plan = addDevices(plan, Array.from({ length: 5 }, (_, i) => createDevice({ kind: 'mcb', upstreamId: fi1.id, label: `n${i}` })));
    const o = order(plan);
    expect(o.slice(0, 9)).toEqual(['FI1', 'a1', 'a2', 'a3', 'n0', 'n1', 'n2', 'n3', 'n4']);
    expect(rcdGroupsIntact(plan.devices, 4)).toBe(true);
  });

  it('FI per Drag & Drop verschieben → seine LS ziehen mit', () => {
    const { plan, fi2 } = build();
    const enc = plan.enclosure!;
    const moved = { ...plan, devices: moveDevice(plan.devices, fi2.id, 0, 0, enc).devices };
    expect(order(moved)).toEqual(['FI2', 'b1', 'b2', 'FI1', 'a1', 'a2', 'a3', 'frei']);
  });

  it('LS vor seinen FI ziehen → landet als erster LS direkt hinter dem FI', () => {
    const { plan } = build();
    const a3 = plan.devices.find((d) => d.label === 'a3')!;
    const moved = { ...plan, devices: moveDevice(plan.devices, a3.id, 0, 0, plan.enclosure!).devices };
    expect(order(moved).slice(0, 4)).toEqual(['FI1', 'a3', 'a1', 'a2']);
    expect(moved.devices.find((d) => d.id === a3.id)!.upstreamId).toBe(a3.upstreamId);
  });

  it('LS in die Gruppe eines anderen FI ziehen → wird diesem FI zugeordnet', () => {
    const { plan, fi2 } = build();
    const a1 = plan.devices.find((d) => d.label === 'a1')!;
    const r = rowsOf(plan.devices, 4);
    const ri = r.findIndex((row) => row.some((d) => d.id === fi2.id));
    const idx = r[ri]!.findIndex((d) => d.label === 'b1') + 1;
    const devs = moveDevice(plan.devices, a1.id, ri, idx, plan.enclosure!).devices;
    expect(devs.find((d) => d.id === a1.id)!.upstreamId).toBe(fi2.id);
    expect(order({ ...plan, devices: devs })).toEqual(['FI1', 'a2', 'a3', 'FI2', 'b1', 'a1', 'b2', 'frei']);
  });

  it('freien LS zwischen FI und seine LS ziehen → gehört dann zu diesem FI', () => {
    const { plan, fi1 } = build();
    const frei = plan.devices.find((d) => d.label === 'frei')!;
    const devs = moveDevice(plan.devices, frei.id, 0, 1, plan.enclosure!).devices;
    expect(devs.find((d) => d.id === frei.id)!.upstreamId).toBe(fi1.id);
    expect(rcdGroupsIntact(devs, 4)).toBe(true);
  });

  it('FI-Zuordnung im Formular ändern → LS wandert zum neuen FI', () => {
    const { plan, fi2 } = build();
    const a1 = plan.devices.find((d) => d.label === 'a1')!;
    const p2 = updateDevice(plan, a1.id, { upstreamId: fi2.id, placement: undefined });
    expect(order(p2)).toEqual(['FI1', 'a2', 'a3', 'FI2', 'b1', 'b2', 'a1', 'frei']);
  });

  it('alte Pläne mit LS vor dem FI werden korrigiert, Reihen bleiben möglichst erhalten', () => {
    const { plan } = build();
    const enc = plan.enclosure!;
    // kaputt: a1 steht in Reihe 3 ganz vorne
    const broken = plan.devices.map((d) => (d.label === 'a1' ? { ...d, placement: { row: 3, slot: 0 } } : d));
    expect(rcdGroupsIntact(broken, 4)).toBe(false);
    const fixed = { ...plan, devices: enforceRcdGroups(broken, enc) };
    expect(order(fixed)).toEqual(['FI1', 'a2', 'a3', 'a1', 'FI2', 'b1', 'b2', 'frei']);
    expect(rows(fixed)[0]).toEqual(['FI1', 'a2', 'a3', 'a1']);
    expect(rcdGroupsIntact(fixed.devices, 4)).toBe(true);
  });
});

describe('4-poliger FI bekommt eine eigene Reihe', () => {
  function plan4(): { plan: PlanDocument; fi1: Device; fi2: Device; fi2p: Device } {
    const fi1 = createDevice({ kind: 'rcd', label: 'FI1' });
    const fi2 = createDevice({ kind: 'rcd', label: 'FI2' });
    const fi2p = createDevice({ kind: 'rcd', label: 'FI2p', poles: 2 });
    let plan = setEnclosure(emptyPlan('uv'), makeEnclosure(2, 5));
    plan = addDevices(plan, [
      createDevice({ kind: 'main_switch', label: 'HS' }),
      fi1, createDevice({ kind: 'mcb', upstreamId: fi1.id, label: 'a1' }),
      fi2, createDevice({ kind: 'mcb', upstreamId: fi2.id, label: 'b1' }),
      fi2p, createDevice({ kind: 'mcb', upstreamId: fi2p.id, label: 'c1' }),
      createDevice({ kind: 'mcb', label: 'frei' }),
    ]);
    return { plan, fi1, fi2, fi2p };
  }

  it('automatisch: jede 4p-FI-Gruppe in eigener Reihe, 2p-FI darf sich die Reihe teilen', () => {
    const { plan } = plan4();
    expect(rows(plan).filter((r) => r.length)).toEqual([['HS'], ['FI1', 'a1'], ['FI2', 'b1'], ['FI2p', 'c1', 'frei']]);
  });

  it('Gerät in die Reihe eines 4p-FI ziehen → rutscht in die nächste Reihe', () => {
    const { plan } = plan4();
    const frei = plan.devices.find((d) => d.label === 'frei')!;
    // hinter das Ende der FI2p-Gruppe in Reihe 0 neben den Hauptschalter: erlaubt
    let devs = moveDevice(plan.devices, frei.id, 0, 1, plan.enclosure!).devices;
    expect(rows({ ...plan, devices: devs })[0]).toEqual(['HS', 'frei']);
    // vor FI1 in dessen Reihe: FI1 beginnt trotzdem eine eigene Reihe
    devs = moveDevice(plan.devices, frei.id, 1, 0, plan.enclosure!).devices;
    const r = rows({ ...plan, devices: devs }).filter((x) => x.length);
    expect(r).toContainEqual(['FI1', 'a1']);
    expect(r.find((x) => x.includes('frei'))).not.toContain('FI1');
  });

  it('4p-FI-Gruppe breiter als eine Reihe läuft in der nächsten weiter, danach neue Reihe', () => {
    const fi = createDevice({ kind: 'rcd', label: 'FI' });
    let plan = setEnclosure(emptyPlan('uv'), makeEnclosure(1, 4));
    plan = addDevices(plan, [fi, ...Array.from({ length: 10 }, (_, i) => createDevice({ kind: 'mcb', upstreamId: fi.id, label: `k${i}` })), createDevice({ kind: 'mcb', label: 'frei' })]);
    const r = rows(plan);
    expect(r[0]).toEqual(['FI', 'k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']);
    expect(r[1]).toEqual(['k8', 'k9']);
    expect(r[2]).toEqual(['frei']);
  });
});

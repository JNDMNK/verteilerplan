/**
 * Operationen auf dem Plandokument, die der Planungsassistent nutzt.
 * Alle Funktionen sind rein (geben ein neues Dokument zurück) und laufen offline.
 */
import type { Device, DeviceKind, Enclosure, PlanDocument } from './plan.js';
import { PLAN_SCHEMA_VERSION } from './plan.js';
import { BMK_PREFIX, defaultTeWidth, makeEnclosure } from './catalog.js';
import { ensureLayout, newId, rowsOf, suggestEnclosure } from './layout.js';

export type DeviceInit = Partial<Omit<Device, 'kind'>> & { kind: DeviceKind };

/** Neues Gerät mit sinnvollen Standardwerten */
export function createDevice(init: DeviceInit): Device {
  const kind = init.kind;
  const defaults: Partial<Device> = {
    main_switch: { poles: 3, ratedCurrent: 63 },
    sls: { poles: 3, ratedCurrent: 35 },
    spd: { poles: 4, spdType: '2' },
    rcd: { poles: 4, ratedCurrent: 40, residualCurrentMa: 30, rcdType: 'A' },
    mcb: { poles: 1, ratedCurrent: 16, characteristic: 'B' },
    rcbo: { poles: 2, ratedCurrent: 16, characteristic: 'B', residualCurrentMa: 30, rcdType: 'A' },
    afdd: { poles: 2, ratedCurrent: 16, characteristic: 'B' },
    contactor: { poles: 2, ratedCurrent: 20 },
    bell_transformer: { poles: 1 },
    timer: { poles: 1 },
    terminal: { poles: 1 },
    other: { poles: 1 },
  }[kind] as Partial<Device>;
  const d: Device = {
    id: newId(),
    label: '',
    ...defaults,
    ...init,
    poles: (init.poles ?? defaults.poles ?? 1) as Device['poles'],
    teWidth: 0,
  };
  d.teWidth = init.teWidth ?? defaultTeWidth(d);
  if (['mcb', 'rcbo', 'afdd'].includes(kind) && !d.circuit) d.circuit = { bmk: '', designation: '' };
  return d;
}

/** Breite neu setzen, wenn sich Polzahl/Typ geändert hat und keine Artikel-Breite vorliegt */
export function updateDevice(plan: PlanDocument, id: string, patch: Partial<Device>): PlanDocument {
  const devices = plan.devices.map((d) => {
    if (d.id !== id) return d;
    const next = { ...d, ...patch } as Device;
    if (!next.articleId && patch.teWidth === undefined && (patch.poles !== undefined || patch.spdType !== undefined || patch.kind !== undefined)) {
      next.teWidth = defaultTeWidth(next);
    }
    // Breite geändert → Position neu bestimmen lassen
    if (next.teWidth !== d.teWidth) delete next.placement;
    return next;
  });
  return relayout({ ...plan, devices });
}

/** Fügt Geräte hinzu, setzt ihre Position und vergibt freie BMK (bestehende bleiben unverändert) */
export function addDevices(plan: PlanDocument, devices: Device[]): PlanDocument {
  return assignBmk(relayout({ ...plan, devices: [...plan.devices, ...devices] }), false);
}

/** Entfernt Geräte; Kinder eines entfernten FI werden „frei" (ohne FI) */
export function removeDevice(plan: PlanDocument, id: string): PlanDocument {
  const devices = plan.devices.filter((d) => d.id !== id).map((d) => (d.upstreamId === id ? { ...d, upstreamId: undefined } : d));
  return relayout({ ...plan, devices });
}

/** Positionen der neuen Geräte ergänzen (bestehende bleiben) */
export function relayout(plan: PlanDocument): PlanDocument {
  if (!plan.enclosure) return plan;
  return { ...plan, devices: ensureLayout(plan.devices, plan.enclosure).devices };
}

export function setEnclosure(plan: PlanDocument, enclosure: Enclosure | null, keepPositions = false): PlanDocument {
  const p: PlanDocument = { ...plan, enclosure };
  if (!enclosure) return p;
  if (!keepPositions) p.devices = p.devices.map(({ placement: _p, ...d }) => d as Device);
  return relayout(p);
}

/** Schrank automatisch wählen (kleinster passender) */
export function autoEnclosure(plan: PlanDocument, base?: Partial<Enclosure>): PlanDocument {
  const s = suggestEnclosure(plan, plan.enclosure ?? (base ? makeEnclosure(base.fields ?? 2, base.rows ?? 3, base) : null));
  return s ? setEnclosure(plan, s.enclosure) : plan;
}

/**
 * Betriebsmittelkennzeichen in Einbaureihenfolge vergeben (-Q1, -F1, -F2 …).
 * overwrite=false: nur leere BMK füllen, vorhandene Nummern bleiben (Nummern werden nicht doppelt vergeben).
 */
export function assignBmk(plan: PlanDocument, overwrite = true): PlanDocument {
  const ordered = plan.enclosure ? rowsOf(plan.devices, plan.enclosure.rows).flat() : plan.devices;
  const used = new Set(overwrite ? [] : plan.devices.map((d) => d.circuit?.bmk).filter(Boolean) as string[]);
  const counters: Record<string, number> = {};
  const next = (prefix: string) => {
    let n = (counters[prefix] ?? 0) + 1;
    while (used.has(`-${prefix}${n}`)) n++;
    counters[prefix] = n;
    used.add(`-${prefix}${n}`);
    return `-${prefix}${n}`;
  };
  const bmk = new Map<string, string>();
  for (const d of ordered) {
    if (!overwrite && d.circuit?.bmk) continue;
    bmk.set(d.id, next(BMK_PREFIX[d.kind]));
  }
  return {
    ...plan,
    devices: plan.devices.map((d) => (bmk.has(d.id) ? { ...d, circuit: { designation: '', ...d.circuit, bmk: bmk.get(d.id)! } } : d)),
  };
}

/**
 * Phasen automatisch verteilen: einpolige Stromkreise reihum auf L1/L2/L3 (je FI-Gruppe fortlaufend),
 * mehrpolige Geräte bekommen alle drei Phasen.
 */
export function distributePhases(plan: PlanDocument): PlanDocument {
  const order = ['L1', 'L2', 'L3'] as const;
  let i = 0;
  const ordered = plan.enclosure ? rowsOf(plan.devices, plan.enclosure.rows).flat() : plan.devices;
  const ph = new Map<string, Device['phases']>();
  for (const d of ordered) {
    if (d.poles >= 3) ph.set(d.id, ['L1', 'L2', 'L3']);
    else if (['mcb', 'rcbo', 'afdd', 'contactor', 'bell_transformer', 'timer'].includes(d.kind)) {
      ph.set(d.id, [order[i % 3]!]);
      i++;
    }
  }
  return { ...plan, devices: plan.devices.map((d) => (ph.has(d.id) ? { ...d, phases: ph.get(d.id) } : d)) };
}

// ---------------------------------------------------------------------------
// Vorlagen
// ---------------------------------------------------------------------------

export interface BuiltinTemplate {
  id: string;
  name: string;
  description: string;
  build: () => PlanDocument;
}

function circuitsUnder(rcd: Device, list: [string, number?, Partial<Device>?][]): Device[] {
  return list.map(([designation, rated = 16, extra]) =>
    createDevice({ kind: 'mcb', ratedCurrent: rated, upstreamId: rcd.id, circuit: { bmk: '', designation }, ...extra }));
}

function base(): PlanDocument {
  return { schemaVersion: PLAN_SCHEMA_VERSION, distributionType: 'uv', network: { system: 'TN-S' }, enclosure: null, reservePercent: 30, devices: [] };
}

function finalize(p: PlanDocument, enc: Partial<Enclosure>): PlanDocument {
  let plan = autoEnclosure(p, enc);
  plan = assignBmk(plan);
  plan = distributePhases(plan);
  return plan;
}

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: 'efh-standard',
    name: 'EFH Standard',
    description: 'Einfamilienhaus: Hauptschalter, ÜSS Typ 2, 4 FI mit je 5–6 Kreisen, Herd 3-polig, Klingeltrafo',
    build: () => {
      const p = base();
      const hs = createDevice({ kind: 'main_switch', ratedCurrent: 63, poles: 3 });
      const spd = createDevice({ kind: 'spd', spdType: '2', poles: 4, upstreamId: hs.id });
      const fi1 = createDevice({ kind: 'rcd', upstreamId: hs.id });
      const fi2 = createDevice({ kind: 'rcd', upstreamId: hs.id });
      const fi3 = createDevice({ kind: 'rcd', upstreamId: hs.id });
      const fi4 = createDevice({ kind: 'rcd', upstreamId: hs.id });
      p.devices = [
        hs, spd,
        fi1, ...circuitsUnder(fi1, [['Küche Steckdosen'], ['Küche Arbeitsplatte'], ['Spülmaschine'], ['Kühlschrank'], ['Herd', 16, { poles: 3, teWidth: 3 }]]),
        fi2, ...circuitsUnder(fi2, [['Wohnen Steckdosen'], ['Wohnen Licht', 10], ['Essen Steckdosen'], ['Flur/Diele'], ['Außensteckdosen']]),
        fi3, ...circuitsUnder(fi3, [['Bad Steckdosen'], ['Bad Licht', 10], ['Waschmaschine'], ['Trockner'], ['Heizung']]),
        fi4, ...circuitsUnder(fi4, [['Schlafen'], ['Kind 1'], ['Kind 2'], ['Büro'], ['OG Licht', 10]]),
        createDevice({ kind: 'bell_transformer', upstreamId: fi2.id, label: 'Klingeltrafo' }),
      ];
      return finalize(p, { mounting: 'UP', fields: 2 });
    },
  },
  {
    id: 'wohnung-2fi',
    name: 'Wohnung 2 FI',
    description: 'Wohnung: Hauptschalter 3p 40 A, ÜSS Typ 2, 2 FI mit je 5 Kreisen',
    build: () => {
      const p = base();
      p.reservePercent = 25;
      const hs = createDevice({ kind: 'main_switch', ratedCurrent: 40, poles: 3 });
      const spd = createDevice({ kind: 'spd', spdType: '2', poles: 4, upstreamId: hs.id });
      const fi1 = createDevice({ kind: 'rcd', upstreamId: hs.id });
      const fi2 = createDevice({ kind: 'rcd', upstreamId: hs.id });
      p.devices = [
        hs, spd,
        fi1, ...circuitsUnder(fi1, [['Küche Steckdosen'], ['Küche Arbeitsplatte'], ['Herd', 16, { poles: 3, teWidth: 3 }], ['Bad'], ['Licht', 10]]),
        fi2, ...circuitsUnder(fi2, [['Wohnen'], ['Schlafen'], ['Flur'], ['Waschmaschine'], ['Spülmaschine']]),
      ];
      return finalize(p, { mounting: 'UP', fields: 2 });
    },
  },
  {
    id: 'garage-wallbox',
    name: 'Garage mit Wallbox',
    description: 'UV Garage: FI Typ B für Wallbox 11 kW, FI Typ A für Licht/Steckdosen',
    build: () => {
      const p = base();
      p.reservePercent = 20;
      const fiB = createDevice({ kind: 'rcd', rcdType: 'B', ratedCurrent: 40, label: 'Wallbox' });
      const fiA = createDevice({ kind: 'rcd', ratedCurrent: 40 });
      p.devices = [
        createDevice({ kind: 'spd', spdType: '2', poles: 4 }),
        fiB, createDevice({ kind: 'mcb', poles: 3, ratedCurrent: 20, upstreamId: fiB.id, circuit: { bmk: '', designation: 'Wallbox 11 kW' } }),
        fiA, ...circuitsUnder(fiA, [['Garage Licht', 10], ['Garage Steckdosen'], ['Tor-Antrieb']]),
      ];
      return finalize(p, { mounting: 'AP', fields: 1, ipRating: 'IP65', manufacturer: 'Spelsberg', series: 'Feuchtraum-KV' });
    },
  },
];

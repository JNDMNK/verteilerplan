/**
 * Plausibilitätsprüfungen. Sie liefern nur Hinweise, gesperrt wird nichts.
 * Die Normverweise dienen der Orientierung und ersetzen nicht die Prüfung durch die Elektrofachkraft.
 */
import type { Device, PlanDocument } from './plan.js';
import { autoLayout, requiredTeWithReserve, suggestEnclosure, usedTe } from './layout.js';
import { enclosureCapacityTe, enclosureLabel } from './catalog.js';
import { checkMeterCabinet } from './meter.js';

export type HintLevel = 'error' | 'warn' | 'info';

export interface Hint {
  level: HintLevel;
  code: string;
  message: string;
  deviceIds?: string[];
  /** optional: vorgeschlagene Aktion für die Oberfläche */
  action?: { type: 'suggest_enclosure'; label: string };
}

/** Empfehlung aus der Praxis: nicht mehr als 6 Stromkreise hinter einem 30-mA-FI */
export const MAX_CIRCUITS_PER_RCD = 6;

const PROTECTIVE = new Set(['mcb', 'rcbo', 'afdd']);

export function checkPlan(plan: PlanDocument): Hint[] {
  const hints: Hint[] = [];
  const devs = plan.devices;
  const byId = new Map(devs.map((d) => [d.id, d]));
  const childrenOf = (id: string) => devs.filter((d) => d.upstreamId === id);

  // --- Zählerschrank (VDE-AR-N 4100) ----------------------------------------
  const zs = plan.distributionType === 'zs';
  if (zs) {
    if (!plan.meterCabinet) hints.push({ level: 'error', code: 'TAB_MISSING', message: 'Zählerschrank noch nicht festgelegt (Schritt „Zählerschrank").' });
    else for (const m of checkMeterCabinet(plan.meterCabinet, { distributionDevices: devs.length })) hints.push({ level: m.level, code: m.code, message: m.message });
  }

  // --- Schrank und Platz -----------------------------------------------------
  if (!plan.enclosure) {
    if (!zs) hints.push({ level: 'warn', code: 'NO_ENCLOSURE', message: 'Noch kein Schrank gewählt.' });
  } else {
    const cap = enclosureCapacityTe(plan.enclosure);
    const used = usedTe(devs);
    const need = requiredTeWithReserve(plan);
    const overflow = devs.filter((d) => d.placement && (d.placement.row >= plan.enclosure!.rows ||
      d.placement.slot + d.teWidth > plan.enclosure!.tePerRow + 1e-9));
    const fitsAuto = autoLayout(devs, plan.enclosure).overflowIds.length === 0;
    if (used > cap || overflow.length || !fitsAuto) {
      const s = zs ? null : suggestEnclosure(plan, plan.enclosure);
      hints.push({
        level: 'error', code: 'SPACE',
        message: (overflow.length || used > cap
          ? `Platz reicht nicht: ${used} TE belegt, ${cap} TE vorhanden.${s ? ` Vorschlag: ${enclosureLabel(s.enclosure)}.` : ''}`
          : `Platz reicht nur bei Aufteilung von Gerätegruppen auf mehrere Reihen.${s ? ` Vorschlag: ${enclosureLabel(s.enclosure)}.` : ''}`)
          + (zs ? ' Weiteres Verteilerfeld oder Bauhöhe 1350 mm wählen.' : ''),
        deviceIds: overflow.map((d) => d.id),
        action: s ? { type: 'suggest_enclosure', label: 'Größeren Schrank übernehmen' } : undefined,
      });
    } else if (need > cap) {
      const s = zs ? null : suggestEnclosure(plan, plan.enclosure);
      const freePct = cap > 0 ? Math.round(((cap - used) / cap) * 100) : 0;
      hints.push({
        level: 'warn', code: 'RESERVE',
        message: `Reserve unterschritten: frei ${cap - used} TE (${freePct} %), gewünscht ${plan.reservePercent} %.${s ? ` Vorschlag: ${enclosureLabel(s.enclosure)}.` : ''}${zs ? ' Weiteres Verteilerfeld vorsehen.' : ''}`,
        action: s ? { type: 'suggest_enclosure', label: 'Größeren Schrank übernehmen' } : undefined,
      });
    }
    if (plan.reservePercent < 20) {
      hints.push({ level: 'info', code: 'RESERVE_LOW', message: 'Reserve unter 20 %. Die DIN 18015-2 empfiehlt für Wohngebäude ausreichend Reserveplätze für Nachrüstungen.' });
    }
  }

  // --- Einspeisung -----------------------------------------------------------
  const mains = devs.filter((d) => d.kind === 'main_switch' || d.kind === 'sls');
  const main = mains[0];
  if (!main && !zs) {
    hints.push({ level: 'info', code: 'NO_MAIN', message: 'Kein Hauptschalter/SLS im Verteiler. Bitte prüfen, ob die Trennung vorgelagert erfolgt.' });
  }
  const spds = devs.filter((d) => d.kind === 'spd');
  if (!spds.length && !(zs && plan.meterCabinet?.spdType1)) {
    hints.push({ level: 'warn', code: 'NO_SPD', message: 'Kein Überspannungsschutz geplant. Nach DIN VDE 0100-443/-534 ist er in Wohngebäuden in der Regel gefordert. Im Unterverteiler ist Typ 2 üblich, wenn kein Typ 1 im Hauptverteiler vorhanden ist und der Leitungsweg dorthin länger als 10 m ist.' });
  }
  for (const s of spds) {
    if (plan.distributionType === 'uv' && (s.spdType === '1' || s.spdType === '1+2')) {
      hints.push({ level: 'info', code: 'SPD_T1_UV', message: 'ÜSS Typ 1 im Unterverteiler: Das ist nur nötig, wenn ein äußerer Blitzschutz oder eine Freileitung vorhanden ist und vorgelagert kein Typ 1 sitzt.', deviceIds: [s.id] });
    }
    if (plan.network.system === 'TN-C' && s.poles === 4) {
      hints.push({ level: 'warn', code: 'SPD_NET', message: 'Im TN-C-System wird ein 3-poliger ÜSS (3+0) eingesetzt, kein 4-poliger.', deviceIds: [s.id] });
    }
    if ((plan.network.system === 'TN-S' || plan.network.system === 'TN-C-S' || plan.network.system === 'TT') && s.poles === 3) {
      hints.push({ level: 'warn', code: 'SPD_NET', message: `Im ${plan.network.system}-System 4-poligen ÜSS verwenden${plan.network.system === 'TT' ? ' (3+1-Schaltung)' : ''}.`, deviceIds: [s.id] });
    }
  }
  if (plan.network.system === 'TN-C') {
    const rcdsTnc = devs.filter((d) => d.kind === 'rcd' || d.kind === 'rcbo');
    if (rcdsTnc.length) hints.push({ level: 'error', code: 'RCD_TNC', message: 'Im TN-C-System können keine FI-Schutzschalter betrieben werden. Ab dem Verteiler ist TN-S (getrennter PE und N) nötig.', deviceIds: rcdsTnc.map((d) => d.id) });
  }

  // --- Selektivität ----------------------------------------------------------
  if (main?.ratedCurrent) {
    const bigger = devs.filter((d) => PROTECTIVE.has(d.kind) && (d.ratedCurrent ?? 0) >= main.ratedCurrent!);
    if (bigger.length) {
      hints.push({ level: 'warn', code: 'SELECTIVITY', message: `Selektivität: ${bigger.length} LS mit Nennstrom ≥ ${main.kind === 'sls' ? 'SLS' : 'Hauptschalter'} (${main.ratedCurrent} A).`, deviceIds: bigger.map((d) => d.id) });
    }
    if (main.kind === 'main_switch') {
      hints.push({ level: 'info', code: 'MAIN_NO_PROTECTION', message: `Der Hauptschalter (Lasttrennschalter) ist kein Schutzorgan. Vorsicherung ≤ ${main.ratedCurrent} A und Selektivität zur Vorsicherung prüfen.`, deviceIds: [main.id] });
    }
  }

  // --- FI-Gruppen --------------------------------------------------------------
  for (const rcd of devs.filter((d) => d.kind === 'rcd')) {
    const kids = childrenOf(rcd.id).filter((d) => PROTECTIVE.has(d.kind));
    if (!kids.length) {
      hints.push({ level: 'info', code: 'RCD_EMPTY', message: `FI ${rcd.circuit?.bmk || ''} hat keine nachgeschalteten Stromkreise.`.replace('  ', ' '), deviceIds: [rcd.id] });
    }
    if ((rcd.residualCurrentMa ?? 30) <= 30 && kids.length > MAX_CIRCUITS_PER_RCD) {
      hints.push({ level: 'warn', code: 'RCD_TOO_MANY', message: `${kids.length} Stromkreise hinter einem FI ${rcd.circuit?.bmk || ''}. Empfohlen sind höchstens ${MAX_CIRCUITS_PER_RCD}, damit Ableitströme nicht zu Fehlauslösungen führen und ein Fehler nicht zu viele Kreise abschaltet (DIN VDE 0100-530/-531).`, deviceIds: [rcd.id] });
    }
    const maxKid = Math.max(0, ...kids.map((k) => k.ratedCurrent ?? 0));
    if (rcd.ratedCurrent && maxKid > rcd.ratedCurrent) {
      hints.push({ level: 'warn', code: 'RCD_RATING', message: `FI ${rcd.ratedCurrent} A kleiner als der größte nachgeschaltete LS (${maxKid} A). Der Überlastschutz des FI ist nicht sichergestellt.`, deviceIds: [rcd.id] });
    }
    if (rcd.poles === 2 && kids.some((k) => k.poles >= 3)) {
      hints.push({ level: 'error', code: 'RCD_POLES', message: 'Hinter einem 2-poligen FI hängt ein 3-poliger Verbraucher.', deviceIds: [rcd.id] });
    }
    if ((rcd.residualCurrentMa ?? 30) > 30) {
      hints.push({ level: 'info', code: 'RCD_300', message: `FI mit ${rcd.residualCurrentMa} mA bietet keinen zusätzlichen Schutz für Personen (nur Brandschutz). Steckdosenkreise brauchen ≤ 30 mA.`, deviceIds: [rcd.id] });
    }
  }

  // --- Zusätzlicher Schutz (RCD ≤ 30 mA) --------------------------------------
  const unprotected = devs.filter((d) => (d.kind === 'mcb' || d.kind === 'afdd') && !hasRcdUpstream(d, byId));
  if (unprotected.length) {
    hints.push({ level: 'warn', code: 'NO_RCD', message: `${unprotected.length} Stromkreis(e) ohne vorgeschalteten FI ≤ 30 mA. Für Steckdosen ≤ 32 A und Endstromkreise für Beleuchtung in Wohnungen gefordert (DIN VDE 0100-410, 411.3.3).`, deviceIds: unprotected.map((d) => d.id) });
  }

  // --- AFDD ------------------------------------------------------------------
  if (devs.some((d) => PROTECTIVE.has(d.kind)) && !devs.some((d) => d.kind === 'afdd') && plan.distributionType === 'uv') {
    hints.push({ level: 'info', code: 'AFDD', message: 'Keine Brandschutzschalter (AFDD) geplant. DIN VDE 0100-420 empfiehlt sie u. a. für Schlafräume und für Räume mit besonderem Brandrisiko.' });
  }

  // --- Phasenverteilung ------------------------------------------------------
  const load = { L1: 0, L2: 0, L3: 0 };
  let assigned = 0;
  for (const d of devs.filter((x) => PROTECTIVE.has(x.kind) && x.poles <= 2)) {
    for (const p of d.phases ?? []) { load[p] += d.ratedCurrent ?? 16; assigned++; }
  }
  const vals = Object.values(load);
  if (assigned >= 3 && Math.max(...vals) - Math.min(...vals) > 32) {
    hints.push({ level: 'info', code: 'PHASE_BALANCE', message: `Ungleiche Phasenverteilung (Summe Nennströme L1 ${load.L1} A / L2 ${load.L2} A / L3 ${load.L3} A).` });
  }
  const noPhase = devs.filter((d) => PROTECTIVE.has(d.kind) && d.poles <= 2 && !(d.phases?.length));
  if (noPhase.length) {
    hints.push({ level: 'info', code: 'NO_PHASE', message: `${noPhase.length} Stromkreis(e) ohne Phasenzuordnung. Mit „Phasen verteilen“ lassen sie sich automatisch zuordnen.`, deviceIds: noPhase.map((d) => d.id) });
  }

  // --- Bezeichnungen ---------------------------------------------------------
  const unnamed = devs.filter((d) => PROTECTIVE.has(d.kind) && !d.circuit?.designation?.trim());
  if (unnamed.length) {
    hints.push({ level: 'info', code: 'NO_DESIGNATION', message: `${unnamed.length} Stromkreis(e) ohne Bezeichnung.`, deviceIds: unnamed.map((d) => d.id) });
  }
  const bmks = devs.map((d) => d.circuit?.bmk).filter(Boolean) as string[];
  const dup = bmks.filter((b, i) => bmks.indexOf(b) !== i);
  if (dup.length) {
    hints.push({ level: 'warn', code: 'BMK_DUP', message: `Doppelte Betriebsmittelkennzeichen: ${[...new Set(dup)].join(', ')}.` });
  }

  return hints;
}

function hasRcdUpstream(d: Device, byId: Map<string, Device>): boolean {
  let cur = d.upstreamId ? byId.get(d.upstreamId) : undefined;
  for (let i = 0; cur && i < 10; i++) {
    if ((cur.kind === 'rcd' || cur.kind === 'rcbo') && (cur.residualCurrentMa ?? 30) <= 30) return true;
    cur = cur.upstreamId ? byId.get(cur.upstreamId) : undefined;
  }
  return false;
}

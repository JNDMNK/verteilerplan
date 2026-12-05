import { describe, expect, it } from 'vitest';
import { checkPassword, emptyPlan, hasPermission, migratePlan, PlanDocumentSchema } from './index.js';

describe('Passwortregeln', () => {
  it('lehnt kurze und verbreitete Passwörter ab', () => {
    expect(checkPassword('kurz').ok).toBe(false);
    expect(checkPassword('Passwort123').ok).toBe(false);
    expect(checkPassword('aaaaaaaaaaaaaaaaaa').ok).toBe(false);
  });
  it('akzeptiert starke Passwörter und lange Passphrasen', () => {
    expect(checkPassword('Sicherung-B16-Kueche').ok).toBe(true);
    expect(checkPassword('hutschiene klemme reserve').ok).toBe(true);
  });
  it('verbietet die E-Mail im Passwort', () => {
    expect(checkPassword('Meister.Mueller#2026', { email: 'meister.mueller@firma.de' }).ok).toBe(false);
  });
});

describe('Rechte', () => {
  it('Leser darf nicht schreiben, Planer sieht EK nur mit Flag', () => {
    expect(hasPermission({ role: 'leser', canSeePurchasePrices: false }, 'projects.write')).toBe(false);
    expect(hasPermission({ role: 'planer', canSeePurchasePrices: false }, 'prices.purchase')).toBe(false);
    expect(hasPermission({ role: 'planer', canSeePurchasePrices: true }, 'prices.purchase')).toBe(true);
    expect(hasPermission({ role: 'leser', canSeePurchasePrices: true }, 'users.manage')).toBe(false);
    expect(hasPermission({ role: 'admin', canSeePurchasePrices: false }, 'prices.purchase')).toBe(true);
  });
});

describe('Plandokument', () => {
  it('leerer Plan ist gültig und migrierbar', () => {
    const p = emptyPlan('zs');
    expect(PlanDocumentSchema.safeParse(p).success).toBe(true);
    expect(migratePlan(JSON.parse(JSON.stringify(p))).distributionType).toBe('zs');
  });
});

/**
 * Angebote: eingefrorener Stand einer Kalkulation für den Kunden.
 *
 * `OfferSnapshot` enthält nur, was der Kunde sehen darf (keine EK, Faktoren, Marge).
 * Die vollständige interne Kalkulation liegt getrennt in der Datenbank (offers.internal).
 */
import { z } from 'zod';
import type { CalculationResult } from './calculation.js';
import type { CompanySettings, Customer } from './schemas.js';
import type { PlanDocument } from './plan.js';

export const OFFER_STATUS = ['entwurf', 'versendet', 'angenommen', 'abgelehnt', 'zurueckgezogen'] as const;
export type OfferStatus = (typeof OFFER_STATUS)[number];
export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  entwurf: 'Entwurf', versendet: 'Versendet', angenommen: 'Angenommen', abgelehnt: 'Abgelehnt', zurueckgezogen: 'Zurückgezogen',
};

export const OfferCreateSchema = z.object({
  title: z.string().trim().max(300).optional(),
  intro: z.string().trim().max(5000).optional(),
  closing: z.string().trim().max(5000).optional(),
});

export const OfferUpdateSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  intro: z.string().trim().max(5000).optional(),
  closing: z.string().trim().max(5000).optional(),
  validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(OFFER_STATUS).optional(),
});

export const OfferShareSchema = z.object({
  /** Gültigkeit des Links in Tagen (Standard: bis Angebotsende) */
  days: z.number().int().min(1).max(365).optional(),
});

export const OfferResponseSchema = z.object({
  decision: z.enum(['accept', 'decline']),
  name: z.string().trim().min(2, 'Bitte Ihren Namen angeben').max(200),
  comment: z.string().trim().max(2000).default(''),
  /** Bestätigung „Ich nehme das Angebot verbindlich an" */
  confirm: z.literal(true, { message: 'Bitte bestätigen' }).optional(),
}).refine((v) => v.decision !== 'accept' || v.confirm === true, { message: 'Bitte die verbindliche Annahme bestätigen', path: ['confirm'] });

export interface OfferSnapshot {
  number: string;
  title: string;
  date: string;
  validUntil: string;
  company: Omit<CompanySettings, 'offerIntro' | 'offerClosing'>;
  customer: Customer;
  project: { number: string; name: string; objectName: string };
  intro: string;
  closing: string;
  calculation: CalculationResult;
  /** für die Aufbauzeichnung im Angebot (ohne Kalkulationsdaten) */
  plan: PlanDocument;
}

/** Was der Kunde über den Freigabelink sieht */
export interface PublicOffer {
  snapshot: OfferSnapshot;
  status: OfferStatus;
  respondedAt: string | null;
  respondedName: string | null;
  expired: boolean;
}

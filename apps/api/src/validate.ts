import type { z } from 'zod';
import { HttpError } from './errors.js';

/** Validiert Eingaben mit zod; bei Fehler 400 mit verständlicher Meldung. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const issue = r.error.issues[0];
    const field = issue?.path.join('.') || 'Eingabe';
    throw new HttpError(400, `${field}: ${issue?.message ?? 'ungültig'}`, 'VALIDATION', r.error.issues);
  }
  return r.data;
}

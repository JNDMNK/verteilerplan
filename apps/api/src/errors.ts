/** Fachlicher HTTP-Fehler mit deutscher Meldung für die Oberfläche. */
export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Eintrag') => new HttpError(404, `${what} nicht gefunden.`, 'NOT_FOUND');
export const forbidden = () => new HttpError(403, 'Keine Berechtigung für diese Aktion.', 'FORBIDDEN');
export const unauthorized = () => new HttpError(401, 'Bitte anmelden.', 'UNAUTHORIZED');

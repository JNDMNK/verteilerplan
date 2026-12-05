/**
 * Passwortregeln (Client und Server identisch).
 * Orientiert an BSI/NIST: Länge vor Komplexität, keine Allerweltspasswörter.
 */
export const PASSWORD_MIN_LENGTH = 10;

const COMMON_PASSWORDS = new Set([
  'passwort123', 'password123', 'qwertz1234', 'qwerty1234', '1234567890', '0123456789',
  'hallo12345', 'sommer2024', 'sommer2025', 'sommer2026', 'winter2025', 'winter2026',
  'passwort1!', 'password1!', 'admin12345', 'elektro123', 'verteiler1', 'verteilerplaner',
  'abcdefghij', 'iloveyou12', 'letmein123', 'willkommen1', 'willkommen123',
]);

export interface PasswordCheck {
  ok: boolean;
  problems: string[];
}

export function checkPassword(password: string, context: { email?: string; name?: string } = {}): PasswordCheck {
  const problems: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) {
    problems.push(`Mindestens ${PASSWORD_MIN_LENGTH} Zeichen.`);
  }
  if (password.length > 200) problems.push('Höchstens 200 Zeichen.');
  const classes = [/[a-zäöüß]/, /[A-ZÄÖÜ]/, /[0-9]/, /[^A-Za-z0-9äöüÄÖÜß]/].filter((r) => r.test(password)).length;
  if (classes < 3 && password.length < 16) {
    problems.push('Mindestens 3 von 4 Zeichenarten (klein, groß, Ziffer, Sonderzeichen) – oder 16+ Zeichen.');
  }
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) problems.push('Dieses Passwort ist zu verbreitet.');
  if (/^(.)\1+$/.test(password)) problems.push('Nicht nur ein wiederholtes Zeichen.');
  const local = context.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) problems.push('Passwort darf die E-Mail-Adresse nicht enthalten.');
  return { ok: problems.length === 0, problems };
}

import { checkPassword } from '@vp/shared';

/** Live-Hinweise zur Passwortstärke (gleiche Regeln wie der Server). */
export function PasswordHints({ password, email }: { password: string; email?: string }) {
  if (!password) return null;
  const r = checkPassword(password, { email });
  if (r.ok) return <div className="hint ok">✓ Passwort erfüllt die Anforderungen.</div>;
  return (
    <ul className="hint warn">
      {r.problems.map((p) => <li key={p}>{p}</li>)}
    </ul>
  );
}

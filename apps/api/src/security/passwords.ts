import { hash, verify } from '@node-rs/argon2';

// Argon2id mit OWASP-Empfehlung (19 MiB, 2 Iterationen)
const OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTS);
}

export async function verifyPassword(hashStr: string, password: string): Promise<boolean> {
  try {
    return await verify(hashStr, password);
  } catch {
    return false;
  }
}

/** Dummy-Hash, damit unbekannte E-Mails gleich lange dauern wie falsche Passwörter. */
let dummy: string | undefined;
export async function dummyVerify(password: string): Promise<void> {
  dummy ??= await hashPassword('dummy-password-for-timing');
  await verifyPassword(dummy, password);
}

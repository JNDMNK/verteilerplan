import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, verifyTotp } from './totp.js';
import { decrypt, encrypt } from './crypto.js';

// RFC 6238 Anhang B, SHA-1, Secret "12345678901234567890"
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('Base32 Hin- und Rückweg', () => {
    expect(base32Decode(RFC_SECRET).toString()).toBe('12345678901234567890');
  });
  it('RFC-6238-Testvektoren (6 Stellen)', () => {
    expect(hotp(RFC_SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(hotp(RFC_SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(hotp(RFC_SECRET, Math.floor(1234567890 / 30))).toBe('005924');
  });
  it('Toleranz ±1 Schritt und keine Wiederverwendung', () => {
    const now = 1234567890_000;
    const code = hotp(RFC_SECRET, Math.floor(now / 30000));
    const step = verifyTotp(RFC_SECRET, code, now);
    expect(step).not.toBeNull();
    expect(verifyTotp(RFC_SECRET, code, now + 30_000)).not.toBeNull();
    expect(verifyTotp(RFC_SECRET, code, now + 90_000)).toBeNull();
    expect(verifyTotp(RFC_SECRET, code, now, step)).toBeNull();
  });
});

describe('Verschlüsselung', () => {
  it('AES-GCM Roundtrip und Manipulationsschutz', () => {
    const secret = 'x'.repeat(40);
    const enc = encrypt('GEHEIM', secret);
    expect(decrypt(enc, secret)).toBe('GEHEIM');
    expect(() => decrypt(enc, 'y'.repeat(40))).toThrow();
  });
});

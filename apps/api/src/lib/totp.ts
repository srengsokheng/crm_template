/** Codes from an authenticator app (RFC 6238: SHA-1, 6 digits, 30 seconds; what every such app supports). */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;

/** 160 random bits in base32, as the apps want it. */
export const newSecret = () => [...randomBytes(32)].map((b) => ALPHABET[b & 31]).join('');

function base32(secret: string): Buffer {
  let bits = 0; let value = 0; const out: number[] = [];
  for (const c of secret) {
    value = (value << 5) | ALPHABET.indexOf(c); bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255); value &= (1 << bits) - 1; }
  }
  return Buffer.from(out);
}

export const stepAt = (time: number) => Math.floor(time / 1000 / STEP_SECONDS);

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32(secret)).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step whose code this is, or null. One step of clock difference either way is fine. */
export function matchingStep(secret: string, code: string, time = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  let found: number | null = null;
  for (const d of [-1, 0, 1]) if (timingSafeEqual(Buffer.from(codeAt(secret, stepAt(time) + d)), Buffer.from(code))) found = stepAt(time) + d;
  return found;
}

/** What the QR code says. */
export const setupUri = (secret: string, account: string, issuer = 'Acme CRM') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;

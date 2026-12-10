/**
 * Admin email challenge cryptographic primitives only.
 * Not an authentication endpoint or a complete OTP verifier: durable attempt
 * limits, one-time consumption, delivery state, current email revision,
 * verified password session and operator checks must be enforced by callers.
 * Never persist or log the plaintext code or secret.
 */
export const ADMIN_EMAIL_CODE_TTL_MS = 5 * 60 * 1000;
export const ADMIN_EMAIL_MAX_ATTEMPTS = 5;
export const ADMIN_EMAIL_RESEND_COOLDOWN_MS = 60 * 1000;
export const ADMIN_EMAIL_MAX_ISSUES_PER_DAY = 10;
export const ADMIN_EMAIL_PROOF_TTL_MS = 30 * 60 * 1000;

export interface AdminEmailChallengeBinding {
  actorId: string;
  sessionId: string;
  challengeId: string;
  // Server-controlled generation of the verified email identity. Must change
  // irreversibly on email changes, including a change back to an old address.
  emailRevision: string;
  expiresAtMs: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NIL = '00000000-0000-0000-0000-000000000000';
const HEX_256 = /^[0-9a-f]{64}$/;
const CODE = /^[0-9]{6}$/;
const CODE_SPACE = 1_000_000;
const UNBIASED_LIMIT = Math.floor(0x1_0000_0000 / CODE_SPACE) * CODE_SPACE;

export function generateAdminEmailCode(): string {
  const sample = new Uint32Array(1);
  do {
    crypto.getRandomValues(sample);
  } while (sample[0]! >= UNBIASED_LIMIT);
  return String(sample[0]! % CODE_SPACE).padStart(6, '0');
}

function validUuid(value: string): boolean {
  return typeof value === 'string' && UUID.test(value) && value !== NIL;
}

function validBinding(binding: AdminEmailChallengeBinding): boolean {
  return !!binding && [binding.actorId, binding.sessionId, binding.challengeId, binding.emailRevision].every(validUuid)
    && Number.isSafeInteger(binding.expiresAtMs) && binding.expiresAtMs > 0;
}

function decodeHex(value: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

async function keyFor(secretHex: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  if (typeof secretHex !== 'string' || !HEX_256.test(secretHex) || /^0+$/.test(secretHex)) {
    throw new Error('Admin email challenge key is not configured');
  }
  return crypto.subtle.importKey('raw', decodeHex(secretHex), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

function message(binding: AdminEmailChallengeBinding, code: string) {
  // Fixed order and purpose separation; no ambiguous concatenation.
  return new TextEncoder().encode(JSON.stringify([
    'classtime.admin.email-challenge.v1',
    binding.actorId, binding.sessionId, binding.challengeId,
    binding.emailRevision, binding.expiresAtMs, code,
  ]));
}

export async function digestAdminEmailCode(
  secretHex: string, binding: AdminEmailChallengeBinding, code: string,
): Promise<string> {
  if (!validBinding(binding) || typeof code !== 'string' || !CODE.test(code)) {
    throw new Error('Invalid admin email challenge');
  }
  const signature = await crypto.subtle.sign('HMAC', await keyFor(secretHex, 'sign'), message(binding, code));
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, '0')).join('');
}

export async function matchesAdminEmailCode(
  secretHex: string, binding: AdminEmailChallengeBinding, code: string,
  expectedDigest: string, nowMs: number = Date.now(),
): Promise<boolean> {
  if (!validBinding(binding) || typeof code !== 'string' || !CODE.test(code)
    || typeof expectedDigest !== 'string' || !HEX_256.test(expectedDigest)
    || !Number.isSafeInteger(nowMs) || nowMs < 0
    || nowMs >= binding.expiresAtMs || binding.expiresAtMs - nowMs > ADMIN_EMAIL_CODE_TTL_MS) return false;
  // Web Crypto performs verification; do not compare HMAC strings in JS.
  return crypto.subtle.verify('HMAC', await keyFor(secretHex, 'verify'), decodeHex(expectedDigest), message(binding, code));
}

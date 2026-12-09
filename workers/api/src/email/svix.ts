/**
 * Pure Web Crypto Svix webhook signature verifier for Resend (`POST /v1/webhooks/resend`).
 * Spec: https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests
 */

export const SVIX_TOLERANCE_SECONDS = 300;

export interface SvixHeaders {
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
}

export type SvixVerifyResult =
  | { ok: true; eventId: string; timestampSeconds: number }
  | { ok: false; reason: string };

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function decodeSecret(secret: string): Uint8Array | null {
  const trimmed = secret.trim();
  const rawB64 = trimmed.startsWith('whsec_') ? trimmed.slice(6) : trimmed;
  if (!rawB64) return null;
  return decodeBase64(rawB64);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export async function sha256Hex(rawBody: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawBody));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function computeHmacSha256(secretBytes: Uint8Array, signedContent: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    secretBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signedContent));
  return new Uint8Array(sig);
}

/** Helper used by unit tests to generate valid Svix headers. */
export async function signSvixPayload(
  secret: string,
  svixId: string,
  timestampSeconds: number,
  rawBody: string,
): Promise<string> {
  const secretBytes = decodeSecret(secret);
  if (!secretBytes) throw new Error('Invalid Svix secret');
  const mac = await computeHmacSha256(secretBytes, `${svixId}.${timestampSeconds}.${rawBody}`);
  return `v1,${encodeBase64(mac)}`;
}

export async function verifySvixSignature(options: {
  rawBody: string;
  headers: SvixHeaders;
  secret: string;
  nowMs?: number;
  toleranceSeconds?: number;
}): Promise<SvixVerifyResult> {
  const svixId = options.headers.svixId?.trim() ?? '';
  const svixTimestamp = options.headers.svixTimestamp?.trim() ?? '';
  const svixSignature = options.headers.svixSignature?.trim() ?? '';

  if (!svixId || !svixTimestamp || !svixSignature) {
    return { ok: false, reason: 'missing_svix_headers' };
  }
  if (!/^\d{1,15}$/.test(svixTimestamp)) {
    return { ok: false, reason: 'invalid_svix_timestamp' };
  }

  const timestampSeconds = Number(svixTimestamp);
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const tolerance = options.toleranceSeconds ?? SVIX_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - timestampSeconds) > tolerance) {
    return { ok: false, reason: 'expired_svix_timestamp' };
  }

  const secretBytes = decodeSecret(options.secret);
  if (!secretBytes) {
    return { ok: false, reason: 'invalid_webhook_secret' };
  }

  const expectedBytes = await computeHmacSha256(secretBytes, `${svixId}.${svixTimestamp}.${options.rawBody}`);
  const signatures = svixSignature.split(/\s+/).filter(Boolean);

  for (const entry of signatures) {
    const comma = entry.indexOf(',');
    if (comma <= 0) continue;
    const version = entry.slice(0, comma);
    const sigB64 = entry.slice(comma + 1);
    if (version !== 'v1' || !sigB64) continue;
    const candidateBytes = decodeBase64(sigB64);
    if (candidateBytes && timingSafeEqual(expectedBytes, candidateBytes)) {
      return { ok: true, eventId: svixId, timestampSeconds };
    }
  }

  return { ok: false, reason: 'signature_mismatch' };
}

import { ApiError } from '../errors.ts';
import { cacheGetJson, cacheKey, cachePutJson, type WaitUntil } from './cache.ts';

/**
 * `Idempotency-Key` for POST actions without a DB `request_id` column (API_CONTRACT.md 1.11): the first successful
 * result is kept 24 h in the Cache API, keyed by actor + operation + key. Same key + same body ⇒ the same result;
 * same key + different body ⇒ 409 `idempotency_conflict`. Best effort only (no Cache API on workers.dev hosts);
 * actions that use it must also be safe to repeat at the DB level (e.g. the trial claim is one per user).
 */

export const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface StoredResult<T> {
  bodyHash: string;
  status: number;
  data: T;
}

export function parseIdempotencyKey(header: string | undefined): string {
  if (header === undefined || header === '') {
    throw new ApiError('invalid_request', { details: [{ field: 'Idempotency-Key', issue: 'required' }] });
  }
  if (!UUID.test(header)) throw new ApiError('invalid_request', { details: [{ field: 'Idempotency-Key', issue: 'invalid_format' }] });
  return header.toLowerCase();
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function withIdempotency<T>(
  input: { actorId: string; operation: string; key: string; body: string; waitUntil: WaitUntil },
  run: () => Promise<{ status: number; data: T }>,
  refreshReplay?: (stored: Readonly<Pick<StoredResult<T>, 'status' | 'data'>>) => Promise<{ status: number; data: T }>,
): Promise<{ status: number; data: T; replayed: boolean }> {
  const bodyHash = await sha256Hex(input.body);
  // The key name is a hash, so actor ids never appear in cache URLs.
  const entry = cacheKey('idempotency-cache', await sha256Hex(`${input.actorId}\n${input.operation}\n${input.key}`));
  const stored = await cacheGetJson<StoredResult<T>>(entry);
  if (stored) {
    if (stored.bodyHash !== bodyHash) throw new ApiError('idempotency_conflict');
    // Mutable authorization-related DTOs may need a fresh read, never a repeat mutation.
    const result = refreshReplay ? await refreshReplay(stored) : { status: stored.status, data: stored.data };
    return { ...result, replayed: true };
  }
  const result = await run();
  cachePutJson(entry, { bodyHash, status: result.status, data: result.data } satisfies StoredResult<T>, IDEMPOTENCY_TTL_SECONDS, input.waitUntil);
  return { ...result, replayed: false };
}

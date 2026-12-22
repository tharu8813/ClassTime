import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';

const IF_MATCH_RE = /^"(\d{1,12})"$/;

/** Parses `If-Match: "<revision>"` (412 if required and absent, 400 if malformed). */
export function parseIfMatch(header: string | undefined, required = true): number | undefined {
  if (header === undefined || header.trim() === '') {
    if (!required) return undefined;
    throw new ApiError('precondition_failed', { details: [{ field: 'If-Match', issue: 'required' }] });
  }
  const match = IF_MATCH_RE.exec(header.trim());
  if (!match) {
    throw new ApiError('invalid_request', { details: [{ field: 'If-Match', issue: 'invalid_format' }] });
  }
  const rev = Number(match[1]);
  if (!Number.isSafeInteger(rev) || rev < 1) {
    throw new ApiError('invalid_request', { details: [{ field: 'If-Match', issue: 'invalid_format' }] });
  }
  return rev;
}

/** Checks `If-None-Match` against an unquoted tag (e.g. revision string or sha256). */
export function matchesIfNoneMatch(header: string | undefined, tag: string): boolean {
  if (!header) return false;
  const quoted = `"${tag}"`;
  return header
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === '*' || part === quoted || part === `W/${quoted}`);
}

/** Validates a UUID path or query parameter before hitting the database. */
export function parseUuidParam(value: string | undefined, field: string): string {
  const result = Uuid.safeParse(value);
  if (!result.success) {
    throw new ApiError('invalid_request', { details: [{ field, issue: 'invalid_uuid' }] });
  }
  return result.data.toLowerCase();
}

/** Parses `?limit=` (default 50, max 200). */
export function parsePageLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 50;
  if (!/^\d{1,4}$/.test(raw)) {
    throw new ApiError('invalid_request', { details: [{ field: 'limit', issue: 'invalid_integer' }] });
  }
  const n = Number(raw);
  if (n < 1 || n > 200) {
    throw new ApiError('invalid_request', { details: [{ field: 'limit', issue: 'out_of_range' }] });
  }
  return n;
}

/**
 * A timestamp read back from a page cursor. Cursors come from the client, so the value is checked before it reaches a
 * PostgREST filter or an RPC argument: only timestamp characters (no `,` `(` `)` that would change an `or=(...)` filter)
 * and a parsable date, otherwise 400 `invalid_cursor` instead of an upstream error.
 */
export const CursorTimestamp = z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}[T ][\d:.]+(?:Z|[+-]\d{2}(?::?\d{2})?)?$/)
  .refine((value) => !Number.isNaN(Date.parse(value.replace(' ', 'T')
    .replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(/([+-]\d{2})$/, '$1:00'))));

export function encodeCursor(payload: unknown): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeCursor<T>(cursor: string, schema: z.ZodType<T>, maxLength = 512): T {
  if (cursor.length > maxLength || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new ApiError('invalid_request', { details: [{ field: 'cursor', issue: 'invalid_cursor' }] });
  }
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (cursor.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    const res = schema.safeParse(parsed);
    if (!res.success) {
      throw new ApiError('invalid_request', { details: [{ field: 'cursor', issue: 'invalid_cursor' }] });
    }
    return res.data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('invalid_request', { details: [{ field: 'cursor', issue: 'invalid_cursor' }] });
  }
}

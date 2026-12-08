import type { Context } from 'hono';
import type { z } from 'zod';
import { ApiError } from '../errors.ts';
import { DEFAULT_BODY_LIMIT_BYTES } from '../middleware/body-limit.ts';
import type { AppEnv } from '../context.ts';

/** Zod issues → `error.details` (`field` is the dotted path, `issue` the Zod issue code). */
export function zodDetails(error: z.ZodError): { field?: string; issue: string }[] {
  return error.issues.slice(0, 50).map((issue) => ({
    ...(issue.path.length > 0 ? { field: issue.path.map(String).join('.') } : {}),
    issue: issue.code,
  }));
}

/**
 * Reads and validates a JSON body (docs/backend/API_CONTRACT.md 1.4, 1.8). Stops reading at `maxBytes`
 * even if `Content-Length` lied. Schemas should be `z.strictObject` so unknown fields are rejected.
 */
export async function readJsonBody<T extends z.ZodType>(
  c: Context<AppEnv>,
  schema: T,
  maxBytes: number = DEFAULT_BODY_LIMIT_BYTES,
): Promise<z.infer<T>> {
  const type = c.req.header('Content-Type') ?? '';
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(type.trim())) throw new ApiError('unsupported_media_type');
  const body = c.req.raw.body;
  if (!body) throw new ApiError('invalid_request', { details: [{ field: 'body', issue: 'required' }] });
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new ApiError('payload_too_large', { details: [{ field: 'body', issue: `max_bytes_${maxBytes}` }] });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new ApiError('invalid_request', { details: [{ field: 'body', issue: 'invalid_json' }] });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) throw new ApiError('invalid_request', { details: zodDetails(result.error) });
  return result.data;
}

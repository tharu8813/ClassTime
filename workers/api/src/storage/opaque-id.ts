import { ApiError } from '../errors.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_22_RE = /^[A-Za-z0-9_-]{22}$/;

/**
 * Converts a UUID v4 string into a 22-character URL-safe base64url opaque ID.
 * Clients never see raw R2 object keys (`STORAGE_ARCHITECTURE.md` 2).
 */
export function uuidToOpaqueId(uuid: string): string {
  if (!UUID_RE.test(uuid)) {
    throw new Error(`Invalid UUID for opaque encoding: ${uuid}`);
  }
  const hex = uuid.replace(/-/g, '').toLowerCase();
  let binary = '';
  for (let i = 0; i < 32; i += 2) {
    binary += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Decodes a 22-character base64url opaque ID back into a canonical lowercase UUID.
 * Throws 400 `invalid_request` on malformed input.
 */
export function opaqueIdToUuid(opaqueId: string, field = 'objectId'): string {
  if (!OPAQUE_22_RE.test(opaqueId)) {
    throw new ApiError('invalid_request', { details: [{ field, issue: 'invalid_opaque_id' }] });
  }
  try {
    const padded = opaqueId.replace(/-/g, '+').replace(/_/g, '/') + '==';
    const binary = atob(padded);
    if (binary.length !== 16) {
      throw new ApiError('invalid_request', { details: [{ field, issue: 'invalid_opaque_id' }] });
    }
    let hex = '';
    for (let i = 0; i < 16; i += 1) {
      hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
    }
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('invalid_request', { details: [{ field, issue: 'invalid_opaque_id' }] });
  }
}

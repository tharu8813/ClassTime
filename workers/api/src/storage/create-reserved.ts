import { ApiError } from '../errors.ts';

/** Registry ownership does not establish physical key availability.
 * Never adopt an existing key, even after a lost success response. */
export async function createReservedObject(
  bucket: Pick<R2Bucket, 'put'>, record: { object_key: string; request_id: string },
  bytes: Uint8Array, sha256: string, contentType: string,
) {
  let created: R2Object | null;
  try {
    created = await bucket.put(record.object_key, bytes, {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      sha256,
      httpMetadata: { contentType },
      customMetadata: { requestId: record.request_id },
    });
  } catch (error) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: error });
  }
  if (created === null) throw new ApiError('state_conflict');
}

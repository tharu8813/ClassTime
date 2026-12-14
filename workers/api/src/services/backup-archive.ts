import { ApiError } from '../errors.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import {
  REVIEW_BACKUP_BUNDLE_LIMITS, verifyReviewBackupIntegritySource, type ReviewBackupIntegrityBundle,
} from './backup-integrity-bundle.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const MAGIC = encoder.encode('CTBK0001');
const LENGTH_OFFSET = MAGIC.length;
const TIME_OFFSET = LENGTH_OFFSET + 4;
const METADATA_HASH_OFFSET = TIME_OFFSET + 24;
const HASH_SIZE = 32;
const HEADER_SIZE = METADATA_HASH_OFFSET + HASH_SIZE;
export const MAX_REVIEW_BACKUP_ARCHIVE_BYTES = HEADER_SIZE + REVIEW_BACKUP_BUNDLE_LIMITS.metadataBytes
  + REVIEW_BACKUP_BUNDLE_LIMITS.objectBytes + HASH_SIZE;

type Closure = ReturnType<typeof parseReviewBackupClosureSource>;

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function validateTimestamp(value: string) {
  const ms = Date.parse(value);
  if (value.length !== 24 || !Number.isFinite(ms) || new Date(ms).toISOString() !== value) {
    return invalidBackupSource();
  }
  return value;
}

function parseMetadata(bytes: Uint8Array<ArrayBuffer>, workspaceId: string): Closure {
  if (bytes.byteLength > REVIEW_BACKUP_BUNDLE_LIMITS.metadataBytes) {
    throw new ApiError('payload_too_large');
  }
  let raw: unknown;
  try {
    const text = decoder.decode(bytes);
    raw = JSON.parse(text, (_key, value: unknown) => {
      if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
        return invalidBackupSource();
      }
      return value;
    });
    // Require the producer's JSON representation. Duplicate properties and
    // non-round-tripping number spellings cannot be silently normalized.
    if (JSON.stringify(raw) !== text) return invalidBackupSource();
  } catch {
    return invalidBackupSource();
  }
  const source = parseReviewBackupClosureSource(workspaceId, raw);
  if (source.objectCount > REVIEW_BACKUP_BUNDLE_LIMITS.objectCount ||
      source.totalBytes > REVIEW_BACKUP_BUNDLE_LIMITS.objectBytes) {
    throw new ApiError('payload_too_large');
  }
  return source;
}

function orderedObjects(source: Closure) {
  // The canonical storage keys are ASCII. Avoid locale-dependent ordering.
  return source.objects.slice().sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

function archiveBucket(payloads: ReadonlyMap<string, Uint8Array<ArrayBuffer>>): Pick<R2Bucket, 'get'> {
  return { async get(key: string) {
    const payload = payloads.get(key);
    if (!payload) return null;
    return { size: payload.byteLength, body: new Response(payload).body } as unknown as R2ObjectBody;
  } } as Pick<R2Bucket, 'get'>;
}

/** Internal encoder. The input comes from the server-captured integrity bundle. */
export async function createReviewBackupArchive(bundle: ReviewBackupIntegrityBundle, createdAt = new Date().toISOString()) {
  validateTimestamp(createdAt);
  if (bundle.format !== 'classtime.review.backup-integrity-bundle.v1' || bundle.canRestore !== false) {
    return invalidBackupSource();
  }
  if (bundle.metadataBytes.byteLength > REVIEW_BACKUP_BUNDLE_LIMITS.metadataBytes ||
      bundle.objects.length > REVIEW_BACKUP_BUNDLE_LIMITS.objectCount) throw new ApiError('payload_too_large');
  const metadata = new Uint8Array(bundle.metadataBytes);
  const source = parseMetadata(metadata, bundle.workspaceId);
  if (source.draftRevision !== bundle.draftRevision || source.objectCount !== bundle.objects.length) {
    return invalidBackupSource();
  }
  const expectedMetadataHash = bundle.metadataSha256;
  const byKey = new Map(bundle.objects.map(object => [object.key, object]));
  const bytes = new Uint8Array(HEADER_SIZE + metadata.length + source.totalBytes + HASH_SIZE);
  const prefix = bytes.subarray(0, -HASH_SIZE);
  prefix.set(MAGIC);
  new DataView(bytes.buffer).setUint32(LENGTH_OFFSET, metadata.length);
  prefix.set(encoder.encode(createdAt), TIME_OFFSET);
  prefix.set(metadata, HEADER_SIZE);

  let offset = HEADER_SIZE + metadata.length;
  const payloads = new Map(orderedObjects(source).map(row => {
    const object = byKey.get(row.key);
    if (!object || row.objectRequestId !== object.objectRequestId || row.purpose !== object.purpose ||
        row.sha256 !== object.sha256 || row.sizeBytes !== object.sizeBytes ||
        row.sizeBytes !== object.bytes.byteLength) return invalidBackupSource();
    prefix.set(object.bytes, offset);
    const payload = prefix.subarray(offset, offset + row.sizeBytes);
    offset += row.sizeBytes;
    return [row.key, payload] as const;
  }));

  // Hash the independent byte snapshot after all caller-owned data is copied.
  const metadataHash = await sha256(metadata);
  if (hex(metadataHash) !== expectedMetadataHash) return invalidBackupSource();
  prefix.set(metadataHash, METADATA_HASH_OFFSET);
  await verifyReviewBackupIntegritySource(archiveBucket(payloads), source);
  const archiveHash = await sha256(prefix);
  bytes.set(archiveHash, prefix.length);
  return { bytes, archiveSha256: hex(archiveHash), canRestore: false as const };
}

/** Offline inspection. All reads come from private archive bytes. A verified
 * archive is still untrusted as to origin, account authority and restore scope. */
export async function verifyReviewBackupArchive(input: Uint8Array, workspaceId: string, expectedArchiveSha256?: string) {
  if (input.byteLength > MAX_REVIEW_BACKUP_ARCHIVE_BYTES) throw new ApiError('payload_too_large');
  if (input.byteLength < HEADER_SIZE + HASH_SIZE) return invalidBackupSource();
  const bytes = new Uint8Array(input);
  if (!MAGIC.every((byte, index) => bytes[index] === byte)) return invalidBackupSource();
  const prefix = bytes.subarray(0, -HASH_SIZE);
  const metadataLength = new DataView(bytes.buffer).getUint32(LENGTH_OFFSET);
  if (metadataLength > REVIEW_BACKUP_BUNDLE_LIMITS.metadataBytes) throw new ApiError('payload_too_large');
  const payloadStart = HEADER_SIZE + metadataLength;
  if (payloadStart > prefix.length) return invalidBackupSource();

  // The timestamp is fixed-width ASCII. Decode it without ever parsing it
  // as a user-supplied filename or path.
  const createdAt = validateTimestamp(String.fromCharCode(...prefix.subarray(TIME_OFFSET, METADATA_HASH_OFFSET)));
  const archiveSha256 = hex(await sha256(prefix));
  if (archiveSha256 !== hex(bytes.subarray(prefix.length)) ||
      (expectedArchiveSha256 !== undefined && archiveSha256 !== expectedArchiveSha256)) return invalidBackupSource();
  const metadata = prefix.subarray(HEADER_SIZE, payloadStart);
  const metadataSha256 = hex(await sha256(metadata));
  if (metadataSha256 !== hex(prefix.subarray(METADATA_HASH_OFFSET, HEADER_SIZE))) return invalidBackupSource();
  const source = parseMetadata(metadata, workspaceId);
  if (payloadStart + source.totalBytes !== prefix.length) return invalidBackupSource();

  let offset = payloadStart;
  const payloads = new Map(orderedObjects(source).map(row => {
    const payload = prefix.subarray(offset, offset + row.sizeBytes);
    offset += row.sizeBytes;
    return [row.key, payload] as const;
  }));
  const bucket = archiveBucket(payloads);
  // Reapply inventory, per-object byte/hash, relationship and manifest checks
  // without relying on the writer or any live source R2 objects.
  await verifyReviewBackupIntegritySource(bucket, source);
  return { source, bucket, createdAt, metadataSha256, archiveSha256, canRestore: false as const };
}

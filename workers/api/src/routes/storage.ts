import { Hono } from 'hono';
import {
  MAX_STORAGE_OBJECT_BYTES,
  StorageUsage,
  StoredObject,
  UploadReservation,
  UploadReservationCreate,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import { readServiceFlag } from '../db/service-flags.ts';
import { resolveFreeLaunchPolicy } from '../services/entitlements.ts';
import {
  completeStorageObject,
  getStorageObjectForActor,
  getStorageUsage,
  requestDeleteStorageObject,
  reserveStorageObject,
} from '../db/storage.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { matchesIfNoneMatch, parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { assertClassroomOwnerAgreement, assertMixedReadOwnerAgreement, hasClassroomOwnerAgreement, requireClassroomOwner } from '../middleware/classroom-owner.ts';
import { reviewStaffAccess } from '../db/review-staff-access.ts';
import { requireReviewStaff } from '../middleware/review-staff-access.ts';
import type { DbContext } from '../db/context.ts';
import { reviewStorageLookup } from '../db/storage.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey } from '../services/idempotency.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { opaqueIdToUuid, uuidToOpaqueId } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';
import { readReviewSafePublicPublication } from '../services/publication-read-gate.ts';

/**
 * `/v1/storage/*` (WORKSPACE_API_CONTRACT.md §1.2, §7, LEARNING_SUBMISSION_API_CONTRACT.md §1.4).
 */


const ALLOWED_PURPOSES = new Set([
  'workspace_file',
  'private_material',
  'test',
  'library',
  'workspace_version',
  'backup',
  'attachment',
  'organization_logo',
  'student_draft',
  'student_version',
  'submission',
  'grading',
]);

// Student writes are still checked by the existing enrollment/problem-scoped DB RPCs.
const STUDENT_WRITE_PURPOSES = new Set(['student_draft', 'student_version', 'submission']);
// These reads may legitimately belong to an enrolled student. The existing DB scope checks
// still apply, and the DB owner must agree with the Worker binding.
const STUDENT_READ_PURPOSES = new Set([
  ...STUDENT_WRITE_PURPOSES, 'workspace_file', 'library', 'publication_student',
]);

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function readBinaryBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!body) {
    return new Uint8Array(0);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ApiError('payload_too_large', { details: [{ field: 'body', issue: `max_bytes_${maxBytes}` }] });
    }
    chunks.push(value);
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

const REVIEW_STAFF_PURPOSES=new Set(['workspace_file','private_material','test','library','workspace_version','publication_student','publication_private','grading']);
/** Review mode only via isolated app construction. */
export function createStorageRoutes(review=false):Hono<AppEnv>{
const storageRoutes=new Hono<AppEnv>();
const lookup=review===true?reviewStorageLookup:getStorageObjectForActor;
async function staffScope(ctx:DbContext,purpose:string,workspaceId:string|null|undefined,write:boolean){
 if(!workspaceId||!REVIEW_STAFF_PURPOSES.has(purpose))throw new ApiError('not_found');
 if(!await reviewStaffAccess(ctx,{workspaceId,action:purpose==='grading'?'grade':write?'edit':'read'}))throw new ApiError('not_found');
}
/** POST /v1/storage/uploads — reserve quota and an object key (DB idempotency via request_id). */
storageRoutes.post('/v1/storage/uploads', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const input = await readJsonBody(c, UploadReservationCreate);

  if (!ALLOWED_PURPOSES.has(input.purpose)) {
    throw new ApiError('forbidden', { details: [{ field: 'purpose', issue: 'unsupported_purpose' }] });
  }

  if(review===true){
    c.header('Cache-Control','private, no-store');
    if(input.scope.organizationId!=null)throw new ApiError('forbidden');
    if(!STUDENT_WRITE_PURPOSES.has(input.purpose))await staffScope(dbContext(c),input.purpose,input.scope.workspaceId,true);
  } else if (!STUDENT_WRITE_PURPOSES.has(input.purpose)) {
    await assertClassroomOwnerAgreement(dbContext(c));
  }

  const objectKey = buildStorageObjectKey({
    purpose: input.purpose,
    objectUuid: key,
    workspaceId: input.scope.workspaceId,
    organizationId: input.scope.organizationId,
    enrollmentId: input.scope.enrollmentId,
    problemId: input.scope.problemId,
    submissionId: input.scope.submissionId,
    gradingRunId: input.scope.gradingRunId,
  });

  const ctx = dbContext(c);
  if ((await readServiceFlag(ctx, 'free_launch_mode')) === true) {
    const policy = await resolveFreeLaunchPolicy(ctx);
    const maxFileBytes = policy.limits.maxFileBytes;
    if (maxFileBytes !== null && input.sizeBytes > maxFileBytes) {
      throw new ApiError('payload_too_large', { details: [{ field: 'sizeBytes', issue: 'max_file_bytes_exceeded' }] });
    }
  }

  const reserved = await reserveStorageObject(ctx, {
    requestId: key,
    purpose: input.purpose,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
    workspaceId: input.scope.workspaceId,
    organizationId: input.scope.organizationId,
    objectKey,
  });

  const data = UploadReservation.parse({
    uploadId: uuidToOpaqueId(reserved.request_id),
    expiresAt: isoTimestamp(reserved.expires_at),
    ...(reserved.already_stored ? { alreadyStored: true } : {}),
  });
  return c.json({ data }, 201);
});

/** PUT /v1/storage/uploads/:uploadId — upload binary body, verify SHA-256 & size, store in R2, mark ready. */
storageRoutes.put('/v1/storage/uploads/:uploadId', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const contentType = (c.req.header('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/octet-stream') {
    throw new ApiError('unsupported_media_type');
  }

  const requestId = opaqueIdToUuid(c.req.param('uploadId'), 'uploadId');
  const ctx = dbContext(c);
  const record = await lookup(ctx, requestId, true);
  if (!record) {
    throw new ApiError('not_found');
  }

  if(review===true){
    c.header('Cache-Control','private, no-store');
    if(record.request_id!==requestId)throw new ApiError('not_found');
    if(!STUDENT_WRITE_PURPOSES.has(record.purpose))await staffScope(ctx,record.purpose,record.workspace_id,true);
  } else if (!STUDENT_WRITE_PURPOSES.has(record.purpose)) {
    await assertClassroomOwnerAgreement(ctx);
  }

  const bytes = await readBinaryBody(c.req.raw.body, MAX_STORAGE_OBJECT_BYTES);
  if (bytes.byteLength !== Number(record.reserved_bytes)) {
    throw new ApiError('invalid_request', { details: [{ field: 'body', issue: 'size_mismatch' }] });
  }

  const actualSha256 = await sha256HexBytes(bytes);
  if(review===true){
    const fresh=await lookup(ctx,requestId,true);
    if(!fresh||fresh.request_id!==requestId||fresh.object_key!==record.object_key||fresh.purpose!==record.purpose||fresh.workspace_id!==record.workspace_id||fresh.status!==record.status||Number(fresh.reserved_bytes)!==Number(record.reserved_bytes)||fresh.sha256!==record.sha256)throw new ApiError('not_found');
    if(!STUDENT_WRITE_PURPOSES.has(fresh.purpose))await staffScope(ctx,fresh.purpose,fresh.workspace_id,true);
  }

  if (record.status === 'ready') {
    if (record.sha256 === actualSha256 && Number(record.size_bytes) === bytes.byteLength) {
      const data = StoredObject.parse({
        objectId: uuidToOpaqueId(record.request_id),
        sha256: record.sha256,
        sizeBytes: Number(record.size_bytes),
        status: record.status,
      });
      return c.json({ data }, 200);
    }
    throw new ApiError('state_conflict', { details: [{ issue: 'already_completed' }] });
  }

  if (record.status !== 'reserved') {
    throw new ApiError('state_conflict');
  }

  if (new Date(record.reservation_expires_at).getTime() <= Date.now()) {
    throw new ApiError('gone', { details: [{ issue: 'expired' }] });
  }

  const bucket = c.env.CLASSTIME_STORAGE;
  if (!bucket) {
    throw new ApiError('upstream_unavailable', { status: 503, cause: new Error('CLASSTIME_STORAGE binding missing') });
  }

  // A DB reservation cannot prove that the physical key is unused.
  let created: R2Object | null;
  try {
    created = await bucket.put(record.object_key, bytes, {
      onlyIf: new Headers({ 'If-None-Match': '*' }),
      sha256: actualSha256,
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: { requestId: record.request_id },
    });
  } catch (error) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: error });
  }

  // Even matching metadata cannot settle an earlier ambiguous PUT.
  if (created === null) throw new ApiError('state_conflict');

  const completed = await completeStorageObject(ctx, {
    requestId: record.request_id,
    sizeBytes: bytes.byteLength,
    sha256: actualSha256,
  });

  const data = StoredObject.parse({
    objectId: uuidToOpaqueId(completed.request_id),
    sha256: completed.sha256,
    sizeBytes: completed.size_bytes === null ? null : Number(completed.size_bytes),
    status: completed.status,
  });
  return c.json({ data }, 200);
});

/** GET /v1/storage/objects/:objectId — authorize and stream object from R2 with ETag and If-None-Match 304. */
storageRoutes.get('/v1/storage/objects/:objectId', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const requestId = opaqueIdToUuid(c.req.param('objectId'), 'objectId');
  const ctx = dbContext(c);
  const record = await lookup(ctx, requestId, false);
  if (!record || record.status !== 'ready' || !record.sha256) {
    throw new ApiError('not_found');
  }

  // Do not disclose whether a staff-only object exists to another account.
  if(review===true){
    if(record.request_id!==requestId)throw new ApiError('not_found');
    // Mixed purposes already require DB enrollment or current staff scope.
    if(!STUDENT_READ_PURPOSES.has(record.purpose))await staffScope(ctx,record.purpose,record.workspace_id,false);
  } else if (STUDENT_READ_PURPOSES.has(record.purpose)) {
    await assertMixedReadOwnerAgreement(ctx);
  } else if (!await hasClassroomOwnerAgreement(ctx)) {
    throw new ApiError('not_found');
  }

  // Immutable bytes do not imply immutable access: enrollment and live sessions can be revoked.
  // Do not let HTTP caches satisfy a later request without the authorization checks above.
  const cacheControl = 'private, no-store';
  if(review===true&&record.purpose==='publication_student'){
    c.header('Cache-Control',cacheControl);
    const bucket=c.env.CLASSTIME_STORAGE;
    if(!bucket)throw new ApiError('upstream_unavailable');
    const bytes=await readReviewSafePublicPublication(bucket,record);
    const headers={'ETag':`"${record.sha256}"`,'Cache-Control':cacheControl};
    if(matchesIfNoneMatch(c.req.header('If-None-Match'),record.sha256))return c.body(null,304,headers);
    return new Response(new Uint8Array(bytes),{status:200,headers:{...headers,
      'Content-Type':'application/octet-stream','Content-Length':String(bytes.byteLength)}});
  }

  if (matchesIfNoneMatch(c.req.header('If-None-Match'), record.sha256)) {
    return c.body(null, 304, {
      ETag: `"${record.sha256}"`,
      'Cache-Control': cacheControl,
    });
  }

  const bucket = c.env.CLASSTIME_STORAGE;
  if (!bucket) {
    throw new ApiError('upstream_unavailable', { status: 503, cause: new Error('CLASSTIME_STORAGE binding missing') });
  }

  const obj = await bucket.get(record.object_key);
  if (!obj) {
    throw new ApiError('not_found');
  }

  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(obj.size),
      ETag: `"${record.sha256}"`,
      'Cache-Control': cacheControl,
    },
  });
});

/** DELETE /v1/storage/objects/:objectId — mark unreferenced object past grace period as delete_pending. */
storageRoutes.delete('/v1/storage/objects/:objectId', requireAuth({ liveSession: true }), userRateLimit, async (c,next)=>{
  if(review===true)throw new ApiError('forbidden');
  return requireClassroomOwner(c,next);
}, async (c) => {
  const requestId = opaqueIdToUuid(c.req.param('objectId'), 'objectId');
  const ctx = dbContext(c);
  const deleted = await requestDeleteStorageObject(ctx, requestId);
  const data = StoredObject.parse({
    objectId: uuidToOpaqueId(deleted.request_id),
    sha256: deleted.sha256,
    sizeBytes: deleted.size_bytes === null ? null : Number(deleted.size_bytes),
    status: deleted.status,
  });
  return c.json({ data }, 200);
});

/** GET /v1/storage/usage — storage usage and plan limits for personal or organization billing account. */
storageRoutes.get('/v1/storage/usage', requireAuth({ liveSession: true }), userRateLimit, review===true?requireReviewStaff(true,'staff'):requireClassroomOwner, async (c) => {
  const rawOrg = c.req.query('organizationId');
  const organizationId = rawOrg !== undefined ? parseUuidParam(rawOrg, 'organizationId') : undefined;
  if(review===true&&organizationId!==undefined)throw new ApiError('forbidden');
  const row = await getStorageUsage(dbContext(c), organizationId);
  if (!row) {
    throw new ApiError('not_found');
  }
  const data = StorageUsage.parse({
    billingAccountId: row.billing_account_id,
    planCode: row.plan_code,
    accessState: row.access_state,
    canWrite: row.can_write,
    limitBytes: Number(row.limit_bytes),
    usedBytes: Number(row.used_bytes),
    reservedBytes: Number(row.reserved_bytes),
    pendingDeleteBytes: Number(row.pending_delete_bytes),
    availableBytes: Number(row.available_bytes),
    overBytes: Number(row.over_bytes),
  });
  return c.json({ data }, 200);
});

return storageRoutes;
}
export const storageRoutes=createStorageRoutes();

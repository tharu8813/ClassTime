import { Hono } from 'hono';
import { z } from 'zod';
import {
  ENROLLMENT_STATUSES,
  MAX_STORAGE_OBJECT_BYTES,
  EnrollmentStatusPatch,
  JoinCodeCreate,
  JoinCodeIssued,
  JoinCodeRevoked,
  ProblemDeadline,
  ProblemDeadlinePut,
  ProblemVisibility,
  ProblemVisibilityPut,
  PublicationDetail,
  PublicationPatch,
  PublicationSnapshot,
  PublishedLessonSelection,
  PublishRequest,
  Uuid,
  WorkspaceDraft,
  WorkspaceEnrollment,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import {
  createPublicationSnapshot,
  getPublicationDetail,
  getOwnedStudentManifestRef,
  reviewCurrentStudentManifestRef,
  issueJoinCode,
  listPublicationSnapshots,
  listWorkspaceEnrollments,
  revokeJoinCode,
  setEnrollmentVisibility,
  setProblemDeadline,
  setPublicationState,
  updateEnrollmentStatus,
  type PublicationDetailRow,
  type PublicationSnapshotRow,
  type WorkspaceEnrollmentRow,
} from '../db/publications.ts';
import { completeStorageObject, getStorageObjectForActor, reserveStorageObject } from '../db/storage.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { getWorkspaceDraft } from '../db/workspaces.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import {
  decodeCursor,
  encodeCursor,
  parseIfMatch,
  parsePageLimit,
  parseUuidParam,
} from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requireClassroomOwner } from '../middleware/classroom-owner.ts';
import { requireReviewStaff } from '../middleware/review-staff-access.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import {
  buildSnapshotManifests,
  readSealedLessonIds,
  selectSnapshotLessons,
  generateSixDigitJoinCode,
  hmacJoinCode,
} from '../services/publications.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import type { AppEnv } from '../context.ts';

/**
 * `/v1/workspaces/:wsId/{snapshots,publication,enrollments}/*` (PUBLICATION_ENROLLMENT_API_CONTRACT.md §1.1).
 */


const SnapshotCursor = z.strictObject({ versionNumber: z.int().min(1) });
const SnapshotCreateBody = z.strictObject({ lessonIds: z.array(Uuid).min(1).max(500).optional() });
const EnrollmentListCursor = z.strictObject({ requestedAt: z.string(), id: Uuid });
const EnrollmentStatusFilter = z.enum(ENROLLMENT_STATUSES);

const MAX_JOIN_CODE_RETRIES = 5;

function toSnapshotDto(row: PublicationSnapshotRow): PublicationSnapshot {
  return PublicationSnapshot.parse({
    id: row.id,
    versionNumber: Number(row.version_number),
    sourceDraftRevision: Number(row.source_draft_revision),
    sealedAt: isoTimestamp(row.sealed_at),
  });
}

function toPublicationDetailDto(row: PublicationDetailRow): PublicationDetail {
  return PublicationDetail.parse({
    workspaceId: row.workspace_id,
    snapshotId: row.snapshot_id,
    publishedDraftRevision:
      row.published_draft_revision === null ? null : Number(row.published_draft_revision),
    currentDraftRevision: Number(row.current_draft_revision),
    settingsRevision: Number(row.settings_revision),
    status: row.status,
    isLive: row.is_live,
    canJoin: row.can_join,
    approvalRequired: row.approval_required,
    joinEnabled: row.join_enabled,
    scheduledStartAt: row.scheduled_start_at ? isoTimestamp(row.scheduled_start_at) : null,
    scheduledEndAt: row.scheduled_end_at ? isoTimestamp(row.scheduled_end_at) : null,
    publishedAt: row.published_at ? isoTimestamp(row.published_at) : null,
    activeStudents: Number(row.active_students),
    pendingStudents: Number(row.pending_students),
    studentLimit: row.student_limit,
    activeJoinCode:
      row.active_join_code_id && row.active_join_code_created_at
        ? {
            id: row.active_join_code_id,
            createdAt: isoTimestamp(row.active_join_code_created_at),
            expiresAt: row.active_join_code_expires_at
              ? isoTimestamp(row.active_join_code_expires_at)
              : null,
          }
        : null,
  });
}

function toWorkspaceEnrollmentDto(row: WorkspaceEnrollmentRow): WorkspaceEnrollment {
  return WorkspaceEnrollment.parse({
    id: row.id,
    displayName: row.display_name,
    status: row.status,
    requestedAt: isoTimestamp(row.requested_at),
    approvedAt: row.approved_at ? isoTimestamp(row.approved_at) : null,
    statusChangedAt: isoTimestamp(row.status_changed_at),
  });
}

async function uploadManifestObject(
  ctx: ReturnType<typeof dbContext>,
  bucket: R2Bucket,
  input: {
    workspaceId: string;
    snapshotId: string;
    purpose: 'publication_student' | 'publication_private';
    bytes: Uint8Array;
    sha256: string;
  },
): Promise<string> {
  const reqId = crypto.randomUUID();
  const objectKey = buildStorageObjectKey({
    purpose: input.purpose,
    objectUuid: reqId,
    workspaceId: input.workspaceId,
    snapshotId: input.snapshotId,
  });

  const reserved = await reserveStorageObject(ctx, {
    requestId: reqId,
    purpose: input.purpose,
    sizeBytes: input.bytes.byteLength,
    sha256: input.sha256,
    workspaceId: input.workspaceId,
    objectKey,
  });

  if (!reserved.already_stored) {
    try {
      await bucket.put(reserved.object_key, input.bytes, {
        sha256: input.sha256,
        httpMetadata: { contentType: 'application/json' },
        customMetadata: { requestId: reserved.request_id },
      });
    } catch (error) {
      throw new ApiError('upstream_unavailable', { status: 502, cause: error });
    }
    await completeStorageObject(ctx, {
      requestId: reserved.request_id,
      sizeBytes: input.bytes.byteLength,
      sha256: input.sha256,
    });
  }

  return reserved.object_key;
}

/** Shared routes; review mode is chosen only by isolated app construction. */
export function createPublicationRoutes(review = false): Hono<AppEnv> {
const publicationRoutes = new Hono<AppEnv>();
const gate = (action:'read'|'edit'|'enrollments') => review === true ? requireReviewStaff(true,action) : requireClassroomOwner;
const operation = (name:string) => review === true ? 'review-multi-teacher:'+name : name;
/** POST /v1/workspaces/:wsId/snapshots — build separated student/private manifests, upload to R2, and seal snapshot. */
publicationRoutes.post('/v1/workspaces/:wsId/snapshots', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const expectedRevision = parseIfMatch(c.req.header('If-Match'), true)!;
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  // Old clients sent no body or {}. Retain full-draft behavior only for those requests.
  const body = c.req.raw.body ? await readJsonBody(c, SnapshotCreateBody) : undefined;
  const lessonIds = body?.lessonIds?.map(id => id.toLowerCase()).sort();
  const ctx = dbContext(c);

  const bucket = c.env.CLASSTIME_STORAGE;
  if (!bucket) {
    throw new ApiError('upstream_unavailable', {
      status: 503,
      cause: new Error('CLASSTIME_STORAGE binding missing'),
    });
  }

  const { status, data } = await withIdempotency(
    {
      actorId: c.get('auth').actorId,
      operation: operation(`snapshot-create:${wsId}`),
      key,
      body: lessonIds === undefined ? String(expectedRevision) : JSON.stringify({ expectedRevision, lessonIds }),
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const rawDraft = await getWorkspaceDraft(ctx, wsId);
      if (!rawDraft) {
        throw new ApiError('not_found');
      }
      const rawWs = (rawDraft['workspace'] ?? {}) as Record<string, unknown>;
      let draft = WorkspaceDraft.parse({
        workspace: {
          ...rawWs,
          createdAt: isoTimestamp(String(rawWs['createdAt'])),
          updatedAt: isoTimestamp(String(rawWs['updatedAt'])),
          deletedAt: rawWs['deletedAt'] ? isoTimestamp(String(rawWs['deletedAt'])) : null,
        },
        lessons: (rawDraft['lessons'] as Record<string, unknown>[]) ?? [],
        problems: (rawDraft['problems'] as Record<string, unknown>[]) ?? [],
        projectNodes: (rawDraft['projectNodes'] as Record<string, unknown>[]) ?? [],
        tests: (rawDraft['tests'] as Record<string, unknown>[]) ?? [],
        libraries: (rawDraft['libraries'] as Record<string, unknown>[]) ?? [],
        problemLibraries: (rawDraft['problemLibraries'] as Record<string, unknown>[]) ?? [],
        privateMaterials: (rawDraft['privateMaterials'] as Record<string, unknown>[]) ?? [],
      });
      if (Number(draft.workspace.draftRevision) !== expectedRevision) {
        throw new ApiError('revision_conflict', {
          details: [
            {
              field: 'If-Match',
              issue: 'stale',
              currentRevision: Number(draft.workspace.draftRevision),
            },
          ],
        });
      }

      if (lessonIds !== undefined) draft = selectSnapshotLessons(draft, lessonIds);

      // Inline public test payloads from R2 into the student manifest so students never need `purpose = 'test'` R2 access.
      const probModes = new Map<string, string>();
      for (const p of draft.problems) {
        probModes.set(String(p['id'] ?? ''), String(p['assessmentMode'] ?? 'learning'));
      }
      const hydratedTests = await Promise.all(
        draft.tests.map(async (rawTest) => {
          const mode = probModes.get(String(rawTest['problemId'] ?? '')) ?? 'learning';
          const isPublic = mode !== 'assessment' && rawTest['visibility'] !== 'hidden' && rawTest['officialOnly'] !== true;
          const reqId = typeof rawTest['objectRequestId'] === 'string' ? rawTest['objectRequestId'] : null;
          if (!isPublic || !reqId || rawTest['config']) return rawTest;
          const obj = await getStorageObjectForActor(ctx, reqId, false);
          if (!obj || obj.status !== 'ready') return rawTest;
          const r2Obj = await bucket.get(obj.object_key);
          if (!r2Obj) return rawTest;
          try {
            const parsedConfig = JSON.parse(await r2Obj.text()) as Record<string, unknown>;
            return { ...rawTest, config: parsedConfig };
          } catch {
            return rawTest;
          }
        }),
      );
      draft.tests = hydratedTests;

      const snapshotId = crypto.randomUUID();
      const built = await buildSnapshotManifests(draft, snapshotId);

      const [studentManifestKey, privateManifestKey] = await Promise.all([
        uploadManifestObject(ctx, bucket, {
          workspaceId: wsId,
          snapshotId,
          purpose: 'publication_student',
          bytes: built.studentBytes,
          sha256: built.studentSha256,
        }),
        uploadManifestObject(ctx, bucket, {
          workspaceId: wsId,
          snapshotId,
          purpose: 'publication_private',
          bytes: built.privateBytes,
          sha256: built.privateSha256,
        }),
      ]);

      const sealed = await createPublicationSnapshot(ctx, {
        workspaceId: wsId,
        expectedDraftRevision: expectedRevision,
        studentManifestKey,
        studentManifestSha256: built.studentSha256,
        privateManifestKey,
        privateManifestSha256: built.privateSha256,
        problems: built.problems,
        studentDependencyRequestIds: built.studentDependencyRequestIds,
        ...(review===true?{privateDependencyRequestIds:built.privateDependencyRequestIds}:{}),
      });

      // A selected publish client must receive proof of the filtered lesson set.
      // Derive it from the draft actually used to build the sealed manifests.
      const snapshot = toSnapshotDto(sealed);
      const data = lessonIds === undefined ? snapshot : PublicationSnapshot.parse({
        ...snapshot,
        lessonIds: draft.lessons.map(lesson => String(lesson['id']).toLowerCase()).sort(),
      });
      return { status: 201, data };
    },
  );

  return c.json({ data }, status as 201);
});

/** GET /v1/workspaces/:wsId/snapshots — list sealed snapshots (version_number desc). */
publicationRoutes.get('/v1/workspaces/:wsId/snapshots', requireAuth({ liveSession: true }), userRateLimit, gate('read'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const limit = parsePageLimit(c.req.query('limit'));
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, SnapshotCursor) : undefined;

  const rows = await listPublicationSnapshots(dbContext(c), wsId, {
    limit,
    cursorVersion: cursor?.versionNumber,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const data = pageRows.map(toSnapshotDto);
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ versionNumber: Number(last.version_number) }) : null;

  return c.json({ data, page: { nextCursor } }, 200);
});

/** GET /v1/workspaces/:wsId/publication — current publication status, counts, and active join code metadata. */
publicationRoutes.get('/v1/workspaces/:wsId/publication', requireAuth({ liveSession: true }), userRateLimit, gate('read'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const row = await getPublicationDetail(dbContext(c), wsId);
  if (!row) {
    throw new ApiError('not_found');
  }
  const data = toPublicationDetailDto(row);
  return c.json({ data }, 200, { ETag: `"${data.settingsRevision}"` });
});

/** GET /v1/workspaces/:wsId/publication/lessons — restore the selected sealed set, not the mutable draft. */
publicationRoutes.get('/v1/workspaces/:wsId/publication/lessons', requireAuth({ liveSession: true }), userRateLimit, gate('read'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const ctx = dbContext(c);
  const row = await getPublicationDetail(ctx, wsId);
  if (!row) throw new ApiError('not_found');
  const detail = toPublicationDetailDto(row);
  const base = { workspaceId: wsId, snapshotId: detail.snapshotId, sourceDraftRevision: detail.publishedDraftRevision, settingsRevision: detail.settingsRevision };
  if (!detail.snapshotId) return c.json({ data: PublishedLessonSelection.parse({ ...base, lessonIds: [] }) }, 200, { 'Cache-Control': 'private, no-store' });
  const ref = await (review===true?reviewCurrentStudentManifestRef:getOwnedStudentManifestRef)(ctx, wsId, detail.snapshotId);
  const unavailable = () => new ApiError('upstream_unavailable', { status: 502, details: [{ issue: 'published_selection_unavailable' }] });
  if (!ref || detail.publishedDraftRevision === null) throw unavailable();
  const prefix = `published/${wsId}/${detail.snapshotId}/student/`;
  if (typeof ref.student_manifest_key !== 'string' || !ref.student_manifest_key.startsWith(prefix)) throw unavailable();
  const bucket = c.env.CLASSTIME_STORAGE;
  if (!bucket) throw new ApiError('upstream_unavailable', { status: 503 });
  const object = await bucket.get(ref.student_manifest_key);
  if (!object || object.size > MAX_STORAGE_OBJECT_BYTES) throw unavailable();
  const lessonIds = await readSealedLessonIds(new Uint8Array(await object.arrayBuffer()), {
    workspaceId: wsId, snapshotId: detail.snapshotId, sourceDraftRevision: detail.publishedDraftRevision, sha256: ref.student_manifest_sha256,
  });
  return c.json({ data: PublishedLessonSelection.parse({ ...base, lessonIds }) }, 200, { 'Cache-Control': 'private, no-store' });
});

/** PATCH /v1/workspaces/:wsId/publication — update joinEnabled or schedule times; approval is always required. */
publicationRoutes.patch('/v1/workspaces/:wsId/publication', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const expectedRevision = parseIfMatch(c.req.header('If-Match'), true)!;
  const body = await readJsonBody(c, PublicationPatch);

  const row = await setPublicationState(dbContext(c), wsId, {
    action: 'patch',
    joinEnabled: body.joinEnabled,
    scheduledStartAt: body.scheduledStartAt,
    scheduledEndAt: body.scheduledEndAt,
    expectedRevision,
  });
  const data = toPublicationDetailDto(row);
  return c.json({ data }, 200, { ETag: `"${data.settingsRevision}"` });
});

function parseJsonPayload<T>(raw: string, schema: z.ZodType<T>): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError('invalid_request', { details: [{ field: 'body', issue: 'invalid_json' }] });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new ApiError('invalid_request', {
      details: result.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        issue: issue.code,
      })),
    });
  }
  return result.data;
}

/** POST /v1/workspaces/:wsId/publication:publish — publish or schedule a sealed snapshot. */
publicationRoutes.post('/v1/workspaces/:wsId/publication:publish', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const rawBody = await c.req.text();
  const body = parseJsonPayload(rawBody, PublishRequest);

  const { status, data } = await withIdempotency(
    {
      actorId: c.get('auth').actorId,
      operation: operation(`publication-publish:${wsId}`),
      key,
      body: rawBody,
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const row = await setPublicationState(dbContext(c), wsId, {
        action: 'publish',
        snapshotId: body.snapshotId,
        expectedRevision: body.expectedSettingsRevision,
        joinEnabled: body.joinEnabled,
        scheduledStartAt: body.scheduledStartAt,
        scheduledEndAt: body.scheduledEndAt,
      });
      return { status: 200, data: toPublicationDetailDto(row) };
    },
  );

  return c.json({ data }, status as 200, { ETag: `"${data.settingsRevision}"` });
});

/** POST /v1/workspaces/:wsId/publication:unpublish — take publication offline. */
publicationRoutes.post('/v1/workspaces/:wsId/publication:unpublish', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));

  const { status, data } = await withIdempotency(
    {
      actorId: c.get('auth').actorId,
      operation: operation(`publication-unpublish:${wsId}`),
      key,
      body: '',
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const row = await setPublicationState(dbContext(c), wsId, { action: 'unpublish' });
      return { status: 200, data: toPublicationDetailDto(row) };
    },
  );

  return c.json({ data }, status as 200, { ETag: `"${data.settingsRevision}"` });
});

/** POST /v1/workspaces/:wsId/publication/join-codes — issue 6-digit join code (returned once, stored as HMAC-SHA256). */
publicationRoutes.post('/v1/workspaces/:wsId/publication/join-codes', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const rawBody = await c.req.text();
  const body = rawBody.trim().length > 0 ? parseJsonPayload(rawBody, JoinCodeCreate) : ({} as JoinCodeCreate);
  const ctx = dbContext(c);

  const { status, data } = await withIdempotency(
    {
      actorId: c.get('auth').actorId,
      operation: operation(`join-code-issue:${wsId}`),
      key,
      body: rawBody,
      waitUntil: waitUntilFor(c),
    },
    async () => {
      for (let attempt = 0; attempt < MAX_JOIN_CODE_RETRIES; attempt += 1) {
        const plainCode = generateSixDigitJoinCode();
        const codeDigest = await hmacJoinCode(c.env.JOIN_CODE_HMAC_SECRET, plainCode);
        try {
          const row = await issueJoinCode(ctx, wsId, {
            codeDigest,
            expiresAt: body.expiresAt,
            revokeExisting: body.revokeExisting ?? true,
          });
          return {
            status: 201,
            data: JoinCodeIssued.parse({
              id: row.id,
              code: plainCode,
              createdAt: isoTimestamp(row.created_at),
              expiresAt: row.expires_at ? isoTimestamp(row.expires_at) : null,
            }),
          };
        } catch (err) {
          if (err instanceof ApiError && err.code === 'conflict' && attempt < MAX_JOIN_CODE_RETRIES - 1) {
            continue;
          }
          throw err;
        }
      }
      throw new ApiError('conflict', { details: [{ issue: 'join_code_collision' }] });
    },
    review === true ? async stored => {
      // Cached plaintext is never returned for a rotated, expired or disabled code.
      const current = await getPublicationDetail(ctx,wsId);
      if (!current || current.workspace_id !== wsId || current.can_join !== true ||
          current.active_join_code_id !== stored.data.id ||
          (current.active_join_code_expires_at !== null &&
           !(Date.parse(current.active_join_code_expires_at)>Date.now()))) {
        throw new ApiError('conflict');
      }
      return {status:stored.status,data:stored.data};
    } : undefined,
  );

  return c.json({ data }, status as 201, { 'Cache-Control': 'no-store' });
});

/** DELETE /v1/workspaces/:wsId/publication/join-codes/:joinCodeId — revoke join code immediately. */
publicationRoutes.delete('/v1/workspaces/:wsId/publication/join-codes/:joinCodeId', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const joinCodeId = parseUuidParam(c.req.param('joinCodeId'), 'joinCodeId');

  const row = await revokeJoinCode(dbContext(c), wsId, joinCodeId);
  const data = JoinCodeRevoked.parse({
    id: row.id,
    revokedAt: isoTimestamp(row.revoked_at),
  });
  return c.json({ data }, 200);
});

/** GET /v1/workspaces/:wsId/enrollments — list workspace enrollments (display name & status only). */
publicationRoutes.get('/v1/workspaces/:wsId/enrollments', requireAuth({ liveSession: true }), userRateLimit, gate('enrollments'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const limit = parsePageLimit(c.req.query('limit'));
  const rawStatus = c.req.query('status');
  const statusFilter = rawStatus !== undefined ? EnrollmentStatusFilter.safeParse(rawStatus) : null;
  if (statusFilter && !statusFilter.success) {
    throw new ApiError('invalid_request', { details: [{ field: 'status', issue: 'invalid_enum' }] });
  }
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, EnrollmentListCursor) : undefined;

  const rows = await listWorkspaceEnrollments(dbContext(c), wsId, {
    status: statusFilter?.data,
    limit,
    cursorRequestedAt: cursor?.requestedAt,
    cursorId: cursor?.id,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const data = pageRows.map(toWorkspaceEnrollmentDto);
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ requestedAt: last.requested_at, id: last.id }) : null;

  return c.json({ data, page: { nextCursor } }, 200);
});

/** PATCH /v1/workspaces/:wsId/enrollments/:enrollmentId — approve, reject, or block an enrollment. */
publicationRoutes.patch('/v1/workspaces/:wsId/enrollments/:enrollmentId', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
  const body = await readJsonBody(c, EnrollmentStatusPatch);

  const row = await updateEnrollmentStatus(dbContext(c), wsId, enrollmentId, body.status);
  return c.json({ data: toWorkspaceEnrollmentDto(row) }, 200);
});

/** PUT /v1/workspaces/:wsId/enrollments/:enrollmentId/visibility/:problemId — toggle problem visibility per student. */
publicationRoutes.put('/v1/workspaces/:wsId/enrollments/:enrollmentId/visibility/:problemId', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
  const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
  const body = await readJsonBody(c, ProblemVisibilityPut);

  const row = await setEnrollmentVisibility(dbContext(c), wsId, enrollmentId, problemId, body.visible);
  const data = ProblemVisibility.parse({
    enrollmentId: row.enrollment_id,
    problemId: row.problem_id,
    visible: row.visible,
    updatedAt: isoTimestamp(row.updated_at),
  });
  return c.json({ data }, 200);
});

/** PUT /v1/workspaces/:wsId/publication/deadlines/:problemId — set or clear problem deadline. */
publicationRoutes.put('/v1/workspaces/:wsId/publication/deadlines/:problemId', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
  const body = await readJsonBody(c, ProblemDeadlinePut);

  const row = await setProblemDeadline(dbContext(c), wsId, problemId, body.dueAt);
  const data = ProblemDeadline.parse({
    workspaceId: row.workspace_id,
    publicationId: row.publication_id,
    problemId: row.problem_id,
    dueAt: row.due_at ? isoTimestamp(row.due_at) : null,
    updatedAt: isoTimestamp(row.updated_at),
  });
  return c.json({ data }, 200);
});

return publicationRoutes;
}

export const publicationRoutes = createPublicationRoutes();

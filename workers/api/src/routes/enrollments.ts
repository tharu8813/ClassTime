import { Hono } from 'hono';
import { z } from 'zod';
import {
  Enrollment,
  JoinWithCodeRequest,
  StudentLesson,
  Uuid,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import {
  getStudentLesson,
  findMyEnrollmentForReplay,
  joinPublication,
  listEnrollmentLanguages,
  listMyEnrollments,
  withdrawEnrollment,
  type StudentEnrollmentRow,
} from '../db/enrollments.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { CursorTimestamp,
  decodeCursor,
  encodeCursor,
  matchesIfNoneMatch,
  parsePageLimit,
  parseUuidParam,
} from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { joinRateLimit, userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import { hmacJoinCode } from '../services/publications.ts';
import { lectureLanguages } from '../services/lecture-languages.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';
import { reviewStorageLookup } from '../db/storage.ts';
import { readReviewSafePublicPublication } from '../services/publication-read-gate.ts';

/**
 * `/v1/enrollments*` (PUBLICATION_ENROLLMENT_API_CONTRACT.md §1.2).
 */
export function createEnrollmentRoutes(review=false):Hono<AppEnv>{
const enrollmentRoutes = new Hono<AppEnv>();

const EnrollmentCursor = z.strictObject({ requestedAt: CursorTimestamp, id: Uuid });

function toEnrollmentDto(row: StudentEnrollmentRow): Enrollment {
  return Enrollment.parse({
    id: row.id,
    workspaceId: row.workspace_id,
    lessonTitle: row.lesson_title,
    status: row.status,
    isLive: row.is_live,
    approvalRequired: row.approval_required,
    snapshotId: row.snapshot_id,
    versionNumber: row.version_number === null ? null : Number(row.version_number),
    requestedAt: isoTimestamp(row.requested_at),
    approvedAt: row.approved_at ? isoTimestamp(row.approved_at) : null,
    statusChangedAt: isoTimestamp(row.status_changed_at),
  });
}

/** POST /v1/enrollments:join — join a published workspace with a 6-digit code. */
enrollmentRoutes.post(
  '/v1/enrollments:join',
  requireAuth({ liveSession: true }),
  userRateLimit,
  joinRateLimit,
  async (c) => {
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, JoinWithCodeRequest);
    const codeDigest = await hmacJoinCode(c.env.JOIN_CODE_HMAC_SECRET, body.code);

    const { status, data } = await withIdempotency<Enrollment>(
      {
        actorId: c.get('auth').actorId,
        operation: 'enrollment-join',
        key,
        body: codeDigest,
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const result = await joinPublication(dbContext(c), codeDigest);
        if (result.outcome === 'not_found') {
          throw new ApiError('not_found', { details: [{ issue: 'join_code_not_found' }] });
        }
        if (result.outcome === 'blocked') {
          throw new ApiError('forbidden', { details: [{ issue: 'enrollment_blocked' }] });
        }
        return {
          status: result.outcome === 'existing' ? 200 : 201,
          data: toEnrollmentDto(result.enrollment),
        };
      },
      async (stored) => {
        // The cached result is a receipt, not current authorization. Do not reapply a withdrawn/rejected join.
        const row = await findMyEnrollmentForReplay(dbContext(c), Enrollment.parse(stored.data).id);
        if (!row) throw new ApiError('not_found');
        if (row.status === 'blocked') throw new ApiError('forbidden', { details: [{ issue: 'enrollment_blocked' }] });
        return { status: row.status === 'active' || row.status === 'pending' ? stored.status : 200, data: toEnrollmentDto(row) };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** GET /v1/enrollments — list current student's enrollments. */
enrollmentRoutes.get('/v1/enrollments', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, EnrollmentCursor) : undefined;

  const rows = await listMyEnrollments(dbContext(c), {
    limit,
    cursorRequestedAt: cursor?.requestedAt,
    cursorId: cursor?.id,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const ctx = dbContext(c);
  const languages = await lectureLanguages(pageRows.map((row) => row.id), (ids) => listEnrollmentLanguages(ctx, ids), (row) => row.enrollment_id);
  const data = pageRows.map((row) => Enrollment.parse({ ...toEnrollmentDto(row), ...languages(row.id) }));
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ requestedAt: last.requested_at, id: last.id }) : null;

  return c.json({ data, page: { nextCursor } }, 200);
});

/** POST /v1/enrollments/:enrollmentId:withdraw — withdraw from an enrolled lesson. */
enrollmentRoutes.post('/v1/enrollments/:enrollmentId:withdraw', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const rawId = c.req.path.slice('/v1/enrollments/'.length);
  if (!rawId.endsWith(':withdraw')) {
    throw new ApiError('not_found');
  }
  const enrollmentId = parseUuidParam(rawId.slice(0, -':withdraw'.length), 'enrollmentId');
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));

  const { status, data } = await withIdempotency(
    {
      actorId: c.get('auth').actorId,
      operation: `enrollment-withdraw:${enrollmentId}`,
      key,
      body: '',
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const row = await withdrawEnrollment(dbContext(c), enrollmentId);
      return { status: 200, data: toEnrollmentDto(row) };
    },
    async () => {
      // A retry of the old withdrawal must not withdraw a later re-enrollment
      // or tell the desktop that a currently active enrollment was cancelled.
      const row = await findMyEnrollmentForReplay(dbContext(c), enrollmentId);
      if (!row) throw new ApiError('not_found');
      if (row.status === 'blocked') throw new ApiError('forbidden', { details: [{ issue: 'enrollment_blocked' }] });
      if (row.status !== 'withdrawn') {
        throw new ApiError('state_conflict', { details: [{ issue: 'enrollment_status_changed' }] });
      }
      return { status: 200, data: toEnrollmentDto(row) };
    },
  );

  return c.json({ data }, status as 200);
});

/** GET /v1/enrollments/:enrollmentId/lesson — active student's live snapshot manifest & problem metadata. */
enrollmentRoutes.get('/v1/enrollments/:enrollmentId/lesson', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
  const row = await getStudentLesson(dbContext(c), enrollmentId);
  if (!row) {
    throw new ApiError('not_found');
  }

  if(review===true){
    c.header('Cache-Control','private, no-store');
    const record=await reviewStorageLookup(dbContext(c),row.manifest_request_id,false);
    if(!record||record.status!=='ready'||record.purpose!=='publication_student'||
      record.workspace_id!==row.workspace_id||record.request_id!==row.manifest_request_id||
      record.sha256!==row.manifest_sha256||record.object_key.split('/')[2]!==row.snapshot_id)
      throw new ApiError('not_found');
    const bucket=c.env.CLASSTIME_STORAGE;
    if(!bucket)throw new ApiError('upstream_unavailable');
    await readReviewSafePublicPublication(bucket,record);
  }
  if (matchesIfNoneMatch(c.req.header('If-None-Match'), row.manifest_sha256)) {
    return c.body(null, 304, { ETag: `"${row.manifest_sha256}"` });
  }

  const data = StudentLesson.parse({
    enrollmentId: row.enrollment_id,
    workspaceId: row.workspace_id,
    snapshotId: row.snapshot_id,
    versionNumber: Number(row.version_number),
    manifestObjectId: uuidToOpaqueId(row.manifest_request_id),
    manifestSha256: row.manifest_sha256,
    problems: (row.problems ?? []).map((p) => ({
      problemId: p.problemId,
      visible: p.visible,
      dueAt: p.dueAt ? isoTimestamp(p.dueAt) : null,
      attemptLimit: Number(p.attemptLimit),
      exhaustionAction: p.exhaustionAction,
    })),
  });

  return c.json({ data }, 200, { ETag: `"${row.manifest_sha256}"` });
});

return enrollmentRoutes;
}
export const enrollmentRoutes=createEnrollmentRoutes();

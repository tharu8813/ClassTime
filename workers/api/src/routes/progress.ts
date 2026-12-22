import { Hono } from 'hono';
import { z } from 'zod';
import {
  ERROR_MESSAGES_KO,
  EnrollmentProgressList,
  ProblemAttemptCreate,
  StudentProgressPut,
  Uuid,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import {
  getStudentProgress,
  listEnrollmentProgress,
  listStudentCodeVersions,
  recordProblemAttempt,
  upsertStudentProgress,
} from '../db/progress.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { CursorTimestamp, decodeCursor, encodeCursor, parsePageLimit, parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import {
  parseProgressIfMatch,
  toEnrollmentProgressItem,
  toProblemAttempt,
  toStudentCodeVersion,
  toStudentProgress,
  toStudentProgressDetail,
} from '../services/progress.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import { opaqueIdToUuid, uuidToOpaqueId } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';

/**
 * `/v1/enrollments/:enrollmentId/progress*` & `/v1/enrollments/:enrollmentId/attempts`
 * (LEARNING_SUBMISSION_API_CONTRACT.md §1.1).
 */
export const progressRoutes = new Hono<AppEnv>();

const VersionCursor = z.strictObject({ createdAt: CursorTimestamp, id: Uuid });

/** GET /v1/enrollments/:enrollmentId/progress — list all visible problems' progress for multi-device sync. */
progressRoutes.get(
  '/v1/enrollments/:enrollmentId/progress',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const rows = await listEnrollmentProgress(dbContext(c), enrollmentId);
    const data = EnrollmentProgressList.parse({
      enrollmentId,
      items: rows.map(toEnrollmentProgressItem),
    });
    return c.json({ data }, 200);
  },
);

/** GET /v1/enrollments/:enrollmentId/progress/:problemId — single-problem progress & latest draft pointer. */
progressRoutes.get(
  '/v1/enrollments/:enrollmentId/progress/:problemId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
    const row = await getStudentProgress(dbContext(c), enrollmentId, problemId);
    if (!row) {
      throw new ApiError('not_found');
    }
    return c.json({ data: toStudentProgressDetail(row) }, 200);
  },
);

/** PUT /v1/enrollments/:enrollmentId/progress/:problemId — optimistic draft & progress upsert. */
progressRoutes.put(
  '/v1/enrollments/:enrollmentId/progress/:problemId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
    const expectedRevision = parseProgressIfMatch(c.req.header('If-Match'));
    const body = await readJsonBody(c, StudentProgressPut);

    const draftObjectRequestId = body.draftObjectId ? opaqueIdToUuid(body.draftObjectId, 'draftObjectId') : null;
    const childRequestIds = body.childObjectIds
      ? body.childObjectIds.map((id) => opaqueIdToUuid(id, 'childObjectIds'))
      : null;

    const row = await upsertStudentProgress(dbContext(c), {
      enrollmentId,
      problemId,
      snapshotId: body.snapshotId,
      expectedRevision,
      state: body.state,
      activeSeconds: body.activeSeconds,
      draftObjectRequestId,
      childRequestIds,
      recordVersion: body.recordVersion ?? false,
    });

    if (row.conflict) {
      const conflictData = {
        draftRevision: Number(row.draft_revision),
        draftObjectId: row.draft_object_request_id ? uuidToOpaqueId(row.draft_object_request_id) : null,
        updatedAt: isoTimestamp(row.updated_at),
      };
      return c.json(
        {
          error: {
            code: 'revision_conflict',
            message: ERROR_MESSAGES_KO.revision_conflict,
            requestId: c.get('requestId'),
            details: [{ issue: 'revision_conflict', currentRevision: conflictData.draftRevision }],
          },
          data: conflictData,
        },
        409,
      );
    }

    const dto = toStudentProgress(row);
    return c.json({ data: dto }, 200, { ETag: `"${dto.draftRevision}"` });
  },
);

/** GET /v1/enrollments/:enrollmentId/progress/:problemId/versions — student code history (Pro/Edu). */
progressRoutes.get(
  '/v1/enrollments/:enrollmentId/progress/:problemId/versions',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
    const limit = parsePageLimit(c.req.query('limit'));
    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor ? decodeCursor(rawCursor, VersionCursor) : undefined;

    const rows = await listStudentCodeVersions(dbContext(c), {
      enrollmentId,
      problemId,
      limit,
      cursorCreatedAt: cursor?.createdAt,
      cursorId: cursor?.id,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const data = pageRows.map(toStudentCodeVersion);
    const last = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null;

    return c.json({ data, page: { nextCursor } }, 200);
  },
);

/** POST /v1/enrollments/:enrollmentId/attempts — record a learning check attempt (idempotent). */
progressRoutes.post(
  '/v1/enrollments/:enrollmentId/attempts',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, ProblemAttemptCreate);

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: `problem-attempt:${enrollmentId}`,
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const row = await recordProblemAttempt(dbContext(c), {
          enrollmentId,
          problemId: body.problemId,
          snapshotId: body.snapshotId,
          requestId: key,
          outcome: body.outcome,
          practice: body.practice,
          reportedScore: body.reportedScore ?? null,
          durationMs: body.durationMs ?? null,
        });
        return {
          status: row.replayed ? 200 : 201,
          data: toProblemAttempt(row),
        };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

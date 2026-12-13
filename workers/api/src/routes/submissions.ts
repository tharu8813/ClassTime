import { Hono } from 'hono';
import { z } from 'zod';
import {
  SubmissionCreate,
  Uuid,
  WorkspaceSubmissionSort,
  WorkspaceSubmissionStatus,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import {
  getMySubmission,
  getReviewWorkspaceSubmissionDetail,
  getWorkspaceSubmissionDetail,
  getWorkspaceSubmissionManifest,
  listMySubmissions,
  listWorkspaceSubmissions,
  submitSolution,
} from '../db/submissions.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { decodeCursor, encodeCursor, parsePageLimit, parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requireClassroomOwner } from '../middleware/classroom-owner.ts';
import { requireReviewStaff } from '../middleware/review-staff-access.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import {
  toStudentSubmissionDetail,
  toStudentSubmissionSummary,
  toSubmission,
  toSubmissionManifestRef,
  toWorkspaceSubmissionDetail,
  toWorkspaceSubmissionItem,
} from '../services/submissions.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import { opaqueIdToUuid } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';

/**
 * Student & teacher submission routes (LEARNING_SUBMISSION_API_CONTRACT.md §1.1, §1.2).
 */


const OrderCursor = z.strictObject({ order: z.int().min(1) });
/** Keyset over the whole sorted teacher list (see api.list_workspace_submissions): numbers are decimal strings. */
const DECIMAL = /^-?\d{1,20}(\.\d{1,10})?$/;
/** Sort text carries the display name (up to 100 chars, multi-byte), so this cursor may be longer than others. */
const LIST_CURSOR_MAX = 2048;
const ListCursor = z.strictObject({
  k1: z.string().regex(DECIMAL),
  t: z.string().max(600),
  k2: z.string().regex(DECIMAL),
  k3: z.string().regex(DECIMAL),
  id: Uuid,
});

/** Shared routes; review mode is chosen only by isolated app construction. */
export function createSubmissionRoutes(review = false): Hono<AppEnv> {
const submissionRoutes = new Hono<AppEnv>();
const gate = (action:'grade') => review === true ? requireReviewStaff(true,action) : requireClassroomOwner;
/** POST /v1/enrollments/:enrollmentId/submissions — create immutable submission (idempotent). */
submissionRoutes.post(
  '/v1/enrollments/:enrollmentId/submissions',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, SubmissionCreate);

    const manifestRequestId = opaqueIdToUuid(body.manifestObjectId, 'manifestObjectId');
    const childRequestIds = body.childObjectIds
      ? body.childObjectIds.map((id) => opaqueIdToUuid(id, 'childObjectIds'))
      : null;

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: `submission:${enrollmentId}`,
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const row = await submitSolution(dbContext(c), {
          enrollmentId,
          problemId: body.problemId,
          snapshotId: body.snapshotId,
          requestId: key,
          manifestRequestId,
          sha256: body.sha256,
          sizeBytes: body.sizeBytes,
          childRequestIds,
        });
        return {
          status: row.replayed ? 200 : 201,
          data: toSubmission(row),
        };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** GET /v1/enrollments/:enrollmentId/submissions — list student's own submissions (hidden tests excluded). */
submissionRoutes.get(
  '/v1/enrollments/:enrollmentId/submissions',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const rawProblem = c.req.query('problemId');
    const problemId = rawProblem !== undefined ? parseUuidParam(rawProblem, 'problemId') : undefined;
    const limit = parsePageLimit(c.req.query('limit'));
    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor ? decodeCursor(rawCursor, OrderCursor) : undefined;

    const rows = await listMySubmissions(dbContext(c), {
      enrollmentId,
      problemId,
      limit,
      cursorOrder: cursor?.order,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const data = pageRows.map(toStudentSubmissionSummary);
    const last = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? encodeCursor({ order: Number(last.submission_order) }) : null;

    return c.json({ data, page: { nextCursor } }, 200);
  },
);

/** GET /v1/enrollments/:enrollmentId/submissions/:submissionId — student submission detail (hidden tests excluded). */
submissionRoutes.get(
  '/v1/enrollments/:enrollmentId/submissions/:submissionId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const raw = await getMySubmission(dbContext(c), enrollmentId, submissionId);
    if (!raw) {
      throw new ApiError('not_found');
    }
    return c.json({ data: toStudentSubmissionDetail(raw) }, 200);
  },
);

/** GET /v1/workspaces/:wsId/submissions — teacher list of workspace submissions with filters. */
submissionRoutes.get(
  '/v1/workspaces/:wsId/submissions',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const rawProblem = c.req.query('problemId');
    const problemId = rawProblem !== undefined ? parseUuidParam(rawProblem, 'problemId') : undefined;
    const rawEnrollment = c.req.query('enrollmentId');
    const enrollmentId = rawEnrollment !== undefined ? parseUuidParam(rawEnrollment, 'enrollmentId') : undefined;

    const rawStatus = c.req.query('status');
    let status: string | undefined;
    if (rawStatus !== undefined) {
      const parsed = WorkspaceSubmissionStatus.safeParse(rawStatus);
      if (!parsed.success) {
        throw new ApiError('invalid_request', { details: [{ field: 'status', issue: 'invalid_enum' }] });
      }
      status = parsed.data;
    }

    const rawSearch = c.req.query('search');
    if (rawSearch !== undefined && rawSearch.length > 100) {
      throw new ApiError('invalid_request', { details: [{ field: 'search', issue: 'too_long' }] });
    }
    const search = rawSearch?.trim() || undefined;

    const rawSort = c.req.query('sort');
    let sort: WorkspaceSubmissionSort = 'submitted_desc';
    if (rawSort !== undefined) {
      const parsed = WorkspaceSubmissionSort.safeParse(rawSort);
      if (!parsed.success) {
        throw new ApiError('invalid_request', { details: [{ field: 'sort', issue: 'invalid_enum' }] });
      }
      sort = parsed.data;
    }

    const limit = parsePageLimit(c.req.query('limit'));
    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor ? decodeCursor(rawCursor, ListCursor, LIST_CURSOR_MAX) : undefined;

    const rows = await listWorkspaceSubmissions(dbContext(c), {
      workspaceId,
      problemId,
      enrollmentId,
      status,
      search,
      sort,
      limit,
      cursor,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const data = pageRows.map(toWorkspaceSubmissionItem);
    const last = pageRows[pageRows.length - 1];
    let nextCursor: string | null = null;
    if (hasMore && last) {
      nextCursor = encodeCursor({ k1: last.sort_k1, t: last.sort_text, k2: last.sort_k2, k3: last.sort_k3, id: last.sort_id });
    }

    return c.json({ data, page: { nextCursor } }, 200);
  },
);

/** GET /v1/workspaces/:wsId/submissions/:submissionId — teacher submission detail (includes hidden tests). */
submissionRoutes.get(
  '/v1/workspaces/:wsId/submissions/:submissionId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const raw = await (review === true ? getReviewWorkspaceSubmissionDetail : getWorkspaceSubmissionDetail)(dbContext(c), workspaceId, submissionId);
    if (!raw) {
      throw new ApiError('not_found');
    }
    const data = toWorkspaceSubmissionDetail(raw);
    if (review === true) {
      const revision = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).safeParse(raw['gradeRevision']);
      const official = z.object({ submissionId: Uuid, score: z.number().min(0), maxPoints: z.number().min(0), passed: z.boolean() }).nullable().safeParse(raw['gradeCellOfficial']);
      if (!revision.success || !official.success) throw new ApiError('upstream_unavailable');
      return c.json({ data: { ...data, gradeRevision: revision.data, gradeCellOfficial: official.data } }, 200);
    }
    return c.json({ data }, 200);
  },
);

/** GET /v1/workspaces/:wsId/submissions/:submissionId/manifest — teacher download ref for local regrading. */
submissionRoutes.get(
  '/v1/workspaces/:wsId/submissions/:submissionId/manifest',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const row = await getWorkspaceSubmissionManifest(dbContext(c), workspaceId, submissionId);
    if (!row) {
      throw new ApiError('not_found');
    }
    return c.json({ data: toSubmissionManifestRef(row) }, 200);
  },
);

return submissionRoutes;
}

export const submissionRoutes = createSubmissionRoutes();

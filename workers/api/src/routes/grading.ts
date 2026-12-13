import { Hono } from 'hono';
import { z } from 'zod';
import {
  BatchGradingRunCreate,
  BatchGradingRunItem,
  BatchGradingRunResult,
  GradingRunCreate,
  ManualGradeCreate,
  ResubmissionRequestCreate,
  StudentFeedbackCreate,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import {
  closeResubmissionRequest,
  createResubmissionRequest,
  createStudentFeedback,
  getWorkspaceGradebook,
  recordGradingRun,
  recordReviewGradingRun,
  recordManualGrade,
  recordReviewManualGrade,
} from '../db/grading.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requireClassroomOwner } from '../middleware/classroom-owner.ts';
import { requireReviewStaff } from '../middleware/review-staff-access.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import {
  recordGradingRunsBatch,
  toGradingRun,
  toOfficialGradeFromJson,
  toOfficialGradeFromRow,
  toResubmissionRequest,
  toStudentFeedback,
  toWorkspaceGradebook,
} from '../services/grading.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import { opaqueIdToUuid } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';

/**
 * Teacher grading, feedback, resubmission requests, and gradebook routes
 * (LEARNING_SUBMISSION_API_CONTRACT.md §1.2).
 */


/** Shared routes; review mode is chosen only by isolated app construction. */
const GradeRevision = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(value => value.length < 19 || (value.length === 19 && value <= '9223372036854775807'));
const ReviewManualGradeCreate = ManualGradeCreate.extend({ expectedRevision: GradeRevision });
const ReviewGradingRunCreate = GradingRunCreate.extend({ expectedRevision: GradeRevision });
const ReviewBatchGradingRunCreate = BatchGradingRunCreate.extend({
  items: z.array(BatchGradingRunItem.extend({ expectedRevision: GradeRevision })).min(1).max(25),
});

export function createGradingRoutes(review = false): Hono<AppEnv> {
const gradingRoutes = new Hono<AppEnv>();
const gate = (action:'grade') => review === true ? requireReviewStaff(true,action) : requireClassroomOwner;
const operation = (name:string) => review === true ? 'review-multi-teacher:'+name : name;
/** POST /v1/workspaces/:wsId/submissions/:submissionId/grading-runs — record teacher-local grading run. */
gradingRoutes.post(
  '/v1/workspaces/:wsId/submissions/:submissionId/grading-runs',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    if (review === true) {
      const body = await readJsonBody(c, ReviewGradingRunCreate);
      const res = await recordReviewGradingRun(dbContext(c), {
        workspaceId, submissionId, requestId: key,
        outcome: body.outcome, score: body.score, passed: body.passed,
        engineVersion: body.engineVersion,
        detailsRequestId: body.detailsObjectId ? opaqueIdToUuid(body.detailsObjectId, 'detailsObjectId') : null,
        tests: body.tests, recordAsOfficialGrade: body.recordAsOfficialGrade,
        expectedRevision: body.expectedRevision,
      });
      const run = toGradingRun(res['gradingRun'] as Record<string, unknown>);
      const officialGrade = res['officialGrade'] ? toOfficialGradeFromJson(res['officialGrade'] as Record<string, unknown>) : null;
      return c.json({ data: { ...run, officialGrade } }, res['replayed'] === true ? 200 : 201);
    }
    const body = await readJsonBody(c, GradingRunCreate);

    const detailsRequestId = body.detailsObjectId ? opaqueIdToUuid(body.detailsObjectId, 'detailsObjectId') : null;

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: operation(`grading-run:${workspaceId}:${submissionId}`),
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const res = await recordGradingRun(dbContext(c), {
          workspaceId,
          submissionId,
          requestId: key,
          outcome: body.outcome,
          score: body.score,
          passed: body.passed,
          engineVersion: body.engineVersion,
          detailsRequestId,
          tests: body.tests,
          recordAsOfficialGrade: body.recordAsOfficialGrade,
        });
        return {
          status: res['replayed'] === true ? 200 : 201,
          data: toGradingRun(res['gradingRun'] as Record<string, unknown>),
        };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** POST /v1/workspaces/:wsId/grading-runs:batch — record up to 25 grading runs with per-item results. */
gradingRoutes.post(
  '/v1/workspaces/:wsId/grading-runs:batch',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    if (review === true) {
      const body = await readJsonBody(c, ReviewBatchGradingRunCreate);
      // Every item has its own durable request receipt. Do not replay a
      // cached batch response: current permission and payload must be checked
      // per item, including successful retries after a partial failure.
      const results = await recordGradingRunsBatch(dbContext(c), workspaceId, body.items, true);
      return c.json({ data: BatchGradingRunResult.parse({ results }) }, 200);
    }
    const body = await readJsonBody(c, BatchGradingRunCreate);

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: operation(`grading-batch:${workspaceId}`),
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const results = await recordGradingRunsBatch(dbContext(c), workspaceId, body.items);
        return {
          status: 200,
          data: BatchGradingRunResult.parse({ results }),
        };
      },
    );

    return c.json({ data }, status as 200);
  },
);

/** POST /v1/workspaces/:wsId/submissions/:submissionId/grades — manual official grade override. */
gradingRoutes.post(
  '/v1/workspaces/:wsId/submissions/:submissionId/grades',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    if (review === true) {
      const body = await readJsonBody(c, ReviewManualGradeCreate);
      const { row, replayed } = await recordReviewManualGrade(dbContext(c), {
        workspaceId,
        submissionId,
        requestId: key,
        expectedRevision: body.expectedRevision,
        score: body.score,
        passed: body.passed,
        reason: body.reason,
      });
      return c.json({ data: toOfficialGradeFromRow(row) }, replayed ? 200 : 201);
    }

    const body = await readJsonBody(c, ManualGradeCreate);
    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: operation(`manual-grade:${workspaceId}:${submissionId}`),
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const row = await recordManualGrade(dbContext(c), {
          workspaceId,
          submissionId,
          score: body.score,
          passed: body.passed,
          reason: body.reason,
        });
        return { status: 201, data: toOfficialGradeFromRow(row) };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** POST /v1/workspaces/:wsId/submissions/:submissionId/feedback — add submission or line-level feedback. */
gradingRoutes.post(
  '/v1/workspaces/:wsId/submissions/:submissionId/feedback',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, StudentFeedbackCreate);

    if ((body.filePath ?? null) === null && (body.lineStart ?? null) !== null) {
      throw new ApiError('invalid_request', { details: [{ field: 'filePath', issue: 'required_with_line' }] });
    }
    if ((body.filePath ?? null) !== null && (body.lineStart ?? null) === null) {
      throw new ApiError('invalid_request', { details: [{ field: 'lineStart', issue: 'required_with_file' }] });
    }

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: operation(`feedback:${workspaceId}:${submissionId}`),
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const row = await createStudentFeedback(dbContext(c), {
          workspaceId,
          submissionId,
          body: body.body,
          filePath: body.filePath ?? null,
          lineStart: body.lineStart ?? null,
          lineEnd: body.lineEnd ?? null,
        });
        return { status: 201, data: toStudentFeedback(row) };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** POST /v1/workspaces/:wsId/submissions/:submissionId/resubmission-requests — open resubmission request. */
gradingRoutes.post(
  '/v1/workspaces/:wsId/submissions/:submissionId/resubmission-requests',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, ResubmissionRequestCreate);

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: operation(`resubmission-request:${workspaceId}:${submissionId}`),
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const row = await createResubmissionRequest(dbContext(c), {
          workspaceId,
          submissionId,
          message: body.message,
          expiresAt: body.expiresAt ?? null,
        });
        return { status: 201, data: toResubmissionRequest(row) };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** DELETE /v1/workspaces/:wsId/submissions/:submissionId/resubmission-requests/:requestId — close open request. */
gradingRoutes.delete(
  '/v1/workspaces/:wsId/submissions/:submissionId/resubmission-requests/:requestId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const submissionId = parseUuidParam(c.req.param('submissionId'), 'submissionId');
    const requestId = parseUuidParam(c.req.param('requestId'), 'requestId');

    const row = await closeResubmissionRequest(dbContext(c), workspaceId, submissionId, requestId);
    return c.json({ data: toResubmissionRequest(row) }, 200);
  },
);

/** GET /v1/workspaces/:wsId/gradebook — workspace gradebook & per-problem analytics. */
gradingRoutes.get(
  '/v1/workspaces/:wsId/gradebook',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('grade'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const raw = await getWorkspaceGradebook(dbContext(c), workspaceId);
    return c.json({ data: toWorkspaceGradebook(raw) }, 200);
  },
);

return gradingRoutes;
}

export const gradingRoutes = createGradingRoutes();

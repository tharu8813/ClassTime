import { Hono } from 'hono';
import {
  ERROR_MESSAGES_KO,
  LIVE_PRESENCE_HEARTBEAT_SECONDS,
  LIVE_PRESENCE_OFFLINE_AFTER_SECONDS,
  LiveLearningOverview,
  LiveReviewGradeCreate,
  LiveReviewGradeHistory,
  LiveReviewGradeResult,
  LiveStudentDetail,
  MyLiveReviewGradeList,
  StudentPresence,
  StudentPresencePut,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import {
  getLiveLearningOverview,
  getLiveStudentDetail,
  listLiveReviewGrades,
  listMyLiveReviewGrades,
  recordLiveReviewGrade,
  touchStudentPresence,
} from '../db/live-learning.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { readJsonBody } from '../http/body.ts';
import { parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requireClassroomOwner } from '../middleware/classroom-owner.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey } from '../services/idempotency.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';

/**
 * 실시간 학습 현황과 추후 채점 문제의 교사 실시간 채점 (docs/backend/LIVE_LEARNING_MONITOR.md).
 * 학생: presence heartbeat·본인 결과. 교사: 현황·상세·이력·채점. 권한은 DB 함수가 매 요청 다시 판정한다.
 */
export const liveLearningRoutes = new Hono<AppEnv>();

const int = (value: number | string | null | undefined): number => Number(value ?? 0);
const intOrNull = (value: number | string | null | undefined): number | null => (value == null ? null : Number(value));
const idOrNull = (value: number | string | null | undefined): string | null => (value == null ? null : String(value));
const tsOrNull = (value: string | null | undefined): string | null => (value ? isoTimestamp(value) : null);

/** PUT /v1/enrollments/:enrollmentId/presence — 학생 접속 heartbeat·문제 이동·종료 정리. */
liveLearningRoutes.put(
  '/v1/enrollments/:enrollmentId/presence',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const body = await readJsonBody(c, StudentPresencePut);
    const row = await touchStudentPresence(dbContext(c), {
      enrollmentId,
      sessionId: body.sessionId,
      problemId: body.problemId ?? null,
      closing: body.closing === true,
    });
    const data = StudentPresence.parse({
      accepted: row.accepted,
      otherSessionActive: row.other_session_active,
      lastSeenAt: isoTimestamp(row.last_seen_at),
      heartbeatSeconds: int(row.heartbeat_seconds) || LIVE_PRESENCE_HEARTBEAT_SECONDS,
      offlineAfterSeconds: int(row.offline_after_seconds) || LIVE_PRESENCE_OFFLINE_AFTER_SECONDS,
      latestLiveGradeId: idOrNull(row.latest_live_grade_id),
    });
    return c.json({ data }, 200);
  },
);

/** GET /v1/enrollments/:enrollmentId/live-grades — 학생 본인 문제별 최신 실시간 채점 결과. */
liveLearningRoutes.get(
  '/v1/enrollments/:enrollmentId/live-grades',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const rows = await listMyLiveReviewGrades(dbContext(c), enrollmentId);
    const data = MyLiveReviewGradeList.parse({
      enrollmentId,
      items: rows.map((row) => ({
        problemId: row.problem_id,
        gradeId: String(row.grade_id),
        passed: row.passed,
        score: Number(row.score),
        maxPoints: Number(row.max_points),
        reason: row.reason ?? '',
        feedback: row.feedback ?? '',
        reviewedRevision: int(row.reviewed_revision),
        currentRevision: intOrNull(row.current_revision),
        recordedAt: isoTimestamp(row.recorded_at),
      })),
    });
    return c.json({ data }, 200);
  },
);

/** GET /v1/workspaces/:wsId/live-learning — 교사 실시간 학습 현황(학생 목록). */
liveLearningRoutes.get(
  '/v1/workspaces/:wsId/live-learning',
  requireAuth({ liveSession: true }),
  userRateLimit,
  requireClassroomOwner,
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const rows = await getLiveLearningOverview(dbContext(c), workspaceId);
    const data = LiveLearningOverview.parse({
      workspaceId,
      serverTime: rows[0]?.server_time ? isoTimestamp(rows[0].server_time) : new Date().toISOString(),
      heartbeatSeconds: LIVE_PRESENCE_HEARTBEAT_SECONDS,
      offlineAfterSeconds: LIVE_PRESENCE_OFFLINE_AFTER_SECONDS,
      items: rows.map((row) => ({
        enrollmentId: row.enrollment_id,
        studentDisplayName: row.student_display_name ?? '',
        enrollmentStatus: row.enrollment_status,
        online: row.online === true,
        lastSeenAt: tsOrNull(row.last_seen_at),
        connectedAt: tsOrNull(row.connected_at),
        currentProblemId: row.current_problem_id,
        totalProblems: int(row.total_problems),
        startedProblems: int(row.started_problems),
        completedProblems: int(row.completed_problems),
        correctProblems: int(row.correct_problems),
        incorrectProblems: int(row.incorrect_problems),
        pendingReviewProblems: int(row.pending_review_problems),
        lastDraftSyncedAt: tsOrNull(row.last_draft_synced_at),
      })),
    });
    return c.json({ data }, 200);
  },
);

/** GET /v1/workspaces/:wsId/live-learning/:enrollmentId — 학생 상세(문제별 진행·초안 포인터·결과). */
liveLearningRoutes.get(
  '/v1/workspaces/:wsId/live-learning/:enrollmentId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  requireClassroomOwner,
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const rows = await getLiveStudentDetail(dbContext(c), workspaceId, enrollmentId);
    const data = LiveStudentDetail.parse({
      workspaceId,
      enrollmentId,
      items: rows.map((row) => ({
        problemId: row.problem_id,
        deferredGrading: row.deferred_grading === true,
        state: row.learning_state,
        draftRevision: intOrNull(row.draft_revision),
        draftObjectId: row.draft_object_request_id ? uuidToOpaqueId(row.draft_object_request_id) : null,
        draftSha256: row.draft_sha256,
        draftSizeBytes: intOrNull(row.draft_size_bytes),
        draftUpdatedAt: tsOrNull(row.draft_updated_at),
        attempts: int(row.attempts),
        countedAttempts: int(row.counted_attempts),
        maxPoints: Number(row.max_points),
        officialScore: row.official_score == null ? null : Number(row.official_score),
        officialPassed: row.official_passed,
        liveGrade: row.live_grade_id == null ? null : {
          gradeId: String(row.live_grade_id),
          passed: row.live_passed === true,
          score: Number(row.live_score),
          maxPoints: Number(row.live_max_points),
          reason: row.live_reason ?? '',
          feedback: row.live_feedback ?? '',
          reviewedRevision: int(row.live_reviewed_revision),
          recordedAt: isoTimestamp(row.live_recorded_at!),
        },
        liveGradeCount: int(row.live_grade_count),
      })),
    });
    return c.json({ data }, 200);
  },
);

/** GET /v1/workspaces/:wsId/live-learning/:enrollmentId/problems/:problemId/grades — 채점 이력. */
liveLearningRoutes.get(
  '/v1/workspaces/:wsId/live-learning/:enrollmentId/problems/:problemId/grades',
  requireAuth({ liveSession: true }),
  userRateLimit,
  requireClassroomOwner,
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
    const rows = await listLiveReviewGrades(dbContext(c), { workspaceId, enrollmentId, problemId });
    const data = LiveReviewGradeHistory.parse({
      problemId,
      items: rows.map((row) => ({
        gradeId: String(row.grade_id),
        supersedesGradeId: idOrNull(row.supersedes_grade_id),
        passed: row.passed,
        score: Number(row.score),
        maxPoints: Number(row.max_points),
        reason: row.reason ?? '',
        feedback: row.feedback ?? '',
        reviewedRevision: int(row.reviewed_revision),
        reviewObjectId: row.review_object_request_id ? uuidToOpaqueId(row.review_object_request_id) : null,
        reviewSha256: row.review_object_request_id ? row.review_sha256 : null,
        recordedByName: row.recorded_by_name ?? '',
        recordedAt: isoTimestamp(row.recorded_at),
      })),
    });
    return c.json({ data }, 200);
  },
);

/** POST /v1/workspaces/:wsId/live-learning/:enrollmentId/problems/:problemId/grades — 정답·오답·점수 기록(수정은 새 이력). */
liveLearningRoutes.post(
  '/v1/workspaces/:wsId/live-learning/:enrollmentId/problems/:problemId/grades',
  requireAuth({ liveSession: true }),
  userRateLimit,
  requireClassroomOwner,
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const enrollmentId = parseUuidParam(c.req.param('enrollmentId'), 'enrollmentId');
    const problemId = parseUuidParam(c.req.param('problemId'), 'problemId');
    // 멱등 키는 DB의 request_id(unique)로 영속 보관된다. 같은 키 재전송은 같은 결과를 돌려준다.
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, LiveReviewGradeCreate);
    const row = await recordLiveReviewGrade(dbContext(c), {
      workspaceId,
      enrollmentId,
      problemId,
      requestId: key,
      expectedDraftRevision: body.expectedDraftRevision,
      expectedPreviousGradeId: body.expectedPreviousGradeId,
      passed: body.passed,
      score: body.score ?? null,
      reason: body.reason ?? '',
      feedback: body.feedback ?? '',
    });
    if (row.code === 'stale_revision' || row.code === 'grade_conflict') {
      return c.json({
        error: {
          code: 'revision_conflict',
          message: ERROR_MESSAGES_KO.revision_conflict,
          requestId: c.get('requestId'),
          details: [{
            issue: row.code,
            currentRevision: intOrNull(row.current_revision),
            currentGradeId: idOrNull(row.current_grade_id),
          }],
        },
      }, 409);
    }
    const data = LiveReviewGradeResult.parse({
      replayed: row.code === 'replayed',
      grade: {
        gradeId: String(row.grade_id),
        passed: row.passed === true,
        score: Number(row.score),
        maxPoints: Number(row.max_points),
        reason: body.reason ?? '',
        feedback: body.feedback ?? '',
        reviewedRevision: int(row.reviewed_revision),
        recordedAt: isoTimestamp(row.recorded_at!),
      },
    });
    return c.json({ data }, row.code === 'replayed' ? 200 : 201);
  },
);

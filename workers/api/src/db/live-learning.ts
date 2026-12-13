import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/** 실시간 학습 현황 RPC (마이그레이션 20261214090000). 모든 권한 판정은 DB 함수 안에서 한다. */

export interface PresenceRow {
  accepted: boolean;
  other_session_active: boolean;
  last_seen_at: string;
  heartbeat_seconds: number;
  offline_after_seconds: number;
  latest_live_grade_id: number | string | null;
}

export interface MyLiveGradeRow {
  problem_id: string;
  grade_id: number | string;
  passed: boolean;
  score: number | string;
  max_points: number | string;
  reason: string;
  feedback: string;
  reviewed_revision: number | string;
  current_revision: number | string | null;
  recorded_at: string;
}

export interface LiveOverviewRow {
  enrollment_id: string;
  student_display_name: string;
  enrollment_status: 'active' | 'blocked';
  online: boolean;
  last_seen_at: string | null;
  connected_at: string | null;
  current_problem_id: string | null;
  total_problems: number | string;
  started_problems: number | string;
  completed_problems: number | string;
  correct_problems: number | string;
  incorrect_problems: number | string;
  pending_review_problems: number | string;
  last_draft_synced_at: string | null;
  server_time: string;
}

export interface LiveDetailRow {
  problem_id: string;
  deferred_grading: boolean;
  learning_state: 'not_started' | 'in_progress' | 'locally_passed' | 'completed';
  draft_revision: number | string | null;
  draft_object_request_id: string | null;
  draft_sha256: string | null;
  draft_size_bytes: number | string | null;
  draft_updated_at: string | null;
  attempts: number | string;
  counted_attempts: number | string;
  max_points: number | string;
  official_score: number | string | null;
  official_passed: boolean | null;
  live_grade_id: number | string | null;
  live_passed: boolean | null;
  live_score: number | string | null;
  live_max_points: number | string | null;
  live_reason: string | null;
  live_feedback: string | null;
  live_reviewed_revision: number | string | null;
  live_recorded_at: string | null;
  live_grade_count: number | string;
}

export interface LiveHistoryRow {
  grade_id: number | string;
  supersedes_grade_id: number | string | null;
  passed: boolean;
  score: number | string;
  max_points: number | string;
  reason: string;
  feedback: string;
  reviewed_revision: number | string;
  review_object_request_id: string | null;
  review_sha256: string | null;
  recorded_by_name: string;
  recorded_at: string;
}

export interface RecordLiveGradeRow {
  code: 'recorded' | 'replayed' | 'stale_revision' | 'grade_conflict';
  grade_id: number | string | null;
  passed: boolean | null;
  score: number | string | null;
  max_points: number | string | null;
  reviewed_revision: number | string | null;
  current_revision: number | string | null;
  current_grade_id: number | string | null;
  recorded_at: string | null;
}

export async function touchStudentPresence(ctx: DbContext, input: {
  enrollmentId: string; sessionId: string; problemId: string | null; closing: boolean;
}): Promise<PresenceRow> {
  const rows = await privilegedDb(ctx).rpc<PresenceRow[]>('touch_student_presence', {
    p_actor_id: ctx.actorId,
    p_enrollment_id: input.enrollmentId,
    p_session_id: input.sessionId,
    p_problem_id: input.problemId,
    p_closing: input.closing,
  }, { schema: 'api', readOnly: false });
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('touch_student_presence returned no row');
  return rows[0]!;
}

export async function listMyLiveReviewGrades(ctx: DbContext, enrollmentId: string): Promise<MyLiveGradeRow[]> {
  return privilegedDb(ctx).rpc<MyLiveGradeRow[]>('list_my_live_review_grades', {
    p_actor_id: ctx.actorId,
    p_enrollment_id: enrollmentId,
  }, { schema: 'api', readOnly: true });
}

export async function getLiveLearningOverview(ctx: DbContext, workspaceId: string): Promise<LiveOverviewRow[]> {
  return privilegedDb(ctx).rpc<LiveOverviewRow[]>('get_live_learning_overview', {
    p_actor_id: ctx.actorId,
    p_workspace_id: workspaceId,
  }, { schema: 'api', readOnly: true });
}

export async function getLiveStudentDetail(ctx: DbContext, workspaceId: string, enrollmentId: string): Promise<LiveDetailRow[]> {
  return privilegedDb(ctx).rpc<LiveDetailRow[]>('get_live_student_detail', {
    p_actor_id: ctx.actorId,
    p_workspace_id: workspaceId,
    p_enrollment_id: enrollmentId,
  }, { schema: 'api', readOnly: true });
}

export async function listLiveReviewGrades(ctx: DbContext, input: {
  workspaceId: string; enrollmentId: string; problemId: string;
}): Promise<LiveHistoryRow[]> {
  return privilegedDb(ctx).rpc<LiveHistoryRow[]>('list_live_review_grades', {
    p_actor_id: ctx.actorId,
    p_workspace_id: input.workspaceId,
    p_enrollment_id: input.enrollmentId,
    p_problem_id: input.problemId,
  }, { schema: 'api', readOnly: true });
}

export async function recordLiveReviewGrade(ctx: DbContext, input: {
  workspaceId: string; enrollmentId: string; problemId: string; requestId: string;
  expectedDraftRevision: number; expectedPreviousGradeId: string | null;
  passed: boolean; score: number | null; reason: string; feedback: string;
}): Promise<RecordLiveGradeRow> {
  const rows = await privilegedDb(ctx).rpc<RecordLiveGradeRow[]>('record_live_review_grade', {
    p_actor_id: ctx.actorId,
    p_workspace_id: input.workspaceId,
    p_enrollment_id: input.enrollmentId,
    p_problem_id: input.problemId,
    p_request_id: input.requestId,
    p_expected_draft_revision: input.expectedDraftRevision,
    p_expected_previous_grade_id: input.expectedPreviousGradeId,
    p_passed: input.passed,
    p_score: input.score,
    p_reason: input.reason,
    p_feedback: input.feedback,
  }, { schema: 'api', readOnly: false });
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('record_live_review_grade returned no row');
  return rows[0]!;
}

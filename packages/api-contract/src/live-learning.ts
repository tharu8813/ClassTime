import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';
import { LearningState } from './learning.ts';
import { OpaqueId, Sha256 } from './storage.ts';

/**
 * 실시간 학습 현황과 추후 채점(deferredGrading) 문제의 교사 실시간 채점
 * (docs/backend/LIVE_LEARNING_MONITOR.md, 마이그레이션 20261214090000).
 */

/** 학생 heartbeat 간격과 오프라인 판정 TTL(초). 서버가 응답으로 알려 주며 클라이언트 기본값도 같다. */
export const LIVE_PRESENCE_HEARTBEAT_SECONDS = 25;
export const LIVE_PRESENCE_OFFLINE_AFTER_SECONDS = 75;

/** `PUT /v1/enrollments/{enrollmentId}/presence` 요청. closing=true이면 이 세션의 접속 상태만 정리한다. */
export const StudentPresencePut = z.strictObject({
  sessionId: Uuid,
  problemId: Uuid.nullable().optional(),
  closing: z.boolean().optional(),
});
export type StudentPresencePut = z.infer<typeof StudentPresencePut>;

export const StudentPresence = z.object({
  accepted: z.boolean(),
  otherSessionActive: z.boolean(),
  lastSeenAt: Timestamp,
  heartbeatSeconds: z.int().min(1),
  offlineAfterSeconds: z.int().min(1),
  /** 본인 실시간 채점 결과의 최신 ID. 바뀌었을 때만 live-grades를 다시 받는다. */
  latestLiveGradeId: z.string().regex(/^[1-9][0-9]{0,18}$/).nullable(),
});
export type StudentPresence = z.infer<typeof StudentPresence>;

/** 학생 본인 문제별 최신 실시간 채점 결과. 교사 신원·채점 이력·비공개 테스트는 포함하지 않는다. */
export const MyLiveReviewGrade = z.object({
  problemId: Uuid,
  gradeId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  passed: z.boolean(),
  score: z.number().min(0),
  maxPoints: z.number().positive(),
  reason: z.string(),
  feedback: z.string(),
  reviewedRevision: z.int().min(1),
  currentRevision: z.int().min(1).nullable(),
  recordedAt: Timestamp,
});
export type MyLiveReviewGrade = z.infer<typeof MyLiveReviewGrade>;

export const MyLiveReviewGradeList = z.object({
  enrollmentId: Uuid,
  items: z.array(MyLiveReviewGrade),
});
export type MyLiveReviewGradeList = z.infer<typeof MyLiveReviewGradeList>;

export const LiveLearningStudent = z.object({
  enrollmentId: Uuid,
  studentDisplayName: z.string(),
  enrollmentStatus: z.enum(['active', 'blocked']),
  online: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
  connectedAt: Timestamp.nullable(),
  currentProblemId: Uuid.nullable(),
  totalProblems: z.int().min(0),
  startedProblems: z.int().min(0),
  completedProblems: z.int().min(0),
  correctProblems: z.int().min(0),
  incorrectProblems: z.int().min(0),
  pendingReviewProblems: z.int().min(0),
  lastDraftSyncedAt: Timestamp.nullable(),
});
export type LiveLearningStudent = z.infer<typeof LiveLearningStudent>;

export const LiveLearningOverview = z.object({
  workspaceId: Uuid,
  serverTime: Timestamp,
  heartbeatSeconds: z.int().min(1),
  offlineAfterSeconds: z.int().min(1),
  items: z.array(LiveLearningStudent),
});
export type LiveLearningOverview = z.infer<typeof LiveLearningOverview>;

export const LiveReviewGradeSummary = z.object({
  gradeId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  passed: z.boolean(),
  score: z.number().min(0),
  maxPoints: z.number().positive(),
  reason: z.string(),
  feedback: z.string(),
  reviewedRevision: z.int().min(1),
  recordedAt: Timestamp,
});
export type LiveReviewGradeSummary = z.infer<typeof LiveReviewGradeSummary>;

export const LiveStudentProblem = z.object({
  problemId: Uuid,
  deferredGrading: z.boolean(),
  state: LearningState,
  draftRevision: z.int().min(1).nullable(),
  draftObjectId: OpaqueId.nullable(),
  draftSha256: Sha256.nullable(),
  draftSizeBytes: z.int().min(0).nullable(),
  draftUpdatedAt: Timestamp.nullable(),
  attempts: z.int().min(0),
  countedAttempts: z.int().min(0),
  maxPoints: z.number().positive(),
  officialScore: z.number().min(0).nullable(),
  officialPassed: z.boolean().nullable(),
  liveGrade: LiveReviewGradeSummary.nullable(),
  liveGradeCount: z.int().min(0),
});
export type LiveStudentProblem = z.infer<typeof LiveStudentProblem>;

export const LiveStudentDetail = z.object({
  workspaceId: Uuid,
  enrollmentId: Uuid,
  items: z.array(LiveStudentProblem),
});
export type LiveStudentDetail = z.infer<typeof LiveStudentDetail>;

export const LiveReviewGradeHistoryItem = LiveReviewGradeSummary.extend({
  supersedesGradeId: z.string().regex(/^[1-9][0-9]{0,18}$/).nullable(),
  /** 채점 시점 리비전의 불변 초안 manifest 객체. 이후 학생 코드가 바뀌어도 이 객체로 그 시점 코드를 다시 연다. */
  reviewObjectId: OpaqueId.nullable(),
  reviewSha256: Sha256.nullable(),
  recordedByName: z.string(),
});
export type LiveReviewGradeHistoryItem = z.infer<typeof LiveReviewGradeHistoryItem>;

export const LiveReviewGradeHistory = z.object({
  problemId: Uuid,
  items: z.array(LiveReviewGradeHistoryItem),
});
export type LiveReviewGradeHistory = z.infer<typeof LiveReviewGradeHistory>;

/**
 * `POST .../live-learning/{enrollmentId}/problems/{problemId}/grades` 요청.
 * expectedDraftRevision: 교사가 화면에서 확인한 초안 리비전. expectedPreviousGradeId: 화면에 보이던 최신 결과(없으면 null).
 * score를 생략하면 정답은 만점, 오답은 0점.
 */
export const LiveReviewGradeCreate = z.strictObject({
  expectedDraftRevision: z.int().min(1),
  expectedPreviousGradeId: z.string().regex(/^[1-9][0-9]{0,18}$/).nullable(),
  passed: z.boolean(),
  score: z.number().min(0).max(10000).nullable().optional(),
  reason: z.string().max(2000).optional(),
  feedback: z.string().max(20000).optional(),
});
export type LiveReviewGradeCreate = z.infer<typeof LiveReviewGradeCreate>;

export const LiveReviewGradeResult = z.object({
  replayed: z.boolean(),
  grade: LiveReviewGradeSummary,
});
export type LiveReviewGradeResult = z.infer<typeof LiveReviewGradeResult>;

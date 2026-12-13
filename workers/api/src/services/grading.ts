import {
  BatchGradingRunItem,
  BatchGradingRunItemResult,
  GradingRun,
  OfficialGrade,
  ResubmissionRequest,
  StudentFeedback,
  WorkspaceGradebook,
} from '../../../../packages/api-contract/src/index.ts';
import type { DbContext } from '../db/context.ts';
import {
  recordGradingRun,
  recordReviewGradingRun,
  type ManualGradeRow,
  type ResubmissionRequestRow,
  type StudentFeedbackRow,
} from '../db/grading.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError, isApiError } from '../errors.ts';
import { opaqueIdToUuid, uuidToOpaqueId } from '../storage/opaque-id.ts';

export function toGradingRun(raw: Record<string, unknown>): GradingRun {
  const tests = Array.isArray(raw['tests']) ? raw['tests'] : [];
  return GradingRun.parse({
    id: raw['id'],
    submissionId: raw['submissionId'],
    source: raw['source'],
    graderUserId: raw['graderUserId'] ?? null,
    outcome: raw['outcome'],
    score: raw['score'] === null || raw['score'] === undefined ? null : Number(raw['score']),
    passed: raw['passed'] ?? null,
    engineVersion: raw['engineVersion'],
    detailsObjectId: raw['detailsRequestId'] ? uuidToOpaqueId(String(raw['detailsRequestId'])) : null,
    gradedAt: isoTimestamp(String(raw['gradedAt'])),
    tests: tests.map((t) => {
      const test = t as Record<string, unknown>;
      return {
        testRef: String(test['testRef']),
        visibility: test['visibility'],
        outcome: test['outcome'],
        earnedPoints: Number(test['earnedPoints']),
        maxPoints: Number(test['maxPoints']),
        durationMs: test['durationMs'] === null || test['durationMs'] === undefined ? null : Number(test['durationMs']),
      };
    }),
  });
}

export function toOfficialGradeFromJson(raw: Record<string, unknown>): OfficialGrade {
  return OfficialGrade.parse({
    id: Number(raw['id']),
    submissionId: raw['submissionId'],
    gradingRunId: raw['gradingRunId'] ?? null,
    source: raw['source'],
    recordedBy: raw['recordedBy'],
    score: Number(raw['score']),
    maxPoints: Number(raw['maxPoints']),
    passed: raw['passed'],
    reason: String(raw['reason'] ?? ''),
    recordedAt: isoTimestamp(String(raw['recordedAt'])),
  });
}

export function toOfficialGradeFromRow(row: ManualGradeRow): OfficialGrade {
  return OfficialGrade.parse({
    id: Number(row.id),
    submissionId: row.submission_id,
    gradingRunId: row.grading_run_id,
    source: row.source,
    recordedBy: row.recorded_by,
    score: Number(row.score),
    maxPoints: Number(row.max_points),
    passed: row.passed,
    reason: row.reason,
    recordedAt: isoTimestamp(row.recorded_at),
  });
}

export function toStudentFeedback(row: StudentFeedbackRow): StudentFeedback {
  return StudentFeedback.parse({
    id: row.id,
    submissionId: row.submission_id,
    authorId: row.author_id,
    body: row.body,
    filePath: row.file_path,
    lineStart: row.line_start,
    lineEnd: row.line_end,
    createdAt: isoTimestamp(row.created_at),
  });
}

export function toResubmissionRequest(row: ResubmissionRequestRow): ResubmissionRequest {
  return ResubmissionRequest.parse({
    id: row.id,
    submissionId: row.submission_id,
    requestedBy: row.requested_by,
    message: row.message,
    requestedAt: isoTimestamp(row.requested_at),
    expiresAt: row.expires_at ? isoTimestamp(row.expires_at) : null,
    fulfilledBy: row.fulfilled_by,
    closedAt: row.closed_at ? isoTimestamp(row.closed_at) : null,
  });
}

export function toWorkspaceGradebook(raw: Record<string, unknown>): WorkspaceGradebook {
  return WorkspaceGradebook.parse({
    workspaceId: raw['workspaceId'],
    students: Array.isArray(raw['students']) ? raw['students'] : [],
    problemStats: Array.isArray(raw['problemStats']) ? raw['problemStats'] : [],
  });
}

export async function recordGradingRunsBatch(
  ctx: DbContext,
  workspaceId: string,
  items: readonly (BatchGradingRunItem & { expectedRevision?: string })[],
  review = false,
): Promise<BatchGradingRunItemResult[]> {
  const results: BatchGradingRunItemResult[] = [];

  for (const item of items) {
    try {
      const detailsRequestId = item.detailsObjectId ? opaqueIdToUuid(item.detailsObjectId, 'detailsObjectId') : null;
      const input = {
        workspaceId,
        submissionId: item.submissionId,
        requestId: item.requestId,
        outcome: item.outcome,
        score: item.score,
        passed: item.passed,
        engineVersion: item.engineVersion,
        detailsRequestId,
        tests: item.tests,
        recordAsOfficialGrade: item.recordAsOfficialGrade,
      };
      if (review && item.expectedRevision === undefined) throw new ApiError('invalid_request');
      const res = review
        ? await recordReviewGradingRun(ctx, { ...input, expectedRevision: item.expectedRevision! })
        : await recordGradingRun(ctx, input);

      const gradingRun = toGradingRun(res['gradingRun'] as Record<string, unknown>);
      const officialGrade = res['officialGrade']
        ? toOfficialGradeFromJson(res['officialGrade'] as Record<string, unknown>)
        : null;

      results.push({
        submissionId: item.submissionId,
        ok: true,
        gradingRun,
        officialGrade,
      });
    } catch (error) {
      if (isApiError(error)) {
        results.push({
          submissionId: item.submissionId,
          ok: false,
          error: {
            code: error.code,
            message: error.userMessage,
          },
        });
      } else {
        results.push({
          submissionId: item.submissionId,
          ok: false,
          error: {
            code: 'internal',
            message: '채점 결과를 기록하는 중 문제가 생겼습니다.',
          },
        });
      }
    }
  }

  return results;
}

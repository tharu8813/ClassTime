import {
  OfficialGradeSummary,
  StudentSubmissionDetail,
  StudentSubmissionSummary,
  Submission,
  SubmissionManifestRef,
  WorkspaceSubmissionDetail,
  WorkspaceSubmissionItem,
} from '../../../../packages/api-contract/src/index.ts';
import type {
  MySubmissionRow,
  SubmissionManifestRefRow,
  SubmitRow,
  WorkspaceSubmissionRow,
} from '../db/submissions.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';

function toOfficialGradeSummary(raw: {
  gradeId: number | string;
  score: number | string;
  maxPoints: number | string;
  passed: boolean;
  source: 'manual' | 'verified_run';
  recordedAt: string;
}): OfficialGradeSummary {
  return OfficialGradeSummary.parse({
    gradeId: Number(raw.gradeId),
    score: Number(raw.score),
    maxPoints: Number(raw.maxPoints),
    passed: raw.passed,
    source: raw.source,
    recordedAt: isoTimestamp(raw.recordedAt),
  });
}

export function toSubmission(row: SubmitRow): Submission {
  return Submission.parse({
    id: row.id,
    problemId: row.problem_id,
    snapshotId: row.snapshot_id,
    submittedAt: isoTimestamp(row.submitted_at),
    order: Number(row.submission_order),
    manifestObjectId: uuidToOpaqueId(row.manifest_request_id),
    officialGrade:
      row.official_grade_id !== null &&
      row.official_score !== null &&
      row.official_max_points !== null &&
      row.official_passed !== null &&
      row.official_source !== null &&
      row.official_recorded_at !== null
        ? toOfficialGradeSummary({
            gradeId: row.official_grade_id,
            score: row.official_score,
            maxPoints: row.official_max_points,
            passed: row.official_passed,
            source: row.official_source,
            recordedAt: row.official_recorded_at,
          })
        : null,
  });
}

export function toStudentSubmissionSummary(row: MySubmissionRow): StudentSubmissionSummary {
  return StudentSubmissionSummary.parse({
    id: row.id,
    problemId: row.problem_id,
    snapshotId: row.snapshot_id,
    submittedAt: isoTimestamp(row.submitted_at),
    order: Number(row.submission_order),
    manifestObjectId: uuidToOpaqueId(row.manifest_request_id),
    officialGrade:
      row.official_grade_id !== null &&
      row.official_score !== null &&
      row.official_max_points !== null &&
      row.official_passed !== null &&
      row.official_source !== null &&
      row.official_recorded_at !== null
        ? toOfficialGradeSummary({
            gradeId: row.official_grade_id,
            score: row.official_score,
            maxPoints: row.official_max_points,
            passed: row.official_passed,
            source: row.official_source,
            recordedAt: row.official_recorded_at,
          })
        : null,
    feedbackCount: Number(row.feedback_count),
    hasOpenResubmissionRequest: row.has_open_resubmission_request,
  });
}

export function toStudentSubmissionDetail(raw: Record<string, unknown>): StudentSubmissionDetail {
  const officialRaw = raw['officialGrade'] as Record<string, unknown> | null;
  const publicTests = Array.isArray(raw['publicTests']) ? raw['publicTests'] : [];
  const feedback = Array.isArray(raw['feedback']) ? raw['feedback'] : [];
  const resubmissions = Array.isArray(raw['resubmissionRequests']) ? raw['resubmissionRequests'] : [];

  return StudentSubmissionDetail.parse({
    id: raw['id'],
    enrollmentId: raw['enrollmentId'],
    workspaceId: raw['workspaceId'],
    problemId: raw['problemId'],
    snapshotId: raw['snapshotId'],
    submittedAt: isoTimestamp(String(raw['submittedAt'])),
    order: Number(raw['order']),
    manifestObjectId: uuidToOpaqueId(String(raw['manifestRequestId'])),
    sha256: raw['sha256'],
    sizeBytes: Number(raw['sizeBytes']),
    officialGrade: officialRaw
      ? toOfficialGradeSummary({
          gradeId: officialRaw['gradeId'] as number | string,
          score: officialRaw['score'] as number | string,
          maxPoints: officialRaw['maxPoints'] as number | string,
          passed: officialRaw['passed'] as boolean,
          source: officialRaw['source'] as 'manual' | 'verified_run',
          recordedAt: String(officialRaw['recordedAt']),
        })
      : null,
    publicTests: publicTests.map((t) => {
      const item = t as Record<string, unknown>;
      return {
        testRef: String(item['testRef']),
        outcome: item['outcome'],
        earnedPoints: Number(item['earnedPoints']),
        maxPoints: Number(item['maxPoints']),
        durationMs: item['durationMs'] === null || item['durationMs'] === undefined ? null : Number(item['durationMs']),
      };
    }),
    feedback: feedback.map((f) => {
      const item = f as Record<string, unknown>;
      return {
        id: item['id'],
        submissionId: raw['id'],
        authorId: item['authorId'],
        body: item['body'],
        filePath: item['filePath'] ?? null,
        lineStart: item['lineStart'] === null || item['lineStart'] === undefined ? null : Number(item['lineStart']),
        lineEnd: item['lineEnd'] === null || item['lineEnd'] === undefined ? null : Number(item['lineEnd']),
        createdAt: isoTimestamp(String(item['createdAt'])),
      };
    }),
    resubmissionRequests: resubmissions.map((rr) => {
      const item = rr as Record<string, unknown>;
      return {
        id: item['id'],
        submissionId: raw['id'],
        requestedBy: (item['requestedBy'] as string | null | undefined) ?? null,
        message: String(item['message'] ?? ''),
        requestedAt: isoTimestamp(String(item['requestedAt'])),
        expiresAt: item['expiresAt'] ? isoTimestamp(String(item['expiresAt'])) : null,
        fulfilledBy: item['fulfilledBy'] ?? null,
        closedAt: item['closedAt'] ? isoTimestamp(String(item['closedAt'])) : null,
      };
    }),
  });
}

export function toWorkspaceSubmissionItem(row: WorkspaceSubmissionRow): WorkspaceSubmissionItem {
  return WorkspaceSubmissionItem.parse({
    enrollmentId: row.enrollment_id,
    studentId: row.student_id,
    studentDisplayName: row.student_display_name,
    problemId: row.problem_id,
    submissionId: row.submission_id,
    snapshotId: row.snapshot_id,
    submittedAt: row.submitted_at ? isoTimestamp(row.submitted_at) : null,
    order: row.submission_order === null ? null : Number(row.submission_order),
    status: row.status,
    officialScore: row.official_score === null ? null : Number(row.official_score),
    maxPoints: Number(row.max_points),
    officialPassed: row.official_passed,
    hasOpenResubmissionRequest: row.has_open_resubmission_request,
    isLate: row.is_late === true,
    feedbackCount: Number(row.feedback_count ?? 0),
  });
}

export function toWorkspaceSubmissionDetail(raw: Record<string, unknown>): WorkspaceSubmissionDetail {
  const officialRaw = raw['officialGrade'] as Record<string, unknown> | null;
  const runs = Array.isArray(raw['gradingRuns']) ? raw['gradingRuns'] : [];
  const grades = Array.isArray(raw['grades']) ? raw['grades'] : [];
  const feedback = Array.isArray(raw['feedback']) ? raw['feedback'] : [];
  const resubmissions = Array.isArray(raw['resubmissionRequests']) ? raw['resubmissionRequests'] : [];

  return WorkspaceSubmissionDetail.parse({
    id: raw['id'],
    workspaceId: raw['workspaceId'],
    enrollmentId: raw['enrollmentId'],
    studentId: raw['studentId'],
    studentDisplayName: raw['studentDisplayName'],
    problemId: raw['problemId'],
    snapshotId: raw['snapshotId'],
    gradingVersion: Number(raw['gradingVersion']),
    maxPoints: Number(raw['maxPoints']),
    submittedAt: isoTimestamp(String(raw['submittedAt'])),
    order: Number(raw['order']),
    manifestObjectId: uuidToOpaqueId(String(raw['manifestRequestId'])),
    sha256: raw['sha256'],
    sizeBytes: Number(raw['sizeBytes']),
    dueAt: raw['dueAt'] ? isoTimestamp(String(raw['dueAt'])) : null,
    isLate: raw['isLate'] === true,
    officialGrade: officialRaw
      ? toOfficialGradeSummary({
          gradeId: officialRaw['gradeId'] as number | string,
          score: officialRaw['score'] as number | string,
          maxPoints: officialRaw['maxPoints'] as number | string,
          passed: officialRaw['passed'] as boolean,
          source: officialRaw['source'] as 'manual' | 'verified_run',
          recordedAt: String(officialRaw['recordedAt']),
        })
      : null,
    gradingRuns: runs.map((r) => {
      const item = r as Record<string, unknown>;
      const tests = Array.isArray(item['tests']) ? item['tests'] : [];
      return {
        id: item['id'],
        submissionId: raw['id'],
        source: item['source'],
        graderUserId: item['graderUserId'] ?? null,
        outcome: item['outcome'],
        score: item['score'] === null || item['score'] === undefined ? null : Number(item['score']),
        passed: item['passed'] ?? null,
        engineVersion: item['engineVersion'],
        detailsObjectId: item['detailsRequestId'] ? uuidToOpaqueId(String(item['detailsRequestId'])) : null,
        gradedAt: isoTimestamp(String(item['gradedAt'])),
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
      };
    }),
    grades: grades.map((g) => {
      const item = g as Record<string, unknown>;
      return {
        id: Number(item['id']),
        submissionId: item['submissionId'],
        gradingRunId: item['gradingRunId'] ?? null,
        source: item['source'],
        recordedBy: item['recordedBy'],
        score: Number(item['score']),
        maxPoints: Number(item['maxPoints']),
        passed: item['passed'],
        reason: String(item['reason'] ?? ''),
        recordedAt: isoTimestamp(String(item['recordedAt'])),
      };
    }),
    feedback: feedback.map((f) => {
      const item = f as Record<string, unknown>;
      return {
        id: item['id'],
        submissionId: raw['id'],
        authorId: item['authorId'],
        body: item['body'],
        filePath: item['filePath'] ?? null,
        lineStart: item['lineStart'] === null || item['lineStart'] === undefined ? null : Number(item['lineStart']),
        lineEnd: item['lineEnd'] === null || item['lineEnd'] === undefined ? null : Number(item['lineEnd']),
        createdAt: isoTimestamp(String(item['createdAt'])),
      };
    }),
    resubmissionRequests: resubmissions.map((rr) => {
      const item = rr as Record<string, unknown>;
      return {
        id: item['id'],
        submissionId: item['submissionId'] ?? raw['id'],
        requestedBy: item['requestedBy'] ?? null,
        message: String(item['message'] ?? ''),
        requestedAt: isoTimestamp(String(item['requestedAt'])),
        expiresAt: item['expiresAt'] ? isoTimestamp(String(item['expiresAt'])) : null,
        fulfilledBy: item['fulfilledBy'] ?? null,
        closedAt: item['closedAt'] ? isoTimestamp(String(item['closedAt'])) : null,
      };
    }),
  });
}

export function toSubmissionManifestRef(row: SubmissionManifestRefRow): SubmissionManifestRef {
  return SubmissionManifestRef.parse({
    submissionId: row.submission_id,
    manifestObjectId: uuidToOpaqueId(row.manifest_request_id),
    sha256: row.manifest_sha256,
    sizeBytes: Number(row.size_bytes),
    snapshotId: row.snapshot_id,
    problemId: row.problem_id,
    enrollmentId: row.enrollment_id,
  });
}

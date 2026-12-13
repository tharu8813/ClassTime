'use strict';
// Student-only cloud:learning-* IPC handlers (CLOUD_LEARNING_GRADING_IPC.md 2).
// Role boundary enforced by electron/ipc-security.cjs (page === 'student' only).
const { CloudError, toPublicError } = require('../errors.cjs');
const { createLearningService } = require('./service.cjs');
const { UUID_RE } = require('./client.cjs');

const LEARNING_CLOUD_CHANNELS = Object.freeze([
  'cloud:learning-sync-progress',
  'cloud:learning-save-draft',
  'cloud:learning-resolve-conflict',
  'cloud:learning-compare-conflict',
  'cloud:learning-record-attempt',
  'cloud:learning-prepare-submit',
  'cloud:learning-submit-problem',
  'cloud:learning-submit-lesson',
  'cloud:learning-retry-queue',
  'cloud:learning-list-submissions',
  'cloud:learning-get-submission-detail',
  'cloud:learning-list-announcements',
  // 실시간 학습 현황(docs/backend/LIVE_LEARNING_MONITOR.md): 접속 상태와 본인 채점 결과만 다룬다.
  'cloud:learning-presence',
  'cloud:learning-live-grades',
  'cloud:learning-ack-live-grade'
]);

const ISSUE_RE = /^[a-z0-9_]{1,64}$/;

const ISSUE_MESSAGES = Object.freeze({
  deadline_passed: '제출 마감이 지났습니다. 선생님의 재제출 요청이 있을 때만 다시 제출할 수 있습니다.',
  attempt_limit: '정답 확인 횟수를 모두 사용했습니다.',
  revision_conflict: '다른 PC에서 먼저 저장된 변경 사항이 있습니다. 충돌 해결 방법을 선택하세요.',
  resubmission_already_open: '이미 열린 재제출 요청이 있습니다.',
  storage_scope_violation: '저장소 접근 범위를 벗어났습니다.',
  workspace_permission_required: '이 작업에 대한 권한이 없습니다.',
  plan_required: '현재 요금제에서는 사용할 수 없는 기능입니다.',
  publication_offline: '선생님이 수업을 종료했거나 비공개로 전환했습니다. 로컬 작업 내용은 그대로 안전하게 보존됩니다.',
  enrollment_blocked: '이 수업의 참여 권한이 제한되었습니다. 선생님에게 문의하세요.',
  enrollment_withdrawn: '이 수업에서 수강 철회 상태입니다.',
  enrollment_pending: '선생님의 참여 승인을 기다리고 있습니다.'
});

const CODE_MESSAGES = Object.freeze({
  deadline_passed: ISSUE_MESSAGES.deadline_passed,
  attempt_limit: ISSUE_MESSAGES.attempt_limit,
  revision_conflict: ISSUE_MESSAGES.revision_conflict,
  quota_exceeded: '저장 용량 한도를 초과했습니다.',
  unauthorized: 'ClassTime 계정으로 먼저 로그인하세요.',
  session_expired: '로그인이 만료되었습니다. 다시 로그인하세요.',
  network_unavailable: '인터넷에 연결할 수 없습니다. 오프라인 대기열에 저장되어 연결 시 다시 전송됩니다.',
  network_timeout: '서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도하세요.',
  upstream_unavailable: '서버 연결이 일시적으로 원활하지 않습니다. 대기열에 저장되어 자동으로 다시 시도합니다.',
  upstream_timeout: '서버 응답이 지연되고 있습니다. 잠시 후 자동으로 다시 시도합니다.',
  rate_limited: '요청이 많아 잠시 대기 중입니다. 곧 자동으로 다시 전송됩니다.',
  maintenance: '온라인 서비스 점검 중입니다. 오프라인에서 계속 풀 수 있습니다.',
  idempotency_conflict: '이미 처리된 요청과 다른 내용입니다. 새로 고친 뒤 다시 시도하세요.',
  gone: '수업이 종료되었거나 더 이상 접근할 수 없습니다. 로컬 파일은 그대로 유지됩니다.',
  forbidden: '이 수업에 대한 접근 권한이 변경되었습니다. 선생님에게 참여 상태를 확인하세요.',
  not_found: '수업 또는 문제 정보를 찾을 수 없습니다. 수업을 다시 동기화하세요.',
  state_conflict: '현재 수업 상태에서는 이 작업을 진행할 수 없습니다. 수업 상태를 새로 고침하세요.'
});

const plainObject = value => value === undefined || value === null
  || (typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);

function assertKeys(payload, allowed) {
  if (!plainObject(payload)) throw new CloudError('invalid_request');
  if (payload && Object.keys(payload).some(key => !allowed.includes(key))) {
    throw new CloudError('invalid_request');
  }
}

function assertUuid(value, message = 'ID 형식이 올바르지 않습니다.') {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new CloudError('invalid_request', { message });
  }
  return value;
}

// Local lesson files retain the teacher's original IDs. The learning client
// maps them to cloud UUIDs using the account-scoped enrollment cache.
const LOCAL_PROBLEM_ID = /^[A-Za-z0-9_-]{1,100}$/;
function assertProblemId(value) {
  if (typeof value !== 'string' || !LOCAL_PROBLEM_ID.test(value)) {
    throw new CloudError('invalid_request', { message: '문제 ID 형식이 올바르지 않습니다.' });
  }
  return value;
}
function assertProblemIds(values) {
  if (!Array.isArray(values)) throw new CloudError('invalid_request');
  const ids = Array.from(values, assertProblemId);
  if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length) throw new CloudError('invalid_request');
  return ids;
}

function extractIssue(error) {
  if (!(error instanceof CloudError)) return null;
  if (Array.isArray(error.details) && error.details[0]?.issue && ISSUE_RE.test(error.details[0].issue)) {
    return error.details[0].issue;
  }
  return null;
}

function failure(error) {
  if (error instanceof CloudError) {
    const pub = toPublicError(error);
    const issue = extractIssue(error);
    const message = (issue && ISSUE_MESSAGES[issue])
      || (error.code && CODE_MESSAGES[error.code])
      || pub.message;
    return {
      ok: false,
      error: {
        ...pub,
        message,
        ...(issue ? { issue } : {})
      }
    };
  }
  return { ok: false, error: toPublicError(error) };
}

function registerCloudLearningHandlers(ipc, options = {}) {
  if (!ipc || typeof ipc.handle !== 'function') throw new TypeError('ipc is required');
  const service = options.service || createLearningService(options);

  ipc.handle('cloud:learning-sync-progress', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = payload?.problemId !== undefined && payload?.problemId !== null
        ? assertProblemId(payload.problemId)
        : null;
      const result = await service.syncProgress({ enrollmentId, problemId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-save-draft', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'reason', 'recordVersion']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertProblemId(payload?.problemId);
      const reason = payload?.reason ?? 'manual';
      if (!['autosave', 'manual', 'flush', 'recovery'].includes(reason)) {
        throw new CloudError('invalid_request');
      }
      const result = await service.saveDraft({
        enrollmentId,
        problemId,
        reason,
        recordVersion: payload?.recordVersion === true
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-resolve-conflict', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'resolution']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertProblemId(payload?.problemId);
      const resolution = payload?.resolution;
      if (!['keep-local', 'use-cloud'].includes(resolution)) {
        throw new CloudError('invalid_request');
      }
      const result = await service.resolveConflict({ enrollmentId, problemId, resolution });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-compare-conflict', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertProblemId(payload?.problemId);
      const result = await service.compareConflict({ enrollmentId, problemId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-record-attempt', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'outcome', 'practice', 'reportedScore', 'durationMs']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertProblemId(payload?.problemId);
      if (typeof payload?.outcome !== 'string' || !payload.outcome.trim()) {
        throw new CloudError('invalid_request');
      }
      const result = await service.recordAttempt({
        enrollmentId,
        problemId,
        outcome: payload.outcome.trim(),
        practice: payload?.practice === true,
        reportedScore: typeof payload?.reportedScore === 'number' ? payload.reportedScore : null,
        durationMs: typeof payload?.durationMs === 'number' ? payload.durationMs : 0
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-prepare-submit', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemIds']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      let problemIds = null;
      if (payload?.problemIds !== undefined && payload?.problemIds !== null) {
        if (!Array.isArray(payload.problemIds)) throw new CloudError('invalid_request');
        problemIds = assertProblemIds(payload.problemIds);
      }
      const result = await service.prepareSubmit({ enrollmentId, problemIds });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-submit-problem', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'alsoSaveLocalResult']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertProblemId(payload?.problemId);
      const result = await service.submitProblem({
        enrollmentId,
        problemId,
        alsoSaveLocalResult: payload?.alsoSaveLocalResult !== false
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-submit-lesson', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemIds', 'alsoSaveLocalResult']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      if (!Array.isArray(payload?.problemIds) || !payload.problemIds.length) {
        throw new CloudError('invalid_request', { message: '제출할 문제를 선택하세요.' });
      }
      const problemIds = assertProblemIds(payload.problemIds);
      const result = await service.submitLesson({
        enrollmentId,
        problemIds,
        alsoSaveLocalResult: payload?.alsoSaveLocalResult !== false
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-retry-queue', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId']);
      const enrollmentId = payload?.enrollmentId !== undefined && payload?.enrollmentId !== null
        ? assertUuid(payload.enrollmentId, '수강 ID 형식이 올바르지 않습니다.')
        : null;
      const result = await service.retryQueue({ enrollmentId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-list-submissions', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = payload?.problemId !== undefined && payload?.problemId !== null
        ? assertProblemId(payload.problemId)
        : null;
      const result = await service.listSubmissions({ enrollmentId, problemId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-get-submission-detail', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'submissionId']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const submissionId = assertUuid(payload?.submissionId, '제출 ID 형식이 올바르지 않습니다.');
      const result = await service.getSubmissionDetail({ enrollmentId, submissionId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-list-announcements', async (_event, payload) => {
    try {
      assertKeys(payload, ['cloudWorkspaceId']);
      const cloudWorkspaceId = assertUuid(payload?.cloudWorkspaceId, '워크스페이스 ID 형식이 올바르지 않습니다.');
      const result = await service.listAnnouncements({ cloudWorkspaceId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-presence', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'active']);
      if (payload?.active === false) return { ok: true, ...(await service.stopPresence()) };
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = payload?.problemId === undefined || payload?.problemId === null ? null : assertProblemId(payload.problemId);
      const result = await service.updatePresence({ enrollmentId, problemId, active: true });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-live-grades', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      return { ok: true, ...(await service.listLiveGrades({ enrollmentId })) };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:learning-ack-live-grade', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'gradeId']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertProblemId(payload?.problemId);
      return { ok: true, ...(await service.acknowledgeLiveGrade({ enrollmentId, problemId, gradeId: payload?.gradeId })) };
    } catch (error) {
      return failure(error);
    }
  });

  return { service, channels: LEARNING_CLOUD_CHANNELS };
}

module.exports = {
  LEARNING_CLOUD_CHANNELS,
  registerCloudLearningHandlers,
  failure
};

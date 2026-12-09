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
  'cloud:learning-record-attempt',
  'cloud:learning-prepare-submit',
  'cloud:learning-submit-problem',
  'cloud:learning-submit-lesson',
  'cloud:learning-retry-queue',
  'cloud:learning-list-submissions',
  'cloud:learning-get-submission-detail',
  'cloud:learning-list-announcements'
]);

const ISSUE_RE = /^[a-z0-9_]{1,64}$/;

const ISSUE_MESSAGES = Object.freeze({
  deadline_passed: '제출 마감이 지났습니다. 선생님의 재제출 요청이 있을 때만 다시 제출할 수 있습니다.',
  attempt_limit: '정답 확인 횟수를 모두 사용했습니다.',
  revision_conflict: '다른 PC에서 먼저 저장된 변경 사항이 있습니다. 충돌 해결 방법을 선택하세요.',
  resubmission_already_open: '이미 열린 재제출 요청이 있습니다.',
  storage_scope_violation: '저장소 접근 범위를 벗어났습니다.',
  workspace_permission_required: '이 작업에 대한 권한이 없습니다.',
  plan_required: '현재 요금제에서는 사용할 수 없는 기능입니다.'
});

const CODE_MESSAGES = Object.freeze({
  deadline_passed: ISSUE_MESSAGES.deadline_passed,
  attempt_limit: ISSUE_MESSAGES.attempt_limit,
  revision_conflict: ISSUE_MESSAGES.revision_conflict,
  quota_exceeded: '저장 용량 한도를 초과했습니다.',
  unauthorized: 'ClassTime 계정으로 먼저 로그인하세요.',
  session_expired: '로그인이 만료되었습니다. 다시 로그인하세요.',
  network_unavailable: '인터넷에 연결할 수 없습니다. 오프라인 대기열에 저장되어 연결 시 다시 전송됩니다.',
  network_timeout: '서버 응답 시간이 초과되었습니다. 잠시 후 다시 시도하세요.'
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
        ? assertUuid(payload.problemId, '문제 ID 형식이 올바르지 않습니다.')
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
      const problemId = assertUuid(payload?.problemId, '문제 ID 형식이 올바르지 않습니다.');
      const reason = payload?.reason ?? 'manual';
      if (!['autosave', 'manual', 'flush'].includes(reason)) {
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
      const problemId = assertUuid(payload?.problemId, '문제 ID 형식이 올바르지 않습니다.');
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

  ipc.handle('cloud:learning-record-attempt', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'problemId', 'outcome', 'practice', 'reportedScore', 'durationMs']);
      const enrollmentId = assertUuid(payload?.enrollmentId, '수강 ID 형식이 올바르지 않습니다.');
      const problemId = assertUuid(payload?.problemId, '문제 ID 형식이 올바르지 않습니다.');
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
        problemIds = payload.problemIds.map(id => assertUuid(id, '문제 ID 형식이 올바르지 않습니다.'));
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
      const problemId = assertUuid(payload?.problemId, '문제 ID 형식이 올바르지 않습니다.');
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
      const problemIds = payload.problemIds.map(id => assertUuid(id, '문제 ID 형식이 올바르지 않습니다.'));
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
        ? assertUuid(payload.problemId, '문제 ID 형식이 올바르지 않습니다.')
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

  return { service, channels: LEARNING_CLOUD_CHANNELS };
}

module.exports = {
  LEARNING_CLOUD_CHANNELS,
  registerCloudLearningHandlers,
  failure
};

// Phase 6B: Student online learning IPC client and pure state/formatting helpers.
import { api } from './dom.mjs';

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

export function formatLearningError(error) {
  if (!error) return '요청을 처리하지 못했습니다.';
  if (typeof error === 'string') return error;
  if (error.issue && ISSUE_MESSAGES[error.issue]) return ISSUE_MESSAGES[error.issue];
  if (error.code && CODE_MESSAGES[error.code]) return CODE_MESSAGES[error.code];
  return error.message || '요청을 처리하지 못했습니다.';
}

export function describeAutosaveState({ status = 'idle', pending = 0, draftRevision = null } = {}) {
  if (status === 'conflict') {
    return { label: '클라우드 충돌', tone: 'warn' };
  }
  if (pending > 0) {
    return { label: `오프라인 대기 ${pending}건`, tone: 'warn' };
  }
  if (status === 'saving') {
    return { label: '클라우드 저장 중…', tone: 'info' };
  }
  if (status === 'error') {
    return { label: '클라우드 저장 실패', tone: 'err' };
  }
  if (status === 'saved' || Number.isSafeInteger(draftRevision)) {
    return { label: Number.isSafeInteger(draftRevision) && draftRevision > 0 ? `클라우드 저장됨 r${draftRevision}` : '클라우드 동기화됨', tone: 'success' };
  }
  return { label: '클라우드 대기', tone: '' };
}

export function describeSubmissionProblem(item) {
  if (!item || typeof item !== 'object') {
    return { statusLabel: '알 수 없음', tone: '', canSubmit: false };
  }
  if (item.visible === false) {
    return { statusLabel: '비공개 문제', tone: '', canSubmit: false };
  }
  if (item.hasOpenResubmission) {
    return { statusLabel: '재제출 요청됨', tone: 'warn', canSubmit: true };
  }
  if (item.isPastDue) {
    return { statusLabel: '마감 지남', tone: 'err', canSubmit: false };
  }
  if (item.hasSubmission && item.hasLocalChanges) {
    return { statusLabel: '수정됨 · 재제출 가능', tone: 'info', canSubmit: true };
  }
  if (item.hasSubmission) {
    return { statusLabel: '제출 완료', tone: 'success', canSubmit: true };
  }
  return { statusLabel: '미제출', tone: '', canSubmit: true };
}

export function filterPublicTests(tests) {
  if (!Array.isArray(tests)) return [];
  return tests.filter(item => item && typeof item === 'object' && item.visibility !== 'hidden');
}

export function createCloudLearningClient(ipc = api) {
  const invoke = (channel, payload) => {
    if (typeof ipc?.invoke !== 'function') {
      return Promise.resolve({ ok: false, error: { code: 'not_configured', message: 'ClassTime 온라인 기능을 사용할 수 없습니다.' } });
    }
    return ipc.invoke(channel, payload);
  };

  return {
    syncProgress: (enrollmentId, problemId = null) =>
      invoke('cloud:learning-sync-progress', { enrollmentId, ...(problemId ? { problemId } : {}) }),
    saveDraft: (enrollmentId, problemId, { reason = 'manual', recordVersion = false } = {}) =>
      invoke('cloud:learning-save-draft', { enrollmentId, problemId, reason, recordVersion }),
    resolveConflict: (enrollmentId, problemId, resolution) =>
      invoke('cloud:learning-resolve-conflict', { enrollmentId, problemId, resolution }),
    recordAttempt: (enrollmentId, { problemId, outcome, practice = false, reportedScore = null, durationMs = 0 }) =>
      invoke('cloud:learning-record-attempt', { enrollmentId, problemId, outcome, practice, reportedScore, durationMs }),
    prepareSubmit: (enrollmentId, problemIds = null) =>
      invoke('cloud:learning-prepare-submit', { enrollmentId, ...(problemIds ? { problemIds } : {}) }),
    submitProblem: (enrollmentId, problemId, { alsoSaveLocalResult = true } = {}) =>
      invoke('cloud:learning-submit-problem', { enrollmentId, problemId, alsoSaveLocalResult }),
    submitLesson: (enrollmentId, problemIds, { alsoSaveLocalResult = true } = {}) =>
      invoke('cloud:learning-submit-lesson', { enrollmentId, problemIds, alsoSaveLocalResult }),
    retryQueue: (enrollmentId = null) =>
      invoke('cloud:learning-retry-queue', enrollmentId ? { enrollmentId } : {}),
    listSubmissions: (enrollmentId, problemId = null) =>
      invoke('cloud:learning-list-submissions', { enrollmentId, ...(problemId ? { problemId } : {}) }),
    getSubmissionDetail: (enrollmentId, submissionId) =>
      invoke('cloud:learning-get-submission-detail', { enrollmentId, submissionId }),
    listAnnouncements: cloudWorkspaceId =>
      invoke('cloud:learning-list-announcements', { cloudWorkspaceId }),
    onEvent: callback => (typeof ipc?.onCloudLearningEvent === 'function' ? ipc.onCloudLearningEvent(callback) : () => {})
  };
}

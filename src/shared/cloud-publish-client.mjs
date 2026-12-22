// Phase 5B: Cloud Publication & Enrollment client, status descriptors, and Korean error guidance.
import { api } from './dom.mjs';

const stripIpcPrefix = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const ENROLLMENT_STATUS_META = Object.freeze({
  pending: { label: '승인 대기', tone: 'warn' },
  active: { label: '참여 중', tone: 'ok' },
  rejected: { label: '거절됨', tone: 'err' },
  blocked: { label: '차단됨', tone: 'err' },
  withdrawn: { label: '참여 취소', tone: '' }
});

export function describeEnrollmentStatus(status) {
  return ENROLLMENT_STATUS_META[status] || { label: String(status || '알 수 없음'), tone: '' };
}

export function describePublishStatus(publication) {
  if (!publication || typeof publication !== 'object') {
    return {
      code: 'unpublished',
      label: '미게시',
      shortLabel: '미게시',
      tone: '',
      icon: 'cloud',
      detail: '아직 게시하지 않았습니다. 게시한 뒤 입장 코드를 학생에게 알려 주세요.',
      hasUnpublishedChanges: false
    };
  }
  const hasUnpublishedChanges = Boolean(publication.hasUnpublishedChanges);
  if (publication.isLive) {
    if (hasUnpublishedChanges) {
      return {
        code: 'live_unpublished_changes',
        label: '게시 중 · 수정 내용 반영 전',
        shortLabel: '수정 내용 반영 전',
        tone: 'warn',
        icon: 'warning',
        detail: '게시한 뒤 강의를 고쳤습니다. 다시 게시해야 학생 화면에 반영됩니다.',
        hasUnpublishedChanges: true
      };
    }
    return {
      code: 'live',
      label: '게시 중',
      shortLabel: '게시 중',
      tone: 'ok',
      icon: 'checkCircle',
      detail: '학생이 최신 내용으로 학습하고 있습니다.',
      hasUnpublishedChanges: false
    };
  }
  if (publication.status === 'scheduled') {
    return {
      code: 'scheduled',
      label: '예약 게시',
      shortLabel: '예약 게시',
      tone: 'info',
      icon: 'history',
      detail: '정한 시각에 자동으로 게시됩니다.',
      hasUnpublishedChanges
    };
  }
  if (publication.status === 'offline' && (publication.snapshotId || publication.unpublishedAt)) {
    return {
      code: 'offline',
      label: '게시 중지',
      shortLabel: '게시 중지',
      tone: 'warn',
      icon: 'pause',
      detail: '게시를 멈춰 새 학생이 들어올 수 없습니다. 언제든 다시 게시할 수 있습니다.',
      hasUnpublishedChanges
    };
  }
  return {
    code: 'unpublished',
    label: '미게시',
    shortLabel: '미게시',
    tone: '',
    icon: 'cloud',
    detail: '아직 게시하지 않았습니다. 게시할 수업을 고르고 [선택 수업 게시]를 누르세요.',
    hasUnpublishedChanges
  };
}

export function describePublishError(error) {
  const code = error?.code || 'internal';
  const issue = error?.issue || '';

  if (issue === 'published_workspace_limit') {
    return {
      title: '동시에 게시할 수 있는 강의 수를 넘었습니다',
      message: '다른 강의의 게시를 중지한 뒤 다시 게시하세요.',
      isPlanLimit: true,
      code,
      issue
    };
  }
  if (issue === 'student_limit') {
    return {
      title: '강의 정원이 가득 찼습니다',
      message: '더 이상 참여하지 않는 학생을 차단하면 자리가 생깁니다.',
      isPlanLimit: true,
      code,
      issue
    };
  }
  if (code === 'plan_required' || issue === 'plan_required') {
    return {
      title: '이 계정에서는 쓸 수 없는 기능입니다',
      message: '예약 게시는 이 계정에서 사용할 수 없습니다. 예약 없이 바로 게시하세요.',
      isPlanLimit: true,
      code,
      issue: issue || 'plan_required'
    };
  }
  if (code === 'read_only_account' || issue === 'read_only_account') {
    return {
      title: '보기만 할 수 있는 계정입니다',
      message: '이 계정으로는 게시, 입장 코드, 학생 상태를 바꿀 수 없습니다. 관리자에게 문의하세요.',
      isPlanLimit: true,
      code,
      issue: issue || 'read_only_account'
    };
  }
  if (issue === 'empty_snapshot') {
    return {
      title: '게시할 문제가 없습니다',
      message: '문제가 1개 이상 있어야 게시할 수 있습니다.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (issue === 'invalid_schedule') {
    return {
      title: '예약 시각이 올바르지 않습니다',
      message: '예약 시작·종료 시각은 현재 시각 이후이며, 종료 시각은 시작 시각보다 뒤여야 합니다.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (issue === 'joining_disabled') {
    return {
      title: '새 학생 받기가 꺼져 있습니다',
      message: '[입장 코드]에서 새 학생 받기를 켠 뒤 다시 시도하세요.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (issue === 'publication_required') {
    return {
      title: '먼저 강의를 게시하세요',
      message: '[게시]에서 수업을 게시한 뒤 입장 코드를 만들 수 있습니다.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (issue === 'published_selection_incomplete') {
    return { title: '게시된 수업이 강의에 없습니다', message: '지운 수업을 되돌린 뒤 다시 선택하세요.', isPlanLimit: false, code, issue };
  }
  if (issue === 'selected_lessons_invalid') {
    return { title: '선택한 수업을 확인하세요', message: '문제, 시작 코드, 평가 설정을 확인한 뒤 다시 게시하세요.', isPlanLimit: false, code, issue };
  }
  if (issue === 'publication_schedule_present') {
    return { title: '예약이 걸려 있습니다', message: '[예약 게시]에서 예약을 지운 뒤 수업을 다시 선택하세요.', isPlanLimit: false, code, issue };
  }
  if (code === 'revision_conflict') {
    return { title: '게시 기준이 변경됨', message: '다른 PC에서 강의나 게시 상태를 바꿨습니다. 저장이 끝났는지 확인하고 [게시 목록 새로고침]을 누른 뒤 다시 선택하세요.', isPlanLimit: false, code, issue };
  }
  if (code === 'conflict_unresolved') {
    return {
      title: '먼저 다른 PC와 다른 내용을 정리하세요',
      message: '다른 PC에서 고친 내용과 달라 게시할 수 없습니다. 이 창을 닫고 어느 쪽을 남길지 먼저 고르세요.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  // Sign-in ended (another device, password change, expiry): the server message alone read like a refusal.
  if (['session_expired', 'session_revoked', 'token_expired', 'unauthorized'].includes(code)) {
    return { title: '다시 로그인하세요', message: '이 PC의 로그인이 끝났습니다. 계정에서 다시 로그인한 뒤 다시 시도하세요. 강의 내용은 이 PC에 그대로 있습니다.', isPlanLimit: false, code, issue };
  }
  if (code === 'forbidden' || code === 'workspace_permission_required') {
    return { title: '이 강의를 바꿀 권한이 없습니다', message: '강의 소유자나 편집 권한이 있는 선생님만 할 수 있습니다. 공동 관리 권한이 바뀌었다면 강의를 다시 여세요.', isPlanLimit: false, code, issue };
  }
  if (code === 'rate_limited') {
    return { title: '요청이 너무 많습니다', message: '잠시 기다린 뒤 다시 시도하세요.', isPlanLimit: false, code, issue };
  }
  if (code === 'network_unavailable' || code === 'network_timeout') {
    return {
      title: '인터넷 연결을 확인하세요',
      message: '연결되면 다시 시도하세요. 학생용 수업 파일(.classtime) 만들기는 인터넷 없이도 할 수 있습니다.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  return {
    title: '요청을 처리하지 못했습니다',
    message: error?.message || '잠시 후 다시 시도하세요.',
    isPlanLimit: false,
    code,
    issue
  };
}

export function createCloudPublishClient({
  invoke = (...args) => api.invoke?.(...args),
  onCloudPublishEvent = cb => (typeof api.onCloudPublishEvent === 'function' ? api.onCloudPublishEvent(cb) : () => {})
} = {}) {
  const call = async (channel, payload) => {
    if (typeof invoke !== 'function') {
      return { ok: false, error: { code: 'not_ready', message: '온라인 게시 기능을 사용할 수 없는 환경입니다.' } };
    }
    try {
      const result = await invoke(channel, payload);
      return result === undefined ? { ok: true } : result;
    } catch (error) {
      const raw = stripIpcPrefix(error?.message);
      if (/No handler registered/i.test(raw)) {
        return { ok: false, error: { code: 'not_ready', message: '온라인 게시 기능이 아직 준비되지 않았습니다.' } };
      }
      return { ok: false, error: { code: error?.code || 'internal', message: raw || '요청을 처리하지 못했습니다.' } };
    }
  };

  return {
    getStatus: cloudWorkspaceId => call('cloud:publish-status', { cloudWorkspaceId }),
    getLessonSelection: cloudWorkspaceId => call('cloud:publish-lesson-selection', { cloudWorkspaceId }),
    publishLocalSelection: payload => call('cloud:publish-local-selection', payload),
    validate: cloudWorkspaceId => call('cloud:publish-validate', cloudWorkspaceId ? { cloudWorkspaceId } : {}),
    publish: payload => call('cloud:publish-publish', payload),
    unpublish: cloudWorkspaceId => call('cloud:publish-unpublish', { cloudWorkspaceId }),
    updateSettings: payload => call('cloud:publish-settings', payload),
    listSnapshots: payload => call('cloud:publish-snapshots', payload),
    issueJoinCode: payload => call('cloud:publish-join-code-issue', payload),
    revokeJoinCode: payload => call('cloud:publish-join-code-revoke', payload),
    listEnrollments: payload => call('cloud:publish-enrollments', payload),
    updateEnrollment: payload => call('cloud:publish-enrollment-update', payload),
    setProblemVisibility: payload => call('cloud:publish-visibility-set', payload),
    setProblemDeadline: payload => call('cloud:publish-deadline-set', payload),
    subscribe(callback) {
      return onCloudPublishEvent(payload => callback?.(payload));
    }
  };
}

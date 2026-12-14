// Phase 5B: Cloud Publication & Enrollment client, status descriptors, and Korean error guidance.
import { api } from './dom.mjs';

const stripIpcPrefix = message => String(message || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export const ENROLLMENT_STATUS_META = Object.freeze({
  pending: { label: '승인 대기', tone: 'warn' },
  active: { label: '수강 중', tone: 'ok' },
  rejected: { label: '거절됨', tone: 'err' },
  blocked: { label: '차단됨', tone: 'err' },
  withdrawn: { label: '수강 취소', tone: '' }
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
      detail: '아직 온라인으로 게시되지 않았습니다. 온라인 게시 후 6자리 입장 코드를 학생에게 공유할 수 있습니다.',
      hasUnpublishedChanges: false
    };
  }
  const hasUnpublishedChanges = Boolean(publication.hasUnpublishedChanges);
  if (publication.isLive) {
    if (hasUnpublishedChanges) {
      return {
        code: 'live_unpublished_changes',
        label: '게시 중 · 미게시 변경 있음',
        shortLabel: '미게시 변경 있음',
        tone: 'warn',
        icon: 'warning',
        detail: '현재 게시 중인 스냅샷 이후에 초안이 수정되었습니다. 최신 초안으로 재게시해야 학생에게 반영됩니다.',
        hasUnpublishedChanges: true
      };
    }
    return {
      code: 'live',
      label: '게시 중',
      shortLabel: '게시 중',
      tone: 'ok',
      icon: 'checkCircle',
      detail: '게시한 수업을 학생이 입장 코드로 참여해 학습할 수 있습니다. 아래에서 게시할 수업을 고를 수 있습니다.',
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
      detail: '지정된 시작 시각에 자동으로 게시됩니다.',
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
      detail: '온라인 게시가 중지되어 새 학생이 입장할 수 없습니다. 언제든 다시 게시할 수 있습니다.',
      hasUnpublishedChanges
    };
  }
  return {
    code: 'unpublished',
    label: '미게시',
    shortLabel: '미게시',
    tone: '',
    icon: 'cloud',
    detail: '아직 온라인으로 게시되지 않았습니다.',
    hasUnpublishedChanges
  };
}

export function describePublishError(error) {
  const code = error?.code || 'internal';
  const issue = error?.issue || '';

  if (issue === 'published_workspace_limit') {
    return {
      title: '게시 가능한 워크스페이스 수 한도 도달',
      message: '현재 요금제에서 동시에 게시할 수 있는 워크스페이스 수 한도에 도달했습니다. 기존 게시를 중지하거나 요금제를 업그레이드해 주세요.',
      isPlanLimit: true,
      code,
      issue
    };
  }
  if (issue === 'student_limit') {
    return {
      title: '수강생 정원 한도 도달',
      message: '현재 요금제의 워크스페이스당 활성 수강생 정원에 도달했습니다. 기존 수강생을 정리하거나 요금제를 업그레이드해 주세요.',
      isPlanLimit: true,
      code,
      issue
    };
  }
  if (code === 'plan_required' || issue === 'plan_required') {
    return {
      title: '유료 요금제 기능',
      message: '예약 게시 시작·종료 등 일부 고급 게시 기능은 Pro 이상 요금제에서 사용할 수 있습니다.',
      isPlanLimit: true,
      code,
      issue: issue || 'plan_required'
    };
  }
  if (code === 'read_only_account' || issue === 'read_only_account') {
    return {
      title: '읽기 전용 계정',
      message: '계정이 읽기 전용 상태이므로 게시·입장 코드 발급·수강생 변경을 할 수 없습니다. 계정 구독 상태를 확인해 주세요.',
      isPlanLimit: true,
      code,
      issue: issue || 'read_only_account'
    };
  }
  if (issue === 'empty_snapshot') {
    return {
      title: '게시할 문제가 없습니다',
      message: '온라인으로 게시하려면 최소 1개 이상의 문제가 필요합니다.',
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
      title: '수강 입장이 비활성화됨',
      message: '현재 입장 허용이 꺼져 있습니다. 게시 설정에서 입장 허용을 켠 뒤 다시 시도하세요.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (issue === 'publication_required') {
    return {
      title: '먼저 온라인 게시가 필요합니다',
      message: '입장 코드를 발급하려면 먼저 워크스페이스를 온라인으로 게시하세요.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (issue === 'published_selection_incomplete') {
    return { title: '기존 게시 수업 복원 필요', message: '현재 초안에서 누락된 게시 수업을 복원한 뒤 다시 선택하세요.', isPlanLimit: false, code, issue };
  }
  if (issue === 'selected_lessons_invalid') {
    return { title: '선택한 수업의 게시 준비 상태 확인', message: '선택한 수업의 문제, 시작 코드 및 평가 설정을 확인한 뒤 다시 게시하세요.', isPlanLimit: false, code, issue };
  }
  if (issue === 'publication_schedule_present') {
    return { title: '예약 게시 설정 확인', message: '기존 예약 게시 설정을 먼저 정리한 뒤 수업을 다시 선택하세요.', isPlanLimit: false, code, issue };
  }
  if (code === 'revision_conflict') {
    return { title: '게시 기준이 변경됨', message: '다른 PC에서 게시 상태 또는 초안이 변경되었거나 로컬 저장본이 바뀌었습니다. 동기화 상태를 확인하고 게시 목록을 새로고침한 뒤 다시 선택하세요.', isPlanLimit: false, code, issue };
  }
  if (code === 'conflict_unresolved') {
    return {
      title: '동기화 충돌 해결 필요',
      message: '클라우드 초안과 충돌이 있어 게시할 수 없습니다. 먼저 동기화 충돌을 해결하세요.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  if (code === 'network_unavailable' || code === 'network_timeout') {
    return {
      title: '인터넷 연결을 확인하세요',
      message: '오프라인 상태에서는 온라인 게시를 관리할 수 없습니다. 기존 .classtime 파일 내보내기는 계속 사용할 수 있습니다.',
      isPlanLimit: false,
      code,
      issue
    };
  }
  return {
    title: '온라인 게시 작업 실패',
    message: error?.message || '요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요.',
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
        return { ok: false, error: { code: 'not_ready', message: '온라인 게시 핸들러가 아직 준비되지 않았습니다.' } };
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

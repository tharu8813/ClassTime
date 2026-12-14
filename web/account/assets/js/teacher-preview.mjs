// Candidate UI state only. Never infer approval from Auth roles or browser input.
const STATES = Object.freeze({
  legacy_active: { title: '기존 교사 승인 완료', description: '기존 교사 권한의 별도 전환 승인이 완료되었습니다.', canApply: false },
  legacy_awaiting_review: { title: '기존 교사 전환 검토 필요', description: '관리자의 별도 전환 승인이 필요합니다. 일반 교사 신청은 사용할 수 없습니다.', canApply: false },
  legacy_revoked: { title: '기존 교사 권한 철회', description: '기존 전환 승인이 철회되었습니다. 관리자에게 문의하세요.', canApply: false },
  none: { title: '교사 승인 신청', description: '이메일 확인을 마친 계정으로 교사 권한을 신청할 수 있습니다.', canApply: true },
  pending: { title: '승인 대기 중', description: '관리자가 신청을 검토하고 있습니다. 승인 전에는 온라인 강의를 만들 수 없습니다.', canApply: false },
  active: { title: '교사 승인 완료', description: '승인 상태입니다. 실제 강의 접근은 서버 권한 검사로 결정됩니다.', canApply: false },
  rejected: { title: '신청 거절', description: '신청이 거절되었습니다. 다시 신청할 수 있습니다.', canApply: true },
  withdrawn: { title: '신청 철회', description: '이전 신청이 철회되었습니다. 다시 신청할 수 있습니다.', canApply: true },
  suspended: { title: '교사 권한 정지', description: '온라인 교사 기능이 제한되었습니다. 관리자에게 문의하세요.', canApply: false },
  revoked: { title: '교사 권한 철회', description: '교사 권한이 철회되었습니다. 관리자에게 문의하세요.', canApply: false },
  unavailable: { title: '상태를 확인할 수 없습니다', description: '현재 승인 상태를 확인할 수 없습니다. 다시 확인하세요.', canApply: false },
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId = id => typeof id === 'string' && UUID.test(id) && id !== '00000000-0000-0000-0000-000000000000';

export function applicationView(row) {
  let state = 'unavailable';
  if (row && typeof row === 'object' && !Array.isArray(row)) {
    if (row.status === 'none' && row.id === undefined && row.teacherStatus === undefined) state = 'none';
    else if (row.status === 'legacy_owner' && row.id === undefined && ['active','awaiting_review','revoked'].includes(row.teacherStatus)) state = 'legacy_' + row.teacherStatus;
    else if (validId(row.id)) {
      if (['pending', 'rejected', 'withdrawn'].includes(row.status) && row.teacherStatus === null) state = row.status;
      else if (row.status === 'approved' && ['active', 'suspended', 'revoked'].includes(row.teacherStatus)) state = row.teacherStatus;
    }
  }
  return Object.freeze({ state, ...STATES[state] });
}

// Fake response shapes match the GET /v1/multi-teacher/application contract.
// Preview data is memory-only, fixed synthetic identity, never a real grant.
export function createTeacherPreview({ mode, auth }) {
  const enabled = mode === 'mock' && auth?.kind === 'mock';
  const allowed = () => enabled && auth.hasSession() === true;
  const id = 'd1000000-0000-4000-8000-000000000001';
  let row = { status: 'none' };
  const denied = () => ({ ok: false, code: 'unavailable' });
  return Object.freeze({
    getStatus() { return allowed() ? { ok: true, data: { ...row } } : denied(); },
    request() {
      if (!allowed() || !applicationView(row).canApply) return denied();
      row = { status: 'pending', id, teacherStatus: null };
      return { ok: true, data: { status: 'pending', id } };
    },
    simulate(state) {
      if (!allowed()) return denied();
      if (state === 'none') row = { status: 'none' };
      else if (['pending', 'rejected', 'withdrawn'].includes(state)) row = { status: state, id, teacherStatus: null };
      else if (['active', 'suspended', 'revoked'].includes(state)) row = { status: 'approved', id, teacherStatus: state };
      else return denied();
      return { ok: true };
    },
    clear() { row = { status: 'none' }; },
  });
}

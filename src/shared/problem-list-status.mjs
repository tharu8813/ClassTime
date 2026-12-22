// List tint: done (passed), progress (a check was used or this row is open, and a check remains), spent (no official check left).
// A theory problem is finished by reading, and a 추후 채점·평가 problem has no check of its own (core/learning.cjs
// availability): neither can run out of checks, whatever the attempt limit says.
export function problemListStatus(state, attemptLimit, current, { theory = false, noCheck = false } = {}) {
  if (!state?.unlocked) return '';
  if (state.currentPassed) return 'done';
  if (theory || noCheck) return state.used > 0 || state.needsCheck || current ? 'progress' : '';
  const remaining = Math.max(0, attemptLimit - state.used);
  const bonus = !remaining && state.everPassed && !state.bonusUsed;
  if (!remaining && !bonus) return 'spent';
  if (state.used > 0 || state.needsCheck || current) return 'progress';
  return '';
}

export const PROBLEM_STATUS_LABEL = { done: '완료', progress: '진행 중', spent: '확인 기회 소진' };

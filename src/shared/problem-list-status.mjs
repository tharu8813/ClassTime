// List tint: done (passed), progress (a check was used or this row is open, and a check remains), spent (no official check left).
export function problemListStatus(state, attemptLimit, current) {
  if (!state?.unlocked) return '';
  if (state.currentPassed) return 'done';
  const remaining = Math.max(0, attemptLimit - state.used);
  const bonus = !remaining && state.everPassed && !state.bonusUsed;
  if (!remaining && !bonus) return 'spent';
  if (state.used > 0 || state.needsCheck || current) return 'progress';
  return '';
}

export const PROBLEM_STATUS_LABEL = { done: '완료', progress: '진행 중', spent: '확인 기회 소진' };

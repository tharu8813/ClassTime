// 실시간 학습 현황(docs/backend/LIVE_LEARNING_MONITOR.md): 학생 문제 목록의 채점 상태 표시와 현재 문제 결과 카드.
// 색상만 쓰지 않고 아이콘과 텍스트를 함께 쓴다. 이 모듈은 DOM만 갱신하고 포커스·선택 문제·실행 상태를 바꾸지 않는다.
import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';

export const LIVE_SYNC_NOTICE = '온라인 수업에서는 현재 문제, 작성 중인 코드·답안, 정답 확인 기록이 선생님 화면에 동기화됩니다. 다른 프로그램이나 화면, 키 입력은 수집하지 않습니다.';

/** 문제 목록 상태: 'correct' | 'incorrect' | 'pending' | '' */
export function liveGradeTone(grade, { deferredGrading = false, started = false } = {}) {
  if (grade) return grade.passed ? 'correct' : 'incorrect';
  return deferredGrading && started ? 'pending' : '';
}

const TONE = {
  correct: { icon: 'checkCircle', label: '정답' },
  incorrect: { icon: 'error', label: '오답' },
  pending: { icon: 'history', label: '채점 대기' }
};

export function formatScore(value) {
  return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '-';
}

export function formatTime(iso) {
  const ms = Date.parse(iso || '');
  return Number.isFinite(ms) ? new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

/** 문제 목록 버튼에 채점 상태 배지를 붙이거나 갱신한다(다시 그려도 중복되지 않음). */
export function decorateLiveGrade(button, grade, options = {}) {
  if (!button) return;
  button.querySelector(':scope > .nav-task-live')?.remove();
  button.classList.remove('live-correct', 'live-incorrect', 'live-pending', 'live-unread');
  const tone = liveGradeTone(grade, options);
  if (!tone) return;
  const meta = TONE[tone];
  const badge = el('span', `nav-task-live live-${tone}`);
  badge.append(svgIcon(meta.icon), el('span', 'nav-task-live-text', meta.label));
  if (grade?.unread) badge.append(el('span', 'nav-task-live-new', '새 결과'));
  button.classList.add(`live-${tone}`);
  if (grade?.unread) button.classList.add('live-unread');
  button.append(badge);
  const extra = grade?.unread ? ` · 새 채점 결과(${meta.label})` : ` · ${meta.label}`;
  const base = button.dataset.liveBaseLabel || button.getAttribute('aria-label') || '';
  button.dataset.liveBaseLabel = base;
  button.setAttribute('aria-label', `${base}${extra}`);
}

/** 현재 문제의 교사 채점 결과 카드. host 내용만 바꾼다. */
export function renderLiveResultCard(host, grade) {
  if (!host) return;
  host.replaceChildren();
  if (!grade) return;
  const tone = grade.passed ? 'correct' : 'incorrect';
  const card = el('section', `test-card live-result-card live-${tone}`);
  card.setAttribute('role', 'status');
  const head = el('h4', 'live-result-head');
  head.append(svgIcon(TONE[tone].icon), el('span', '', `선생님 채점 · ${TONE[tone].label}`));
  card.append(head);
  card.append(el('p', 'live-result-score', `공식 점수 ${formatScore(grade.score)} / ${formatScore(grade.maxPoints)}점`));
  if (grade.feedback) card.append(el('p', 'live-result-feedback', grade.feedback));
  if (grade.reason) card.append(el('p', 'small-muted', `채점 사유: ${grade.reason}`));
  card.append(el('p', 'small-muted', `채점 시각 ${formatTime(grade.recordedAt)} · 채점한 코드 리비전 ${grade.reviewedRevision ?? '-'}`));
  if (grade.changedSinceReview) {
    card.append(el('p', 'warning-note', `채점 이후 코드가 바뀌었습니다(현재 리비전 ${grade.currentRevision}). 이 결과는 리비전 ${grade.reviewedRevision}의 코드 기준입니다.`));
  }
  host.append(card);
}

/**
 * 학생 화면의 결과 반영기. 받은 결과를 문제별로 저장하고 문제 목록 배지를 갱신하며, 현재 문제만 결과 카드로 보여 준 뒤 읽음 처리한다.
 * 다른 문제의 결과는 목록 배지(새 결과)만 바꾼다. 선택 문제 이동·포커스·편집기·실행 상태는 건드리지 않는다.
 * @param {{ getSelected: () => string|null, getNav: (id: string) => any, getResultHost: () => any, acknowledge: (id: string, grade: any) => void }} deps
 */
export function createLiveGradeView({ getSelected, getNav, getResultHost, acknowledge }) {
  const grades = new Map();
  function acknowledgeVisible() {
    const selected = getSelected();
    const grade = selected ? grades.get(selected) : null;
    if (!grade?.unread) return;
    grade.unread = false;
    acknowledge(selected, grade);
    const nav = getNav(selected);
    if (nav) decorateLiveGrade(nav.button, grade, nav);
  }
  function showCurrent() {
    const selected = getSelected(), host = getResultHost();
    if (!host) return;
    renderLiveResultCard(host, selected ? grades.get(selected) : null);
    acknowledgeVisible();
  }
  return {
    grades,
    get: id => grades.get(id),
    apply(items) {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item?.problemId) continue;
        grades.set(item.problemId, { ...item });
        const nav = getNav(item.problemId);
        if (nav?.button?.isConnected) decorateLiveGrade(nav.button, grades.get(item.problemId), nav);
      }
      const selected = getSelected();
      if (selected && grades.has(selected) && getResultHost()?.isConnected) showCurrent();
    },
    decorate(id, nav) { decorateLiveGrade(nav.button, grades.get(id), nav); },
    showCurrent,
    clear() { grades.clear(); }
  };
}

/** 상태 표시줄 문구: 실제 동기화 시각과 연결 상태. */
export function liveStatusText({ connection = null, lastSyncedAt = null, otherSessionActive = false } = {}) {
  const parts = [];
  if (connection === 'online') parts.push('교사 화면 연결됨');
  else if (connection === 'offline' || connection === 'error') parts.push('교사 화면 연결 끊김 · 재시도 중');
  else if (connection === 'access_changed') parts.push('수업 접근 권한이 변경됨');
  if (lastSyncedAt) parts.push(`마지막 동기화 ${formatTime(lastSyncedAt)}`);
  if (otherSessionActive) parts.push('다른 PC에서도 접속 중');
  return parts.join(' · ');
}

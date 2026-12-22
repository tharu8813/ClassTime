// 실시간 학습 현황 탭(ClassTime Editor 온라인 채점 창). docs/backend/LIVE_LEARNING_MONITOR.md
// - 학생 목록·상세는 10초 간격 변경분 폴링(인증된 Worker API). 탭이 보일 때만 폴링한다.
// - 학생 코드는 공통 읽기 전용 뷰어(code-viewer.mjs, Monaco)로만 표시하며 수정 경로가 없다.
// - 채점 이력의 각 행은 채점 시점 리비전의 불변 초안 객체를 가리켜, 이후 학생이 코드를 바꿔도 그 시점 코드를 다시 연다.
// - 자동 갱신은 일시 중지·다시 시작할 수 있고, 코드가 갱신돼도 같은 파일의 스크롤 위치를 유지한다.
// - 추후 채점 문제만 정답·오답·점수·사유·피드백을 기록한다. 기록은 화면에서 확인한 초안 리비전에 고정되고,
//   그 사이 학생 코드가 바뀌었거나 다른 교사가 먼저 채점했으면 서버가 거부(409)하고 최신 상태를 다시 불러온다.
import { el, action, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { emptyState, field, loadingState, pill, section, segmented, select, table } from './online-ui.mjs';
import { formatDateTime } from './cloud-workspace-client.mjs';
import { describeGradingError, formatScore } from './cloud-grading-client.mjs';
import { createReadOnlyCodeViewer } from './code-viewer.mjs';

export const LIVE_POLL_MS = 10_000;

const STATE_LABEL = { not_started: '시작 전', in_progress: '푸는 중', locally_passed: '정답 확인 통과', completed: '완료' };

export function percent(done, total) {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

export function filterLiveStudents(items, { search = '', online = 'all', sort = 'name' } = {}) {
  const q = search.trim().toLowerCase();
  const rows = items.filter(row => (!q || row.studentDisplayName.toLowerCase().includes(q))
    && (online === 'all' || (online === 'online' ? row.online : !row.online)));
  const by = {
    name: (a, b) => a.studentDisplayName.localeCompare(b.studentDisplayName, 'ko', { numeric: true }),
    progress: (a, b) => percent(b.completedProblems, b.totalProblems) - percent(a.completedProblems, a.totalProblems),
    pending: (a, b) => b.pendingReviewProblems - a.pendingReviewProblems,
    recent: (a, b) => Date.parse(b.lastSeenAt || 0) - Date.parse(a.lastSeenAt || 0)
  }[sort] || (() => 0);
  return [...rows].sort((a, b) => (sort === 'name' ? 0 : (b.online === a.online ? 0 : b.online ? 1 : -1)) || by(a, b));
}

export function problemResultLabel(item) {
  const grade = item.liveGrade;
  if (grade) {
    const base = grade.passed ? '정답' : '오답';
    return item.draftRevision && grade.reviewedRevision < item.draftRevision ? `${base} · 이후 코드 고침(채점 대기)` : base;
  }
  if (item.officialPassed !== null) return item.officialPassed ? '정답(공식)' : '오답(공식)';
  if (item.deferredGrading && item.draftRevision) return '채점 대기';
  return STATE_LABEL[item.state] || STATE_LABEL.not_started;
}

function resultTone(item) {
  if (item.liveGrade) return item.draftRevision && item.liveGrade.reviewedRevision < item.draftRevision ? 'warn' : item.liveGrade.passed ? 'ok' : 'err';
  if (item.officialPassed !== null && item.officialPassed !== undefined) return item.officialPassed ? 'ok' : 'err';
  return item.deferredGrading && item.draftRevision ? 'warn' : '';
}

const clock = iso => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
};

const emptyForm = () => ({ passed: null, score: '', reason: '', feedback: '' });

export const LIVE_UNAVAILABLE_TEXT = '이 서버에는 실시간 학습 현황이 아직 적용되지 않았습니다. 적용된 뒤 이 탭을 다시 여세요.';

export const LIVE_PROBLEM_FILTERS = Object.freeze([['all', '전체'], ['pending', '채점 대기'], ['wrong', '오답'], ['working', '푸는 중'], ['not_started', '시작 전']]);

/** One status per problem, for the counts and the filter: correct · wrong · pending · working · not_started. */
export function liveProblemStatus(item) {
  const grade = item?.liveGrade;
  if (item?.deferredGrading && item.draftRevision && (!grade || grade.reviewedRevision < item.draftRevision)) return 'pending';
  if (grade) return grade.passed ? 'correct' : 'wrong';
  if (item?.officialPassed === true) return 'correct';
  if (item?.officialPassed === false) return 'wrong';
  if (item?.state === 'completed' || item?.state === 'locally_passed') return 'correct';
  if (item?.state === 'in_progress' || item?.draftRevision) return 'working';
  return 'not_started';
}

export function countLiveProblems(items = []) {
  const counts = { all: items.length, correct: 0, wrong: 0, pending: 0, working: 0, not_started: 0 };
  for (const item of items) counts[liveProblemStatus(item)]++;
  return counts;
}

/**
 * Groups a student's problems by the lesson they belong to, in the lecture's own lesson and problem order.
 * Problems the open workspace does not know (deleted or not synced yet) go last, by title.
 * → [{ id, title, items: [{ item, status, number }] }]
 */
export function groupLiveProblems(items = [], workspace = null) {
  const where = new Map();
  const lessons = Array.isArray(workspace?.lessons) ? workspace.lessons : [];
  lessons.forEach((lesson, lessonIndex) => (lesson?.problems || []).forEach((problem, problemIndex) => {
    if (problem?.id) where.set(problem.id, { lessonIndex, problemIndex });
  }));
  const groups = lessons.map((lesson, index) => ({ id: lesson.id, title: lesson.title || `${index + 1}교시`, items: [] }));
  const rest = { id: '', title: lessons.length ? '기타 문제' : '문제', items: [] };
  for (const item of items) {
    const at = where.get(item.localProblemId) || where.get(item.problemId);
    const entry = { item, status: liveProblemStatus(item), number: at ? `${at.lessonIndex + 1}-${at.problemIndex + 1}` : '', order: at?.problemIndex ?? 0 };
    (at ? groups[at.lessonIndex] : rest).items.push(entry);
  }
  for (const group of groups) group.items.sort((a, b) => a.order - b.order);
  rest.items.sort((a, b) => String(a.item.problemTitle || '').localeCompare(String(b.item.problemTitle || ''), 'ko', { numeric: true }));
  return [...groups, rest].filter(group => group.items.length)
    .map(({ id, title, items: entries }) => ({ id, title, items: entries.map(({ item, status, number }) => ({ item, status, number })) }));
}

export function createLiveLearningTab({ client, cloudWorkspaceId, rerender, isActive, showError, monaco = null, workspace = null }) {
  const state = {
    problemFilter: 'all', openGroups: new Map(), // lessonId -> folded/unfolded by the teacher
    overview: null, filters: { search: '', online: 'all', sort: 'name' },
    enrollmentId: null, detail: null, problemId: null, code: null, codeKey: null,
    // viewing: 채점 이력에서 연 과거 리비전 { gradeId, revision, objectId, sha256, code }. null이면 현재 초안.
    viewing: null, paused: false, unavailable: false,
    history: null, saving: false, detailError: false,
    forms: new Map() // `${enrollmentId}:${problemId}` -> what the teacher entered but did not record yet
  };
  let timer = null, stopped = true, token = 0, viewer = null;

  function formFor() {
    const key = `${state.enrollmentId}:${state.problemId}`;
    if (!state.forms.has(key)) state.forms.set(key, emptyForm());
    return state.forms.get(key);
  }

  function keyed(button, key) { button.setAttribute('data-focus-key', key); return button; }

  function codeViewer() {
    return (viewer ||= createReadOnlyCodeViewer({ monaco, label: '학생 코드 (읽기 전용)' }));
  }

  function resetProblemView() {
    state.code = null; state.codeKey = null; state.viewing = null;
    viewer?.dispose(); viewer = null;
  }

  async function poll() {
    if (stopped || state.paused) return;
    const my = ++token;
    const res = await client.getLiveOverview(cloudWorkspaceId);
    if (stopped || my !== token) return;
    if (res?.ok) state.overview = res;
    else if (!state.overview && res?.error?.code === 'not_found') {
      // The server does not have the live learning routes yet: say so once and stop polling.
      state.unavailable = true; stopped = true; rerender();
      return;
    } else showError(res?.error);
    if (state.enrollmentId) await loadDetail({ quiet: true });
    if (!stopped && isActive()) rerender({ auto: true });
    if (!stopped && !state.paused) timer = setTimeout(poll, LIVE_POLL_MS);
  }

  function setPaused(paused) {
    state.paused = paused;
    clearTimeout(timer); timer = null;
    if (!paused && !stopped) void poll();
    rerender();
  }

  function pauseButton() {
    return keyed(state.paused
      ? action('자동 갱신 다시 시작', () => setPaused(false), 'button compact', 'play')
      : action('자동 갱신 일시 중지', () => setPaused(true), 'button subtle compact', 'pause'), 'pause');
  }

  async function openRevision(entry) {
    if (!entry.reviewObjectId || !entry.reviewSha256) { toast('채점했을 때의 코드를 찾을 수 없습니다.', 'error'); return; }
    state.viewing = { gradeId: entry.gradeId, revision: entry.reviewedRevision, objectId: entry.reviewObjectId, sha256: entry.reviewSha256, code: null };
    rerender();
    const res = await client.loadLiveDraftCode({ cloudWorkspaceId, draftObjectId: entry.reviewObjectId, draftSha256: entry.reviewSha256 });
    if (state.viewing?.gradeId !== entry.gradeId) return;
    state.viewing.code = res?.ok ? res : { error: res?.error };
    rerender();
  }

  async function loadDetail({ quiet = false } = {}) {
    const enrollmentId = state.enrollmentId;
    const res = await client.getLiveStudent({ cloudWorkspaceId, enrollmentId });
    if (state.enrollmentId !== enrollmentId) return; // another student was opened meanwhile
    state.detailError = !res?.ok && !state.detail;
    if (!res?.ok) { if (!quiet) showError(res?.error); return; }
    state.detail = res;
    if (state.problemId) await loadProblem({ quiet: true });
  }

  function currentItem() {
    return state.detail?.items.find(item => item.problemId === state.problemId) || null;
  }

  async function loadProblem({ quiet = false } = {}) {
    const item = currentItem();
    if (!item) return;
    // 초안 객체는 리비전마다 새 객체라 ID가 같으면 다시 받을 필요가 없다.
    const here = () => state.problemId === item.problemId; // the teacher may open another problem while this loads
    const key = item.draftObjectId ? `${item.draftObjectId}:${item.draftSha256}` : null;
    if (key && key !== state.codeKey) {
      state.codeKey = key; state.code = null;
      const res = await client.loadLiveDraftCode({ cloudWorkspaceId, draftObjectId: item.draftObjectId, draftSha256: item.draftSha256 });
      if (!here() || state.codeKey !== key) return;
      state.code = res?.ok ? res : { error: res?.error };
    } else if (!key) { state.code = null; state.codeKey = null; }
    if (item.deferredGrading && item.liveGradeCount > 0) {
      const res = await client.listLiveGrades({ cloudWorkspaceId, enrollmentId: state.enrollmentId, problemId: item.problemId });
      if (!here()) return;
      if (res?.ok) state.history = res.items; else if (!quiet) showError(res?.error);
    } else state.history = [];
  }

  // `item` is what was on screen: newer code that arrived while the teacher was typing is refused by the server, not graded unseen.
  async function submitGrade(item) {
    if (!item || state.saving) return;
    const form = formFor();
    if (form.passed === null) { toast('정답인지 오답인지 고르세요.', 'warning'); return; }
    const score = form.score === '' ? null : Number(form.score);
    if (score !== null && (!Number.isFinite(score) || score < 0 || score > (item.maxPoints ?? 10000))) { toast(`점수는 0~${formatScore(item.maxPoints)}점입니다.`, 'warning'); return; }
    state.saving = true; rerender();
    try {
      const res = await client.recordLiveGrade({
        cloudWorkspaceId, enrollmentId: state.enrollmentId, problemId: item.problemId,
        expectedDraftRevision: item.draftRevision, expectedPreviousGradeId: item.liveGrade?.gradeId ?? null,
        passed: form.passed, score, reason: form.reason, feedback: form.feedback
      });
      if (res?.ok) {
        toast(res.replayed ? '이미 기록된 채점입니다.' : '채점 결과를 학생에게 보냈습니다.', 'success');
        Object.assign(form, emptyForm());
      } else if (res?.error?.code === 'revision_conflict') {
        toast('그사이 학생이 코드를 고쳤거나 다른 선생님이 먼저 채점했습니다. 최신 내용을 확인하고 다시 채점하세요.', 'warning');
      } else showError(res?.error);
      await loadDetail({ quiet: true });
    } finally { state.saving = false; rerender(); }
  }

  async function openStudent(enrollmentId) {
    state.enrollmentId = enrollmentId; state.detail = null; state.detailError = false; state.problemId = null; state.problemFilter = 'all'; state.openGroups.clear();
    resetProblemView();
    rerender(); await loadDetail(); rerender();
  }

  async function openProblem(problemId) {
    if (state.problemId !== problemId) resetProblemView();
    state.problemId = problemId; state.history = null;
    rerender(); await loadProblem(); rerender();
  }

  function renderList() {
    const wrap = el('div', 'live-learning-list online-section');
    if (state.unavailable) { wrap.append(emptyState('실시간 학습 현황을 쓸 수 없습니다.', LIVE_UNAVAILABLE_TEXT)); return wrap; }
    const bar = el('div', 'online-toolbar');
    const search = el('input', 'field-input');
    search.type = 'search'; search.placeholder = '학생 이름 검색'; search.value = state.filters.search;
    search.setAttribute('aria-label', '학생 이름 검색');
    search.addEventListener('input', () => { state.filters.search = search.value; rerender({ keepFocus: search }); });
    const filter = (key, value) => { state.filters[key] = value; rerender(); };
    bar.append(search,
      segmented([['all', '전체'], ['online', '접속 중'], ['offline', '나감']], state.filters.online, v => filter('online', v), '접속 상태'),
      select([['name', '이름 순'], ['progress', '진행률 높은 순'], ['pending', '채점 대기 많은 순'], ['recent', '최근 접속 순']], state.filters.sort, v => filter('sort', v), '정렬'),
      pauseButton());
    wrap.append(bar);
    if (!state.overview) { wrap.append(loadingState('학습 현황을 불러오는 중…', { shape: 'table' })); return wrap; }
    const all = state.overview.items, online = all.filter(row => row.online).length;
    const pending = all.reduce((sum, row) => sum + (row.pendingReviewProblems || 0), 0);
    wrap.append(el('p', 'small-muted', `학생 ${all.length}명 중 ${online}명 접속 중${pending ? ` · 채점 대기 ${pending}문제` : ''} · ${state.paused ? `자동 갱신 멈춤 (${clock(state.overview.serverTime)} 기준)` : `${clock(state.overview.serverTime)} 기준, ${LIVE_POLL_MS / 1000}초마다 갱신`}`));
    if (!all.length) { wrap.append(emptyState('아직 참여한 학생이 없습니다.', '[강의 운영] → [학생]에서 입장 코드를 만들어 학생에게 알려 주세요.')); return wrap; }
    const rows = filterLiveStudents(all, state.filters);
    if (!rows.length) { wrap.append(emptyState('조건에 맞는 학생이 없습니다.', '', action('검색 조건 지우기', () => { Object.assign(state.filters, { search: '', online: 'all' }); rerender(); }, 'button'))); return wrap; }
    const { wrap: tw, body } = table(['학생', '지금 푸는 문제', '진행', '정답 / 오답', '채점 대기', '마지막 접속', ''], { label: '학생별 학습 현황' });
    for (const row of rows) {
      const tr = el('tr'), name = el('td', 'online-cell-name', row.studentDisplayName);
      name.append(row.enrollmentStatus === 'blocked' ? pill('차단됨', 'err') : row.online ? pill('접속 중', 'ok') : pill('나감'));
      const progress = el('td'), bar = el('progress', 'live-progress'), done = percent(row.completedProblems, row.totalProblems);
      bar.max = 100; bar.value = done; bar.setAttribute('aria-label', `${row.studentDisplayName} 진행률 ${done}%`);
      progress.append(bar, el('span', 'small-muted', `${row.completedProblems} / ${row.totalProblems}`));
      const waiting = el('td');
      if (row.pendingReviewProblems) waiting.append(pill(`${row.pendingReviewProblems}문제`, 'warn')); else waiting.textContent = '—';
      const open = el('td', 'online-cell-action');
      const button = keyed(action('열기', () => openStudent(row.enrollmentId), 'button compact'), `student:${row.enrollmentId}`);
      button.setAttribute('aria-label', `${row.studentDisplayName} 학습 현황 열기`);
      open.append(button);
      tr.append(name, el('td', '', row.online ? row.currentProblemTitle || '—' : '—'), progress, el('td', '', `${row.correctProblems} / ${row.incorrectProblems}`), waiting,
        el('td', 'small-muted', row.lastSeenAt ? formatDateTime(row.lastSeenAt) : '—'), open);
      body.append(tr);
    }
    wrap.append(tw);
    return wrap;
  }

  function noteLine(text, ...extra) {
    const node = el('div', 'online-note is-warn');
    node.append(svgIcon('warning'), el('span', '', text), ...extra);
    return node;
  }

  function renderCode() {
    const node = el('div', 'cloud-grading-code');
    const item = currentItem();
    const past = state.viewing;
    if (past) {
      const back = action('지금 코드 보기', () => { state.viewing = null; state.codeKey = null; void loadProblem({ quiet: true }).then(() => rerender()); rerender(); }, 'button compact');
      node.append(noteLine(item?.draftRevision && item.draftRevision !== past.revision ? '채점했을 때의 코드입니다. 학생은 그 뒤에 코드를 고쳤습니다.' : '채점했을 때의 코드입니다.', back));
    } else {
      if (!item?.draftObjectId) { node.append(emptyState('아직 온라인에 저장된 코드가 없습니다.', '학생이 코드를 쓰면 여기에 나타납니다.')); return node; }
      node.append(el('p', 'small-muted', `${formatDateTime(item.draftUpdatedAt)}에 저장된 코드${state.paused ? ' · 자동 갱신 멈춤' : ''}`));
    }
    const code = past ? past.code : state.code;
    if (!code) { node.append(loadingState('코드를 불러오는 중…', { shape: 'code' })); return node; }
    if (code.error) {
      const info = describeGradingError(code.error);
      node.append(emptyState(info.title, info.message, past ? null : action('다시 시도', async () => { state.codeKey = null; state.code = null; rerender(); await loadProblem(); rerender(); }, 'button', 'refresh')));
      return node;
    }
    if (code.manifest?.quizAnswer) {
      const answer = section(past ? '채점했을 때의 답안' : '작성한 답안');
      answer.append(el('p', 'student-feedback-body', code.manifest.quizAnswer.values.join(' · ') || '(빈 답안)'));
      node.append(answer);
    }
    const files = code.files || [];
    if (!files.length) return node;
    const view = codeViewer();
    view.setFiles(files, past ? `review:${past.objectId}` : `draft:${state.codeKey}`);
    node.append(view.element);
    return node;
  }

  function renderGradeForm() {
    const item = currentItem();
    const node = section('선생님 채점');
    if (!item.deferredGrading) { node.append(el('p', 'small-muted', '자동으로 채점하는 문제입니다. 학생이 제출하면 제출 목록에서 채점하세요.')); return node; }
    if (item.liveGrade) {
      const g = item.liveGrade, changed = item.draftRevision && g.reviewedRevision < item.draftRevision;
      const card = el('div', `student-result${g.passed ? ' is-pass' : ' is-fail'}`), score = el('div', 'student-result-score');
      score.append(pill(g.passed ? '정답' : '오답', g.passed ? 'ok' : 'err'), el('strong', '', formatScore(g.score, g.maxPoints)));
      card.append(score, el('span', 'small-muted', formatDateTime(g.recordedAt)));
      node.append(card);
      if (changed) node.append(noteLine('채점한 뒤에 학생이 코드를 고쳤습니다. 고친 코드를 확인하고 다시 채점하세요.'));
    }
    if (!item.draftRevision) { node.append(el('p', 'small-muted', '학생이 쓴 코드가 저장되면 채점할 수 있습니다.')); return node; }
    const draft = formFor(), form = el('div', 'online-form');
    const choice = segmented([[true, '정답'], [false, '오답']], draft.passed, value => { draft.passed = value; rerender(); }, '채점 결과', { disabled: state.saving });
    const bind = (input, key, options) => { Object.assign(input, options); input.value = draft[key]; input.addEventListener('input', () => { draft[key] = input.value; }); return input; };
    const score = bind(el('input', 'field-input'), 'score', { type: 'number', min: '0', max: String(item.maxPoints ?? ''), step: '0.01', placeholder: `비우면 정답 ${formatScore(item.maxPoints)}점, 오답 0점` });
    const feedback = bind(el('textarea', 'field-input'), 'feedback', { rows: 3, maxLength: 20000, placeholder: '학생에게 보일 설명' });
    const reason = bind(el('input', 'field-input'), 'reason', { type: 'text', maxLength: 2000 });
    const submit = keyed(action(state.saving ? '보내는 중…' : item.liveGrade ? '다시 채점해 보내기' : '채점 결과 보내기', () => submitGrade(item), 'button primary'), 'grade');
    submit.disabled = state.saving || Boolean(state.viewing);
    form.append(choice, field('점수 (선택)', score), field('피드백 (선택)', feedback), field('채점 메모 (선택)', reason, '점수를 정한 이유를 채점 이력에 남깁니다.'), submit);
    if (state.viewing) form.append(el('p', 'small-muted', '채점하려면 먼저 지금 코드를 여세요.'));
    node.append(form);
    if (state.history?.length) {
      const list = el('div', 'online-list');
      for (const h of state.history) {
        const row = el('div', 'online-row'), main = el('div', 'online-row-main'), title = el('div', 'online-row-title');
        title.append(pill(h.passed ? '정답' : '오답', h.passed ? 'ok' : 'err'), el('span', '', formatScore(h.score, h.maxPoints)));
        main.append(title, el('span', 'small-muted', `${formatDateTime(h.recordedAt)} · ${h.recordedByName}`));
        const words = [h.feedback, h.reason && `메모: ${h.reason}`].filter(Boolean).join('\n');
        if (words) main.append(el('p', 'student-feedback-body', words));
        row.append(main);
        if (h.reviewObjectId && h.reviewSha256) {
          const open = keyed(action('그때 코드', () => openRevision(h), 'button subtle compact'), `history:${h.gradeId}`);
          open.disabled = state.viewing?.gradeId === h.gradeId;
          row.append(open);
        }
        list.append(row);
      }
      node.append(el('h4', 'online-subhead', '채점 이력'), list);
    }
    return node;
  }

  // A lesson opens by itself when it needs the teacher (pending, wrong, in progress) or holds the open problem;
  // finished and untouched lessons stay folded so a long lecture is one screen. The teacher's own choice wins.
  function isGroupOpen(group, groups) {
    if (state.openGroups.has(group.id)) return state.openGroups.get(group.id);
    if (group.items.some(entry => entry.item.problemId === state.problemId)) return true;
    if (group.items.some(entry => ['pending', 'wrong', 'working'].includes(entry.status))) return true;
    // Nothing needs attention anywhere: open the first lesson not finished yet.
    const busy = groups.some(other => other.items.some(entry => ['pending', 'wrong', 'working'].includes(entry.status)));
    return !busy && group === (groups.find(other => other.items.some(entry => entry.status !== 'correct')) || groups[0]);
  }

  // One student's problems in the lecture's own order: grouped by lesson (교시), numbered, with a count per
  // lesson and a filter, instead of one long list in the order the server happened to return them.
  function renderProblemList() {
    const column = el('div', 'live-problem-column');
    const groups = groupLiveProblems(state.detail.items, workspace);
    const counts = countLiveProblems(state.detail.items);
    const filter = LIVE_PROBLEM_FILTERS.some(([id]) => id === state.problemFilter) ? state.problemFilter : 'all';
    const summary = el('div', 'live-problem-summary');
    for (const [id, label, tone] of [['correct', '정답', 'ok'], ['wrong', '오답', 'err'], ['pending', '채점 대기', 'warn'], ['working', '푸는 중', ''], ['not_started', '시작 전', '']]) {
      const chip = el('span', `live-problem-count${tone ? ` is-${tone}` : ''}`);
      chip.append(el('strong', '', String(counts[id])), el('span', '', label));
      summary.append(chip);
    }
    const filters = select(LIVE_PROBLEM_FILTERS.map(([id, label]) => [id, id === 'all' ? `전체 ${counts.all}문제` : `${label} ${counts[id] ?? 0}`]), filter,
      value => { state.problemFilter = value; rerender(); }, '문제 상태로 거르기');
    filters.classList?.add('live-problem-filter');
    const list = el('div', 'live-problem-groups'); list.setAttribute('data-scroll', 'problems');
    let shown = 0;
    for (const group of groups) {
      const items = group.items.filter(entry => filter === 'all' || entry.status === filter);
      if (!items.length) continue;
      shown += items.length;
      const block = el('section', 'live-problem-group');
      const done = group.items.filter(entry => entry.status === 'correct').length;
      const open = filter !== 'all' || isGroupOpen(group, groups);
      const head = keyed(action('', () => { state.openGroups.set(group.id, !open); rerender(); }, 'live-problem-group-head'), `group:${group.id}`);
      head.setAttribute('aria-expanded', String(open));
      head.setAttribute('aria-label', `${group.title} ${open ? '접기' : '펼치기'}, ${group.items.length}문제 중 ${done}문제 정답`);
      const meter = el('progress', 'live-progress'); meter.max = Math.max(1, group.items.length); meter.value = done;
      meter.setAttribute('aria-hidden', 'true');
      const waiting = group.items.filter(entry => entry.status === 'pending').length;
      head.append(svgIcon('right'), el('strong', '', group.title),
        waiting ? pill(`채점 대기 ${waiting}`, 'warn') : el('span', 'small-muted', `${done} / ${group.items.length}`), meter);
      block.append(head);
      if (!open) { list.append(block); continue; }
      for (const { item, number } of items) {
        const selected = item.problemId === state.problemId;
        const row = keyed(action('', () => openProblem(item.problemId), `online-row live-problem-row${selected ? ' selected' : ''}`), `problem:${item.problemId}`);
        if (selected) row.setAttribute('aria-current', 'true');
        row.setAttribute('aria-label', `${item.problemTitle || '문제'} 보기, ${problemResultLabel(item)}`);
        const main = el('span', 'online-row-main');
        const name = el('span', 'online-row-title');
        if (number) name.append(el('span', 'live-problem-number', number));
        name.append(el('span', '', item.problemTitle || '문제'));
        const meta = [item.countedAttempts ? `정답 확인 ${item.countedAttempts}번` : '', item.draftUpdatedAt ? `${formatDateTime(item.draftUpdatedAt)} 저장` : ''].filter(Boolean).join(' · ');
        main.append(name, el('span', 'small-muted', meta || '아직 시작하지 않음'));
        row.append(main, pill(problemResultLabel(item), resultTone(item)));
        block.append(row);
      }
      list.append(block);
    }
    if (!shown) list.append(emptyState('이 상태의 문제가 없습니다.', '', action('전체 보기', () => { state.problemFilter = 'all'; rerender(); }, 'button compact')));
    column.append(summary, filters, list);
    return column;
  }

  function renderDetail() {
    const wrap = el('div', 'live-learning-detail');
    const student = state.overview?.items.find(row => row.enrollmentId === state.enrollmentId);
    const top = el('div', 'online-section-head'), title = el('div', 'online-row-title');
    title.append(keyed(action('학생 목록', () => { state.enrollmentId = null; state.detail = null; state.problemId = null; resetProblemView(); rerender(); }, 'button subtle compact', 'back'), 'back'),
      el('h3', '', student?.studentDisplayName || '학생'), student?.online ? pill('접속 중', 'ok') : pill('나감'));
    top.append(title, pauseButton());
    wrap.append(top);
    if (!state.detail) {
      wrap.append(state.detailError ? emptyState('학생의 학습 현황을 불러오지 못했습니다.', '', action('다시 시도', () => openStudent(state.enrollmentId), 'button', 'refresh')) : loadingState());
      return wrap;
    }
    if (!state.detail.items.length) { wrap.append(emptyState('이 학생에게 보이는 문제가 없습니다.')); return wrap; }
    const split = el('div', 'live-split');
    split.append(renderProblemList());
    if (currentItem()) {
      const side = el('div', 'cloud-grading-side'); side.setAttribute('data-scroll', 'side');
      side.append(renderGradeForm());
      split.append(renderCode(), side);
    } else split.append(emptyState('문제를 고르세요.', '학생이 쓴 코드와 채점 결과를 볼 수 있습니다.'));
    wrap.append(split);
    return wrap;
  }

  return {
    hasDraft: () => [...state.forms.values()].some(f => f.passed !== null || f.score !== '' || f.reason.trim() || f.feedback.trim()),
    // The problem list and the side column scroll on their own; keep their place through the 10-second refresh.
    scrollPositions: root => [...(root.querySelectorAll?.('[data-scroll]') || [])].map(node => [node.getAttribute('data-scroll'), node.scrollTop]),
    restoreScroll(root, saved = []) { for (const [key, top] of saved) { const node = root.querySelector?.(`[data-scroll="${key}"]`); if (node) node.scrollTop = top; } },
    render() { return state.enrollmentId ? renderDetail() : renderList(); },
    start() { if (!stopped) return; stopped = false; state.unavailable = false; void poll(); },
    stop() { stopped = true; token++; clearTimeout(timer); timer = null; },
    dispose() { this.stop(); resetProblemView(); },
    // 교사가 코드 뷰어 안에 포커스를 둔 동안에는 화면 전체를 다시 그리지 않고 뷰어 내용만 제자리에서 바꾼다.
    refreshViewerInPlace() {
      if (viewer && !state.viewing && state.code?.files) viewer.setFiles(state.code.files, `draft:${state.codeKey}`);
    },
    state
  };
}

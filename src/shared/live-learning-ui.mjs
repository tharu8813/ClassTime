// 실시간 학습 현황 탭(ClassTime Editor 온라인 채점 창). docs/backend/LIVE_LEARNING_MONITOR.md
// - 학생 목록·상세는 10초 간격 변경분 폴링(인증된 Worker API). 탭이 보일 때만 폴링한다.
// - 학생 코드는 공통 읽기 전용 뷰어(code-viewer.mjs, Monaco)로만 표시하며 수정 경로가 없다.
// - 채점 이력의 각 행은 채점 시점 리비전의 불변 초안 객체를 가리켜, 이후 학생이 코드를 바꿔도 그 시점 코드를 다시 연다.
// - 자동 갱신은 일시 중지·다시 시작할 수 있고, 코드가 갱신돼도 같은 파일의 스크롤 위치를 유지한다.
// - 추후 채점 문제만 정답·오답·점수·사유·피드백을 기록한다. 기록은 화면에서 확인한 초안 리비전에 고정되고,
//   그 사이 학생 코드가 바뀌었거나 다른 교사가 먼저 채점했으면 서버가 거부(409)하고 최신 상태를 다시 불러온다.
import { el, action, clear, toast } from './dom.mjs';
import { formatDateTime } from './cloud-workspace-client.mjs';
import { describeGradingError, formatScore } from './cloud-grading-client.mjs';
import { createReadOnlyCodeViewer } from './code-viewer.mjs';

export const LIVE_POLL_MS = 10_000;

const STATE_LABEL = { not_started: '미풀이', in_progress: '풀이 중', locally_passed: '정답 확인 통과', completed: '완료' };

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
    return item.draftRevision && grade.reviewedRevision < item.draftRevision ? `${base} · 이후 코드 변경(채점 대기)` : base;
  }
  if (item.officialPassed !== null) return item.officialPassed ? '정답(공식)' : '오답(공식)';
  if (item.deferredGrading && item.draftRevision) return '채점 대기';
  return STATE_LABEL[item.state] || '미풀이';
}

function table(headers) {
  const wrap = el('div', 'gradebook-table-wrap'), node = el('table', 'gradebook-table'), body = el('tbody');
  const head = el('thead'), tr = el('tr');
  for (const h of headers) tr.append(el('th', '', h));
  head.append(tr); node.append(head, body); wrap.append(node);
  return { wrap, body };
}

export const LIVE_UNAVAILABLE_TEXT = '연결된 서버에 실시간 학습 현황 기능이 아직 적용되지 않았습니다. 서버가 갱신되면 이 탭을 다시 여세요.';

export function createLiveLearningTab({ client, cloudWorkspaceId, rerender, isActive, showError, monaco = null }) {
  const state = {
    overview: null, filters: { search: '', online: 'all', sort: 'name' },
    enrollmentId: null, detail: null, problemId: null, code: null, codeKey: null,
    // viewing: 채점 이력에서 연 과거 리비전 { gradeId, revision, objectId, sha256, code }. null이면 현재 초안.
    viewing: null, paused: false, unavailable: false,
    history: null, form: { passed: null, score: '', reason: '', feedback: '' }, saving: false
  };
  let timer = null, stopped = true, token = 0, viewer = null;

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
    return state.paused
      ? action('자동 갱신 다시 시작', () => setPaused(false), 'button primary compact', 'play')
      : action('자동 갱신 일시 중지', () => setPaused(true), 'button subtle compact', 'pause');
  }

  async function openRevision(entry) {
    if (!entry.reviewObjectId || !entry.reviewSha256) { toast('이 채점 시점 코드를 찾을 수 없습니다.', 'error'); return; }
    state.viewing = { gradeId: entry.gradeId, revision: entry.reviewedRevision, objectId: entry.reviewObjectId, sha256: entry.reviewSha256, code: null };
    rerender();
    const res = await client.loadLiveDraftCode({ cloudWorkspaceId, draftObjectId: entry.reviewObjectId, draftSha256: entry.reviewSha256 });
    if (state.viewing?.gradeId !== entry.gradeId) return;
    state.viewing.code = res?.ok ? res : { error: res?.error };
    rerender();
  }

  async function loadDetail({ quiet = false } = {}) {
    const res = await client.getLiveStudent({ cloudWorkspaceId, enrollmentId: state.enrollmentId });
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
    const key = item.draftObjectId ? `${item.draftObjectId}:${item.draftSha256}` : null;
    if (key && key !== state.codeKey) {
      state.codeKey = key; state.code = null;
      const res = await client.loadLiveDraftCode({ cloudWorkspaceId, draftObjectId: item.draftObjectId, draftSha256: item.draftSha256 });
      state.code = res?.ok ? res : { error: res?.error };
    } else if (!key) { state.code = null; state.codeKey = null; }
    if (item.deferredGrading && item.liveGradeCount > 0) {
      const res = await client.listLiveGrades({ cloudWorkspaceId, enrollmentId: state.enrollmentId, problemId: item.problemId });
      if (res?.ok) state.history = res.items; else if (!quiet) showError(res?.error);
    } else state.history = [];
  }

  async function submitGrade() {
    const item = currentItem();
    if (!item || state.saving) return;
    if (state.form.passed === null) { toast('정답 또는 오답을 선택하세요.', 'error'); return; }
    const score = state.form.score === '' ? null : Number(state.form.score);
    if (score !== null && (!Number.isFinite(score) || score < 0 || score > (item.maxPoints ?? 10000))) { toast(`점수는 0~${formatScore(item.maxPoints)}점입니다.`, 'error'); return; }
    state.saving = true; rerender();
    try {
      const res = await client.recordLiveGrade({
        cloudWorkspaceId, enrollmentId: state.enrollmentId, problemId: item.problemId,
        expectedDraftRevision: item.draftRevision, expectedPreviousGradeId: item.liveGrade?.gradeId ?? null,
        passed: state.form.passed, score, reason: state.form.reason, feedback: state.form.feedback
      });
      if (res?.ok) {
        toast(res.replayed ? '이미 기록된 채점입니다.' : '채점 결과를 기록했습니다. 학생 화면에 자동으로 반영됩니다.', 'success');
        state.form = { passed: null, score: '', reason: '', feedback: '' };
      } else if (res?.error?.code === 'revision_conflict') {
        toast('학생 코드가 바뀌었거나 다른 선생님이 먼저 채점했습니다. 최신 내용을 불러왔으니 확인 후 다시 채점하세요.', 'error');
      } else showError(res?.error);
      await loadDetail({ quiet: true });
    } finally { state.saving = false; rerender(); }
  }

  function renderList() {
    const wrap = el('div', 'live-learning-list');
    const bar = el('div', 'row-buttons cloud-grading-filters');
    const search = el('input', 'field-input');
    search.type = 'search'; search.placeholder = '학생 이름 검색'; search.value = state.filters.search;
    search.setAttribute('aria-label', '학생 이름 검색');
    search.addEventListener('input', () => { state.filters.search = search.value; rerender({ keepFocus: search }); });
    const sel = (options, key, label) => {
      const node = el('select', 'field-input'); node.setAttribute('aria-label', label);
      for (const [v, t] of options) { const o = el('option', '', t); o.value = v; node.append(o); }
      node.value = state.filters[key];
      node.addEventListener('change', () => { state.filters[key] = node.value; rerender(); });
      return node;
    };
    bar.append(pauseButton(), search,
      sel([['all', '전체'], ['online', '온라인'], ['offline', '오프라인']], 'online', '접속 상태'),
      sel([['name', '이름순'], ['progress', '진행률순'], ['pending', '채점 대기순'], ['recent', '최근 접속순']], 'sort', '정렬'));
    wrap.append(bar);
    if (state.unavailable) { wrap.append(el('p', 'field-warning', LIVE_UNAVAILABLE_TEXT)); return wrap; }
    if (!state.overview) { wrap.append(el('p', 'small-muted', '학습 현황을 불러오는 중…')); return wrap; }
    wrap.append(el('p', 'small-muted', `서버 기준 ${formatDateTime(state.overview.serverTime)} · ${state.paused ? '자동 갱신 일시 중지됨' : `${LIVE_POLL_MS / 1000}초마다 자동 갱신`} · ${state.overview.offlineAfterSeconds}초 이상 신호가 없으면 오프라인`));
    const rows = filterLiveStudents(state.overview.items, state.filters);
    if (!rows.length) { wrap.append(el('p', 'small-muted', '조건에 맞는 학생이 없습니다.')); return wrap; }
    const { wrap: tw, body } = table(['학생', '상태', '마지막 접속', '현재 문제', '완료', '정답/오답', '채점 대기', '진행률', '마지막 동기화', '']);
    for (const row of rows) {
      const tr = el('tr');
      const status = row.enrollmentStatus === 'blocked' ? '참여 제한' : row.online ? '● 온라인' : '○ 오프라인';
      tr.append(el('td', '', row.studentDisplayName), el('td', row.online ? 'live-online' : 'small-muted', status),
        el('td', '', row.lastSeenAt ? formatDateTime(row.lastSeenAt) : '-'),
        el('td', '', row.currentProblemTitle || '-'),
        el('td', '', `${row.completedProblems}/${row.totalProblems}`),
        el('td', '', `${row.correctProblems} / ${row.incorrectProblems}`),
        el('td', row.pendingReviewProblems ? 'live-pending' : '', String(row.pendingReviewProblems)),
        el('td', '', `${percent(row.completedProblems, row.totalProblems)}%`),
        el('td', '', row.lastDraftSyncedAt ? formatDateTime(row.lastDraftSyncedAt) : '-'));
      const open = el('td');
      open.append(action('열기', async () => {
        state.enrollmentId = row.enrollmentId; state.detail = null; state.problemId = null; resetProblemView();
        rerender(); await loadDetail(); rerender();
      }, 'button subtle compact'));
      tr.append(open);
      body.append(tr);
    }
    wrap.append(tw);
    return wrap;
  }

  function renderCode() {
    const section = el('section', 'test-card cloud-grading-code');
    const item = currentItem();
    const past = state.viewing;
    if (past) {
      section.append(el('h3', '', `채점 시점 코드 (읽기 전용) · 리비전 ${past.revision}`));
      const note = el('p', 'warning-note', item?.draftRevision && item.draftRevision !== past.revision
        ? `과거 채점 기록의 코드입니다. 학생의 현재 코드는 리비전 ${item.draftRevision}입니다.`
        : '과거 채점 기록의 코드입니다.');
      section.append(note, action('현재 코드 보기', () => { state.viewing = null; state.codeKey = null; void loadProblem({ quiet: true }).then(() => rerender()); rerender(); }, 'button subtle compact', 'refresh'));
    } else {
      section.append(el('h3', '', `작성 중인 코드 (읽기 전용) · 리비전 ${item?.draftRevision ?? '-'}`));
      if (!item?.draftObjectId) { section.append(el('p', 'small-muted', '아직 동기화된 코드가 없습니다.')); return section; }
      section.append(el('p', 'small-muted', `마지막 동기화 ${formatDateTime(item.draftUpdatedAt)}${state.paused ? ' · 자동 갱신 일시 중지됨' : ''}`));
    }
    const code = past ? past.code : state.code;
    if (!code) { section.append(el('p', 'small-muted', '코드를 내려받아 SHA-256을 확인하는 중…')); return section; }
    if (code.error) { section.append(el('p', 'field-warning', describeGradingError(code.error).message)); return section; }
    if (code.manifest?.quizAnswer) section.append(el('p', '', `${past ? '채점 시점 답안' : '작성한 답안'}: ${code.manifest.quizAnswer.values.join(' · ') || '(빈 답안)'}`));
    const files = code.files || [];
    if (!files.length) return section;
    const view = codeViewer();
    view.setFiles(files, past ? `review:${past.objectId}` : `draft:${state.codeKey}`);
    section.append(view.element);
    return section;
  }

  function renderGradeForm() {
    const item = currentItem();
    const card = el('section', 'test-card');
    card.append(el('h3', '', '추후 채점'));
    if (!item.deferredGrading) { card.append(el('p', 'small-muted', '이 문제는 자동 채점 문제입니다. 공식 성적은 제출 목록에서 관리합니다.')); return card; }
    if (item.liveGrade) {
      const g = item.liveGrade;
      card.append(el('p', '', `현재 결과: ${g.passed ? '정답' : '오답'} · ${formatScore(g.score)}/${formatScore(g.maxPoints)}점 · 리비전 ${g.reviewedRevision} 기준 · ${formatDateTime(g.recordedAt)}`));
      if (item.draftRevision && g.reviewedRevision < item.draftRevision) card.append(el('p', 'warning-note', `채점 이후 학생 코드가 리비전 ${item.draftRevision}(으)로 바뀌었습니다. 기존 결과는 새 코드에 적용되지 않습니다.`));
    }
    if (!item.draftRevision) { card.append(el('p', 'small-muted', '동기화된 코드가 있어야 채점할 수 있습니다.')); return card; }
    const choice = el('div', 'row-buttons');
    choice.append(
      action('정답 처리', () => { state.form.passed = true; rerender(); }, state.form.passed === true ? 'button primary compact' : 'button subtle compact', 'check'),
      action('오답 처리', () => { state.form.passed = false; rerender(); }, state.form.passed === false ? 'button primary compact' : 'button subtle compact', 'close'));
    const field = (label, node) => { const l = el('label', 'field'); l.append(el('span', '', label), node); return l; };
    const score = el('input', 'field-input'); score.type = 'number'; score.min = '0'; score.max = String(item.maxPoints ?? ''); score.step = '0.01';
    score.placeholder = `비우면 정답 ${formatScore(item.maxPoints)}점 · 오답 0점`; score.value = state.form.score;
    score.addEventListener('input', () => { state.form.score = score.value; });
    const reason = el('input', 'field-input'); reason.maxLength = 2000; reason.value = state.form.reason;
    reason.addEventListener('input', () => { state.form.reason = reason.value; });
    const feedback = el('textarea', 'field-input'); feedback.rows = 3; feedback.maxLength = 20000; feedback.value = state.form.feedback;
    feedback.addEventListener('input', () => { state.form.feedback = feedback.value; });
    const submit = action(item.liveGrade ? `리비전 ${item.draftRevision} 기준으로 결과 수정` : `리비전 ${item.draftRevision} 기준으로 채점`, submitGrade, 'button primary');
    submit.disabled = state.saving;
    card.append(choice, field('점수(선택)', score), field('채점 사유(선택)', reason), field('학생에게 보일 피드백(선택)', feedback), submit);
    if (state.history?.length) {
      const { wrap, body } = table(['시각', '결과', '점수', '리비전', '채점자', '사유·피드백', '']);
      for (const h of state.history) {
        const tr = el('tr');
        if (state.viewing?.gradeId === h.gradeId) tr.setAttribute('aria-selected', 'true');
        tr.append(el('td', '', formatDateTime(h.recordedAt)), el('td', '', h.passed ? '정답' : '오답'), el('td', '', `${formatScore(h.score)}/${formatScore(h.maxPoints)}`),
          el('td', '', String(h.reviewedRevision)), el('td', '', h.recordedByName), el('td', '', [h.reason, h.feedback].filter(Boolean).join(' / ')));
        const open = el('td');
        if (h.reviewObjectId && h.reviewSha256) open.append(action('채점 시점 코드', () => openRevision(h), 'button subtle compact'));
        tr.append(open);
        body.append(tr);
      }
      card.append(el('h4', '', '채점 이력'), wrap);
    }
    return card;
  }

  function renderDetail() {
    const wrap = el('div', 'live-learning-detail');
    const student = state.overview?.items.find(row => row.enrollmentId === state.enrollmentId);
    const top = el('div', 'row-buttons');
    top.append(action('← 학생 목록', () => { state.enrollmentId = null; state.detail = null; state.problemId = null; resetProblemView(); rerender(); }, 'button subtle compact'), pauseButton());
    wrap.append(top,
      el('h3', '', `${student?.studentDisplayName || '학생'} · ${student?.online ? '온라인' : '오프라인'}`));
    if (!state.detail) { wrap.append(el('p', 'small-muted', '불러오는 중…')); return wrap; }
    const { wrap: tw, body } = table(['문제', '상태', '확인 횟수', '리비전', '마지막 동기화', '결과', '']);
    for (const item of state.detail.items) {
      const tr = el('tr');
      if (item.problemId === state.problemId) tr.setAttribute('aria-selected', 'true');
      tr.append(el('td', '', item.problemTitle || '문제'), el('td', '', STATE_LABEL[item.state] || ''),
        el('td', '', String(item.countedAttempts)), el('td', '', item.draftRevision ? String(item.draftRevision) : '-'),
        el('td', '', item.draftUpdatedAt ? formatDateTime(item.draftUpdatedAt) : '-'), el('td', '', problemResultLabel(item)));
      const open = el('td');
      open.append(action('보기', async () => {
        if (state.problemId !== item.problemId) resetProblemView();
        state.problemId = item.problemId; state.form = { passed: null, score: '', reason: '', feedback: '' }; state.history = null;
        rerender(); await loadProblem(); rerender();
      }, 'button subtle compact'));
      tr.append(open); body.append(tr);
    }
    wrap.append(tw);
    if (currentItem()) wrap.append(renderCode(), renderGradeForm());
    return wrap;
  }

  return {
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

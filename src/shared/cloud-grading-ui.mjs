// 학습 현황·채점: ClassTime Editor online submissions, read-only code viewer, official regrading, gradebook and notices.
// Student code is shown only as text (Monaco model values or textContent), never as HTML. See code-viewer.mjs.
// Each part of the window is painted on its own (list, code, side column), so typing, scroll and selection survive updates.
import { el, action, clear, closeDialog, confirmAction, toast } from './dom.mjs';
import { formatDateTime } from './cloud-workspace-client.mjs';
import { createOnlineDialog, emptyState, field, loadingState, pill, section, select, table } from './online-ui.mjs';
import {
  STATUS_FILTERS, SORT_OPTIONS, describeSubmissionStatus, describeGradingError, describeTestOutcome, describeBatchProgress,
  batchPercent, feedbackLocation, formatScore, limitedConfirmDetail
} from './cloud-grading-client.mjs';
import { createLiveLearningTab } from './live-learning-ui.mjs';
import { createReadOnlyCodeViewer } from './code-viewer.mjs';

const PAGE_SIZE = 50;
const TABS = [['submissions', '제출 목록'], ['live', '실시간 학습 현황'], ['gradebook', '온라인 성적표'], ['announcements', '공지']];

function toIsoOrNull(localValue) {
  const ms = Date.parse(String(localValue || '').trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Problems sorted by where they sit in the open workspace (lesson, then problem); unknown ones last, by title. */
export function orderByLecture(problems = [], workspace = null) {
  const position = new Map();
  let n = 0;
  for (const lesson of Array.isArray(workspace?.lessons) ? workspace.lessons : []) {
    for (const problem of lesson?.problems || []) if (problem?.id) position.set(problem.id, n++);
  }
  const at = p => position.get(p.localProblemId) ?? position.get(p.id) ?? Infinity;
  return [...problems].sort((a, b) => (at(a) - at(b)) || (at(a) === Infinity ? String(a.title || '').localeCompare(String(b.title || ''), 'ko', { numeric: true }) : 0));
}

function metricGrid(items) {
  const metrics = el('dl', 'online-metrics');
  for (const [label, value] of items) {
    const metric = el('div', 'online-metric');
    metric.append(el('dt', '', label), el('dd', '', value === null || value === undefined ? '—' : String(value)));
    metrics.append(metric);
  }
  return metrics;
}

export async function openCloudGradingDialog({ client, cloudWorkspaceId, workspace = null, initialTab = 'submissions', monaco = null,
  // Page mode (강의 운영): drawn into host and limited to some tabs.
  host = null, tabs: allowedTabs = null, title: pageTitle = '', onController = null } = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const lectureTitle = workspace?.title ? `「${workspace.title}」` : '온라인 강의';
    const frameTitle = pageTitle || '학습 현황·채점';
    const shownTabs = allowedTabs ? allowedTabs.map(id => TABS.find(([tab]) => tab === id)).filter(Boolean) : TABS;
    const ui = createOnlineDialog({ id: `cloud-grading-title-${allowedTabs ? allowedTabs.join('-') : 'all'}`, title: frameTitle, subtitle: lectureTitle, className: 'cloud-grading-dialog', host });
    const { dialog, body } = ui;
    let visible = true;
    const progressCard = el('section', 'cloud-grading-progress');
    progressCard.hidden = true;
    progressCard.setAttribute('aria-live', 'polite');

    const state = {
      tab: shownTabs.some(([id]) => id === initialTab) ? initialTab : (shownTabs[0]?.[0] || 'submissions'), busy: false, busyText: '',
      filters: { search: '', status: '', problemId: '', sort: 'submitted_desc' },
      rows: [], nextCursor: null, loading: true, listError: false, selected: new Set(),
      gradebook: null, gradebookError: false, detailId: null, detail: null, detailError: false, code: null, lineSelection: null,
      drafts: new Map(), // submissionId -> what the teacher typed but did not send yet
      openPanels: new Set(),
      announcements: [], announcementsLoading: false, announcementsLoaded: false, announcementsError: false, editingAnnouncementId: null,
      announcementDraft: { title: '', body: '' },
      job: null
    };
    let closed = false, searchTimer = null, listToken = 0, submissionViewer = null, feedbackTarget = null;
    // Parts of the current view that are painted again on their own.
    let listHost = null, problemHost = null, codeHost = null, sideHost = null, noticeHost = null, selectAll = null;
    const writeButtons = new Set();
    // Only a page that shows 제출 목록 reloads it after a write (성적표 and 학습 현황 open a submission too).
    const listShown = shownTabs.some(([id]) => id === 'submissions');
    const refreshListIfShown = () => { if (listShown) void loadSubmissions(); };

    const describeTarget = () => {
      const file = submissionViewer?.activeFile, sel = state.lineSelection;
      return sel && file ? `${file.path} ${sel.start === sel.end ? `${sel.start}줄` : `${sel.start}–${sel.end}줄`}` : '제출 전체';
    };
    // 실시간 학습 현황 탭: 탭이 보일 때만 폴링한다. 자동 갱신은 교사가 입력 중이면 화면을 다시 그리지 않는다.
    const live = createLiveLearningTab({
      client, cloudWorkspaceId, monaco, workspace,
      isActive: () => !closed && visible && state.tab === 'live' && !state.detailId,
      showError: err => showError(err),
      rerender: ({ auto = false, keepFocus = null } = {}) => {
        if (closed || state.tab !== 'live' || state.detailId) return;
        const focused = document.activeElement;
        const inside = focused && body.contains?.(focused);
        if (auto && inside && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)) {
          if (focused.closest?.('.code-viewer')) live.refreshViewerInPlace();
          return;
        }
        const focusKey = inside ? focused.getAttribute?.('data-focus-key') : null;
        const caret = keepFocus?.selectionStart ?? null;
        const scrolls = live.scrollPositions?.(body);
        const top = body.scrollTop;
        renderBody();
        body.scrollTop = top;
        live.restoreScroll?.(body, scrolls);
        if (keepFocus) {
          const next = body.querySelector('input[type="search"]');
          next?.focus();
          if (next && caret !== null) next.setSelectionRange(caret, caret);
        } else if (focusKey) {
          [...(body.querySelectorAll?.('[data-focus-key]') || [])].find(node => node.getAttribute('data-focus-key') === focusKey)?.focus({ preventScroll: true });
        }
      }
    });

    const unsubscribe = client.subscribe(event => {
      if (closed || !event || event.cloudWorkspaceId !== cloudWorkspaceId) return;
      if (event.type === 'batch_progress') {
        if (!state.job || state.job.jobId === event.jobId || !state.job.jobId) state.job = { ...event, stopping: Boolean(state.job?.stopping && state.job.jobId === event.jobId) };
        renderProgress();
      }
    });

    function draftFor(submissionId) {
      let draft = state.drafts.get(submissionId);
      if (!draft) { draft = { feedback: '', score: '', passed: false, reason: '', message: '', expires: '' }; state.drafts.set(submissionId, draft); }
      return draft;
    }
    const hasUnsent = () => live.hasDraft?.() || Boolean(state.announcementDraft.title.trim() || state.announcementDraft.body.trim())
      || [...state.drafts.values()].some(d => d.feedback.trim() || d.score !== '' || d.reason.trim() || d.message.trim());

    async function requestClose() {
      if (closed) return;
      if (hasUnsent() && !await confirmAction('작성 중인 내용을 버리고 닫을까요?', '버리고 닫기', {
        detail: '아직 보내지 않은 피드백, 점수 또는 공지가 있습니다.', warning: true
      })) return;
      const running = state.job && !['done', 'cancelled'].includes(state.job.phase);
      if (running && !await confirmAction('채점을 멈추고 닫을까요?', '채점 멈추고 닫기', { detail: '이미 끝난 제출의 점수는 저장됩니다.', warning: true })) return;
      finish();
    }

    function finish() {
      if (closed) return;
      closed = true;
      clearTimeout(searchTimer);
      live.dispose();
      submissionViewer?.dispose(); submissionViewer = null;
      if (state.job?.jobId && !['done', 'cancelled'].includes(state.job.phase)) void client.cancelBatch(state.job.jobId);
      unsubscribe?.();
      if (ui.embedded) dialog.remove();
      else closeDialog(dialog, previous);
      resolve();
    }

    function showError(err) {
      const info = describeGradingError(err);
      ui.showError(info.title, info.message);
    }

    // One write at a time. The buttons that write are disabled and the footer says what is running.
    async function run(text, task) {
      if (state.busy) { toast(state.busyText || '이전 작업이 끝난 뒤 다시 시도하세요.', 'info'); return null; }
      state.busy = true; state.busyText = text;
      ui.clearError();
      syncBusy();
      try { return await task(); } finally {
        state.busy = false; state.busyText = '';
        if (!closed) syncBusy();
      }
    }
    function syncBusy() {
      for (const button of writeButtons) button.disabled = state.busy;
      renderFooter();
    }
    function writeAction(label, handler, className, icon) {
      const button = action(label, handler, className, icon);
      button.disabled = state.busy;
      writeButtons.add(button);
      return button;
    }

    function renderProgress() {
      clear(progressCard);
      const job = state.job;
      if (!job) { progressCard.hidden = true; return; }
      progressCard.hidden = false;
      const ended = ['done', 'cancelled'].includes(job.phase);
      const bar = el('progress', 'cloud-grading-progress-bar');
      bar.max = 100; bar.value = batchPercent(job);
      bar.setAttribute('aria-label', '일괄 채점 진행률');
      const row = el('div', 'cloud-grading-progress-line');
      row.append(el('span', '', describeBatchProgress(job)));
      if (ended) row.append(action('숨기기', () => { state.job = null; renderProgress(); }, 'button subtle compact'));
      else if (job.jobId) {
        // One stop request per job: repeated clicks while the runner winds down sent a request each.
        const stop = action(job.stopping ? '멈추는 중…' : '채점 멈추기', async () => {
          if (job.stopping) return;
          job.stopping = true;
          stop.disabled = true;
          stop.textContent = '멈추는 중…';
          const res = await client.cancelBatch(job.jobId);
          if (!res?.ok) { job.stopping = false; if (state.job === job) renderProgress(); showError(res?.error); }
        }, 'button subtle compact', 'stop');
        stop.disabled = Boolean(job.stopping);
        row.append(stop);
      }
      progressCard.append(row);
      if (!ended) progressCard.append(bar);
    }

    function selectTab(id) {
      state.tab = id; state.detailId = null;
      ui.clearError();
      body.scrollTop = 0;
      render();
      if (id === 'live') live.start(); else live.stop();
      if (id === 'submissions' && state.listError) void loadSubmissions();
      if (id === 'gradebook') void loadGradebook();
      if (id === 'announcements' && (!state.announcementsLoaded || state.announcementsError)) void loadAnnouncements();
    }

    // ---------------------------------------------------------------------------------- loading

    async function loadSubmissions({ append = false } = {}) {
      const token = ++listToken;
      state.loading = true;
      renderList();
      const res = await client.listSubmissions({
        cloudWorkspaceId,
        ...(state.filters.search ? { search: state.filters.search } : {}),
        ...(state.filters.status ? { status: state.filters.status } : {}),
        ...(state.filters.problemId ? { problemId: state.filters.problemId } : {}),
        sort: state.filters.sort,
        limit: PAGE_SIZE,
        ...(append && state.nextCursor ? { cursor: state.nextCursor } : {})
      });
      if (closed || token !== listToken) return;
      state.loading = false;
      state.listError = !res?.ok;
      if (!res?.ok) { showError(res?.error); renderList(); return; }
      state.rows = append ? [...state.rows, ...res.items] : res.items;
      state.nextCursor = res.page?.nextCursor || null;
      if (!append) {
        const visible = new Set(state.rows.map(row => row.id));
        for (const id of state.selected) if (!visible.has(id)) state.selected.delete(id);
      }
      renderList();
      renderProblemFilter();
    }

    async function loadGradebook() {
      const res = await client.getGradebook(cloudWorkspaceId);
      if (closed) return;
      state.gradebookError = !res?.ok;
      if (res?.ok) state.gradebook = res;
      else if (state.tab === 'gradebook') showError(res?.error);
      if (state.detailId) return;
      if (state.tab === 'gradebook') renderBody();
      else renderProblemFilter();
    }

    async function loadAnnouncements() {
      state.announcementsLoading = true;
      renderAnnouncementList();
      const res = await client.listAnnouncements({ cloudWorkspaceId, limit: 100 });
      if (closed) return;
      state.announcementsLoading = false;
      state.announcementsLoaded = true;
      state.announcementsError = !res?.ok;
      if (!res?.ok) showError(res?.error);
      else state.announcements = (res.items || []).filter(item => !item.withdrawnAt);
      renderAnnouncementList();
    }

    // ------------------------------------------------------------------------- batch grading

    async function confirmLimited(problems) {
      return confirmAction('보호가 약한 환경에서 채점할까요?', '이 환경에서 채점', { detail: limitedConfirmDetail(problems), warning: true });
    }

    async function gradeListed() {
      if (state.busy) return;
      const picked = state.selected.size > 0;
      const rows = state.rows.filter(row => row.id && (!picked || state.selected.has(row.id)));
      if (!rows.length) { toast('채점할 제출이 없습니다.', 'info'); return; }
      const graded = rows.filter(row => row.status === 'graded').length;
      if (graded && !await confirmAction(`이미 채점한 제출 ${graded}건도 다시 채점할까요?`, '다시 채점', {
        detail: '새로 채점한 점수가 공식 점수가 됩니다. 손으로 고친 점수도 바뀌며, 이전 점수는 성적 이력에 남습니다.', warning: true
      })) return;
      await gradeBatch(rows.map(row => row.id));
    }

    async function gradeBatch(ids, confirmLimitedExternal = false) {
      if (closed || state.busy || !ids.length) return;
      const limitedEvent = { problems: [] };
      const off = client.subscribe(event => {
        if (event?.type === 'limited_external_confirm' && event.cloudWorkspaceId === cloudWorkspaceId) limitedEvent.problems = event.problems || [];
      });
      state.job = { phase: 'started', total: ids.length, completed: 0, failed: 0 };
      renderProgress();
      let res;
      try {
        res = await run('채점하는 중…', () => client.gradeBatch({ cloudWorkspaceId, submissionIds: ids, recordAsOfficialGrade: true, confirmLimitedExternal }));
      } finally { off?.(); }
      if (!res || closed) return;
      if (!res.ok) { state.job = null; renderProgress(); showError(res.error); return; }
      state.job = { ...(state.job || {}), jobId: res.jobId, phase: res.cancelled ? 'cancelled' : 'done', total: res.total, completed: res.completed, uploaded: res.uploaded, failed: res.failed, skipped: res.skippedLimited?.length || 0 };
      renderProgress();
      const conflicts = new Set(res.revisionConflictIds || []);
      toast(res.cancelled ? '채점을 멈췄습니다.' : `${res.completed}건을 채점하고 ${res.uploaded ?? 0}건을 저장했습니다.${res.failed ? ` 실패 ${res.failed}건` : ''}`, res.failed ? 'warning' : 'success');
      if (conflicts.size) toast(`${conflicts.size}건은 다른 선생님이 먼저 점수를 바꿔 저장하지 않았습니다. 최신 점수를 확인한 뒤 다시 채점하세요.`, 'warning');
      if (res.hasLocalChanges) toast('아직 온라인에 저장되지 않은 수업 변경이 있습니다. 채점 기준이 학생이 받은 내용과 다를 수 있습니다.', 'warning');
      if (!res.cancelled && res.skippedLimited?.length && !confirmLimitedExternal) {
        if (await confirmLimited(limitedEvent.problems)) await gradeBatch(res.skippedLimited, true);
        else toast(`${res.skippedLimited.length}건은 채점하지 않고 대기로 두었습니다.`, 'info');
      }
      state.selected.clear();
      await loadSubmissions();
      if (!closed && conflicts.size) {
        for (const row of state.rows) if (conflicts.has(row.id)) state.selected.add(row.id);
        renderList();
      }
      if (state.gradebook) void loadGradebook();
    }

    // ---------------------------------------------------------------------------- 제출 목록

    const filtered = () => Boolean(state.filters.search || state.filters.status || state.filters.problemId);

    function problemOptions() {
      const seen = new Map();
      for (const p of state.gradebook?.problems || []) seen.set(p.id, p.title);
      for (const r of state.rows) if (r.problemId && !seen.has(r.problemId)) seen.set(r.problemId, r.problemTitle);
      return [['', '전체 문제'], ...seen.entries()];
    }

    function renderProblemFilter() {
      if (!problemHost) return;
      const options = problemOptions(), signature = JSON.stringify(options);
      if (problemHost.signature === signature || problemHost.contains?.(document.activeElement)) return;
      problemHost.signature = signature;
      clear(problemHost);
      problemHost.append(select(options, state.filters.problemId, v => { state.filters.problemId = v; void loadSubmissions(); }, '문제'));
    }

    function renderSubmissionsTab() {
      const bar = el('div', 'online-toolbar');
      const search = el('input', 'field-input');
      search.type = 'search';
      search.placeholder = '학생 이름 또는 문제 검색';
      search.setAttribute('aria-label', '제출 검색');
      search.value = state.filters.search;
      search.maxLength = 100;
      search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { state.filters.search = search.value.trim(); void loadSubmissions(); }, 300);
      });
      problemHost = el('span', 'online-toolbar-slot');
      bar.append(
        search,
        select(STATUS_FILTERS, state.filters.status, v => { state.filters.status = v; void loadSubmissions(); }, '제출 상태'),
        problemHost,
        select(SORT_OPTIONS, state.filters.sort, v => { state.filters.sort = v; void loadSubmissions(); }, '정렬'),
        action('새로 고침', () => loadSubmissions(), 'button subtle compact', 'refresh')
      );
      listHost = el('div', 'online-section');
      body.append(bar, listHost);
      renderProblemFilter();
      renderList();
    }

    function syncSelection() {
      const all = state.rows.filter(row => row.id);
      if (selectAll) {
        selectAll.checked = all.length > 0 && all.every(row => state.selected.has(row.id));
        selectAll.indeterminate = !selectAll.checked && state.selected.size > 0;
      }
      renderFooter();
    }

    function renderList() {
      if (closed || !listHost) return;
      clear(listHost);
      selectAll = null;
      if (!state.rows.length) {
        if (state.loading) listHost.append(loadingState('제출을 불러오는 중…', { shape: 'table', columns: 6 }));
        else if (state.listError) listHost.append(emptyState('제출 목록을 불러오지 못했습니다.', '', action('다시 시도', () => { ui.clearError(); return loadSubmissions(); }, 'button', 'refresh')));
        else if (filtered()) listHost.append(emptyState('조건에 맞는 제출이 없습니다.', '', action('검색 조건 지우기', () => { Object.assign(state.filters, { search: '', status: '', problemId: '' }); renderBody(); return loadSubmissions(); }, 'button')));
        else listHost.append(emptyState('아직 제출이 없습니다.', '학생이 답안을 제출하면 여기에 나타납니다.'));
        syncSelection();
        return;
      }
      const gradable = state.rows.filter(row => row.id);
      selectAll = el('input');
      selectAll.type = 'checkbox';
      selectAll.disabled = !gradable.length;
      selectAll.setAttribute('aria-label', '목록 전체 선택');
      const boxes = new Map();
      const pick = ids => {
        state.selected = new Set(ids);
        for (const [id, box] of boxes) box.checked = state.selected.has(id);
        syncSelection();
      };
      selectAll.addEventListener('change', () => pick(selectAll.checked ? gradable.map(row => row.id) : []));
      const waiting = gradable.filter(row => row.status !== 'graded');
      const line = el('div', 'online-section-head');
      line.append(el('p', 'small-muted', '채점하면 이 PC에서 선생님의 테스트를 다시 실행해 공식 점수를 정합니다. 학생이 본 정답 확인 점수는 반영되지 않습니다.'));
      if (waiting.length && waiting.length < gradable.length) line.append(action(`채점 안 된 제출 ${waiting.length}건 선택`, () => pick(waiting.map(row => row.id)), 'button subtle compact', 'check'));
      const { wrap, body: rows } = table([selectAll, '학생', '문제', '제출', '상태', '공식 점수', ''], { label: '제출 목록' });
      wrap.classList.toggle('is-loading', state.loading);
      for (const row of state.rows) {
        const tr = el('tr');
        const checkCell = el('td', 'online-cell-check');
        if (row.id) {
          const box = el('input');
          box.type = 'checkbox';
          box.checked = state.selected.has(row.id);
          box.setAttribute('aria-label', `${row.studentName} ${row.problemTitle} 선택`);
          box.addEventListener('change', () => { if (box.checked) state.selected.add(row.id); else state.selected.delete(row.id); syncSelection(); });
          boxes.set(row.id, box);
          checkCell.append(box);
        }
        const status = describeSubmissionStatus(row.status);
        const statusCell = el('td');
        statusCell.append(pill(status.label, status.tone));
        if (row.isLate) statusCell.append(pill('마감 후', 'warn'));
        if (row.openResubmission) statusCell.append(pill('재제출 요청', 'info'));
        if (row.hasFeedback) statusCell.append(pill('피드백'));
        const openCell = el('td', 'online-cell-action');
        if (row.id) {
          const open = action('열기', () => openDetail(row.id), 'button compact');
          open.setAttribute('aria-label', `${row.studentName} ${row.problemTitle} 제출 열기`);
          openCell.append(open);
        }
        tr.append(checkCell, el('td', 'online-cell-name', row.studentName), el('td', '', row.problemTitle),
          el('td', 'small-muted', row.submittedAt ? `${formatDateTime(row.submittedAt)}${row.order > 1 ? ` · ${row.order}번째` : ''}` : '—'),
          statusCell, el('td', '', formatScore(row.officialScore, row.maxPoints)), openCell);
        rows.append(tr);
      }
      listHost.append(line, wrap);
      if (state.nextCursor) {
        const more = action(state.loading ? '불러오는 중…' : '제출 더 불러오기', () => loadSubmissions({ append: true }), 'button subtle', 'down');
        more.disabled = state.loading;
        const row = el('div', 'row-buttons'); row.append(more); listHost.append(row);
      }
      syncSelection();
    }

    // ---------------------------------------------------------------------------- 제출 하나

    async function openDetail(submissionId) {
      state.detailId = submissionId;
      state.detail = null; state.detailError = false; state.code = null; state.lineSelection = null;
      submissionViewer?.dispose(); submissionViewer = null;
      ui.clearError();
      live.stop();
      render();
      const loadDetail = async () => {
        const detail = await client.getSubmissionDetail({ cloudWorkspaceId, submissionId });
        if (closed || state.detailId !== submissionId) return;
        if (detail?.ok) state.detail = detail; else { state.detailError = true; showError(detail?.error); }
        renderHead(); renderSide(); renderFooter();
      };
      await Promise.all([loadDetail(), loadCode(submissionId)]);
    }

    async function loadCode(submissionId) {
      state.code = null;
      renderCode();
      const code = await client.loadSubmissionCode({ cloudWorkspaceId, submissionId });
      if (closed || state.detailId !== submissionId) return;
      state.code = code?.ok ? code : { error: code?.error };
      renderCode();
      renderSide();
    }

    function leaveDetail() {
      state.detailId = null; state.detail = null;
      submissionViewer?.dispose(); submissionViewer = null;
      ui.clearError();
      render();
    }

    async function refreshDetail() {
      const submissionId = state.detailId;
      if (!submissionId) return false;
      const res = await client.getSubmissionDetail({ cloudWorkspaceId, submissionId });
      if (closed || state.detailId !== submissionId) return false;
      if (res?.ok) { state.detail = res; state.detailError = false; renderHead(); renderSide(); renderFooter(); return true; }
      state.detailError = !state.detail;
      showError(res?.error);
      renderSide(); renderFooter();
      return false;
    }

    // Another teacher was first: never retry on our own, show the latest score and let the teacher decide.
    async function reloadAfterConflict(next) {
      state.detail = null;
      renderSide();
      if (await refreshDetail()) toast(`다른 선생님이 먼저 점수를 바꿨습니다. 최신 점수를 확인하고 다시 ${next}하세요.`, 'warning');
      else toast('점수가 바뀌었습니다. 목록에서 다시 열어 주세요.', 'warning');
    }

    async function gradeCurrent(confirmLimitedExternal = false, detail = state.detail, expectedRevision = detail?.gradeRevision) {
      const submissionId = detail?.submission?.id;
      if (closed || !submissionId || state.detailId !== submissionId || state.detail !== detail) return;
      const res = await run('채점하는 중…', () => client.gradeSubmission({ cloudWorkspaceId, submissionId, recordAsOfficialGrade: true, confirmLimitedExternal,
        ...(expectedRevision === undefined ? {} : { expectedRevision }) }));
      if (!res || closed || state.detailId !== submissionId || state.detail !== detail) return;
      if (!res.ok) {
        if (res.error?.code === 'revision_conflict') await reloadAfterConflict('채점'); else showError(res.error);
        return;
      }
      if (res.requiresLimitedConfirm) {
        const problem = { title: state.detail?.submission?.problemTitle || '문제' };
        if (await confirmLimited([problem])) await gradeCurrent(true, detail, expectedRevision ?? res.gradeRevision);
        else toast('채점하지 않고 대기로 두었습니다.', 'info');
        return;
      }
      const v = res.verification || {};
      if (v.status === 'verified') toast(`공식 점수 ${formatScore(v.score, v.maxScore)}점을 기록했습니다.`, 'success');
      else ui.showError('채점하지 못했습니다', v.error || '이 PC의 실행 환경을 확인한 뒤 다시 채점하세요.');
      if (res.criteriaChanged) toast('학생이 제출한 뒤에 채점 기준이 바뀌었습니다. 지금 기준으로 채점했습니다.', 'warning');
      if (res.officialGrade) {
        const idx = state.rows.findIndex(r => r.id === submissionId);
        if (idx >= 0) {
          state.rows[idx] = {
            ...state.rows[idx],
            status: 'graded',
            officialScore: res.officialGrade.score,
            maxPoints: res.officialGrade.maxPoints ?? state.rows[idx].maxPoints,
            passed: res.officialGrade.passed
          };
        }
      }
      await refreshDetail();
      refreshListIfShown();
      if (state.gradebook) void loadGradebook();
    }

    function renderCode() {
      if (closed || !codeHost) return;
      clear(codeHost);
      if (!state.code) { codeHost.append(loadingState('제출한 코드를 불러오는 중…', { shape: 'code' })); return; }
      if (state.code.error) {
        const info = describeGradingError(state.code.error);
        codeHost.append(emptyState(info.title, info.message, action('다시 시도', () => { ui.clearError(); return loadCode(state.detailId); }, 'button', 'refresh')));
        return;
      }
      const files = state.code.files || [];
      if (state.code.manifest?.quizAnswer) {
        const answer = section('제출한 답안');
        answer.append(el('p', 'student-feedback-body', state.code.manifest.quizAnswer.values.join(' · ') || '(빈 답안)'));
        codeHost.append(answer);
      }
      if (!files.length) return;
      // 공통 읽기 전용 뷰어. 같은 노드를 다시 붙여 Monaco 상태(스크롤·선택)를 유지한다.
      // 줄 선택은 화면 전체를 다시 그리지 않고 피드백 대상 문구만 바꾼다.
      submissionViewer ||= createReadOnlyCodeViewer({
        monaco, label: '제출 코드 (읽기 전용)',
        onSelectLines: sel => { state.lineSelection = sel; if (feedbackTarget) feedbackTarget.textContent = `새 피드백 · ${describeTarget()}`; }
      });
      submissionViewer.setFiles(files, `submission:${state.detailId}:${state.code.manifest?.sha256 || ''}`);
      codeHost.append(submissionViewer.element);
    }

    // A folded block that stays the way the teacher left it when the column is painted again.
    function panel(key, title, hint = '', openByDefault = false) {
      const node = el('details', 'online-details');
      node.open = state.openPanels.has(key) || (openByDefault && !state.openPanels.has(`-${key}`));
      node.addEventListener('toggle', () => {
        state.openPanels.delete(key); state.openPanels.delete(`-${key}`);
        state.openPanels.add(node.open ? key : `-${key}`);
      });
      const summary = el('summary', '', title);
      if (hint) summary.append(el('span', 'small-muted', hint));
      node.append(summary);
      return node;
    }
    const bound = (input, draft, key) => {
      if (input.type === 'checkbox') { input.checked = Boolean(draft[key]); input.addEventListener('change', () => { draft[key] = input.checked; }); }
      else { input.value = draft[key]; input.addEventListener('input', () => { draft[key] = input.value; }); }
      return input;
    };

    function renderGradeSection(detail, draft) {
      const current = detail.grades?.[0] || null;
      const hasRevision = typeof detail.gradeRevision === 'string';
      const official = hasRevision ? detail.gradeCellOfficial : current;
      const node = section('공식 점수');
      const card = el('div', 'student-result');
      const text = el('div', 'online-row-main');
      const score = el('div', 'student-result-score');
      score.append(el('strong', '', official ? formatScore(official.score, official.maxPoints ?? detail.submission.maxPoints) : '아직 없음'));
      text.append(score);
      if (official && hasRevision && official.submissionId !== detail.submission.id) text.append(el('p', 'small-muted', '이 학생이 낸 다른 제출의 점수입니다.'));
      if (current) text.append(el('p', 'small-muted', `${hasRevision && official?.submissionId !== detail.submission.id ? `이 제출은 ${formatScore(current.score, current.maxPoints ?? detail.submission.maxPoints)} · ` : ''}${current.source === 'manual' ? '직접 입력' : '자동 채점'} · ${formatDateTime(current.createdAt)}`));
      card.append(text);
      node.append(card);

      const results = detail.testResults || [];
      if (results.length) {
        const passedCount = results.filter(t => t.outcome === 'passed').length;
        const tests = panel('tests', '채점 테스트', `${passedCount} / ${results.length} 통과`, passedCount < results.length);
        const list = el('div', 'online-list');
        for (const t of results) {
          const meta = describeTestOutcome(t), row = el('div', 'online-row'), main = el('div', 'online-row-main');
          main.append(el('span', 'online-row-title', t.testRef), el('span', 'small-muted', `${meta.visibility} · ${formatScore(t.earnedPoints, t.maxPoints)}`));
          row.append(main, pill(meta.label, meta.tone));
          list.append(row);
        }
        tests.append(list);
        node.append(tests);
      }

      const manual = panel('manual', '점수 직접 입력');
      const form = el('div', 'online-form');
      const scoreInput = el('input', 'field-input'); scoreInput.type = 'number'; scoreInput.min = '0'; scoreInput.step = '0.5';
      if (Number.isFinite(detail.submission.maxPoints)) scoreInput.max = String(detail.submission.maxPoints);
      const passed = el('input'); passed.type = 'checkbox';
      const reason = el('textarea', 'field-input'); reason.rows = 2; reason.maxLength = 500;
      reason.placeholder = '예: 채점 환경 오류로 직접 확인, 부분 점수 인정';
      bound(scoreInput, draft, 'score'); bound(passed, draft, 'passed'); bound(reason, draft, 'reason');
      const passWrap = el('label', 'online-check'); passWrap.append(passed, el('span', '', '통과로 기록'));
      const max = detail.submission.maxPoints;
      form.append(field(Number.isFinite(max) ? `점수 (0~${max})` : '점수', scoreInput), passWrap, field('이유 (필수)', reason, '성적 이력에 남습니다.'), writeAction('점수 저장', async () => {
        const value = Number(scoreInput.value);
        if (scoreInput.value === '' || !Number.isFinite(value) || value < 0) { toast('점수를 입력하세요.', 'warning'); scoreInput.focus(); return; }
        if (Number.isFinite(max) && value > max) { toast(`점수는 0~${max}점입니다.`, 'warning'); scoreInput.focus(); return; }
        if (!reason.value.trim()) { toast('점수를 직접 입력하는 이유를 적어 주세요.', 'warning'); reason.focus(); return; }
        const submissionId = detail.submission.id;
        if (closed || state.detailId !== submissionId || state.detail !== detail) return;
        const res = await run('점수를 저장하는 중…', () => client.recordManualGrade({ cloudWorkspaceId, submissionId, score: value, passed: passed.checked, reason: reason.value.trim(),
          ...(hasRevision ? { expectedRevision: detail.gradeRevision } : {}) }));
        if (!res || closed || state.detailId !== submissionId || state.detail !== detail) return;
        if (!res.ok) {
          if (res.error?.code === 'revision_conflict') await reloadAfterConflict('입력'); else showError(res.error);
          return;
        }
        Object.assign(draft, { score: '', passed: false, reason: '' });
        toast('점수를 저장했습니다.', 'success');
        await refreshDetail();
        refreshListIfShown();
        if (state.gradebook) void loadGradebook();
      }, 'button compact', 'save'));
      manual.append(form);
      node.append(manual);

      if (detail.grades?.length) {
        const history = panel('grades', '성적 이력', `${detail.grades.length}건`);
        const list = el('div', 'online-list');
        for (const g of detail.grades) {
          const row = el('div', 'online-row'), main = el('div', 'online-row-main');
          main.append(el('span', 'online-row-title', formatScore(g.score, g.maxPoints)),
            el('span', 'small-muted', `${formatDateTime(g.createdAt)} · ${g.source === 'manual' ? '직접 입력' : '자동 채점'}${g.reason ? ` · ${g.reason}` : ''}`));
          row.append(main);
          list.append(row);
        }
        history.append(list);
        node.append(history);
      }
      return node;
    }

    function renderFeedbackSection(detail, draft) {
      const node = section('피드백');
      if (detail.feedback?.length) {
        const list = el('div', 'online-list');
        for (const fb of detail.feedback) {
          const row = el('div', 'online-row'), main = el('div', 'online-row-main');
          main.append(el('p', 'student-feedback-body', fb.body), el('span', 'small-muted', `${feedbackLocation(fb)} · ${formatDateTime(fb.createdAt)}`));
          row.append(main);
          list.append(row);
        }
        node.append(list);
      }
      const form = el('div', 'online-form');
      const text = el('textarea', 'field-input'); text.rows = 3; text.maxLength = 5000;
      text.placeholder = '학생에게 보낼 피드백을 입력하세요.';
      bound(text, draft, 'feedback');
      const targetField = field(`새 피드백 · ${describeTarget()}`, text, !state.code?.files?.length ? '' : submissionViewer?.usesMonaco
        ? '코드에서 줄을 선택하면 그 줄에 남깁니다.'
        : '코드의 줄 번호를 누르면 그 줄에 남깁니다. Shift를 누르면 여러 줄을 고릅니다.');
      feedbackTarget = targetField.children?.[0] || null; // field(): <label><span 라벨>…
      form.append(targetField, writeAction('피드백 보내기', async () => {
        const submissionId = state.detailId;
        if (!text.value.trim()) { toast('피드백 내용을 입력하세요.', 'warning'); text.focus(); return; }
        const payload = { cloudWorkspaceId, submissionId, body: text.value.trim() };
        const sel = state.lineSelection, file = submissionViewer?.activeFile;
        if (sel && file) Object.assign(payload, { filePath: file.path, lineStart: sel.start, lineEnd: sel.end });
        const res = await run('피드백을 보내는 중…', () => client.addFeedback(payload));
        if (!res || closed) return;
        if (!res.ok) { showError(res.error); return; }
        draft.feedback = '';
        toast('피드백을 보냈습니다.', 'success');
        if (state.detailId !== submissionId) return;
        state.lineSelection = null;
        submissionViewer?.clearSelection();
        await refreshDetail();
        refreshListIfShown();
      }, 'button compact', 'edit'));
      node.append(form);
      return node;
    }

    function renderResubmissionSection(detail, draft) {
      const requests = detail.resubmissionRequests || [];
      const open = requests.some(r => r.status === 'open');
      const node = panel('resubmit', '다시 제출 요청', open ? '학생의 제출을 기다리는 중' : '', open);
      if (requests.length) {
        const list = el('div', 'online-list');
        for (const r of requests) {
          const row = el('div', 'online-row'), main = el('div', 'online-row-main');
          main.append(el('p', 'student-feedback-body', r.message), el('span', 'small-muted', r.expiresAt ? `${formatDateTime(r.expiresAt)}까지` : '기한 없음'));
          row.append(main, pill(r.status === 'open' ? '기다리는 중' : r.status === 'fulfilled' ? '다시 제출함' : '종료', r.status === 'open' ? 'info' : ''));
          if (r.status === 'open' && r.id) {
            row.append(writeAction('요청 종료', async () => {
              if (!await confirmAction('다시 제출 요청을 종료할까요?', '요청 종료', { detail: '학생은 더 이상 이 요청으로 다시 제출할 수 없습니다.' })) return;
              const res = await run('요청을 종료하는 중…', () => client.closeResubmission({ cloudWorkspaceId, submissionId: state.detailId, requestId: r.id }));
              if (!res || closed) return;
              if (!res.ok) { showError(res.error); return; }
              toast('다시 제출 요청을 종료했습니다.', 'success');
              await refreshDetail();
            }, 'button subtle compact'));
          }
          list.append(row);
        }
        node.append(list);
      }
      if (!open) {
        const form = el('div', 'online-form');
        const message = el('textarea', 'field-input'); message.rows = 2; message.maxLength = 1000;
        message.placeholder = '예: 3번 테스트의 예외 처리를 보완해 다시 제출하세요.';
        const expires = el('input', 'field-input'); expires.type = 'datetime-local';
        bound(message, draft, 'message'); bound(expires, draft, 'expires');
        form.append(field('학생에게 보낼 내용 (필수)', message), field('기한 (선택)', expires, '마감이 지났어도 이 기한까지 다시 제출할 수 있습니다.'), writeAction('다시 제출 요청하기', async () => {
          if (!message.value.trim()) { toast('무엇을 고쳐야 하는지 적어 주세요.', 'warning'); message.focus(); return; }
          const expiresAt = toIsoOrNull(expires.value);
          if (expires.value && (!expiresAt || Date.parse(expiresAt) <= Date.now())) { toast('기한은 지금보다 뒤여야 합니다.', 'warning'); expires.focus(); return; }
          const res = await run('요청을 보내는 중…', () => client.requestResubmission({ cloudWorkspaceId, submissionId: state.detailId, message: message.value.trim(), ...(expiresAt ? { expiresAt } : {}) }));
          if (!res || closed) return;
          if (!res.ok) { showError(res.error); return; }
          Object.assign(draft, { message: '', expires: '' });
          toast('다시 제출을 요청했습니다.', 'success');
          await refreshDetail();
        }, 'button compact', 'history'));
        node.append(form);
      }
      return node;
    }

    function renderSide() {
      if (closed || !sideHost) return;
      const top = sideHost.scrollTop;
      clear(sideHost);
      feedbackTarget = null;
      const detail = state.detail;
      if (!detail) {
        sideHost.append(state.detailError
          ? emptyState('점수와 피드백을 불러오지 못했습니다.', '', action('다시 시도', () => { ui.clearError(); state.detailError = false; renderSide(); return refreshDetail(); }, 'button', 'refresh'))
          : loadingState('점수와 피드백을 불러오는 중…', { shape: 'text', rows: 6 }));
        return;
      }
      const draft = draftFor(state.detailId);
      sideHost.append(renderGradeSection(detail, draft), renderFeedbackSection(detail, draft), renderResubmissionSection(detail, draft));
      sideHost.scrollTop = top;
    }

    function renderDetail() {
      const split = el('div', 'cloud-grading-split');
      codeHost = el('div', 'cloud-grading-code');
      sideHost = el('div', 'cloud-grading-side');
      split.append(codeHost, sideHost);
      body.append(split);
      renderCode();
      renderSide();
    }

    // ---------------------------------------------------------------------------- 성적표

    function renderGradebookTab() {
      const book = state.gradebook;
      if (!book) {
        body.append(state.gradebookError
          ? emptyState('성적표를 불러오지 못했습니다.', '', action('다시 시도', () => { ui.clearError(); state.gradebookError = false; renderBody(); return loadGradebook(); }, 'button', 'refresh'))
          : loadingState('성적표를 불러오는 중…', { shape: 'dashboard' }));
        return;
      }
      const s = book.stats || {};
      body.append(metricGrid([
        ['학생', s.students], ['평균', s.averageScore], ['최고 / 최저', s.highestScore === null || s.highestScore === undefined ? null : `${s.highestScore} / ${s.lowestScore}`],
        ['채점 완료', s.graded], ['채점 대기', (s.pending || 0) + (s.submitted || 0)], ['미제출', s.notSubmitted]
      ]));
      const node = section('학생별 공식 점수', {
        detail: '점수를 누르면 제출을 엽니다. 마감 후 표시는 현재 설정된 마감 시각을 기준으로 합니다.',
        tools: [action('새로 고침', () => loadGradebook(), 'button subtle compact', 'refresh')]
      });
      if (!book.students.length) { node.append(emptyState('아직 참여한 학생이 없습니다.', '[강의 운영] → [학생]에서 입장 코드를 만들어 학생에게 알려 주세요.')); body.append(node); return; }
      // Columns in the lecture's own lesson and problem order, students by name: not the server's order.
      const problems = orderByLecture(book.problems, workspace);
      const students = [...book.students].sort((a, b) => String(a.displayName || '').localeCompare(String(b.displayName || ''), 'ko', { numeric: true }));
      const { wrap, body: rows } = table(['이름', ...problems.map(p => p.title), '합계'], { label: '온라인 성적표' });
      wrap.classList.add('cloud-gradebook');
      for (const student of students) {
        const tr = el('tr');
        tr.append(el('td', 'online-cell-name', student.displayName));
        for (const problem of problems) {
          const cell = student.problems.find(p => p.problemId === problem.id);
          const td = el('td');
          const status = describeSubmissionStatus(cell?.status || 'not_submitted');
          const label = cell?.status === 'graded' ? formatScore(cell.officialScore, cell.maxPoints ?? problem.maxPoints) : status.label;
          if (cell?.submissionId) {
            const open = action(label, () => openDetail(cell.submissionId), 'button subtle compact');
            open.setAttribute('aria-label', `${student.displayName} ${problem.title} ${label} 제출 열기`);
            td.append(open);
          } else td.append(cell?.status === 'graded' ? el('span', '', label) : el('span', 'small-muted', label));
          if (cell?.isLate) td.append(pill('마감 후', 'warn'));
          tr.append(td);
        }
        tr.append(el('td', 'online-cell-name', formatScore(student.officialScoreTotal, student.gradedMaxPointsTotal)));
        rows.append(tr);
      }
      node.append(wrap, el('p', 'small-muted', '파일(.classresult)로 받은 제출은 여기에 없습니다. 기존 성적표에서 확인하세요.'));
      body.append(node);
    }

    async function exportCsv() {
      const res = await run('성적표를 저장하는 중…', () => client.exportGradebookCsv(cloudWorkspaceId));
      if (!res || closed) return;
      if (!res.ok) { showError(res.error); return; }
      if (res.path) toast(`학생 ${res.count}명의 공식 점수를 CSV로 저장했습니다.`, 'success');
    }

    // -------------------------------------------------------------------------------- 공지

    function renderAnnouncementsTab() {
      const editing = Boolean(state.editingAnnouncementId);
      const node = section(editing ? '공지 고치기' : '새 공지', { detail: '등록하면 이 강의의 모든 학생에게 보입니다.' });
      const titleInput = el('input', 'field-input');
      titleInput.type = 'text';
      titleInput.maxLength = 200;
      titleInput.placeholder = '예: 3번 문제 입력 형식 안내';
      bound(titleInput, state.announcementDraft, 'title');
      const bodyInput = el('textarea', 'field-input');
      bodyInput.rows = 4;
      bodyInput.maxLength = 5000;
      bodyInput.placeholder = '학생에게 알릴 내용을 입력하세요.';
      bound(bodyInput, state.announcementDraft, 'body');
      const reset = () => { state.editingAnnouncementId = null; state.announcementDraft = { title: '', body: '' }; };

      const buttons = el('div', 'row-buttons');
      buttons.append(writeAction(editing ? '고친 내용 저장' : '공지 등록', async () => {
        const title = titleInput.value.trim(), bodyText = bodyInput.value.trim();
        if (!title) { toast('공지 제목을 입력하세요.', 'warning'); titleInput.focus(); return; }
        if (!bodyText) { toast('공지 내용을 입력하세요.', 'warning'); bodyInput.focus(); return; }
        const res = await run('공지를 저장하는 중…', () => (editing
          ? client.updateAnnouncement({ cloudWorkspaceId, announcementId: state.editingAnnouncementId, title, body: bodyText })
          : client.createAnnouncement({ cloudWorkspaceId, title, body: bodyText })));
        if (!res || closed) return;
        if (!res.ok) { showError(res.error); return; }
        if (res.withdrawWarning) toast(res.withdrawWarning, 'warning');
        toast(editing ? '공지를 고쳤습니다.' : '공지를 등록했습니다.', 'success');
        reset();
        if (state.tab === 'announcements' && !state.detailId) renderBody();
        await loadAnnouncements();
      }, 'button primary', editing ? 'save' : 'plus'));
      if (editing) buttons.append(action('취소', () => { reset(); renderBody(); }, 'button subtle'));
      const form = el('div', 'online-form');
      form.append(field('제목', titleInput), field('내용', bodyInput), buttons);
      node.append(form);

      const listSection = section('등록한 공지', { tools: [action('새로 고침', () => loadAnnouncements(), 'button subtle compact', 'refresh')] });
      noticeHost = el('div', 'online-section');
      listSection.append(noticeHost);
      body.append(node, listSection);
      renderAnnouncementList();
    }

    function renderAnnouncementList() {
      if (closed || !noticeHost) return;
      clear(noticeHost);
      if (!state.announcements.length) {
        noticeHost.append(state.announcementsLoading || !state.announcementsLoaded ? loadingState('공지를 불러오는 중…')
          : state.announcementsError ? emptyState('공지를 불러오지 못했습니다.', '', action('다시 시도', () => { ui.clearError(); return loadAnnouncements(); }, 'button', 'refresh'))
            : emptyState('등록한 공지가 없습니다.'));
        return;
      }
      const list = el('div', 'online-list');
      for (const item of state.announcements) {
        const row = el('div', 'online-row online-notice'), main = el('div', 'online-row-main');
        main.append(el('strong', 'online-row-title', item.title || '공지'), el('span', 'small-muted', item.createdAt ? formatDateTime(item.createdAt) : ''), el('p', '', item.body || ''));
        const buttons = el('div', 'online-row-actions');
        buttons.append(
          action('고치기', async () => {
            const draft = state.announcementDraft;
            if (!state.editingAnnouncementId && (draft.title.trim() || draft.body.trim())
              && !await confirmAction('작성 중인 새 공지를 버릴까요?', '버리고 고치기', { warning: true })) return;
            state.editingAnnouncementId = item.id;
            state.announcementDraft = { title: item.title || '', body: item.body || '' };
            body.scrollTop = 0;
            renderBody();
          }, 'button subtle compact', 'edit'),
          writeAction('삭제', async () => {
            if (!await confirmAction(`「${item.title || '공지'}」 공지를 삭제할까요?`, '삭제', { detail: '학생 화면에서도 사라집니다.', warning: true })) return;
            const res = await run('공지를 삭제하는 중…', () => client.withdrawAnnouncement({ cloudWorkspaceId, announcementId: item.id }));
            if (!res || closed) return;
            if (!res.ok) { showError(res.error); return; }
            if (state.editingAnnouncementId === item.id) {
              state.editingAnnouncementId = null;
              state.announcementDraft = { title: '', body: '' };
              if (state.tab === 'announcements' && !state.detailId) renderBody();
            }
            toast('공지를 삭제했습니다.', 'success');
            await loadAnnouncements();
          }, 'button subtle danger compact', 'trash')
        );
        row.append(main, buttons);
        list.append(row);
      }
      noticeHost.append(list);
    }

    // ------------------------------------------------------------------------------- frame

    function renderHead() {
      const open = Boolean(state.detailId), s = state.detail?.submission || state.rows.find(row => row.id === state.detailId);
      ui.heading.textContent = !open ? frameTitle : s ? `${s.studentName} · ${s.problemTitle}` : '제출';
      const status = s && describeSubmissionStatus(s.status).label;
      ui.lead.textContent = !open ? lectureTitle : s ? [status, formatDateTime(s.submittedAt), s.order > 1 ? `${s.order}번째 제출` : '', s.isLate ? '마감 후 제출' : ''].filter(Boolean).join(' · ') : lectureTitle;
    }

    function renderFooter() {
      if (closed) return;
      const close = ui.embedded ? null : action('닫기', requestClose, 'button subtle');
      if (state.detailId) {
        const ids = state.rows.filter(row => row.id).map(row => row.id), index = ids.indexOf(state.detailId);
        const step = (label, target, icon) => {
          const button = action(label, () => openDetail(target), 'button subtle', icon);
          button.disabled = state.busy || !target;
          return button;
        };
        const back = action(TABS.find(([id]) => id === state.tab)[1], leaveDetail, 'button subtle', 'back');
        back.disabled = state.busy;
        const grade = action(state.busy ? state.busyText : '공식 채점 실행', () => gradeCurrent(false), 'button primary', state.busy ? undefined : 'play');
        grade.disabled = state.busy || !state.detail;
        ui.setFooter({
          start: [back, ...(index >= 0 && ids.length > 1 ? [step('이전', ids[index - 1], 'left'), step('다음', ids[index + 1], 'right')] : [])],
          status: index >= 0 && ids.length > 1 ? `${index + 1} / ${ids.length}` : '',
          buttons: [close, grade]
        });
        return;
      }
      if (state.tab === 'submissions') {
        const gradable = state.rows.filter(row => row.id).length, picked = state.selected.size;
        const grade = action(picked ? `선택한 ${picked}건 채점` : '목록 전체 채점', gradeListed, 'button primary', 'play');
        grade.disabled = state.busy || !gradable;
        ui.setFooter({ status: state.busyText || (state.rows.length ? `${state.loading ? '불러오는 중… · ' : ''}${state.rows.length}건${state.nextCursor ? ' 이상' : ''}${picked ? ` · ${picked}건 선택` : ''}` : ''), buttons: [close, grade] });
        return;
      }
      if (state.tab === 'gradebook') {
        const csv = action('CSV로 내보내기', exportCsv, 'button primary', 'export');
        csv.disabled = state.busy || !state.gradebook?.students?.length;
        ui.setFooter({ status: state.busyText, buttons: [close, csv] });
        return;
      }
      ui.setFooter({ status: state.busyText, buttons: [close] });
    }

    function renderBody() {
      if (closed) return;
      clear(body);
      writeButtons.clear();
      listHost = problemHost = codeHost = sideHost = noticeHost = selectAll = feedbackTarget = null;
      body.classList.toggle('is-detail', Boolean(state.detailId));
      if (state.detailId) renderDetail();
      else if (state.tab === 'live') body.append(live.render());
      else if (state.tab === 'gradebook') renderGradebookTab();
      else if (state.tab === 'announcements') renderAnnouncementsTab();
      else renderSubmissionsTab();
      renderFooter();
    }

    function render() {
      if (closed) return;
      if (state.detailId || shownTabs.length < 2) ui.hideTabs(); else ui.setTabs(shownTabs, state.tab, selectTab);
      renderHead();
      renderBody();
    }

    if (!ui.embedded) {
      dialog.addEventListener('cancel', event => { event.preventDefault(); void requestClose(); });
      dialog.addEventListener('close', () => finish());
    }
    ui.shell.append(ui.header, ui.tabs, ui.alert, progressCard, body, ui.footer);
    ui.open();
    render();
    if (state.tab === 'live') live.start();
    if (state.tab === 'announcements') void loadAnnouncements();
    // A page loads only what its own tabs show.
    if (shownTabs.some(([id]) => id === 'submissions')) void loadSubmissions();
    if (shownTabs.some(([id]) => id === 'gradebook')) void loadGradebook();
    onController?.({
      dispose: finish,
      hasUnsent,
      // Hidden pages stop the 10-second live refresh; shown again, they read the latest state.
      setVisible(next) {
        if (closed || visible === next) return;
        visible = next;
        if (!next) { live.stop(); return; }
        if (state.tab === 'live' && !state.detailId) live.start();
        else if (state.tab === 'submissions' && !state.detailId) void loadSubmissions();
        else if (state.tab === 'gradebook' && !state.detailId) void loadGradebook();
        else if (state.tab === 'announcements') void loadAnnouncements();
      }
    });
  });
}

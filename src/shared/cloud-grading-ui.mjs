// Phase 6C: ClassTime Editor online submissions, read-only code viewer, official regrading and online gradebook.
// Student code is shown only as text (textContent), never as HTML.
import { el, action, clear, createDialog, closeDialog, confirmAction, toast } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { formatDateTime } from './cloud-workspace-client.mjs';
import {
  STATUS_FILTERS, SORT_OPTIONS, describeSubmissionStatus, describeGradingError, describeTestOutcome, describeBatchProgress,
  batchPercent, feedbackLocation, formatScore, limitedConfirmDetail, nextLineSelection, splitCodeLines
} from './cloud-grading-client.mjs';
import { createLiveLearningTab } from './live-learning-ui.mjs';

const PAGE_SIZE = 50;

function pill(text, tone = '') {
  const node = el('span', `pill cloud-ws-pill${tone ? ` ${tone}` : ''}`, text);
  if (tone) node.setAttribute('data-tone', tone);
  return node;
}

function select(options, value, onChange, label) {
  const node = el('select', 'field-input');
  node.setAttribute('aria-label', label);
  for (const [v, text] of options) {
    const option = el('option', '', text);
    option.value = v;
    if (v === value) option.selected = true;
    node.append(option);
  }
  node.value = value;
  node.addEventListener('change', () => onChange(node.value));
  return node;
}

function table(headers) {
  const wrap = el('div', 'gradebook-table-wrap'), node = el('table', 'gradebook-table'), body = el('tbody');
  const head = el('thead'), row = el('tr');
  for (const label of headers) { const cell = el('th', '', label); cell.setAttribute('scope', 'col'); row.append(cell); }
  head.append(row); node.append(head, body); wrap.append(node);
  return { wrap, body };
}

function field(labelText, input) {
  const wrap = el('label', 'field');
  wrap.append(el('span', 'field-label', labelText), input);
  return wrap;
}

function toIsoOrNull(localValue) {
  const ms = Date.parse(String(localValue || '').trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function metricGrid(items) {
  const metrics = el('dl', 'gradebook-metrics');
  for (const [label, value, icon] of items) {
    const metric = el('div', 'gradebook-metric');
    const glyph = el('span', 'gradebook-metric-icon'); glyph.append(svgIcon(icon));
    const copy = el('div', 'gradebook-metric-copy');
    copy.append(el('dt', '', label), el('dd', '', value === null || value === undefined ? '—' : String(value)));
    metric.append(glyph, copy);
    metrics.append(metric);
  }
  return metrics;
}

export async function openCloudGradingDialog({ client, cloudWorkspaceId, workspace = null, initialTab = 'submissions' } = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog cloud-publish-dialog cloud-grading-dialog', { labelledBy: 'cloud-grading-title' });
    const shell = el('div', 'lesson-settings-form cloud-publish-shell');
    const header = el('header', 'add-problem-head');
    const title = el('h2', '', '온라인 제출 · 공식 채점');
    title.id = 'cloud-grading-title';
    header.append(title, el('p', 'small-muted', workspace?.title ? `「${workspace.title}」` : '온라인 수업'));
    const errorBanner = el('div', 'test-card field-warning cloud-publish-error-banner');
    errorBanner.setAttribute('role', 'alert');
    errorBanner.hidden = true;
    const progressCard = el('section', 'test-card cloud-grading-progress');
    progressCard.hidden = true;
    progressCard.setAttribute('aria-live', 'polite');
    const tabsNav = el('div', 'row-buttons cloud-publish-tabs');
    tabsNav.setAttribute('role', 'tablist');
    const body = el('div', 'lesson-settings-body cloud-publish-body');
    const footer = el('footer', 'lesson-settings-foot');
    const footerButtons = el('div', 'row-buttons');
    footerButtons.append(action('닫기', () => finish(), 'button subtle'));
    footer.append(footerButtons);
    shell.append(header, errorBanner, progressCard, tabsNav, body, footer);
    dialog.append(shell);

    const state = {
      tab: initialTab, busy: false,
      filters: { search: '', status: '', problemId: '', sort: 'submitted_desc' },
      rows: [], nextCursor: null, loading: false, selected: new Set(),
      gradebook: null, detailId: null, detail: null, code: null, activeFile: 0, lineSelection: null,
      announcements: [], announcementsLoading: false, announcementsLoaded: false, editingAnnouncementId: null,
      announcementDraft: { title: '', body: '' },
      job: null
    };
    let closed = false, searchTimer = null, listToken = 0;
    // 실시간 학습 현황 탭: 탭이 보일 때만 폴링한다. 자동 갱신은 교사가 입력 중이면 화면을 다시 그리지 않는다.
    const live = createLiveLearningTab({
      client, cloudWorkspaceId,
      isActive: () => !closed && state.tab === 'live' && !state.detailId,
      showError: err => showError(err),
      rerender: ({ auto = false, keepFocus = null } = {}) => {
        if (closed || state.tab !== 'live' || state.detailId) return;
        const focused = document.activeElement;
        if (auto && focused && body.contains(focused) && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName)) return;
        const caret = keepFocus?.selectionStart ?? null;
        renderBody();
        if (keepFocus) {
          const next = body.querySelector('input[type="search"]');
          next?.focus();
          if (next && caret !== null) next.setSelectionRange(caret, caret);
        }
      }
    });

    const unsubscribe = client.subscribe(event => {
      if (closed || !event || event.cloudWorkspaceId !== cloudWorkspaceId) return;
      if (event.type === 'batch_progress') {
        if (!state.job || state.job.jobId === event.jobId || !state.job.jobId) state.job = { ...event };
        renderProgress();
      }
    });

    function finish() {
      if (closed) return;
      closed = true;
      clearTimeout(searchTimer);
      live.stop();
      if (state.job?.jobId && !['done', 'cancelled'].includes(state.job.phase)) void client.cancelBatch(state.job.jobId);
      unsubscribe?.();
      closeDialog(dialog, previous);
      resolve();
    }

    function showError(err) {
      const info = describeGradingError(err);
      clear(errorBanner);
      errorBanner.append(el('strong', '', info.title), el('p', 'small-muted', info.message));
      errorBanner.hidden = false;
      toast(info.message, 'error');
    }
    function clearError() { clear(errorBanner); errorBanner.hidden = true; }

    async function run(task) {
      if (state.busy) return null;
      state.busy = true;
      clearError();
      try { return await task(); } finally { state.busy = false; }
    }

    function renderProgress() {
      clear(progressCard);
      const job = state.job;
      if (!job) { progressCard.hidden = true; return; }
      progressCard.hidden = false;
      const bar = el('progress', 'cloud-grading-progress-bar');
      bar.max = 100; bar.value = batchPercent(job);
      bar.setAttribute('aria-label', '일괄 채점 진행률');
      const row = el('div', 'row-buttons');
      row.append(el('span', '', describeBatchProgress(job)));
      if (job.jobId && !['done', 'cancelled'].includes(job.phase)) {
        row.append(action('채점 취소', async () => {
          const res = await client.cancelBatch(job.jobId);
          if (!res?.ok) showError(res?.error);
        }, 'button subtle compact', 'stop'));
      }
      progressCard.append(row, bar);
    }

    function renderTabs() {
      clear(tabsNav);
      for (const [id, label] of [['submissions', '제출 목록'], ['live', '실시간 학습 현황'], ['gradebook', '온라인 성적표'], ['announcements', '수업 공지']]) {
        const btn = action(label, () => {
          state.tab = id; state.detailId = null;
          renderTabs(); renderBody();
          if (id === 'live') live.start(); else live.stop();
          if (id === 'gradebook') void loadGradebook();
          if (id === 'announcements' && !state.announcementsLoaded) void loadAnnouncements();
        }, state.tab === id && !state.detailId ? 'button primary compact' : 'button subtle compact');
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', state.tab === id ? 'true' : 'false');
        tabsNav.append(btn);
      }
    }

    function problemOptions() {
      const seen = new Map();
      for (const p of state.gradebook?.problems || []) seen.set(p.id, p.title);
      for (const r of state.rows) if (r.problemId && !seen.has(r.problemId)) seen.set(r.problemId, r.problemTitle);
      return [['', '전체 문제'], ...seen.entries()];
    }

    async function loadSubmissions({ append = false } = {}) {
      const token = ++listToken;
      state.loading = true;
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
      if (!res?.ok) { showError(res?.error); renderBody(); return; }
      state.rows = append ? [...state.rows, ...res.items] : res.items;
      state.nextCursor = res.page?.nextCursor || null;
      if (!append) state.selected.clear();
      if (state.tab === 'submissions' && !state.detailId) renderBody();
    }

    async function loadGradebook() {
      const res = await client.getGradebook(cloudWorkspaceId);
      if (closed) return;
      if (!res?.ok) { if (state.tab === 'gradebook') showError(res?.error); return; }
      state.gradebook = res;
      if (!state.detailId) renderBody();
    }

    async function confirmLimited(problems) {
      return confirmAction('제한 격리로 채점할까요?', '제한 격리로 채점', { detail: limitedConfirmDetail(problems), warning: true });
    }

    async function loadAnnouncements() {
      state.announcementsLoading = true;
      renderBody();
      const res = await client.listAnnouncements({ cloudWorkspaceId, limit: 100 });
      if (closed) return;
      state.announcementsLoading = false;
      state.announcementsLoaded = true;
      if (!res?.ok) { showError(res?.error); renderBody(); return; }
      state.announcements = (res.items || []).filter(item => !item.withdrawnAt);
      renderBody();
    }

    async function gradeBatch(ids, confirmLimitedExternal = false) {
      if (closed || state.busy) return;
      if (!ids.length) { toast('채점할 제출을 선택하세요.', 'info'); return; }
      const limitedEvent = { problems: [] };
      const off = client.subscribe(event => {
        if (event?.type === 'limited_external_confirm' && event.cloudWorkspaceId === cloudWorkspaceId) limitedEvent.problems = event.problems || [];
      });
      state.job = { phase: 'started', total: ids.length, completed: 0, failed: 0 };
      renderProgress();
      let res;
      try {
        res = await run(() => client.gradeBatch({ cloudWorkspaceId, submissionIds: ids, recordAsOfficialGrade: true, confirmLimitedExternal }));
      } finally { off?.(); }
      if (!res || closed) return;
      if (!res.ok) { state.job = null; renderProgress(); showError(res.error); return; }
      state.job = { ...(state.job || {}), jobId: res.jobId, phase: res.cancelled ? 'cancelled' : 'done', total: res.total, completed: res.completed, uploaded: res.uploaded, failed: res.failed, skipped: res.skippedLimited?.length || 0 };
      renderProgress();
      const conflicts = new Set(res.revisionConflictIds || []);
      toast(res.cancelled ? '일괄 채점을 취소했습니다.' : `채점 실행 ${res.completed}건 · 결과 저장 ${res.uploaded ?? 0}건 · 실패 ${res.failed}건`, res.failed ? 'warning' : 'success');
      if (conflicts.size) toast(`성적 변경 충돌 ${conflicts.size}건은 저장하지 않았습니다. 최신 성적을 확인한 후 다시 채점하세요.`, 'warning');
      if (res.hasLocalChanges) toast('워크스페이스에 아직 동기화하지 않은 변경이 있습니다. 채점 기준이 학생 게시본과 다를 수 있습니다.', 'warning');
      if (!res.cancelled && res.skippedLimited?.length && !confirmLimitedExternal) {
        if (await confirmLimited(limitedEvent.problems)) await gradeBatch(res.skippedLimited, true);
        else toast(`제한 격리가 필요한 제출 ${res.skippedLimited.length}건은 채점 대기로 두었습니다.`, 'info');
      }
      await loadSubmissions();
      if (!closed && conflicts.size) {
        for (const row of state.rows) if (conflicts.has(row.id)) state.selected.add(row.id);
        if (state.tab === 'submissions' && !state.detailId) renderBody();
      }
      if (state.gradebook) void loadGradebook();
    }

    function renderFilterBar() {
      const bar = el('div', 'row-buttons cloud-publish-filter-bar');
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
      bar.append(
        search,
        select(STATUS_FILTERS, state.filters.status, v => { state.filters.status = v; void loadSubmissions(); }, '제출 상태'),
        select(problemOptions(), state.filters.problemId, v => { state.filters.problemId = v; void loadSubmissions(); }, '문제'),
        select(SORT_OPTIONS, state.filters.sort, v => { state.filters.sort = v; void loadSubmissions(); }, '정렬'),
        action('새로 고침', () => loadSubmissions(), 'button subtle compact', 'refresh')
      );
      return bar;
    }

    function renderSubmissionsTab() {
      const card = el('section', 'test-card');
      card.append(renderFilterBar());
      const gradable = state.rows.filter(r => r.id);
      const actions = el('div', 'row-buttons');
      actions.append(
        el('span', 'small-muted', state.loading ? '불러오는 중…' : `${state.rows.length}건${state.nextCursor ? ' 이상' : ''} · 선택 ${state.selected.size}건`),
        action('선택 채점', () => gradeBatch([...state.selected]), 'button subtle compact', 'play'),
        action('목록 전체 채점', () => gradeBatch(gradable.map(r => r.id)), 'button primary compact', 'play')
      );
      card.append(actions, el('p', 'small-muted', '공식 채점은 이 PC의 공통 채점 엔진과 격리 실행 환경(ClassTimeSandbox)으로 교사 원본 테스트를 다시 실행합니다. 학생 PC의 정답 확인 점수는 공식 성적에 반영하지 않습니다.'));
      const { wrap, body: rows } = table(['', '학생', '문제', '회차', '제출 시각', '상태', '공식 점수', '']);
      for (const row of state.rows) {
        const tr = el('tr');
        const checkCell = el('td');
        if (row.id) {
          const box = el('input');
          box.type = 'checkbox';
          box.checked = state.selected.has(row.id);
          box.setAttribute('aria-label', `${row.studentName} ${row.problemTitle} 선택`);
          box.addEventListener('change', () => { if (box.checked) state.selected.add(row.id); else state.selected.delete(row.id); renderBody(); });
          checkCell.append(box);
        }
        const status = describeSubmissionStatus(row.status);
        const statusCell = el('td');
        statusCell.append(pill(status.label, status.tone));
        if (row.isLate) statusCell.append(pill('마감 후', 'warn'));
        if (row.openResubmission) statusCell.append(pill('재제출 요청', 'info'));
        if (row.hasFeedback) statusCell.append(pill('피드백', ''));
        const openCell = el('td');
        if (row.id) openCell.append(action('열기', () => openDetail(row.id), 'button subtle compact', 'code'));
        tr.append(checkCell, el('td', '', row.studentName), el('td', '', row.problemTitle), el('td', '', row.order ? `${row.order}회` : '—'),
          el('td', '', formatDateTime(row.submittedAt)), statusCell, el('td', '', formatScore(row.officialScore, row.maxPoints)), openCell);
        rows.append(tr);
      }
      if (!state.rows.length && !state.loading) {
        const tr = el('tr'), td = el('td', 'small-muted', '조건에 맞는 제출이 없습니다.');
        td.colSpan = 8; tr.append(td); rows.append(tr);
      }
      card.append(wrap);
      if (state.nextCursor) card.append(action('더 보기', () => loadSubmissions({ append: true }), 'button subtle compact', 'down'));
      return card;
    }

    async function openDetail(submissionId) {
      state.detailId = submissionId;
      state.detail = null; state.code = null; state.activeFile = 0; state.lineSelection = null;
      renderTabs(); renderBody();
      const [detail, code] = await Promise.all([
        client.getSubmissionDetail({ cloudWorkspaceId, submissionId }),
        client.loadSubmissionCode({ cloudWorkspaceId, submissionId })
      ]);
      if (closed || state.detailId !== submissionId) return;
      if (detail?.ok) state.detail = detail; else showError(detail?.error);
      if (code?.ok) state.code = code; else { state.code = { error: code?.error }; showError(code?.error); }
      renderBody();
    }

    async function refreshDetail() {
      const submissionId = state.detailId;
      if (!submissionId) return false;
      const res = await client.getSubmissionDetail({ cloudWorkspaceId, submissionId });
      if (closed || state.detailId !== submissionId) return false;
      if (res?.ok) { state.detail = res; renderBody(); return true; }
      showError(res?.error);
      return false;
    }

    async function gradeCurrent(confirmLimitedExternal = false, detail = state.detail, expectedRevision = detail?.gradeRevision) {
      const submissionId = detail?.submission?.id;
      if (closed || !submissionId || state.detailId !== submissionId || state.detail !== detail) return;
      const res = await run(() => client.gradeSubmission({ cloudWorkspaceId, submissionId, recordAsOfficialGrade: true, confirmLimitedExternal,
        ...(expectedRevision === undefined ? {} : { expectedRevision }) }));
      if (!res || closed || state.detailId !== submissionId || state.detail !== detail) return;
      if (!res.ok) {
        if (res.error?.code === 'revision_conflict') {
          state.detail = null;
          renderBody();
          if (await refreshDetail()) toast('다른 교사가 성적을 변경했습니다. 최신 점수를 확인하고 다시 채점하세요.', 'warning');
          else toast('성적이 변경되었습니다. 제출 목록에서 다시 열어 주세요.', 'warning');
        } else showError(res.error);
        return;
      }
      if (res.requiresLimitedConfirm) {
        const problem = { title: state.detail?.submission?.problemTitle || '문제' };
        if (await confirmLimited([problem])) await gradeCurrent(true, detail, expectedRevision ?? res.gradeRevision);
        else toast('채점 대기로 두었습니다.', 'info');
        return;
      }
      const v = res.verification || {};
      toast(v.status === 'verified' ? `공식 점수 ${formatScore(v.score, v.maxScore)}점을 기록했습니다.` : `채점하지 못했습니다: ${v.error || '실행 환경을 확인하세요.'}`, v.status === 'verified' ? 'success' : 'warning');
      if (res.criteriaChanged) toast('학생이 제출한 게시본 이후 채점 기준이 바뀌었습니다. 현재 기준으로 채점했습니다.', 'warning');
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
      void loadSubmissions();
      if (state.gradebook) void loadGradebook();
    }

    function renderCodeViewer() {
      const section = el('section', 'test-card cloud-grading-code');
      section.append(el('h3', '', '제출 코드 (읽기 전용)'));
      if (!state.code) { section.append(el('p', 'small-muted', '제출 파일을 내려받아 SHA-256을 확인하는 중…')); return section; }
      if (state.code.error) { section.append(el('p', 'field-warning', describeGradingError(state.code.error).message)); return section; }
      const files = state.code.files || [];
      section.append(el('p', 'small-muted', `파일 ${files.length}개 · 모든 파일의 SHA-256 무결성을 확인했습니다.`));
      if (state.code.manifest?.quizAnswer) {
        section.append(el('p', '', `제출 답안: ${state.code.manifest.quizAnswer.values.join(' · ') || '(빈 답안)'}`));
      }
      if (!files.length) return section;
      const tabs = el('div', 'row-buttons');
      files.forEach((file, index) => tabs.append(action(file.path, () => { state.activeFile = index; state.lineSelection = null; renderBody(); },
        index === state.activeFile ? 'button primary compact' : 'button subtle compact', file.origin === 'student' ? 'plus' : 'file')));
      section.append(tabs);
      const file = files[state.activeFile] || files[0];
      const { wrap, body: lines } = table(['줄', '코드']);
      const sel = state.lineSelection;
      splitCodeLines(file.content).forEach((line, i) => {
        const n = i + 1;
        const tr = el('tr');
        if (sel && n >= sel.start && n <= sel.end) tr.setAttribute('aria-selected', 'true');
        const num = el('td');
        const pick = el('button', 'button subtle compact', String(n));
        pick.type = 'button';
        pick.title = '피드백할 줄 선택 (Shift: 범위)';
        pick.addEventListener('click', event => { state.lineSelection = nextLineSelection(state.lineSelection, n, event.shiftKey); renderBody(); });
        num.append(pick);
        const code = el('td');
        const text = el('code', '', line);
        text.style.whiteSpace = 'pre';
        if (sel && n >= sel.start && n <= sel.end) text.style.fontWeight = '600';
        code.append(text);
        tr.append(num, code);
        lines.append(tr);
      });
      section.append(wrap);
      return section;
    }

    function renderGradePanel(detail) {
      const section = el('section', 'test-card');
      section.append(el('h3', '', '공식 성적'));
      const current = detail.grades?.[0] || null;
      const hasRevision = typeof detail.gradeRevision === 'string';
      if (hasRevision) {
        const official = detail.gradeCellOfficial;
        section.append(el('p', '', official ? `학생·문제 공식 점수 ${formatScore(official.score, official.maxPoints)}${official.submissionId !== detail.submission.id ? ' (다른 제출물)' : ''}` : '아직 공식 성적이 없습니다.'));
      }
      section.append(el('p', '', current ? `${hasRevision ? '이 제출물의 최근 점수' : '현재 공식 점수'} ${formatScore(current.score, current.maxPoints ?? detail.submission.maxPoints)} · ${current.source === 'manual' ? '수동 수정' : '교사 PC 채점'} · ${formatDateTime(current.createdAt)}` : (hasRevision ? '이 제출물에는 성적 이력이 없습니다.' : '아직 공식 성적이 없습니다.')));
      const buttons = el('div', 'row-buttons');
      buttons.append(action('공식 채점 실행', () => gradeCurrent(false, detail), 'button primary compact', 'play'));
      section.append(buttons);

      const score = el('input', 'field-input'); score.type = 'number'; score.min = '0'; score.step = '0.5';
      if (Number.isFinite(detail.submission.maxPoints)) score.max = String(detail.submission.maxPoints);
      const passed = el('input'); passed.type = 'checkbox';
      const reason = el('textarea', 'field-input'); reason.rows = 2; reason.maxLength = 500;
      reason.placeholder = '예: 채점 환경 오류로 수동 확인, 부분 점수 인정';
      const manual = el('div', 'lesson-settings-form');
      const passWrap = el('label', 'field'); passWrap.append(passed, el('span', '', ' 통과로 기록'));
      manual.append(field('수동 점수', score), passWrap, field('수정 사유 (필수)', reason), action('수동 성적 저장', async () => {
        const value = Number(score.value);
        if (score.value === '' || !Number.isFinite(value) || value < 0) { toast('점수를 입력하세요.', 'warning'); return; }
        if (!reason.value.trim()) { toast('성적을 수정하는 사유를 입력하세요.', 'warning'); reason.focus(); return; }
        const submissionId = detail.submission.id;
        if (closed || state.detailId !== submissionId || state.detail !== detail) return;
        const res = await run(() => client.recordManualGrade({ cloudWorkspaceId, submissionId, score: value, passed: passed.checked, reason: reason.value.trim(),
          ...(hasRevision ? { expectedRevision: detail.gradeRevision } : {}) }));
        if (!res || closed || state.detailId !== submissionId || state.detail !== detail) return;
        if (!res.ok) {
          if (res.error?.code === 'revision_conflict') {
            // Invalidate the stale form before any refresh. No automatic retry.
            state.detail = null;
            renderBody();
            if (await refreshDetail()) toast('다른 교사가 성적을 변경했습니다. 최신 점수를 확인하고 다시 입력하세요.', 'warning');
            else toast('성적이 변경되었습니다. 제출 목록에서 다시 열어 주세요.', 'warning');
          } else showError(res.error);
          return;
        }
        toast('수동 성적을 기록했습니다. 사유와 변경 이력이 남습니다.', 'success');
        await refreshDetail();
      }, 'button subtle compact', 'edit'));
      section.append(manual);

      if (detail.grades?.length) {
        const { wrap, body: rows } = table(['시각', '점수', '출처', '사유']);
        for (const g of detail.grades) {
          const tr = el('tr');
          tr.append(el('td', '', formatDateTime(g.createdAt)), el('td', '', formatScore(g.score, g.maxPoints)), el('td', '', g.source === 'manual' ? '수동' : '공식 채점'), el('td', '', g.reason || ''));
          rows.append(tr);
        }
        section.append(el('h4', '', '성적 이력'), wrap);
      }
      if (detail.testResults?.length) {
        const { wrap, body: rows } = table(['테스트', '공개 여부', '결과', '점수']);
        for (const t of detail.testResults) {
          const meta = describeTestOutcome(t);
          const tr = el('tr'), res = el('td');
          res.append(pill(meta.label, meta.tone));
          tr.append(el('td', '', t.testRef), el('td', '', meta.visibility), res, el('td', '', formatScore(t.earnedPoints, t.maxPoints)));
          rows.append(tr);
        }
        section.append(el('h4', '', '최근 채점 테스트 결과'), wrap);
      }
      return section;
    }

    function renderFeedbackPanel(detail) {
      const section = el('section', 'test-card');
      section.append(el('h3', '', '피드백'));
      for (const fb of detail.feedback || []) {
        const item = el('div', 'test-card');
        item.append(el('strong', '', feedbackLocation(fb)), el('p', '', fb.body), el('span', 'small-muted', formatDateTime(fb.createdAt)));
        section.append(item);
      }
      const file = state.code?.files?.[state.activeFile];
      const sel = state.lineSelection;
      const target = sel && file ? `${file.path} ${sel.start === sel.end ? `${sel.start}줄` : `${sel.start}–${sel.end}줄`}` : '제출 전체';
      const text = el('textarea', 'field-input'); text.rows = 3; text.maxLength = 5000;
      text.placeholder = '학생에게 보낼 피드백을 입력하세요.';
      section.append(field(`새 피드백 · ${target}`, text), el('p', 'small-muted', '코드의 줄 번호를 누르면 그 줄에, Shift를 누른 채 누르면 범위에 피드백을 남깁니다.'));
      section.append(action('피드백 남기기', async () => {
        if (!text.value.trim()) { toast('피드백 내용을 입력하세요.', 'warning'); return; }
        const payload = { cloudWorkspaceId, submissionId: state.detailId, body: text.value.trim() };
        if (sel && file) Object.assign(payload, { filePath: file.path, lineStart: sel.start, lineEnd: sel.end });
        const res = await run(() => client.addFeedback(payload));
        if (!res) return;
        if (!res.ok) { showError(res.error); return; }
        toast('피드백을 남겼습니다.', 'success');
        state.lineSelection = null;
        await refreshDetail();
      }, 'button subtle compact', 'edit'));
      return section;
    }

    function renderResubmissionPanel(detail) {
      const section = el('section', 'test-card');
      section.append(el('h3', '', '재제출 요청'));
      const open = (detail.resubmissionRequests || []).filter(r => r.status === 'open');
      for (const r of detail.resubmissionRequests || []) {
        const row = el('div', 'row-buttons');
        row.append(pill(r.status === 'open' ? '열림' : r.status === 'fulfilled' ? '재제출됨' : '종료', r.status === 'open' ? 'info' : ''),
          el('span', '', r.message), el('span', 'small-muted', r.expiresAt ? `만료 ${formatDateTime(r.expiresAt)}` : '만료 없음'));
        if (r.status === 'open' && r.id) {
          row.append(action('요청 종료', async () => {
            if (!await confirmAction('재제출 요청을 종료할까요?', '요청 종료', { detail: '학생은 더 이상 이 요청으로 다시 제출할 수 없습니다.' })) return;
            const res = await run(() => client.closeResubmission({ cloudWorkspaceId, submissionId: state.detailId, requestId: r.id }));
            if (!res) return;
            if (!res.ok) { showError(res.error); return; }
            toast('재제출 요청을 종료했습니다.', 'success');
            await refreshDetail();
          }, 'button subtle compact', 'close'));
        }
        section.append(row);
      }
      if (!open.length) {
        const message = el('textarea', 'field-input'); message.rows = 2; message.maxLength = 1000;
        message.placeholder = '예: 3번 테스트의 예외 처리를 보완해 다시 제출하세요.';
        const expires = el('input', 'field-input'); expires.type = 'datetime-local';
        section.append(field('요청 사유 (필수)', message), field('만료 시각 (선택)', expires), action('재제출 요청 보내기', async () => {
          if (!message.value.trim()) { toast('재제출을 요청하는 사유를 입력하세요.', 'warning'); return; }
          const expiresAt = toIsoOrNull(expires.value);
          if (expires.value && (!expiresAt || Date.parse(expiresAt) <= Date.now())) { toast('만료 시각은 지금 이후여야 합니다.', 'warning'); return; }
          const res = await run(() => client.requestResubmission({ cloudWorkspaceId, submissionId: state.detailId, message: message.value.trim(), ...(expiresAt ? { expiresAt } : {}) }));
          if (!res) return;
          if (!res.ok) { showError(res.error); return; }
          toast('재제출 요청을 보냈습니다. 마감 후에도 학생이 다시 제출할 수 있습니다.', 'success');
          await refreshDetail();
        }, 'button subtle compact', 'history'));
      }
      return section;
    }

    function renderDetail() {
      const wrap = el('div', 'lesson-settings-form');
      const top = el('div', 'row-buttons');
      top.append(action('제출 목록', () => { state.detailId = null; renderTabs(); renderBody(); }, 'button subtle compact', 'back'));
      const detail = state.detail;
      if (detail) {
        const s = detail.submission, status = describeSubmissionStatus(s.status);
        top.append(el('strong', '', `${s.studentName} · ${s.problemTitle}`), pill(status.label, status.tone),
          el('span', 'small-muted', `${s.order ? `${s.order}회 제출 · ` : ''}${formatDateTime(s.submittedAt)}${s.isLate ? ' · 마감 후' : ''}`));
      } else top.append(el('span', 'small-muted', '제출 정보를 불러오는 중…'));
      wrap.append(top, renderCodeViewer());
      if (detail) wrap.append(renderGradePanel(detail), renderFeedbackPanel(detail), renderResubmissionPanel(detail));
      return wrap;
    }

    function renderGradebookTab() {
      const card = el('section', 'test-card');
      const book = state.gradebook;
      const tools = el('div', 'row-buttons');
      tools.append(action('새로 고침', () => loadGradebook(), 'button subtle compact', 'refresh'), action('CSV로 내보내기', async () => {
        const res = await run(() => client.exportGradebookCsv(cloudWorkspaceId));
        if (!res) return;
        if (!res.ok) { showError(res.error); return; }
        if (res.path) toast(`학생 ${res.count}명의 온라인 공식 성적을 CSV로 저장했습니다.`, 'success');
      }, 'button subtle compact', 'export'));
      card.append(tools, el('p', 'small-muted', '온라인 수업의 공식 성적입니다. 파일(.classresult)로 받은 제출은 기존 성적표에서 관리합니다.'));
      card.append(el('p', 'small-muted', '마감 후(지각) 표시는 현재 설정된 마감 시각을 기준으로 표시됩니다.'));
      if (!book) { card.append(el('p', 'small-muted', '성적표를 불러오는 중…')); return card; }
      const s = book.stats || {};
      card.append(metricGrid([
        ['수강생', s.students, 'user'], ['평균', s.averageScore, 'chart'], ['최고 / 최저', s.highestScore === null || s.highestScore === undefined ? null : `${s.highestScore} / ${s.lowestScore}`, 'chart'],
        ['채점 완료', s.graded, 'checkCircle'], ['채점 대기', (s.pending || 0) + (s.submitted || 0), 'history'], ['미제출', s.notSubmitted, 'warning']
      ]));
      const { wrap, body: rows } = table(['이름', ...book.problems.map(p => p.title), '합계']);
      for (const student of book.students) {
        const tr = el('tr');
        tr.append(el('td', '', student.displayName));
        for (const problem of book.problems) {
          const cell = student.problems.find(p => p.problemId === problem.id);
          const td = el('td');
          if (!cell || cell.status === 'not_submitted') td.append(pill('미제출', ''));
          else if (cell.status === 'graded') td.append(el('span', '', formatScore(cell.officialScore, cell.maxPoints ?? problem.maxPoints)));
          else { const meta = describeSubmissionStatus(cell.status); td.append(pill(meta.label, meta.tone)); }
          if (cell?.isLate) td.append(pill('마감 후', 'warn'));
          if (cell?.submissionId) td.append(action('열기', () => { state.tab = 'submissions'; void openDetail(cell.submissionId); }, 'button subtle compact'));
          tr.append(td);
        }
        tr.append(el('td', '', formatScore(student.officialScoreTotal, student.gradedMaxPointsTotal)));
        rows.append(tr);
      }
      if (!book.students.length) { const tr = el('tr'), td = el('td', 'small-muted', '아직 수강생이 없습니다.'); td.colSpan = book.problems.length + 2; tr.append(td); rows.append(tr); }
      card.append(wrap);
      return card;
    }

    function renderAnnouncementsTab() {
      const wrap = el('div', 'lesson-settings-form');
      const formCard = el('section', 'test-card');
      const editing = Boolean(state.editingAnnouncementId);
      formCard.append(el('h3', '', editing ? '공지 수정' : '새 수업 공지 작성'));
      const titleInput = el('input', 'field-input');
      titleInput.type = 'text';
      titleInput.maxLength = 200;
      titleInput.placeholder = '예: 3번 문제 입력 형식 안내';
      titleInput.value = state.announcementDraft.title;
      titleInput.addEventListener('input', () => { state.announcementDraft.title = titleInput.value; });

      const bodyInput = el('textarea', 'field-input');
      bodyInput.rows = 4;
      bodyInput.maxLength = 5000;
      bodyInput.placeholder = '학생들에게 전달할 공지 내용을 입력하세요.';
      bodyInput.value = state.announcementDraft.body;
      bodyInput.addEventListener('input', () => { state.announcementDraft.body = bodyInput.value; });

      const formButtons = el('div', 'row-buttons');
      formButtons.append(action(editing ? '수정 저장' : '공지 등록', async () => {
        const title = titleInput.value.trim();
        const bodyText = bodyInput.value.trim();
        if (!title) { toast('공지 제목을 입력하세요.', 'warning'); return; }
        if (!bodyText) { toast('공지 내용을 입력하세요.', 'warning'); return; }
        const res = editing
          ? await run(() => client.updateAnnouncement({ cloudWorkspaceId, announcementId: state.editingAnnouncementId, title, body: bodyText }))
          : await run(() => client.createAnnouncement({ cloudWorkspaceId, title, body: bodyText }));
        if (!res) return;
        if (!res.ok) { showError(res.error); return; }
        if (res.withdrawWarning) toast(res.withdrawWarning, 'warning');
        toast(editing ? '수업 공지를 수정했습니다.' : '수업 공지를 등록했습니다.', 'success');
        state.editingAnnouncementId = null;
        state.announcementDraft = { title: '', body: '' };
        await loadAnnouncements();
      }, 'button primary compact', 'plus'));

      if (editing) {
        formButtons.append(action('수정 취소', () => {
          state.editingAnnouncementId = null;
          state.announcementDraft = { title: '', body: '' };
          renderBody();
        }, 'button subtle compact'));
      }
      formCard.append(field('공지 제목', titleInput), field('공지 내용', bodyInput), formButtons);

      const listCard = el('section', 'test-card');
      const listTop = el('div', 'row-buttons');
      listTop.append(el('h3', '', '등록된 공지사항'), action('새로 고침', () => loadAnnouncements(), 'button subtle compact', 'refresh'));
      listCard.append(listTop);

      if (state.announcementsLoading) {
        listCard.append(el('p', 'small-muted', '공지사항을 불러오는 중…'));
      } else if (!state.announcements.length) {
        listCard.append(el('p', 'small-muted', '등록된 공지사항이 없습니다.'));
      } else {
        for (const item of state.announcements) {
          const itemCard = el('section', 'answer-card');
          const row = el('div', 'start-recent-row');
          const info = el('div', 'stack-gap');
          info.append(
            el('strong', '', item.title || '공지'),
            el('p', 'small-muted', item.createdAt ? formatDateTime(item.createdAt) : ''),
            el('p', '', item.body || '')
          );
          const itemBtns = el('div', 'row-buttons');
          itemBtns.append(
            action('수정', () => {
              state.editingAnnouncementId = item.id;
              state.announcementDraft = { title: item.title || '', body: item.body || '' };
              renderBody();
            }, 'button subtle compact'),
            action('삭제', async () => {
              if (!await confirmAction(`「${item.title || '공지'}」 공지를 삭제할까요?`, '삭제', {
                detail: '삭제한 공지는 학생 공지 목록에서 더 이상 보이지 않습니다.',
                warning: true
              })) return;
              const res = await run(() => client.withdrawAnnouncement({ cloudWorkspaceId, announcementId: item.id }));
              if (!res) return;
              if (!res.ok) { showError(res.error); return; }
              if (state.editingAnnouncementId === item.id) {
                state.editingAnnouncementId = null;
                state.announcementDraft = { title: '', body: '' };
              }
              toast('수업 공지를 삭제했습니다.', 'success');
              await loadAnnouncements();
            }, 'button subtle compact')
          );
          row.append(info, itemBtns);
          itemCard.append(row);
          listCard.append(itemCard);
        }
      }

      wrap.append(formCard, listCard);
      return wrap;
    }

    function renderBody() {
      if (closed) return;
      clear(body);
      if (state.detailId) body.append(renderDetail());
      else if (state.tab === 'live') body.append(live.render());
      else if (state.tab === 'gradebook') body.append(renderGradebookTab());
      else if (state.tab === 'announcements') body.append(renderAnnouncementsTab());
      else body.append(renderSubmissionsTab());
    }

    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(); });
    dialog.addEventListener('close', () => finish());
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    renderTabs();
    renderBody();
    if (state.tab === 'live') live.start();
    void loadSubmissions();
    void loadGradebook();
  });
}

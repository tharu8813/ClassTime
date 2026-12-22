import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './shared/context-menu.mjs';
import { api, el, action, labeled, clear, toast, badge, formatWhen, confirmAction } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { describeVerifications, runtimeSummary } from './shared/verification-view.mjs';
import { searchKey, searchWords, recordMatchesScope, clampPage, gradebookImportReport, gradingStep, awaitsDeferred, operationSummary, scorePresentation, problemStatistics, studentGradeStatus, gradebookLoadMessage } from './shared/gradebook-ux.mjs';
import { readIdeSettings } from './shared/ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor } from './shared/editor-style.mjs';
import { formDialog, newPassword, passwordsMatch, PASSWORD_HINT } from './shared/student-auth.mjs';
import { skeleton } from './shared/skeleton.mjs';

// The gradebook is four full pages picked from the activity bar on the left:
// 대시보드 · 학생 관리 · 제출 기록 · 통계. Students are registered as soon as their first
// submission is imported; there is no approval step.
export const GRADEBOOK_PAGES = Object.freeze(['dashboard', 'students', 'submissions', 'stats']);
const PAGE_LABELS = { dashboard: '대시보드', students: '학생 관리', submissions: '제출 기록', stats: '통계' };
const PAGE_ICONS = { dashboard: 'chart', students: 'user', submissions: 'file', stats: 'checkCircle' };
const SIGNATURE = { signed: ['등록된 서명 키 일치', 'success'], 'key-changed': ['등록된 서명 키와 다름', 'warn'], unsigned: ['서명 없음(이전 버전 등)', 'warn'] };
// Same wording as the CSV export (core/gradebook.cjs exportRows).
const STATUS_LABEL = { verified: '검증 완료', unavailable: '검증 불가', 'pending-verification': '검증 대기' };
const statusLabel = status => STATUS_LABEL[status] || status;
const recordStatusLabel = record => awaitsDeferred(record) ? '추후 채점 남음' : statusLabel(record.status);
// Without a final score, show what has been graded so far instead of only "미확정".
const partialScore = record => awaitsDeferred(record) ? `${record.scoreBreakdown.confirmedScore}/${record.scoreBreakdown.confirmedMaxScore}점 + 추후 채점` : '미확정';
const statusTone = status => status === 'verified' ? 'success' : 'warn';
const criteriaLabel = criteria => `${criteria.mode === 'current' ? '현재 문제' : '배포 당시'} 기준 · v${criteria.version ?? '미상'}`;
const scoreLabel = score => Number.isFinite(score) ? `${score}점` : '미확정';
const STATE = { correct: ['정답', 'success'], wrong: ['오답', 'danger'], unattempted: ['미풀이', ''], deferred: ['추후 채점', 'warn'], error: ['검증 불가', 'warn'] };
const studentName = s => `${s.grade ? `${s.grade}학년 ` : ''}${s.className || '-'}반 ${s.number || '-'}번 ${s.name || ''}`.trim();
const LANG = { java: 'java', py: 'python', c: 'cpp', cpp: 'cpp', h: 'cpp', hpp: 'cpp', cs: 'csharp', sql: 'sql', js: 'javascript', json: 'json', xml: 'xml' };
const languageOf = path => LANG[String(path).split('.').pop().toLowerCase()] || 'plaintext';
const percent = (part, whole) => whole ? Math.round(100 * part / whole) : 0;
const counts = summary => summary ? `푼 문제 ${summary.attempted}/${summary.total} · 정답 ${summary.correct} · 오답 ${summary.wrong}` : '풀이 집계 없음 (재채점하면 표시)';

let diff = null, viewer = null, models = [];
const reviewRequests = new WeakMap();
function disposeEditors() { diff?.dispose(); diff = null; viewer?.dispose(); viewer = null; models.forEach(m => m.dispose()); models = []; }
export function disposeGradebook() { disposeEditors(); }

/** A student forgot the password of their .classtime file: open it with this workspace's recovery key. */
async function resetStudentPassword() {
  const opened = await api.invoke('teacher:student-file', { op: 'open' });
  if (!opened) return;
  const { profile } = opened;
  const done = await formDialog({ title: '학생 비밀번호 재설정', icon: 'key', submitLabel: '새 비밀번호로 저장',
    lead: `${studentName(profile)} · 「${opened.title}」\n새 비밀번호를 정하면 파일의 암호화 키도 바뀌어, 이전 비밀번호와 다른 PC에 저장된 로그인으로는 열 수 없습니다.`,
    groups: [[newPassword('password', '새 비밀번호', PASSWORD_HINT), newPassword('confirm', '새 비밀번호 확인')]],
    validate: passwordsMatch('password', 'confirm'),
    submit: ({ password }) => api.invoke('teacher:student-file', { op: 'reset', password }) });
  if (done) toast(`${done.name} 학생 파일의 비밀번호를 바꿨습니다. 파일을 학생에게 돌려주세요.`, 'success');
}

function card(title, icon, { count, hint, tools } = {}) {
  const section = el('section', 'gradebook-card gradebook-group');
  const head = el('header', 'gradebook-card-head'), heading = el('div', 'gradebook-card-title');
  heading.append(svgIcon(icon), el('h2', '', title));
  if (count !== undefined) heading.append(el('span', 'gradebook-count', count));
  head.append(heading);
  if (tools) head.append(tools);
  if (hint) head.append(el('p', 'gradebook-card-hint small-muted', hint));
  section.append(head);
  return section;
}
function metricGrid(items) {
  const metrics = el('dl', 'gradebook-metrics');
  for (const [label, value, tone, icon] of items) {
    const metric = el('div', `gradebook-metric${tone ? ` ${tone}` : ''}`);
    const glyph = el('span', 'gradebook-metric-icon'); glyph.append(svgIcon(icon));
    const copy = el('div', 'gradebook-metric-copy');
    copy.append(el('dt', '', label), el('dd', '', String(value)));
    metric.append(glyph, copy);
    metrics.append(metric);
  }
  return metrics;
}
function table(headers) {
  const wrap = el('div', 'gradebook-table-wrap'), node = el('table', 'gradebook-table'), body = el('tbody');
  const head = el('thead'), row = el('tr');
  for (const label of headers) { const cell = el('th', '', label); cell.setAttribute('scope', 'col'); row.append(cell); }
  head.append(row); node.append(head, body); wrap.append(node);
  return { wrap, body };
}
function countsCell(summary) {
  const cell = el('td', 'gradebook-counts');
  if (!summary) { cell.append(el('span', 'small-muted', '—')); return cell; }
  cell.append(el('span', '', `${summary.attempted}/${summary.total}`), badge(`정답 ${summary.correct}`, 'success'), badge(`오답 ${summary.wrong}`, summary.wrong ? 'danger' : ''));
  return cell;
}

function newDiff(monaco, host) {
  const settings = readIdeSettings(), look = editorOptionsFor(settings, 'java');
  return monaco.editor.createDiffEditor(host, { theme: applySyntaxTheme(monaco, settings), readOnly: true, automaticLayout: true, renderSideBySide: true,
    fontSize: look.fontSize, fontFamily: look.fontFamily, fontLigatures: look.fontLigatures, lineHeight: look.lineHeight });
}
function swapDiff(monaco, original, modified, language) {
  const previous = models;
  models = [monaco.editor.createModel(original, language), monaco.editor.createModel(modified, language)];
  diff.setModel({ original: models[0], modified: models[1] }); previous.forEach(model => model.dispose());
}
async function exportSubmission(record) {
  const saved = await api.invoke('teacher:submission-export', { id: record.id });
  if (saved) toast(`제출 ${record.sequence} 시점을 저장했습니다. 학생이 학습 앱의 [제출 파일로 복원]으로 열면 그때의 코드와 진도로 돌아갑니다.`, 'success');
}
function reviewHeader(detail, tools) {
  const header = el('header', 'gradebook-header gradebook-review-header'), heading = el('div', 'gradebook-heading');
  const eyebrow = el('span', 'gradebook-eyebrow'); eyebrow.append(svgIcon('code'), el('span', '', '과제 확인'));
  const avatar = el('span', 'gradebook-avatar', (detail.profile.name || '?').slice(0, 1));
  const who = el('div', 'gradebook-review-who'); who.append(avatar, el('h1', '', detail.profile.name || '이름 없음'));
  heading.append(eyebrow, who, el('p', 'gradebook-subtitle', `${studentName({ ...detail.profile, name: '' })} · 제출 ${detail.sequence} · ${formatWhen(detail.receivedAt)}`));
  const actions = el('div', 'gradebook-actions row-buttons'); actions.append(...tools);
  header.append(heading, actions);
  return header;
}

/** One submission: score summary, problems on the left, code / checks / starter diff on the right. */
export async function renderSubmissionReview(host, monaco, { id, history = null, onBack = null } = {}) {
    const request = Symbol('review'); reviewRequests.set(host, request);
    const detail = await api.invoke('teacher:submission-detail', { id });
    if (reviewRequests.get(host) !== request || !host.isConnected) return;
    const record = { id: detail.id, sequence: detail.sequence };
    if (!history) {
      const book = await api.invoke('teacher:gradebook');
      const mine = book.records.find(r => r.id === id);
      history = book.records.filter(r => r.studentId === mine?.studentId);
    }
    if (reviewRequests.get(host) !== request || !host.isConnected) return;
    disposeEditors(); clear(host);
    const switcher = el('select', 'field-input'); switcher.setAttribute('aria-label', '같은 학생의 다른 제출');
    for (const other of history) { const option = el('option', '', `제출 ${other.sequence} · ${formatWhen(other.receivedAt)}${Number.isFinite(other.score) ? ` · ${other.score}점` : ''}`); option.value = other.id; switcher.append(option); }
    switcher.value = record.id;
    switcher.addEventListener('change', () => { const other = history.find(r => r.id === switcher.value); if (other) renderSubmissionReview(host, monaco, { id: other.id, history, onBack }).catch(error => toast(error.message, 'error')); });
    const tools = [];
    if (onBack) tools.push(action('제출 기록으로 돌아가기', onBack, 'button subtle', 'back'));
    if (history.length > 1) tools.push(switcher);
    tools.push(action('이 시점 복원용 파일 저장', () => exportSubmission(record), 'button primary', 'export'));
    host.append(reviewHeader(detail, tools));
    const s = detail.summary;
    host.append(metricGrid([
      [scorePresentation({ ...detail, official: history.find(item => item.id === id)?.official }), Number.isFinite(detail.score) ? `${detail.score}${s ? ` / ${s.maxScore}` : ''}점` : '미확정', '', 'chart'],
      ['푼 문제', s ? `${s.attempted} / ${s.total}` : '—', '', 'file'],
      ['맞은 문제', s ? `${s.correct}` : '—', 'ok', 'checkCircle'],
      ['틀린 문제', s ? `${s.wrong}` : '—', s?.wrong ? 'warn' : '', 'warning']
    ]));
    const layout = el('div', 'gradebook-detail-layout');
    const list = el('nav', 'gradebook-problem-list'); list.setAttribute('aria-label', '문제 목록');
    const pane = el('section', 'gradebook-card gradebook-problem-pane');
    layout.append(list, pane); host.append(layout);
    const all = detail.lessons.flatMap(lesson => lesson.problems.map(problem => ({ ...problem, lesson: lesson.title })));
    const buttons = new Map();
    for (const lesson of detail.lessons) {
      list.append(el('h3', 'gradebook-side-heading', lesson.title));
      for (const problem of lesson.problems) {
        const [label, tone] = STATE[problem.result?.state] || ['미채점', ''];
        const button = el('button', `gradebook-side-row gradebook-problem-row state-${problem.result?.state || 'none'}`); button.type = 'button';
        button.append(el('span', 'gradebook-side-name', problem.title), badge(label, tone),
          el('span', 'gradebook-side-meta', problem.result ? `${problem.result.score ?? '—'} / ${problem.result.maxScore}점 · 확인 ${problem.attempts.length}회` : `배점 ${problem.points}점`));
        button.addEventListener('click', () => select(problem));
        buttons.set(problem.id, button); list.append(button);
      }
    }
    function select(problem) {
      for (const [id, button] of buttons) button.classList?.toggle('active', id === problem.id);
      disposeEditors(); clear(pane);
      const [label, tone] = STATE[problem.result?.state] || ['미채점', ''];
      const title = el('div', 'gradebook-card-title'); title.append(el('h2', '', `${problem.lesson} · ${problem.title}`), badge(label, tone));
      pane.append(title);
      if (problem.result) {
        pane.append(el('p', '', `교사 채점 결과 ${problem.result.score ?? '—'} / ${problem.result.maxScore}점`));
        if (problem.result.error) pane.append(el('p', 'warning-note', problem.result.error));
        if (problem.result.details.length) {
          const tests = el('ul', 'gradebook-test-list');
          for (const detailItem of problem.result.details) tests.append(el('li', detailItem.passed ? 'ok' : 'fail', `${detailItem.passed ? '✔' : '✘'} ${detailItem.name || '테스트'}${detailItem.message ? ` — ${detailItem.message}` : ''}`));
          pane.append(tests);
        }
      }
      // What to show: the submitted code, the change from the starter code, or one of the student's checks.
      const sources = [{ value: 'final', label: '제출한 코드', files: problem.files.map(f => ({ path: f.path, content: f.content ?? '', original: f.starter })) }];
      if (problem.project) sources.push({ value: 'project', label: '외부 IDE 프로젝트', files: problem.project.map(f => ({ path: f.path, content: f.content })) });
      problem.attempts.forEach((attempt, index) => sources.push({ value: `attempt-${index}`, label: `확인 ${index + 1}회 · ${formatWhen(attempt.startedAt)} · ${attempt.score === null ? attempt.status === 'system-error' ? '실행 오류' : '점수 없음' : `${attempt.score}점`}${attempt.passed ? ' · 통과' : ''}`,
        files: attempt.files.map(f => ({ path: f.path, content: f.content })) }));
      const controls = el('div', 'gradebook-row-actions');
      const sourceSelect = el('select', 'field-input'); sourceSelect.setAttribute('aria-label', '풀이 시점');
      for (const source of sources) { const option = el('option', '', source.label); option.value = source.value; sourceSelect.append(option); }
      const fileSelect = el('select', 'field-input'); fileSelect.setAttribute('aria-label', '파일');
      const compareStarter = labeled('시작 코드와 비교'); compareStarter.input.type = 'checkbox';
      controls.append(sourceSelect, fileSelect, compareStarter.wrap);
      pane.append(el('p', 'small-muted', problem.attempts.length ? `학생이 [확인]을 누른 ${problem.attempts.length}번의 시점을 순서대로 볼 수 있습니다.` : '학생이 이 문제에서 [확인]을 누른 기록이 없습니다.'), controls);
      const code = el('div', 'diff-host gradebook-code-host'); pane.append(code);
      const paint = () => {
        const source = sources.find(item => item.value === sourceSelect.value) || sources[0];
        if (fileSelect.getAttribute?.('data-source') !== source.value) {
          clear(fileSelect);
          source.files.forEach((file, i) => { const option = el('option', '', file.path); option.value = String(i); fileSelect.append(option); });
          fileSelect.value = '0'; fileSelect.setAttribute('data-source', source.value);
        }
        const file = source.files[Number(fileSelect.value) || 0];
        disposeEditors(); clear(code);
        if (!file) { code.append(el('p', 'muted', '표시할 파일이 없습니다.')); return; }
        const starter = problem.files.find(f => f.path === file.path)?.starter;
        const language = languageOf(file.path);
        if (compareStarter.input.checked && typeof starter === 'string') { diff = newDiff(monaco, code); swapDiff(monaco, starter, file.content, language); return; }
        const settings = readIdeSettings(), look = editorOptionsFor(settings, language);
        models = [monaco.editor.createModel(file.content, language)];
        viewer = monaco.editor.create?.(code, { model: models[0], theme: applySyntaxTheme(monaco, settings), readOnly: true, automaticLayout: true,
          fontSize: look.fontSize, fontFamily: look.fontFamily, fontLigatures: look.fontLigatures, lineHeight: look.lineHeight, minimap: { enabled: false } }) || null;
        if (!viewer) code.append(el('pre', 'code-preview', file.content));
      };
      for (const control of [sourceSelect, fileSelect, compareStarter.input]) control.addEventListener('change', paint);
      paint();
    }
    if (all.length) select(all.find(p => p.result?.state && p.result.state !== 'unattempted') || all[0]);
    else pane.append(el('p', 'muted', '이 제출에는 문제가 없습니다.'));
  }

export async function renderGradebook(outer, monaco, { ide = null, query = '', page: initialPage = null, controller = { show() {} }, filters = {}, viewState = {}, prefetchedData = null } = {}) {
  disposeGradebook();
  const root = el('main', 'results-page gradebook-page');
  outer.append(root);
  const loading = skeleton('성적 데이터를 불러오는 중…', { shape: 'dashboard' }); root.append(loading);
  let data;
  try { data = prefetchedData || await api.invoke('teacher:gradebook'); } catch (error) {
    if (!root.isConnected) return controller;
    const empty = el('div', 'teacher-empty');
    const retry = action('다시 시도', async () => {
      if (retry.disabled || !root.isConnected) return;
      retry.disabled = true; root.remove();
      await renderGradebook(outer, monaco, { ide, query, page: initialPage, controller, filters, viewState });
    }, 'button primary', 'refresh');
    empty.append(svgIcon('chart', 'illustration-symbol'), el('h1', '', '성적 관리'),
      el('p', 'muted', gradebookLoadMessage(error)), retry);
    root.append(empty);
    controller.show = () => {};
    return controller;
  } finally { loading.remove(); }
  if (!root.isConnected) return controller;
  // Never restore a previous workspace's filters, selection or operation details.
  if (viewState.workspaceId && viewState.workspaceId !== data.workspace?.id) { query = ''; filters = {}; viewState = {}; }
  const lessons = data.workspace?.lessons || [];
  const problems = lessons.flatMap(lesson => lesson.problems.map(problem => ({ ...problem, lesson: lesson.title })));
  const byStudent = new Map(data.students.map(student => [student.id, []]));
  const studentById = new Map(data.students.map(student => [student.id, student]));
  const recordById = new Map(data.records.map(record => [record.id, record]));
  for (const record of data.records) byStudent.get(record.studentId)?.push(record); // records arrive newest first
  // The submission that counts (core/gradebook.cjs records: the newest one signed with the student's key).
  const latestOf = id => byStudent.get(id)?.find(record => record.official) || null;
  const latestScored = data.students.map(s => latestOf(s.id)).filter(record => record && Number.isFinite(record.score));
  const average = latestScored.length ? Math.round(10 * latestScored.reduce((sum, r) => sum + r.score, 0) / latestScored.length) / 10 : null;
  const maxScore = problems.reduce((sum, p) => sum + (Number(p.points) || 0), 0);

  let current = GRADEBOOK_PAGES.includes(initialPage) ? initialPage : GRADEBOOK_PAGES.includes(ide?.settings?.activeView) ? ide.settings.activeView : 'dashboard';
  const pages = new Map();
  const dirty = { student: true, record: true };
  const statsPaints = [];
  const statsPagers = {};
  const statsFilters = { problemQuery: '', problemOrder: 'original', studentQuery: '', studentState: 'all', studentOrder: 'original', ...viewState.statsFilters };
  let statsPainted = false, importRunning = false, refreshing = false, singleRunning = false, comparing = false, batchRunning = false, refreshFailed = false;
  const mutationButtons = new Set();
  let collectingRowButtons = null;
  const operationBusy = () => importRunning || batchRunning || singleRunning || refreshing || refreshFailed;
  const mutationAction = (label, handler, className, icon) => {
    const button = action(label, () => { if (!operationBusy() && !comparing) return handler(); }, className, icon);
    mutationButtons.add(button); collectingRowButtons?.push(button); button.disabled = operationBusy() || comparing; return button;
  };
  let studentIdFilter = studentById.has(viewState.studentIdFilter) ? viewState.studentIdFilter : null;
  let report = viewState.report || null;
  let csvScope = viewState.csvScope === 'all' ? 'all' : 'latest';
  const csvControls = [];
  const reportHost = el('section', 'gradebook-operation-report');
  const progress = el('p', 'gradebook-progress'); progress.hidden = true; progress.setAttribute('role', 'status');
  const refreshError = el('section', 'gradebook-refresh-error'); refreshError.hidden = true;
  const refreshMessage = el('p', 'warning-note'); refreshMessage.setAttribute('role', 'alert');
  const retryRefresh = action('성적 데이터 다시 불러오기', () => refresh(), 'button primary', 'refresh');
  refreshError.append(refreshMessage, retryRefresh);
  reportHost.hidden = true; const refreshSkeleton = skeleton('최신 성적 데이터를 불러오는 중…', { shape: 'dashboard' }); refreshSkeleton.hidden = true;
  root.append(progress, refreshSkeleton, refreshError, reportHost);
  function paintReport() {
    clear(reportHost); reportHost.hidden = refreshFailed || refreshing || !report;
    if (!report) return;
    const heading = el('div', 'gradebook-report-heading');
    heading.append(el('strong', '', report.kind === 'import' ? '최근 제출 파일 가져오기 결과' : report.single ? '최근 제출 재채점 결과' : '최근 일괄 재채점 결과'), action('결과 닫기', () => { report = null; paintReport(); }, 'button subtle compact'));
    const summary = el('p', '', operationSummary(report)); summary.setAttribute('role', 'status');
    reportHost.append(heading, summary);
    if (report.details.length) {
      const details = el('details', 'gradebook-operation-details'), list = el('ul');
      details.append(el('summary', '', `확인할 메시지 ${report.details.length}건`));
      for (const message of report.details) list.append(el('li', '', message));
      details.append(list); reportHost.append(details);
    }
  }
  paintReport();
  const show = id => {
    if (!pages.has(id)) return;
    current = id;
    for (const [key, node] of pages) node.hidden = refreshFailed || refreshing || key !== id;
    if (refreshFailed || refreshing) return;
    if (id !== 'submissions') closeDetail();
    if (id === 'students' && dirty.student) paintPage('student');
    if (id === 'submissions' && dirty.record) paintPage('record');
    if (id === 'stats' && !statsPainted) { statsPaints.forEach(paint => paint()); statsPainted = true; }
  };
  const refresh = async () => {
    if (!root.isConnected || refreshing) return;
    refreshing = true; retryRefresh.disabled = true; updateSelection();
    const state = { workspaceId: data.workspace?.id, studentIdFilter, selected: [...selected], studentPage: studentPager.page, recordPage: recordPager.page, problemStatsPage: statsPagers.problem?.page, studentStatsPage: statsPagers.student?.page, statsFilters: { ...statsFilters }, csvScope, report };
    const scroll = outer.scrollTop;
    const filterSnapshot = { studentStatus: studentStatus.value, studentSort: studentSort.value, recordStatus: recordStatus.value, recordSort: recordSort.value, criteria: criteria.value };
    // Preserve state, but never show or act on old data while a new workspace
    // or a failed reload is possible.
    for (const node of pages.values()) { node.hidden = true; node.inert = true; }
    reportHost.hidden = true; reportHost.inert = true;
    refreshError.hidden = true;
    progress.hidden = true; refreshSkeleton.hidden = false;
    let next;
    try { next = await api.invoke('teacher:gradebook'); }
    catch (error) {
      if (!root.isConnected) return;
      refreshing = false; refreshFailed = true; retryRefresh.disabled = false;
      refreshSkeleton.hidden = true; refreshError.hidden = false;
      refreshMessage.textContent = gradebookLoadMessage(error) + ' 이전 화면의 검색·선택 상태는 보존되며, 최신 데이터 확인 전에는 성적 작업을 할 수 없습니다.';
      updateSelection(); return;
    }
    if (!root.isConnected) return;
    disposeGradebook(); clear(root); root.remove();
    await renderGradebook(outer, monaco, { ide, query: search.value, page: current, controller, filters: filterSnapshot, viewState: state, prefetchedData: next });
    if (Number.isFinite(scroll) && state.workspaceId === next.workspace?.id) outer.scrollTop = scroll;
  };
  const importResults = async () => {
    if (operationBusy() || comparing) return;
    importRunning = true; updateSelection();
    progress.hidden = false; progress.textContent = '제출 파일을 선택하고 검사하는 중…';
    const unsubscribe = api.onVerificationProgress?.(p => { progress.textContent = `제출 ${p.total}건 중 ${p.completed}건 완료${gradingStep(p)}`; });
    try {
      const result = await api.invoke('teacher:import-results');
      if (!result) return;
      report = gradebookImportReport(result); paintReport();
      toast(operationSummary(report), report.failed || report.pending ? 'warning' : 'success');
      await refresh();
    } catch (error) {
      // IPC failure does not establish whether any files were already registered.
      report = { kind: 'import', unknown: true, details: [error.message || String(error)] }; paintReport();
      toast(operationSummary(report), 'error');
    } finally { unsubscribe?.(); progress.hidden = true; importRunning = false; updateSelection(); }
  };
  const exportControls = () => {
    const scope = el('select', 'field-input gradebook-export-scope'); scope.setAttribute('aria-label', '성적표 내보내기 범위');
    for (const [value, label] of [['latest', '학생별 최신 제출'], ['all', '전체 제출 이력']]) { const option = el('option', '', label); option.value = value; scope.append(option); }
    scope.value = csvScope;
    const box = el('div', 'gradebook-export');
    const hint = el('p', 'gradebook-export-hint small-muted');
    const explain = () => { hint.textContent = scope.value === 'all' ? '전체 접수 이력입니다. 현재 검색·선택과 무관하며 성적 미반영 제출도 포함됩니다.' : '학생별 공식 반영 대상 제출 및 미제출 학생입니다. 미확정 점수는 빈칸으로 저장되며 현재 검색·선택과 무관합니다.'; };
    csvControls.push({ scope, explain });
    scope.addEventListener('change', () => { csvScope = scope.value; for (const control of csvControls) { control.scope.value = csvScope; control.explain(); } }); explain();
    box.append(el('span', 'gradebook-export-label', '성적표 내보내기'), scope, action('공식 성적표 CSV 저장', async () => {
      if (refreshing || refreshFailed) return;
      const result = await api.invoke('teacher:export-csv', { scope: scope.value });
      if (result) toast(`${result.count}개 기록을 CSV로 저장했습니다.`, 'success');
    }, 'button subtle', 'export'), hint);
    return box;
  };
  const pageHeader = (id, subtitle, tools = []) => {
    const header = el('header', 'gradebook-header'), heading = el('div', 'gradebook-heading');
    const eyebrow = el('span', 'gradebook-eyebrow'); eyebrow.append(svgIcon(PAGE_ICONS[id]), el('span', '', `성적 관리 · ${PAGE_LABELS[id]}`));
    heading.append(eyebrow, el('h1', '', id === 'dashboard' ? data.workspace?.title || '성적 관리' : PAGE_LABELS[id]), el('p', 'gradebook-subtitle', subtitle));
    const actions = el('div', 'gradebook-actions row-buttons'); actions.append(...tools);
    header.append(heading, actions);
    return header;
  };
  const importButton = () => mutationAction('제출 파일 가져오기 · 자동 채점', importResults, 'button primary', 'import');
  const refreshButton = () => mutationAction('새로 고침', refresh, 'button subtle', 'refresh');
  const newPage = id => { const node = el('div', 'gradebook-section'); node.setAttribute('data-page', id); node.id = `gradebook-${id}`; pages.set(id, node); root.append(node); return node; };

  // -- 대시보드 -----------------------------------------------------------
  const dashboard = newPage('dashboard');
  const attempts = latestScored.filter(r => r.summary);
  const accuracy = attempts.length ? percent(attempts.reduce((s, r) => s + r.summary.correct, 0), attempts.reduce((s, r) => s + r.summary.total, 0)) : null;
  dashboard.append(pageHeader('dashboard', `학생 ${data.students.length}명 · 제출 ${data.records.length}건 · 문제 ${problems.length}개 (만점 ${maxScore}점)`,
    [importButton(), mutationAction('학생 비밀번호 재설정', resetStudentPassword, 'button subtle', 'key'), refreshButton()]),
  metricGrid([
    ['등록 학생', `${data.students.length}명`, 'ok', 'user'],
    ['제출한 학생', `${data.students.length - data.students.filter(student => !byStudent.get(student.id)?.length).length}/${data.students.length}명`, '', 'file'],
    ['평균 점수 (최신 제출)', average === null ? '—' : `${average}점`, '', 'chart'],
    ['평균 정답률', accuracy === null ? '—' : `${accuracy}%`, '', 'checkCircle']
  ]));
  // Who has not handed anything in yet: the question a teacher usually opens the dashboard with.
  const missing = data.students.filter(student => !byStudent.get(student.id)?.length);
  if (missing.length) {
    const callout = el('section', 'gradebook-callout'); callout.setAttribute('role', 'status');
    const names = missing.slice(0, 8).map(student => student.name || studentName(student)).join(', ');
    callout.append(svgIcon('warning'), el('span', '', `아직 제출하지 않은 학생 ${missing.length}명:`),
      el('strong', 'gradebook-callout-names', `${names}${missing.length > 8 ? ` 외 ${missing.length - 8}명` : ''}`),
      action('학생 관리에서 보기', () => go('students'), 'button subtle compact'));
    dashboard.append(callout);
  }
  const recent = card('최근 제출', 'history', { count: `${Math.min(8, data.records.length)}건`, tools: action('제출 기록 전체 보기', () => go('submissions'), 'button subtle compact') });
  if (!data.records.length) recent.append(el('p', 'empty-message muted', '가져온 제출이 없습니다. [제출 파일 가져오기]로 학생의 .classresult 파일을 불러오면 학생이 자동으로 등록되고 채점됩니다.'));
  else {
    const { wrap, body } = table(['학생', '순번', '점수', '풀이', '상태', '접수', '']);
    for (const record of data.records.slice(0, 8)) {
      const row = el('tr'), open = el('td');
      open.append(action('과제 확인', () => { go('submissions'); openDetail(record); }, 'button subtle compact', 'code'));
      row.append(el('td', '', studentName(record.profile)), el('td', '', `${record.sequence}`), el('td', '', Number.isFinite(record.score) ? (record.scoreEligible === false ? `${record.score}점 (미반영)` : `${record.score}점`) : partialScore(record)),
        countsCell(record.summary), (() => { const c = el('td'); c.append(badge(recordStatusLabel(record), statusTone(record.status))); return c; })(),
        el('td', 'small-muted', formatWhen(record.receivedAt)), open);
      bindContextMenu(row, () => [...buttonMenuActions(open), copyMenuAction('제출 정보 복사', () => visibleText(row))]);
      body.append(row);
    }
    recent.append(wrap);
  }
  const exportCard = card('성적표', 'export', { hint: '공식 성적 반영 대상은 최신 접수와 다를 수 있습니다. CSV 범위를 선택한 뒤 저장하세요.' });
  exportCard.append(exportControls());
  dashboard.append(recent, exportCard);

  // -- 학생 관리 ----------------------------------------------------------
  const studentsPage = newPage('students');
  studentsPage.append(pageHeader('students', `등록된 학생 ${data.students.length}명 · 제출 파일을 가져오면 새 학생은 자동으로 등록됩니다.`, [importButton(), refreshButton()]));
  const filter = el('label', 'gradebook-filter');
  const search = el('input', 'field-input');
  search.type = 'search'; search.placeholder = '이름·학년·반·번호로 검색'; search.value = query;
  search.setAttribute('aria-label', '학생 및 제출 검색');
  filter.append(svgIcon('search'), search);
  const selectFilter = (label, choices) => { const input = el('select', 'field-input'); input.setAttribute('aria-label', label); for (const [value, title] of choices) { const option = el('option', '', title); option.value = value; input.append(option); } input.value = choices[0][0]; return input; };
  const studentStatus = selectFilter('학생 제출 상태', [['all', '전체 학생'], ['submitted', '제출 있음'], ['missing', '미제출'], ['scored', '점수 확정'], ['unscored', '점수 미확정']]);
  const studentSort = selectFilter('학생 정렬', [['original', '기본 순서'], ['name', '이름순'], ['number', '학년·반·번호순'], ['score', '점수 높은 순']]);
  let rosterBody = null;
  const setFilter = (input, value, allowed) => { if (allowed.includes(value)) input.value = value; };
  setFilter(studentStatus, filters.studentStatus, ['all','submitted','missing','scored','unscored']);
  setFilter(studentSort, filters.studentSort, ['original','name','number','score']);
  const rosterCount = el('span', 'small-muted'); rosterCount.setAttribute('role', 'status');
  const toolbar = el('section', 'gradebook-toolbar'); toolbar.append(filter, studentStatus, studentSort, rosterCount);
  const noMatches = el('p', 'empty-message muted', '일치하는 학생과 제출이 없습니다.'); noMatches.setAttribute('role', 'status');
  const rows = [];
  const PAGE_SIZE = 50;
  function pager(label, repaint) {
    const box = el('div', 'phase3-pager'), summary = el('span', 'small-muted'); summary.setAttribute('role', 'status');
    const model = { page: 0, items: [], box, summary };
    const previous = action(`${label} 이전 페이지`, () => { if (model.page > 0) { model.page--; repaint(); } }, 'button subtle compact');
    const next = action(`${label} 다음 페이지`, () => { if ((model.page + 1) * PAGE_SIZE < model.items.length) { model.page++; repaint(); } }, 'button subtle compact');
    model.previous = previous; model.next = next; box.append(previous, summary, next); return model;
  }
  const studentPager = pager('학생', () => paintPage('student'));
  const recordPager = pager('제출', () => paintPage('record'));
  studentPager.page = viewState.studentPage || 0; recordPager.page = viewState.recordPage || 0;
  const mounted = { student: [], record: [] };
  const roster = card('학생 명단', 'user', { count: `${data.students.length}명` });
  studentsPage.append(toolbar, noMatches, roster, studentPager.box);
  if (!data.students.length) roster.append(el('p', 'empty-message muted', '등록된 학생이 없습니다.'));
  else {
    const { wrap, body } = table(['이름', '학년', '반', '번호', '제출', '최신 점수', '풀이', '']); rosterBody = body;
    for (const student of data.students) {
      const latest = latestOf(student.id), latestReceived = byStudent.get(student.id)?.[0] || null;
      rows.push({ profile: student, terms: searchKey(student), record: latest, received: !!latestReceived, kind: 'student', make: () => {
      const row = el('tr'), tools = el('div', 'gradebook-row-actions');
      tools.append(action('제출 보기', () => { if (operationBusy() || comparing) return; studentIdFilter = student.id; search.value = recordSearch.value = ''; recordStatus.value = 'all'; filterRows(); go('submissions'); }, 'button subtle compact', 'file'));
      if (latestReceived) tools.append(action('최신 과제 확인', () => { go('submissions'); openDetail(latestReceived); }, 'button subtle compact', 'code'));
      // Less frequent student management sits behind one [관리] disclosure so each row stays one line.
      const more = el('details', 'gradebook-row-more'), moreLabel = el('summary', 'button subtle compact');
      moreLabel.append(svgIcon('settings'), el('span', '', '관리'));
      moreLabel.setAttribute('aria-label', `${student.name || '학생'} 관리`);
      const manage = el('div', 'gradebook-row-more-menu');
      manage.addEventListener('click', event => { if (event.target?.closest?.('button')) more.open = false; });
      more.addEventListener('focusout', event => { if (!more.contains?.(event.relatedTarget)) more.open = false; });
      more.append(moreLabel, manage); tools.append(more);
      manage.append(mutationAction('정보 수정', async () => {
        const saved = await formDialog({ title: '학생 정보', icon: 'user', submitLabel: '저장',
          groups: [
            [{ key: 'name', label: '이름', value: student.name || '' }],
            [{ key: 'grade', label: '학년', value: student.grade || '', required: false }, { key: 'className', label: '반', value: student.className || '', required: false }, { key: 'number', label: '번호', value: student.number || '', required: false }]
          ],
          submit: values => api.invoke('teacher:student-save', { id: student.id, ...values }) });
        if (saved !== null) { if (saved?.warning) toast(saved.warning, 'warning'); await refresh(); }
      }, 'button subtle compact'));
      if (student.publicKey && !student.identityConfirmation) manage.append(mutationAction('학생 본인·서명 키 확인', async () => {
        const result = await api.invoke('teacher:student-key-reset', { id: student.id, op: 'confirm-identity' });
        if (result?.confirmed) { await refresh(); toast('학생 본인과 현재 제출 서명 키를 확인했습니다.', 'success'); }
      }, 'button subtle compact'));
      if (student.publicKey) manage.append(mutationAction('서명 키 재등록', async () => {
        const result = await api.invoke('teacher:student-key-reset', { id: student.id });
        if (result?.reset) { await refresh(); toast(`서명 키를 초기화했습니다. 다음 제출에서 새 키를 받습니다. 복구용 백업: ${result.backup}`, 'success'); }
      }, 'button subtle compact'));
      manage.append(mutationAction('학생 기록 삭제', async () => {
        const result = await api.invoke('teacher:student-delete', { id: student.id });
        if (result) { await refresh(); toast(`학생 기록을 삭제했습니다. 복구용 백업: ${result.backup}`, 'success'); }
      }, 'button danger compact'));
      const nameCell = el('td', '', student.name || '');
      if (!student.publicKey) {
        const tag = el('span', 'student-key-tag', '서명 키 없음');
        tag.title = '아직 서명된 제출을 받지 않았습니다. 학생이 지금 버전의 ClassTime으로 만든 제출 파일을 가져오면 자동으로 등록됩니다.';
        nameCell.append(tag);
      }
      if (student.publicKey) {
        const tag = el('span', 'student-key-tag', student.identityConfirmation ? '교사 본인 확인 완료' : '교사 본인 확인 없음');
        tag.title = '교사가 본인 확인 옵션을 켠 평가에만 필수입니다. 키 일치는 작성자나 부정행위 여부를 증명하지 않습니다.';
        nameCell.append(tag);
      }
      if (student.keyHistory?.length) {
        const tag = el('span', 'student-key-tag', `키 이력 ${student.keyHistory.length}건`);
        tag.title = student.keyHistory.map(event => `${({registered:'등록',revoked:'폐기','identity-confirmed':'본인 확인'})[event.action] || event.action} · ${formatWhen(event.at)}`).join('\n');
        nameCell.append(tag);
      }
      const actionsCell = el('td'); actionsCell.append(tools);
      row.append(nameCell, el('td', '', student.grade || ''), el('td', '', student.className || ''), el('td', '', student.number || ''),
        el('td', '', `${byStudent.get(student.id)?.length || 0}건`), el('td', '', latest && Number.isFinite(latest.score) ? `${latest.score}점` : latestReceived ? (latest ? partialScore(latest) : '성적 미반영') : '—'), countsCell(latest?.summary), actionsCell);
      bindContextMenu(row, () => [...buttonMenuActions(tools), null, copyMenuAction('학생 이름 복사', student.name || '')]);
      return { node: row };
      } });
    }
    roster.append(wrap);
  }
  const registration = card('학생 직접 등록', 'plus', { hint: '제출 파일 없이 학생을 미리 등록할 수 있습니다. 학생이 같은 이름·반·번호로 처음 제출하면 이 학생으로 연결됩니다. 보통은 제출 파일을 가져올 때 자동으로 등록됩니다.' });
  registration.classList?.add('gradebook-register');
  const fields = Object.fromEntries([['name', '이름'], ['grade', '학년'], ['className', '반'], ['number', '번호']].map(([key, label]) => [key, labeled(label)]));
  Object.values(fields).forEach(f => registration.append(f.wrap));
  registration.append(mutationAction('학생 등록', async () => {
    const saved = await api.invoke('teacher:student-save', Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, f.input.value])));
    if (saved?.warning) toast(saved.warning, 'warning'); await refresh();
  }, 'button primary', 'plus'));
  studentsPage.append(registration);

  // -- 제출 기록 ----------------------------------------------------------
  const submissionsPage = newPage('submissions');
  const selected = new Set((viewState.selected || []).filter(id => recordById.has(id)));
  const listView = el('div', 'gradebook-section-body'), detailView = el('div', 'gradebook-detail');
  detailView.hidden = true;
  submissionsPage.append(listView, detailView);
  const submissionSearch = el('label', 'gradebook-filter');
  const recordSearch = el('input', 'field-input'); recordSearch.type = 'search'; recordSearch.placeholder = '학생 이름·학년·반·번호로 제출 찾기';
  recordSearch.setAttribute('aria-label', '제출 검색');
  submissionSearch.append(svgIcon('search'), recordSearch);
  recordSearch.addEventListener('input', () => { search.value = recordSearch.value; filterRows(); });
  search.addEventListener('input', () => { recordSearch.value = search.value; });
  recordSearch.value = query;
  const compareButton = action('선택한 두 제출 코드 비교', async () => {
    if (comparing || operationBusy()) return;
    if (selected.size !== 2 || new Set([...selected].map(id => recordById.get(id)?.studentId)).size !== 1) throw new Error('같은 학생의 제출 두 개를 선택하세요.');
    comparing = true; updateSelection();
    try { await showComparison(...selected); } finally { comparing = false; updateSelection(); }
  }, 'button subtle compact');
  const submissions = card('제출 기록', 'file', { count: `${data.records.length}건`, tools: compareButton,
    hint: '학생이 제출할 때마다 그 시점의 코드와 진도가 그대로 저장됩니다. [과제 확인]으로 풀이를 보고, [복원용 파일 저장]으로 학생에게 그 시점을 돌려줄 수 있습니다.' });
  const recordStatus = selectFilter('제출 검증 상태', [['all', '모든 제출'], ['verified', '검증 완료'], ['pending-verification', '검증 대기·추후 채점'], ['unavailable', '검증 불가'], ['official', '공식 성적 반영 대상'], ['ineligible', '성적 반영 자격 없음'], ['latest-received', '학생별 최근 접수']]);
  const recordSort = selectFilter('제출 정렬', [['original', '최근 접수순'], ['name', '이름순'], ['score', '점수 높은 순']]);
  setFilter(recordStatus, filters.recordStatus, ['all','verified','pending-verification','unavailable','official','ineligible','latest-received']);
  setFilter(recordSort, filters.recordSort, ['original','name','score']);
  const criteria = selectFilter('일괄 재채점 기준', [['distributed','배포 당시 기준'], ['current','현재 문제 기준']]);
  setFilter(criteria, filters.criteria, ['distributed','current']);
  const selectionLabel = el('span', 'small-muted', '선택 0건'); selectionLabel.setAttribute('role', 'status');
  const selectVisible = action('현재 페이지 모두 선택', () => { if (operationBusy() || comparing) return; for (const row of mounted.record) selected.add(row.record.id); updateSelection(); }, 'button subtle compact');
  const selectFiltered = action('검색 결과 전체 선택', () => { if (operationBusy() || comparing) return; for (const row of recordPager.items) selected.add(row.record.id); updateSelection(); }, 'button subtle compact');
  const clearSelection = action('선택 해제', () => { if (operationBusy() || comparing) return; selected.clear(); updateSelection(); }, 'button subtle compact');
  const batch = action('선택 제출 일괄 재채점', async () => {
    if (operationBusy() || comparing || !selected.size) return;
    batchRunning = true; updateSelection();
    const ids = [...selected], currentCriteria = criteria.value === 'current', revision = data.workspace.revision;
    try {
      if (!await confirmAction(`선택한 제출 ${ids.length}건을 재채점할까요?`, '일괄 재채점', { detail: currentCriteria ? `현재 워크스페이스 v${revision}의 문제와 테스트를 적용합니다. 공식 점수가 변경될 수 있습니다.` : '각 제출의 배포 당시 채점 기준을 사용합니다. 공식 점수가 변경될 수 있습니다.', warning: true })) return;
      let completed = 0, unavailable = 0, verified = 0, failed = 0; const failures = [];
      progress.hidden = false; progress.textContent = `재채점 0/${ids.length}건 처리`;
      const unsubscribe = api.onVerificationProgress?.(p => { progress.textContent = `재채점 ${completed + p.completed}/${ids.length}건 처리${gradingStep(p)}`; });
      try {
        for (let offset = 0; offset < ids.length; offset += 300) {
          if (!root.isConnected) return;
          const chunk = ids.slice(offset, offset + 300);
          const result = await api.invoke('teacher:regrade-batch', { ids: chunk, workspaceId: data.workspace.id, ...(currentCriteria ? { currentCriteria: true, revision } : {}) });
          for (const entry of result.results) {
            if (entry.error) {
              const record = recordById.get(entry.id);
              failed++; failures.push(`${record ? studentName(record.profile) : entry.id} · 제출 ${record?.sequence ?? ''}: ${entry.error}`);
            } else if (entry.status === 'verified') { verified++; selected.delete(entry.id); }
            else { unavailable++; const record = recordById.get(entry.id); failures.push(`${record ? studentName(record.profile) : entry.id} · 제출 ${record?.sequence ?? ''}: 검증 미완료 (상세 기록 확인 필요)`); }
          }
          completed += result.results.length;
          if (result.warning) failures.push(result.warning);
          progress.textContent = `재채점 ${completed}/${ids.length}건 처리`;
          if (result.remaining) break;
        }
      } catch (error) { failures.push('일괄 요청 결과를 확인하지 못했습니다. 새로 고침 후 해당 기록을 확인하세요: ' + error.message); }
      finally { unsubscribe?.(); progress.hidden = true; }
      if (root.isConnected) {
        report = { kind: 'regrade', verified, unavailable, failed, remaining: Math.max(0, ids.length - completed), details: failures };
        paintReport(); toast(operationSummary(report), failed || unavailable || report.remaining || failures.length ? 'warning' : 'success'); await refresh();
      }
    } finally { batchRunning = false; updateSelection(); }
  }, 'button primary compact');
  function updateSelection() {
    if (!batchRunning) selectionLabel.textContent = `선택 ${selected.size}건`;
    const busy = operationBusy() || comparing;
    compareButton.disabled = busy || selected.size !== 2 || new Set([...selected].map(id => recordById.get(id)?.studentId)).size !== 1;
    batch.disabled = busy || !selected.size;
    selectVisible.disabled = busy || !mounted.record.length; selectFiltered.disabled = busy || !recordPager.items.length; clearSelection.disabled = busy || !selected.size; criteria.disabled = busy;
    // Keep the target set and filter stable during confirmation and processing.
    for (const control of [search, recordSearch, studentStatus, studentSort, recordStatus, recordSort, scopeClear]) control.disabled = busy;
    for (const button of mutationButtons) button.disabled = busy;
    for (const row of mounted.record) { row.check.disabled = busy; row.check.checked = selected.has(row.record.id); }
  }
  const scopeBox = el('div', 'gradebook-student-scope');
  const scopeText = el('span', '', '');
  const scopeClear = action('학생 필터 해제', () => { if (operationBusy() || comparing) return; studentIdFilter = null; filterRows(); }, 'button subtle compact');
  scopeBox.append(scopeText, scopeClear);
  const submissionCount = el('span', 'small-muted'); submissionCount.setAttribute('role', 'status');
  const subToolbar = el('section', 'gradebook-toolbar'); subToolbar.append(submissionSearch, recordStatus, recordSort, scopeBox, submissionCount, selectionLabel, selectVisible, selectFiltered, clearSelection, criteria, batch);
  listView.append(pageHeader('submissions', `받은 제출 ${data.records.length}건`, [importButton(), refreshButton()]), subToolbar, submissions);
  const comparisonHost = el('div', 'gradebook-comparison'); submissions.append(comparisonHost);
  const recordList = el('div', 'gradebook-records'); submissions.append(recordList, recordPager.box);
  for (const record of data.records) {
    rows.push({ profile: studentById.get(record.studentId) || record.profile, label: record.profile.name, terms: searchKey(studentById.get(record.studentId) || record.profile, record.profile.name), record, kind: 'record', make: () => {
    const item = el('article', `result-card gradebook-record status-${record.status}`), summary = el('header', 'result-summary');
    summary.append(el('strong', '', `${studentName(record.profile)} · 제출 ${record.sequence}`),
      el('span', 'gradebook-record-score', Number.isFinite(record.score) ? `${scorePresentation(record)} ${record.score}점${record.summary ? ` / ${record.summary.maxScore}점` : ''}` : '점수 미확정'),
      ...(byStudent.get(record.studentId)?.[0]?.id === record.id ? [badge('최근 접수', '')] : []),
      ...(record.official ? [badge('공식 성적 반영 대상', 'success')] : []),
      badge(recordStatusLabel(record), statusTone(record.status)),
      badge(...(SIGNATURE[record.signature] || SIGNATURE.unsigned)),
      // Text aimed at an AI grader, or hidden control characters, in the student's work (core/ai-guard.cjs).
      // A newer unsigned / other-key submission does not replace the student's signed one in the grades.
      ...(record.identityPending ? [badge('본인 확인 대기 · 공식 성적 미반영', 'warn')] : []),
       ...(!record.official && record.signature !== 'signed' ? [badge('성적 미반영(서명 확인 제출 우선)', 'warn')] : []),
      ...(record.promptGuard ? [badge(`AI 지시문·숨은 문자 의심 ${record.promptGuard}건`, 'danger')] : []),
      el('span', 'muted', formatWhen(record.receivedAt)));
    item.append(summary, el('p', 'gradebook-record-counts small-muted', counts(record.summary)));
    if (record.criteria) {
      item.append(el('p', 'small-muted', `최근 채점 기준 · ${criteriaLabel(record.criteria)}`));
      if (Number.isFinite(record.previousScore)) item.append(el('p', 'small-muted',
        record.status === 'verified' ? `공식 점수 ${scoreLabel(record.previousScore)} → ${scoreLabel(record.score)}`
          : `최근 채점 실패 · 이전 공식 점수 ${scoreLabel(record.previousScore)} 유지`));
    } else if (record.status !== 'pending-verification') item.append(el('p', 'small-muted', '최근 채점 기준 정보 없음'));
    if (record.status !== 'verified' && record.scoreBreakdown) {
      const b = record.scoreBreakdown;
      if (awaitsDeferred(record)) item.append(el('p', 'small-muted', `채점한 문제 ${b.confirmedScore} / ${b.confirmedMaxScore}점 · 추후 채점 ${b.deferred}문제(${b.pendingMaxScore}점)가 남아 최종 점수는 아직 없습니다. 그 문제에 채점 테스트를 추가한 뒤 [더보기]의 [현재 문제 기준으로 재채점]을 누르세요.`));
      else item.append(el('p', 'small-muted', `이번 채점 확정 부분 ${b.confirmedScore} / ${b.confirmedMaxScore}점 · 미확정 배점 ${b.pendingMaxScore}점 · 추후 채점 ${b.deferred}개 · 환경 오류 ${b.unavailable}개 (최종 점수 아님)`));
    }
    const compare = labeled('비교·일괄 작업 대상으로 선택'); compare.input.type = 'checkbox';
    compare.input.addEventListener('change', () => { if (operationBusy() || comparing) { compare.input.checked = selected.has(record.id); return; } if (compare.input.checked) selected.add(record.id); else selected.delete(record.id); updateSelection(); });
    const buttons = el('div', 'gradebook-row-actions');
    const open = action('과제 확인', () => openDetail(record), 'button primary compact', 'code');
    let historyLoading = false, historyHost = null;
    buttons.append(action('복원용 파일 저장', () => { if (!refreshing && !refreshFailed) return exportSubmission(record); }, 'button subtle compact', 'export'),
      mutationAction('배포 당시 기준 재채점', () => regradeOne(record, false), 'button subtle compact'),
      mutationAction('현재 문제 기준으로 재채점', () => regradeOne(record, true), 'button subtle compact'),
      action('검증 이력', async () => {
        if (historyLoading || refreshing || refreshFailed) return;
        if (historyHost) { historyHost.remove(); historyHost = null; return; }
        historyLoading = true;
        try {
        const history = await api.invoke('teacher:verification-history', { id: record.id });
        if (!item.isConnected || !root.isConnected || refreshing || refreshFailed) return;
        const host = el('div', 'result-cards gradebook-verification-history');
        host.append(el('h3', '', `검증 이력 ${history.length}건`), el('p', 'small-muted', '최신 검증부터 표시합니다. 과거 점수는 현재 공식 성적과 다를 수 있습니다.'));
        if (!history.length) host.append(el('p', 'small-muted', '아직 검증 이력이 없습니다.'));
        else {
          const entries = describeVerifications(history);
          const list = el('div', 'gradebook-history-list');
          const historyPager = pager('검증 이력', paintHistory); historyPager.items = entries;
          function paintHistory() {
            paintPager(historyPager); clear(list);
            for (const { verification, runtimeLabel, changed } of entries.slice(historyPager.page * PAGE_SIZE, (historyPager.page + 1) * PAGE_SIZE)) {
              const entry = el('details', 'answer-card');
              const summaryRow = el('summary', '', `${formatWhen(verification.createdAt)} · ${statusLabel(verification.status)} · ${scoreLabel(verification.score)}`);
              if (verification === history[0]) summaryRow.append(badge('최근 검증', ''));
              if (changed) summaryRow.append(badge('실행 환경 다름', 'warn'));
              entry.append(summaryRow, el('p', 'small-muted', runtimeLabel));
              if (verification.criteria) entry.append(el('p', 'small-muted', criteriaLabel(verification.criteria)));
              if (verification.error) entry.append(el('p', 'warning-note', verification.error));
              const b = verification.scoreBreakdown;
              if (b) entry.append(el('p', 'small-muted', `확정 ${b.confirmedScore} / ${b.confirmedMaxScore}점 · 미확정 배점 ${b.pendingMaxScore}점 · 추후 채점 ${b.deferred}개 · 환경 오류 ${b.unavailable}개`));
              // Serialize the full diagnostic only on demand; keep it available for troubleshooting.
              const raw = el('details', 'gradebook-history-raw');
              raw.append(el('summary', '', '원본 검증 데이터 보기'));
              let rawLoaded = false;
              raw.addEventListener('toggle', () => { if (raw.open && !rawLoaded) { rawLoaded = true; raw.append(el('pre', 'code-preview', JSON.stringify(verification, null, 2))); } });
              entry.append(raw); list.append(entry);
            }
          }
          host.append(list, historyPager.box); paintHistory();
        }
        item.append(host); historyHost = host;
        } finally { historyLoading = false; }
      }, 'button subtle compact'),
      mutationAction('제출 기록 삭제', async () => {
        const result = await api.invoke('teacher:submission-delete', { id: record.id });
        if (result) { await refresh(); toast(`제출 기록을 삭제했습니다. 복구용 백업: ${result.backup}`, 'success'); }
      }, 'button danger compact'));
    const more = el('details', 'phase3-record-more'); more.append(el('summary', '', '더보기'), buttons);
    item.append(compare.wrap, open, more);
    bindContextMenu(item, () => [buttonMenuAction(open), ...buttonMenuActions(buttons), null, copyMenuAction('제출 요약 복사', () => visibleText(summary))]);
    return { node: item, check: compare.input };
    } });
  }

  async function regradeOne(record, currentCriteria) {
    if (operationBusy() || comparing) return;
    singleRunning = true; updateSelection();
    let stopProgress = null;
    const revision = data.workspace.revision;
    try {
      const detail = `${studentName(record.profile)} · 제출 ${record.sequence} · 기존 점수 ${scoreLabel(record.score)}\n${currentCriteria ? `현재 워크스페이스 v${revision}` : '배포 당시'} 기준을 사용합니다. 공식 점수가 변경될 수 있습니다.`;
      if (!await confirmAction(currentCriteria ? '현재 문제 기준으로 재채점할까요?' : '배포 당시 기준으로 재채점할까요?', '재채점', { detail, warning: true })) return;
      const label = `${studentName(record.profile)} · 제출 ${record.sequence}`;
      progress.hidden = false; progress.textContent = `${label} 재채점 중…`;
      stopProgress = api.onVerificationProgress?.(p => { if (p.problem) progress.textContent = `${label} 재채점 중 · ${p.problem.index}/${p.problem.total}번째 문제`; });
      try {
        const result = await api.invoke('teacher:regrade', { id: record.id, ...(currentCriteria ? { currentCriteria: true, revision } : {}) });
        const verified = result?.status === 'verified';
        report = { kind: 'regrade', single: true, verified: verified ? 1 : 0, unavailable: verified ? 0 : 1, failed: 0, remaining: 0, details: [label, ...(result?.warning ? [result.warning] : [])] };
        if (verified) selected.delete(record.id);
      } catch (error) {
        report = { kind: 'regrade', single: true, verified: 0, unavailable: 0, failed: 0, remaining: 1, details: [`${studentName(record.profile)} · 제출 ${record.sequence}: 결과 미확인 · ${error.message || String(error)}`] };
      }
      if (root.isConnected) { paintReport(); await refresh(); }
    } finally { stopProgress?.(); progress.hidden = true; singleRunning = false; updateSelection(); }
  }
  async function showComparison(first, second) {
    const { files, before, after, scoreChange } = await api.invoke('teacher:compare', { first, second });
    if (!root.isConnected || !listView || listView.hidden || current !== 'submissions' && ide) return;
    disposeEditors(); clear(comparisonHost);
    const section = el('section', 'gradebook-comparison-card'); comparisonHost.append(section);
    section.append(el('h3', '', `제출 ${before.sequence} → 제출 ${after.sequence} · 코드와 공식 점수 비교`),
      el('p', 'small-muted', '교사가 파일을 가져온 순서로 이전·이후를 정합니다. 왼쪽은 이전, 오른쪽은 이후 제출입니다.'));
    for (const [label, entry] of [['이전', before], ['이후', after]]) {
      section.append(el('p', '', `${label} 제출 ${entry.sequence} · ${entry.score === null ? '공식 점수 미확정' : `공식 ${entry.score}점`}`),
        el('p', 'small-muted', runtimeSummary(entry)));
      if (entry.score !== null && entry.status !== 'verified') section.append(el('p', 'warning-note', `${label} 제출은 최근 검증을 완료하지 못해 이전 공식 점수를 유지하고 있습니다.`));
    }
    const change = el('p', scoreChange.notice ? 'warning-note' : 'notification', scoreChange.notice || `점수 변화: ${scoreChange.delta > 0 ? '+' : ''}${scoreChange.delta}점`);
    change.setAttribute('role', 'status'); section.append(change);
    section.append(action('비교 닫기', () => { disposeEditors(); clear(comparisonHost); }, 'button subtle'));
    if (!files.length) { section.append(el('p', 'muted', '비교할 소스 파일이 없습니다.')); return; }
    const selector = el('select', 'field-input'); selector.setAttribute('aria-label', '비교 파일');
    files.forEach((file, i) => {
      const renamed = file.beforePath && file.afterPath && file.beforePath !== file.afterPath;
      const label = renamed ? `${file.beforePath} → ${file.afterPath} (이름 변경)` : file.path;
      const option = el('option', '', label + (file.before === null ? ' (추가)' : file.after === null ? ' (삭제)' : ''));
      option.value = String(i); selector.append(option);
    });
    const host = el('div', 'diff-host'); section.append(selector, host);
    diff = createDiff(host);
    const display = () => {
      const file = files[Number(selector.value) || 0];
      setDiff(file.before || '', file.after || '', languageOf(file.path));
    };
    selector.addEventListener('change', display); display();
    section.scrollIntoView?.({ block: 'nearest' });
  }
  const createDiff = host => newDiff(monaco, host);
  const setDiff = (original, modified, language) => swapDiff(monaco, original, modified, language);

  // -- 과제 확인 ---------------------------------------------------------------
  // In the app it opens in its own window; without an IDE shell (tests) it replaces the list in place.
  let detailScroll = 0, detailFocus = null;
  function closeDetail() {
    if (detailView.hidden) return;
    reviewRequests.delete(detailView); disposeEditors(); clear(detailView); detailView.hidden = true; listView.hidden = false;
    if (Number.isFinite(detailScroll)) outer.scrollTop = detailScroll;
    if (detailFocus?.isConnected) detailFocus.focus?.({ preventScroll: true });
  }
  async function openDetail(record) {
    if (refreshing || refreshFailed) return;
    if (ide) { await api.invoke('teacher:open-review', { id: record.id }); return; }
    detailScroll = outer.scrollTop; detailFocus = document.activeElement;
    clear(comparisonHost); listView.hidden = true; detailView.hidden = false;
    try { await renderSubmissionReview(detailView, monaco, { id: record.id, history: byStudent.get(record.studentId) || [record], onBack: closeDetail }); }
    catch (error) { closeDetail(); throw error; }
  }

  // -- 통계 --------------------------------------------------------------
  const statsPage = newPage('stats');
  const latestRecords = data.students.map(s => latestOf(s.id)).filter(Boolean);
  statsPage.append(pageHeader('stats', `성적 반영 자격이 있는 학생별 최신 제출 ${latestRecords.length}건 기준`, [refreshButton()]));
  const solvedAll = latestRecords.filter(r => r.summary && r.summary.correct === r.summary.total && r.summary.total).length;
  statsPage.append(metricGrid([
    ['제출한 학생', `${data.students.length - missing.length} / ${data.students.length}명`, '', 'user'],
    ['공식 성적 반영 대상', `${latestRecords.length}명`, '', 'user'],
    ['평균 점수', average === null ? '—' : `${average}점`, '', 'chart'],
    ['평균 정답률', accuracy === null ? '—' : `${accuracy}%`, '', 'checkCircle'],
    ['모두 맞힌 학생', `${solvedAll}명`, 'ok', 'checkCircle']
  ]));
  statsPage.append(el('p', 'small-muted gradebook-stat-note', `평균 점수 집계 ${latestScored.length}명 · 현재 워크스페이스 만점 ${maxScore}점. 배포/재채점 기준이 다른 기록이 포함될 수 있으며, 이전 점수 유지와 미확정은 아래에서 구분합니다.`));
  const perProblem = card('문제별 현황', 'book', { count: `${problems.length}문제`, hint: '공식 반영 대상 제출의 최근 문제별 검증 기록입니다. 정답률은 기록이 있는 학생 전체 기준(기존 집계 방식)이며, 평균 점수는 숫자 점수가 있는 기록만 집계합니다. 기록 없음은 0점이 아닙니다.' });
  if (!problems.length) perProblem.append(el('p', 'empty-message muted', '문제가 없습니다.'));
  else {
    const { wrap, body } = table(['수업', '문제', '현재 배점', '푼 학생', '정답', '오답', '미풀이', '추후 채점', '검증 불가', '기타/기록 없음', '정답률', '평균 점수']);
    let summaries = null;
    const problemQuery = el('input', 'field-input'); problemQuery.type = 'search'; problemQuery.value = statsFilters.problemQuery; problemQuery.placeholder = '수업·문제 이름 검색'; problemQuery.setAttribute('aria-label', '문제 통계 검색');
    const problemOrder = selectFilter('문제 통계 정렬', [['original','수업 순서'],['accuracy','정답률 낮은 순'],['unresolved','미확정 기록 많은 순']]);
    setFilter(problemOrder, statsFilters.problemOrder, ['original','accuracy','unresolved']);
    const controls = el('div', 'gradebook-stat-controls'), count = el('span', 'small-muted'); count.setAttribute('role', 'status');
    controls.append(problemQuery, problemOrder, count);
    const statsPager = pager('문제 통계', paintStats);
    function prepareProblems(reset = false) {
      if (!summaries) {
        const resultMap = new Map();
        for (const record of latestRecords) for (const result of record.problems || []) {
          if (!resultMap.has(result.problemId)) resultMap.set(result.problemId, []);
          resultMap.get(result.problemId).push(result);
        }
        summaries = problems.map(problem => ({ ...problem, stats: problemStatistics(resultMap.get(problem.id) || [], latestRecords.length) }));
      }
      const words = searchWords(problemQuery.value);
      statsPager.items = summaries.filter(p => words.every(w => (p.lesson + ' ' + p.title).toLocaleLowerCase().includes(w)));
      if (problemOrder.value === 'accuracy') statsPager.items.sort((a,b) => (a.stats.accuracy ?? Infinity) - (b.stats.accuracy ?? Infinity));
      if (problemOrder.value === 'unresolved') statsPager.items.sort((a,b) => (b.stats.deferred + b.stats.error + b.stats.unknown + b.stats.missing) - (a.stats.deferred + a.stats.error + a.stats.unknown + a.stats.missing));
      statsFilters.problemQuery = problemQuery.value; statsFilters.problemOrder = problemOrder.value;
      if (reset) statsPager.page = 0;
      count.textContent = `검색 결과 ${statsPager.items.length} / ${problems.length}문제`; paintStats();
    }
    function paintStats() {
      statsPager.page = clampPage(statsPager.page, statsPager.items.length, PAGE_SIZE);
      clear(body);
      for (const problem of statsPager.items.slice(statsPager.page * PAGE_SIZE, (statsPager.page + 1) * PAGE_SIZE)) {
        const s = problem.stats, row = el('tr');
        row.append(el('td', '', problem.lesson), el('td', '', problem.title), el('td', '', `${problem.points}점`),
          ...[s.attempted,s.correct,s.wrong,s.unattempted,s.deferred,s.error,s.unknown+s.missing].map(n => el('td', '', `${n}명`)),
          el('td', '', s.accuracy === null ? '—' : `${s.accuracy}%`),
          el('td', '', s.average === null ? '—' : `${s.average}점 (${s.scoreCount}명)`));
        body.append(row);
      }
      if (!statsPager.items.length) { const row = el('tr'), cell = el('td', 'small-muted', '검색 조건과 일치하는 문제가 없습니다.'); cell.colSpan = 12; row.append(cell); body.append(row); }
      paintPager(statsPager);
    }
    statsPager.page = viewState.problemStatsPage || 0; statsPagers.problem = statsPager;
    problemQuery.addEventListener('input', () => prepareProblems(true)); problemOrder.addEventListener('change', () => prepareProblems(true));
    perProblem.append(controls, wrap, statsPager.box); statsPaints.push(() => prepareProblems());
  }
  const distribution = card('점수 분포', 'chart', { hint: '현재 워크스페이스 만점 대비 저장된 공식 점수의 비율입니다. 배포 버전이 다른 점수도 포함될 수 있습니다.' });
  if (!latestScored.length || !maxScore) distribution.append(el('p', 'empty-message muted', '공식 점수가 있는 제출이 없습니다.'));
  else {
    const buckets = [[90, '90% 이상'], [70, '70–89%'], [50, '50–69%'], [0, '50% 미만']];
    const bars = el('div', 'gradebook-bars');
    for (const [floor, label] of buckets) {
      const ceiling = buckets[buckets.findIndex(b => b[0] === floor) - 1]?.[0] ?? Infinity;
      const n = latestScored.filter(r => { const p = 100 * r.score / maxScore; return p >= floor && p < ceiling; }).length;
      const bar = el('div', 'gradebook-bar'), fill = el('span', 'gradebook-bar-fill');
      fill.style?.setProperty?.('--fill', `${percent(n, latestScored.length)}%`);
      bar.append(el('span', 'gradebook-bar-label', label), fill, el('span', 'gradebook-bar-value', `${n}명`));
      bars.append(bar);
    }
    distribution.append(bars);
  }
  const studentTable = card('학생별 성적', 'user', { tools: exportControls() });
  if (!data.students.length) studentTable.append(el('p', 'empty-message muted', '등록된 학생이 없습니다.'));
  else {
    const { wrap, body } = table(['학생', '공식 반영 점수', '성적 상태', '푼 문제', '정답', '오답', '미풀이', '제출 횟수', '']);
    const studentQuery = el('input', 'field-input'); studentQuery.type = 'search'; studentQuery.value = statsFilters.studentQuery; studentQuery.placeholder = '이름·학년·반·번호 검색'; studentQuery.setAttribute('aria-label', '학생 성적 검색');
    const studentState = selectFilter('학생 성적 상태', [['all','전체 학생'],['missing','미제출'],['unscored','공식 점수 미확정'],['review','검증 미완료'],['scored','점수 확정']]);
    setFilter(studentState, statsFilters.studentState, ['all','missing','unscored','review','scored']);
    const studentOrder = selectFilter('학생 성적 정렬', [['original','기본 순서'],['number','학년·반·번호순'],['name','이름순'],['score','점수 높은 순']]);
    setFilter(studentOrder, statsFilters.studentOrder, ['original','number','name','score']);
    const controls = el('div', 'gradebook-stat-controls'), count = el('span', 'small-muted'); count.setAttribute('role', 'status');
    controls.append(studentQuery, studentState, studentOrder, count);
    const statsPager = pager('학생 성적', paintStats);
    function prepareStudents(reset = false) {
      const words = searchWords(studentQuery.value), mode = studentState.value;
      statsPager.items = sorted(data.students.map(profile => ({profile, record: latestOf(profile.id), received: !!byStudent.get(profile.id)?.length})).filter(row => {
        const {profile,record,received} = row;
        const matches = mode === 'all' || (mode === 'missing' ? !received : mode === 'unscored' ? received && !Number.isFinite(record?.score) : mode === 'review' ? received && (!record || record.status !== 'verified') : record?.status === 'verified' && Number.isFinite(record.score));
        return matches && words.every(w => searchKey(profile).includes(w));
      }), studentOrder.value);
      statsFilters.studentQuery = studentQuery.value; statsFilters.studentState = mode; statsFilters.studentOrder = studentOrder.value;
      if (reset) statsPager.page = 0;
      count.textContent = `검색 결과 ${statsPager.items.length} / ${data.students.length}명`; paintStats();
    }
    function paintStats() {
      statsPager.page = clampPage(statsPager.page, statsPager.items.length, PAGE_SIZE);
      clear(body);
      for (const {profile: student, record: latest, received} of statsPager.items.slice(statsPager.page * PAGE_SIZE, (statsPager.page + 1) * PAGE_SIZE)) {
        const sum = latest?.summary, row = el('tr'), tools = el('td');
        if (received) tools.append(action('학생 제출 기록', () => { if (operationBusy() || comparing) return; studentIdFilter = student.id; search.value = recordSearch.value = ''; recordStatus.value = 'all'; filterRows(); go('submissions'); }, 'button subtle compact'));
        row.append(el('td', '', studentName(student)), el('td', '', scoreLabel(latest?.score)),
          el('td', '', studentGradeStatus(latest, received)),
          el('td', '', sum ? `${sum.attempted}/${sum.total}` : '—'), el('td', '', sum ? `${sum.correct}` : '—'), el('td', '', sum ? `${sum.wrong}` : '—'),
          el('td', '', sum ? `${sum.unattempted}` : '—'), el('td', '', `${byStudent.get(student.id)?.length || 0}회`), tools);
        body.append(row);
      }
      if (!statsPager.items.length) { const row = el('tr'), cell = el('td', 'small-muted', '검색 조건과 일치하는 학생이 없습니다.'); cell.colSpan = 9; row.append(cell); body.append(row); }
      paintPager(statsPager);
    }
    statsPager.page = viewState.studentStatsPage || 0; statsPagers.student = statsPager;
    studentQuery.addEventListener('input', () => prepareStudents(true)); studentState.addEventListener('change', () => prepareStudents(true)); studentOrder.addEventListener('change', () => prepareStudents(true));
    studentTable.append(controls, wrap, statsPager.box); statsPaints.push(() => prepareStudents());
  }
  statsPage.append(perProblem, distribution, studentTable);

  function paintPager(model) {
    const count = model.items.length, pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
    model.page = clampPage(model.page, count, PAGE_SIZE);
    model.summary.textContent = count ? `${model.page * PAGE_SIZE + 1}–${Math.min((model.page + 1) * PAGE_SIZE, count)} / ${count} · ${model.page + 1}/${pages} 페이지` : '0건';
    model.previous.disabled = model.page === 0; model.next.disabled = model.page + 1 >= pages;
    model.box.hidden = count <= PAGE_SIZE;
  }
  function paintPage(kind) {
    dirty[kind] = false;
    const model = kind === 'student' ? studentPager : recordPager;
    const host = kind === 'student' ? rosterBody : recordList;
    paintPager(model);
    if (!host) return;
    for (const row of mounted[kind]) for (const button of row.mutationButtons || []) mutationButtons.delete(button);
    clear(host);
    mounted[kind] = model.items.slice(model.page * PAGE_SIZE, (model.page + 1) * PAGE_SIZE).map(row => {
      const buttons = []; collectingRowButtons = buttons;
      try { return { ...row, ...row.make(), mutationButtons: buttons }; }
      finally { collectingRowButtons = null; }
    });
    for (const row of mounted[kind]) host.append(row.node);
    if (!mounted[kind].length && kind === 'record') host.append(el('p', 'empty-message muted', data.records.length ? '검색 조건과 일치하는 제출이 없습니다.' : '가져온 제출이 없습니다. 제출 파일을 가져오면 공식 점수와 풀이 내용을 확인할 수 있습니다.'));
    updateSelection();
  }
  function sorted(group, mode) {
    const collator = new Intl.Collator('ko', { numeric: true });
    const cmp = (a,b) => collator.compare(String(a ?? ''), String(b ?? ''));
    if (mode === 'name') group.sort((a,b) => cmp(a.profile.name, b.profile.name));
    if (mode === 'number') group.sort((a,b) => cmp(a.profile.grade,b.profile.grade) || cmp(a.profile.className,b.profile.className) || cmp(a.profile.number,b.profile.number) || cmp(a.profile.name,b.profile.name));
    if (mode === 'score') group.sort((a,b) => (Number.isFinite(b.record?.score) ? b.record.score : -Infinity) - (Number.isFinite(a.record?.score) ? a.record.score : -Infinity));
    return group;
  }
  function filterRows({ restore = false } = {}) {
    if (!restore && (operationBusy() || comparing)) return;
    const words = searchWords(search.value);
    scopeBox.hidden = !studentIdFilter;
    scopeText.textContent = studentIdFilter ? `선택 학생: ${studentName(studentById.get(studentIdFilter))}` : '';
    const matches = rows.filter(({ terms, record, received, kind }) => {
      if (kind === 'record' && !recordMatchesScope(record, studentIdFilter)) return false;
      const mode = kind === 'student' ? studentStatus.value : recordStatus.value;
      const recordMatch = () => mode === 'official' ? record.official === true : mode === 'ineligible' ? record.scoreEligible === false : mode === 'latest-received' ? byStudent.get(record.studentId)?.[0]?.id === record.id : record.status === mode;
      return (mode === 'all' || (kind === 'record' ? recordMatch() : mode === 'submitted' ? received : mode === 'missing' ? !received : mode === 'scored' ? Number.isFinite(record?.score) : received && !Number.isFinite(record?.score))) && words.every(word => terms.includes(word));
    });
    studentPager.items = sorted(matches.filter(row => row.kind === 'student'), studentSort.value);
    recordPager.items = sorted(matches.filter(row => row.kind === 'record'), recordSort.value);
    rosterCount.textContent = `검색 결과 ${studentPager.items.length} / ${data.students.length}명`;
    submissionCount.textContent = `검색 결과 ${recordPager.items.length} / ${data.records.length}건`;
    if (!restore) studentPager.page = recordPager.page = 0;
    else { studentPager.page = clampPage(studentPager.page, studentPager.items.length, PAGE_SIZE); recordPager.page = clampPage(recordPager.page, recordPager.items.length, PAGE_SIZE); }
    if (!operationBusy() && !comparing) {
      const matchingIds = new Set(recordPager.items.map(row => row.record.id));
      for (const id of selected) if (!matchingIds.has(id)) selected.delete(id);
    }
    noMatches.hidden = (!words.length && studentStatus.value === 'all' && recordStatus.value === 'all') || matches.length > 0;
    dirty.student = dirty.record = true;
    if (!ide || current === 'students') paintPage('student');
    if (!ide || current === 'submissions') paintPage('record');
    else updateSelection();
  }
  studentStatus.addEventListener('change', filterRows); recordStatus.addEventListener('change', filterRows);
  studentSort.addEventListener('change', filterRows); recordSort.addEventListener('change', filterRows);
  search.addEventListener('input', filterRows);
  filterRows({ restore: true });
  if (!ide) { statsPaints.forEach(paint => paint()); statsPainted = true; }

  // Without an IDE shell (tests, plain host) every page stays visible, stacked.
  function go(id) { if (ide?.showView) ide.showView(id); else show(id); }
  controller.show = show;
  if (ide) show(current);
  return controller;
}

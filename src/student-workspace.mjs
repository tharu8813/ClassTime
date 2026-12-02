import { api, el, action, clear, shell, labeled, showError, toast, formatError } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import { readIdeSettings, applyIdeChrome, matchesShortcut } from './shared/ide-settings.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { renderExternalIdePanel, describeResult } from './shared/external-ide.mjs';
import { renderDbTools } from './shared/db-console.mjs';
import { createRunConsole, renderDiagnosticsList } from './shared/run-console.mjs';
import { describeCheck } from './shared/check-result.mjs';
import { askSetup, askLogin, askChangePassword, askLegacyConvert } from './shared/student-auth.mjs';
import { renderStudentTimeline } from './shared/student-timeline.mjs';

const studentRoots = new WeakMap();
const RUNTIME_LABEL = { java: 'Java', python: 'Python', csharp: '.NET SDK(C#)', c: 'GCC(C/C++)' };
async function missingRuntimes(session) {
  let needed = session.distribution?.metadata?.requiredToolchains;
  if (!Array.isArray(needed) || !needed.length) {
    const set = new Set();
    for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
      if (problem.externalIde?.enabled) continue;
      const language = problem.settings?.language || lesson.settings?.language || session.workspace.settings?.language || 'java';
      set.add(language === 'cpp' ? 'c' : language);
    }
    needed = [...set].map(language => ({ language, version: null }));
  }
  const overview = await api.invoke('toolchain:overview');
  return needed.filter(r => RUNTIME_LABEL[r.language] && !overview.languages.find(l => l.language === r.language)?.active)
    .map(r => ({ ...r, label: RUNTIME_LABEL[r.language] }));
}
const usesDatabase = problem => !!problem?.externalIde?.enabled && ['mysql', 'mssql'].includes(problem.externalIde.database?.engine) && !!problem.externalIde.database?.name;
export async function bootStudentWorkspace(monaco, root) {
  if (studentRoots.has(root)) return studentRoots.get(root)();
  const appInfo = await api.invoke('app:info');
  const preview = appInfo?.preview === true;
  let session = null, file = null, selected = null, workbench = null, timer = null, ide = null;
  let queue = Promise.resolve(), pending = {}, busy = false, closing = false, statusNode = null, stopProjectSync = null, runConsole = null;
  let timeline = null, stopLive = null, scheduleLive = null, lastSaved = null;
  function status(message) {
    if (ide) ide.setStatus('save', message, { side: 'right' });
    if (statusNode?.isConnected) statusNode.textContent = message;
  }
  function disposeWorkspace() {
    stopLive?.(); stopLive = scheduleLive = null;
    timeline?.dispose(); timeline = null;
    stopProjectSync?.(); stopProjectSync = null;
    runConsole?.dispose(); runConsole = null;
    workbench?.dispose(); workbench = null;
    ide?.dispose(); ide = null; statusNode = null; clear(root);
  }
  function renderShell() {
    disposeWorkspace();
    const layout = shell('student', '학생용', '');
    applyIdeChrome(readIdeSettings());
    layout.children[0].append(action('앱 설정', () => openAppSettings({ role: 'student' }), 'button subtle', 'settings'));
    root.append(layout); return layout;
  }
  function save({ checkpoint = false } = {}) {
    if (!session) return queue;
    const codes = { ...pending }, problemId = selected;
    if (!checkpoint && !Object.keys(codes).length && session.selectedProblem === problemId) return queue;
    queue = queue.catch(() => {}).then(async () => {
      try {
        const result = await api.invoke('student:save', { codes, selectedProblem: problemId, ...(checkpoint ? { checkpoint: true } : {}) });
        for (const [id, code] of Object.entries(codes)) if (pending[id] === code) delete pending[id];
        session.progress = result.session.progress;
        session.selectedProblem = result.session.selectedProblem;
        if (Object.keys(codes).length) { lastSaved = new Date(); timeline?.refresh(); }
        status(result.warning || (Object.keys(pending).length ? '변경됨 · 자동 저장 대기'
          : lastSaved ? `저장됨 · ${lastSaved.toLocaleTimeString()}` : '자동 저장 켜짐'));
        return result;
      } catch (error) { status('저장 실패 · 변경 내용이 아직 저장되지 않았습니다.'); throw error; }
    });
    return queue;
  }
  async function flush(options) { clearTimeout(timer); timer = null; return save(options); }
  async function saveNow() {
    const result = await flush({ checkpoint: true });
    timeline?.refresh();
    lastSaved = new Date();
    status(`저장됨 · ${lastSaved.toLocaleTimeString()}`);
    toast(result?.warning || '코드를 저장했습니다.', result?.warning ? 'info' : 'success');
  }
  function changed(file) {
    session.codes[file.id] = file.content; pending[file.id] = file.content; status('저장 중…');
    clearTimeout(timer); timer = setTimeout(() => { timer = null; save().catch(showError); }, 500);
    scheduleLive?.();
  }
  window.addEventListener('beforeunload', event => {
    if (!session || closing) return;
    event.preventDefault(); event.returnValue = false;
    api.invoke('student:stop').then(flush).then(() => { closing = true; window.close(); }).catch(error => {
      showError(error); if (confirm('저장하지 못한 변경 내용을 버리고 종료할까요?')) { closing = true; window.close(); }
    });
  });
  // Layout shortcuts are registered once so re-rendering a problem never stacks listeners.
  window.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === ',' && !event.defaultPrevented) {
      event.preventDefault(); openAppSettings({ role: 'student' }); return;
    }
    if (!ide || event.defaultPrevented || document.querySelector?.('dialog[open]')) return;
    if (matchesShortcut(event, ide.settings.shortcuts.save)) {
      event.preventDefault(); saveNow().catch(showError); return;
    }
    if (!event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
    if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
  });
  // ---- the .classtime file: open, first-time setup, login (docs/FILE_FORMAT.md) -----------------
  const fileOp = (op, extra = {}) => api.invoke('student:file', { op, ...extra });
  function enter(result) {
    if (!result) return false;
    session = result.session; file = result.file; pending = {}; selected = lastSaved = null;
    workspace(); return true;
  }
  /** What to do with a file: set it up (first opening), open it with this PC's saved login, or ask to log in. */
  async function openInfo(info) {
    if (!info) return false;
    if (info.state === 'fresh') return enter(await askSetup(info, api.invoke));
    if (info.remembered) {
      let useRecovery = false;
      if (info.recovery) useRecovery = confirm(`이 PC에 원래 파일보다 최근에 저장된 사본이 있습니다 (${new Date(info.recovery.savedAt).toLocaleString()}).\n최근 사본으로 열까요? [취소]를 누르면 원래 파일로 엽니다.`);
      const opened = await fileOp('remembered', { path: info.path, useRecovery });
      if (opened) { toast(`${opened.file.profile.name} 학생으로 열었습니다.`, 'success'); return enter(opened); }
    }
    return enter(await askLogin(info, api.invoke));
  }
  async function chooseLesson() {
    if (busy) return;
    const info = await fileOp('choose');
    if (info) await openInfo(info);
  }
  async function closeFile() {
    await flush(); await fileOp('close'); session = file = null;
  }
  async function beginLearning() {
    let launch = null;
    try { launch = await fileOp('launch'); } catch (error) { showError(error); }
    await home();
    if (launch) { await openInfo(launch).catch(showError); return; }
    if (readIdeSettings().studentStart === 'recent') {
      const last = (await fileOp('recent').catch(() => [])).find(item => item.exists);
      if (last) await openInfo(await fileOp('inspect', { path: last.path })).catch(showError);
    }
  }
  api.onOpenFile?.(async ({ path }) => {
    try {
      if (busy) { toast('실행 또는 정답 확인이 끝난 뒤 파일을 다시 열어 주세요.', 'error'); return; }
      if (session) { await closeFile(); await home(); }
      await openInfo(await fileOp('inspect', { path }));
    } catch (error) { showError(error); }
  });
  api.onFileStatus?.(state => {
    if (state.saved) return;
    status('저장 실패 · 복구 사본 확인');
    toast(state.recovery ? `학습 파일에 저장하지 못해 이 PC의 복구 사본에 저장했습니다. 파일 위치(USB 등)를 확인하세요.\n${state.error}` : state.error, 'error');
  });
  async function home() {
    if (session) await closeFile();
    session = file = null; pending = {}; selected = lastSaved = null;
    const layout = renderShell(), page = el('main', 'results-page start-page'); layout.append(page);
    const card = el('section', 'start-card learning-home view-enter'); page.append(card);
    const heading = el('header', 'start-heading');
    heading.append(svgIcon('book', 'start-heading-icon'), el('h1', '', '내 학습 공간'));
    card.append(heading);
    const columns = el('div', 'start-columns'); card.append(columns);
    const startColumn = el('section', 'start-actions'), recentColumn = el('section', 'start-recent');
    columns.append(startColumn, recentColumn);
    startColumn.append(el('h2', '', '수업 시작'),
      el('p', 'muted', '선생님이 준 .classtime 파일을 여세요. 처음 열면 이름·학년·반·번호와 비밀번호를 정하고, 그 뒤로는 내 코드와 학습 기록이 모두 이 파일에 저장됩니다.'),
      action('수업 파일 열기', chooseLesson, 'button primary', 'import'),
      action('실행 환경 관리', () => openAppSettings({ role: 'student', focus: 'runtime' }), 'button', 'settings'));
    // Work saved by an older ClassTime on this PC (learning.sqlite): carried into .classtime files on request.
    fileOp('legacy-list').then(list => {
      if (!list?.length || !startColumn.isConnected) return;
      const details = el('details', 'answer-card legacy-card'), rows = el('div', 'stack-gap');
      details.append(el('summary', '', `이전 버전 학습 기록 ${list.length}개`), el('p', 'small-muted', '이전 ClassTime이 이 PC에 저장한 수업입니다. 새 .classtime 파일로 옮기면 이어서 할 수 있습니다.'), rows);
      for (const item of list) rows.append(action(`${item.title}${item.profile ? ` · ${item.profile.name}` : ''}`, async () => {
        const info = await fileOp('info').catch(() => null);
        enter(await askLegacyConvert({ ...item, canRemember: info?.canRemember ?? true }, api.invoke));
      }, 'button subtle full', 'history'));
      startColumn.append(details);
    }).catch(() => {});
    recentColumn.append(el('h2', '', '최근 수업 파일'));
    const recent = await fileOp('recent');
    if (!recent.length) recentColumn.append(el('p', 'empty-message muted', '최근에 연 수업 파일이 없습니다.'));
    for (const item of recent) {
      const row = el('div', 'start-recent-row');
      const open = action(item.title || item.path, async () => openInfo(await fileOp('inspect', { path: item.path })), 'button subtle full', item.exists ? 'book' : 'warning');
      open.title = item.path; open.disabled = !item.exists;
      const meta = el('span', 'small-muted start-recent-meta', item.exists ? new Date(item.openedAt).toLocaleString() : '파일을 찾을 수 없음');
      const forget = action('', async () => { await fileOp('forget', { path: item.path }); row.remove(); }, 'button subtle icon-only compact', 'close');
      forget.title = '목록에서 지우기 (파일은 그대로)'; forget.setAttribute('aria-label', `${item.title} 목록에서 지우기`);
      row.append(open, meta, forget);
      recentColumn.append(row);
    }
  }
  function workspace() {
    disposeWorkspace();
    const problems = session.workspace.lessons.flatMap(l => l.problems.map(p => ({ lesson: l, problem: p })));
    const active = problems.find(x => x.problem.id === selected && session.progress[x.problem.id].unlocked)
      || problems.find(x => x.problem.id === session.selectedProblem && session.progress[x.problem.id].unlocked)
      || problems.find(x => session.progress[x.problem.id].unlocked);
    const who = file?.profile ? ` · ${file.profile.grade ? `${file.profile.grade}학년 ` : ''}${file.profile.className}반 ${file.profile.number}번 ${file.profile.name}` : '';
    ide = createIdeShell({ role: 'student', roleLabel: preview ? '미리보기' : '학생용',
      subtitle: `${session.workspace.title}${who}`,
      views: ['explorer', 'project', 'run', 'properties'], panels: ['console', 'tests', 'diagnostics', ...(usesDatabase(active?.problem) ? ['database'] : [])] });
    root.append(ide.element);
    if (!active) {
      ide.view('explorer').append(el('p', 'muted', '열 수 있는 문제가 없습니다.'));
      const empty = el('main', 'results-page');
      empty.append(el('h1', '', '열 수 있는 문제가 없습니다.'), el('p', '', '교사에게 수업을 확인해 달라고 요청하세요.'),
        action(preview ? '미리보기 닫기' : '학습 공간으로', () => preview ? window.close() : home(), 'button subtle', 'back'));
      ide.editorArea.append(empty);
      ide.setStatus('save', '열 수 있는 문제 없음', { side: 'right', tone: 'warn' });
      return;
    }
    selected = active.problem.id;
    const problem = structuredClone(active.problem);
    for (const file of problem.files) file.content = session.codes[file.id] ?? file.content;
    const settings = { attemptLimit: 3, exhaustionAction: 'practice', feedback: 'basic', language: 'java',
      ...session.workspace.settings, ...active.lesson.settings, ...problem.settings };
    const progress = session.progress[selected], remaining = Math.max(0, settings.attemptLimit - progress.used);
    const workspaceId = session.workspace.id, problemId = problem.id;
    const external = !!problem.externalIde?.enabled;
    const projectFiles = (session.projects?.[problemId]?.files || []).map(file => ({ ...file, id: `project:${file.path}`, readOnly: true }));
    for (const file of projectFiles) if (!problem.files.some(item => item.path === file.path)) problem.files.push(file);
    function record(kind, title, text) {
      if (preview) return;
      api.invoke('student:timeline-record', { workspaceId, problemId, kind, title, text })
        .then(stored => { if (stored && selected === problemId && session?.workspace.id === workspaceId) timeline?.refresh(); })
        .catch(() => {});
    }

    // --- explorer: lessons and problems as a file tree -----------------
    const explorer = ide.clearView('explorer');
    const completed = problems.filter(({ problem }) => session.progress[problem.id].currentPassed).length;
    const progressCard = el('div', 'lesson-progress');
    const progressTrack = el('div', 'progress-track'), progressBar = el('div', 'progress-value');
    progressTrack.setAttribute('role', 'progressbar');
    progressTrack.setAttribute('aria-label', '수업 진도');
    progressTrack.setAttribute('aria-valuemin', '0');
    progressTrack.setAttribute('aria-valuemax', String(problems.length));
    progressTrack.setAttribute('aria-valuenow', String(completed));
    progressBar.style.width = `${completed / problems.length * 100}%`;
    progressTrack.append(progressBar);
    progressCard.append(el('strong', '', session.workspace.title), el('span', 'small-muted', `${problems.length}문제 중 ${completed}문제 통과`), progressTrack);
    explorer.append(progressCard);
    const tree = el('div', 'ide-tree');
    for (const lesson of session.workspace.lessons) {
      tree.append(el('div', 'ide-tree-group', lesson.title));
      for (const item of lesson.problems) {
        const state = session.progress[item.id];
        const button = action('', async () => {
          if (busy || !state.unlocked) return; await flush(); selected = item.id; workspace();
        }, `nav-task ide-tree-indent ${item.id === selected ? 'selected' : ''}`);
        const marker = el('span', state.currentPassed ? 'nav-index passed' : 'nav-index');
        marker.append(svgIcon(state.currentPassed ? 'check' : state.unlocked ? 'file' : 'lock'));
        button.append(marker, el('span', 'nav-task-title', item.title));
        const problemState = state.currentPassed ? '통과' : state.unlocked ? '풀이 가능' : '잠김';
        button.setAttribute('aria-label', `${item.title}, ${problemState}`);
        button.setAttribute('aria-current', String(item.id === selected));
        button.title = `${item.title} · ${problemState}`;
        button.disabled = !state.unlocked;
        tree.append(button);
      }
    }
    explorer.append(tree);
    if (preview) explorer.append(el('p', 'notification', '학생 미리보기 · 실제 성적에 반영되지 않습니다.'));

    // --- properties: attempts, hint, conflicts ------------------------
    const properties = ide.clearView('properties');
    properties.append(el('h3', '', problem.title));
    properties.append(el('p', 'attempt-count', `남은 확인 ${remaining}회${progress.bonusUsed ? ' · 추가 기회 사용함'
      : progress.everPassed && !progress.currentPassed && remaining === 0 ? ' · 추가 확인 1회 가능' : ''}${progress.needsCheck ? ' · 수정 후 재확인 필요' : ''}`));
    if (!remaining) properties.append(el('p', 'small-muted', '기록에 반영되는 기회를 다 쓰면 정답 확인에서 연습 결과를 볼 수 있습니다.'));
    if (session.conflicts?.some(c => c.problemId === selected)) properties.append(el('p', 'warning-note', '수업 업데이트 충돌이 있습니다. 작성한 코드를 보존했습니다.'));
    // Problems solved in Eclipse / Visual Studio: open the generated project; ClassTime's editor
    // stays read-only unless the teacher allowed editing here too.
    if (external) {
      // C5: the project folder is auto-saved into ClassTime (watcher in the main process).
      const panel = renderExternalIdePanel(properties, { problem, language: settings.language, disabled: preview,
        open: async () => { await flush(); return api.invoke('student:external-ide', { problemId: selected }); },
        ...(preview ? {} : { sync: () => api.invoke('student:project', { op: 'sync', problemId: problem.id }), subscribe: callback => api.onProjectSync?.(callback) }) });
      stopProjectSync = panel.stopSync;
      if (!problem.externalIde.editInClassTime) for (const file of problem.files) file.readOnly = true;
    }
    // The problem database (C4): explorer, query console and [DB 초기화] in the bottom "DB" panel.
    if (usesDatabase(problem)) {
      const database = problem.externalIde.database, problemId = selected;
      const card = el('section', 'test-card db-tools-card');
      const summary = el('p', 'small-muted', '확인 중…');
      card.append(el('h4', '', `DB · ${database.name}`), summary, action('DB 탐색기 · 쿼리 콘솔 열기', () => ide.showPanelTab('database'), 'button subtle full'));
      properties.append(card);
      renderDbTools(ide.clearPanel('database'), { database, invoke: (op, extra = {}) => api.invoke('student:db', { problemId, op, ...extra }),
        onStatus: state => { summary.textContent = state.connected === false ? 'DB 서버에 연결하지 못했습니다. 앱 설정 › 대회 DB 환경에서 점검하세요.' : state.exists ? `${database.engine === 'mssql' ? 'SQL Server' : 'MySQL'} · 테이블 ${state.structure.tables.length}개` : '아직 이 PC에 DB가 없습니다. DB 패널에서 [DB 만들기]를 누르세요.'; } });
    }

    // R6: runtimes this lesson needs that this PC does not have yet (from the lesson file, else its problems).
    if (!preview) missingRuntimes(session).then(missing => {
      if (!missing.length || !properties.isConnected) return;
      const card = el('section', 'test-card warning-card');
      card.append(el('h4', '', '실행 환경이 필요합니다'),
        el('p', 'small-muted', `이 수업을 실행하려면 ${missing.map(m => `${m.label}${m.version ? ` ${m.version}` : ''}`).join(', ')}이(가) 필요합니다${missing.some(m => m.version) ? '(버전은 선생님 PC 기준)' : ''}. 인터넷이 없으면 선생님께 실행 환경 팩(.ctpack)을 받아 [팩에서 설치]로 설치하세요.`),
        action('실행 환경 관리', () => openAppSettings({ role: 'student', focus: 'runtime' }), 'button subtle full'));
      properties.prepend(card);
      ide.setStatus('runtime', `실행 환경 필요: ${missing.map(m => m.label).join(', ')}`, { side: 'right', tone: 'warn' });
    }).catch(() => {});

    // --- console panel: stdin and program output ----------------------
    const consoleView = ide.clearPanel('console');
    const input = labeled('표준 입력', '', true);
    const output = el('pre', 'terminal learning-output', '실행하거나 정답을 확인하면 결과가 표시됩니다.');
    const testView = ide.clearPanel('tests');
    const testOutput = el('pre', 'terminal', '정답 확인 결과가 여기에 표시됩니다.');
    testView.append(testOutput);
    const diagnosticsView = ide.clearPanel('diagnostics');
    const diagnosticState = el('p', 'small-muted diagnostic-state');
    diagnosticState.setAttribute('role', 'status');
    const diagnosticList = el('div', 'diagnostic-results');
    diagnosticsView.append(diagnosticState, diagnosticList);
    const renderCurrentDiagnostics = (items, message) => {
      workbench?.showDiagnostics(items);
      diagnosticState.textContent = message || (items.length ? `진단 ${items.length}개 · 항목을 누르면 코드로 이동합니다.` : '컴파일 진단 항목이 없습니다.');
      if (items.length) renderDiagnosticsList(diagnosticList, items, (file, line, column) => workbench?.reveal(file, line, column));
      else clear(diagnosticList);
    };
    let liveTimer, liveVersion = 0, disposed = false, runVersion = 0;
    stopLive = () => { disposed = true; clearTimeout(liveTimer); };
    function diagnose(version, delay = 900) {
      clearTimeout(liveTimer);
      liveTimer = setTimeout(async () => {
        if (disposed || version !== liveVersion) return;
        if (busy || runConsole?.running) { diagnose(version, 1000); return; }
        try {
          await flush();
          if (disposed || version !== liveVersion) return;
          const result = await api.invoke('run:diagnose', { problemId });
          if (disposed || version !== liveVersion) return;
          if (result?.busy) { diagnose(version, 1000); return; }
          if (!Array.isArray(result?.items)) return;
          renderCurrentDiagnostics(result.items, result.message);
          if (result.message) ide.setStatus('diagnostics', '컴파일 진단을 완료하지 못함', { tone: 'warn', icon: 'warning' });
        } catch (error) {
          if (disposed || version !== liveVersion) return;
          renderCurrentDiagnostics([], error?.message || '실시간 진단을 시작할 수 없습니다.');
          ide.setStatus('diagnostics', '진단을 시작할 수 없음', { tone: 'warn', icon: 'warning' });
        }
      }, delay);
    }
    if (!preview && !external) {
      scheduleLive = () => {
        renderCurrentDiagnostics([], '코드 변경을 확인하는 중입니다…');
        ide.setStatus('diagnostics', '진단 대기', { icon: 'warning' });
        diagnose(++liveVersion);
      };
    } else diagnosticState.textContent = external ? '이 문제의 실시간 진단은 Eclipse 또는 Visual Studio에서 확인하세요.' : '이 창에서는 실행과 정답 확인 시 컴파일 진단을 표시합니다.';
    // R3: Java · Python · C# run as interactive sessions in a terminal-style console (preview windows
    // and external-IDE problems keep the one-shot run).
    const interactive = !preview && !problem.externalIde?.enabled && ['java', 'python', 'csharp', 'c', 'cpp'].includes(settings.language) && typeof api.onRunEvent === 'function';
    if (interactive) {
      const problemId = selected;
      runConsole = createRunConsole(consoleView, {
        start: config => api.invoke('run:start', { problemId, config }),
        input: (runId, text) => api.invoke('run:input', { runId, text }),
        eof: runId => api.invoke('run:eof', { runId }),
        stop: runId => api.invoke('run:stop', { runId }),
        subscribe: callback => api.onRunEvent(callback)
      }, {
        language: settings.language,
        beforeRun: async () => { runVersion = liveVersion; await flush(); },
        onDiagnostics: (items, { runtime }) => {
          if (runVersion !== liveVersion) return;
          renderCurrentDiagnostics(items);
          if (items.length && !runtime) ide.showPanelTab('diagnostics');
        },
        onFinished: (title, text) => record('run', title, text),
        onStatus: (text, tone) => ide.setStatus('run', text, { tone })
      });
    } else {
      const io = el('div', 'io-layout'), stdinColumn = el('div', 'io-column'), outColumn = el('div', 'io-column');
      input.input.className = 'stdin';
      stdinColumn.append(input.wrap); outColumn.append(output); io.append(stdinColumn, outColumn);
      consoleView.append(io);
    }

    async function execute(checking) {
      if (!checking && external) {
        ide.showPanelTab('console');
        const ideName = settings.language === 'csharp' ? 'Visual Studio' : 'Eclipse';
        ide.showView('properties');
        output.textContent = `이 문제는 ${ideName}에서 실행(F5)합니다.\n문제 도구에서 프로젝트를 열고, 채점은 [정답 확인](Ctrl+Enter)을 누르세요.`;
        return;
      }
      if (!checking && runConsole) { ide.showPanelTab('console'); return runConsole.run(); }
      if (busy) return; busy = true;
      ide.showPanelTab(checking ? 'tests' : 'console');
      const target = checking ? testOutput : output;
      target.textContent = checking ? (external ? '프로젝트를 빌드하고 테스트마다 DB를 초기화해 실행하는 중… (1분 이상 걸릴 수 있습니다)' : '정답 확인 중…') : '실행 중…';
      ide.setStatus('run', checking ? '정답 확인 중…' : '실행 중…', { tone: 'warn' });
      try {
        await flush();
        const response = await api.invoke(checking ? 'student:check' : 'student:run', { problemId: selected, input: input.input.value });
        let text = checking && external ? describeResult(response.result) : checking
          ? describeCheck(response.result, problem.tests || [], { language: settings.language })
          : formatError(response.result);
        if (response.practice) text = `연습 확인 · 제출용 점수와 진도는 그대로입니다.\n\n${text}`;
        target.textContent = text;
        const compileText = (response.result.details || [response.result]).filter(d => d.stage === 'compile' && d.stderr).map(d => d.stderr).join('\n');
        if (compileText) diagnosticState.textContent = compileText;
        record(response.practice ? 'practice' : checking ? 'check' : 'run',
          checking ? (response.result.passed ? '통과' : '미통과') : '프로그램 출력', text);
        if (response.warning) toast(response.warning, 'error');
        if (response.practice) { ide.setStatus('run', '연습 확인 완료'); return; }
        await flush(); session = await api.invoke('student:current');
        if (checking) {
          if (!session.progress[selected].currentPassed && !response.availability.remaining && settings.exhaustionAction === 'auto') {
            const next = problems[problems.findIndex(x => x.problem.id === selected) + 1];
            if (next && session.progress[next.problem.id].unlocked) selected = next.problem.id;
          }
          workspace();
          const restored = root.querySelector('.ide-panel-view[data-panel="tests"] .terminal');
          if (restored) restored.textContent = text;
          ide.showPanelTab('tests');
          return;
        }
        workbench?.setDiagnostics(response.result);
        ide.setStatus('run', null);
      } catch (error) {
        target.textContent = `처리하지 못했습니다: ${error?.message || String(error)}\n다시 시도해 주세요.`;
        ide.setStatus('run', '실행 실패 · 다시 시도해 주세요', { tone: 'warn' });
        throw error;
      } finally { busy = false; }
    }

    // --- editor ---------------------------------------------------------
    const project = ide.clearView('project'), files = new Map(), folders = new Map([['', project]]);
    project.append(el('h3', 'project-heading', problem.title));
    function folder(parts) {
      const name = parts.join('/');
      if (folders.has(name)) return folders.get(name);
      const details = el('details', 'project-folder'), summary = el('summary');
      summary.append(svgIcon('folder'), el('span', '', parts.at(-1)));
      details.append(summary); details.open = true;
      folder(parts.slice(0, -1)).append(details);
      folders.set(name, details);
      return details;
    }
    for (const file of problem.files) {
      const parts = file.path.split('/'), name = parts.pop();
      const button = action(name, () => workbench?.selectFile(file), 'button subtle project-file', file.readOnly ? 'lock' : 'file');
      button.title = file.path;
      files.set(file.id, button);
      folder(parts).append(button);
    }
    workbench = createCodeWorkbench(monaco, ide.editorArea, { problem, workspaceId, language: settings.language, editable: false, shell: ide,
      fixedDescription: true,
      onFileSelected: activeFile => { for (const [id, button] of files) button.setAttribute('aria-current', String(id === activeFile.id)); },
      onChange: changed, onSave: saveNow, onRun: () => execute(false), onCheck: () => execute(true), onStop: () => runConsole?.running ? runConsole.stop() : api.invoke('student:stop') });
    scheduleLive?.();

    // --- run view: submit and recovery ---------------------------------
    const runView = ide.clearView('run');
    const submit = action('제출 파일 저장', async () => {
      if (busy) return;
      busy = true; submit.disabled = true;
      try {
        await flush();
        const result = await api.invoke('student:submit', { workspaceId: session.workspace.id });
        if (result) toast('제출 파일을 저장했어요. 선생님에게 전달하세요.', 'success');
      } finally { busy = false; submit.disabled = false; }
    }, 'button subtle submit-work', 'export');
    const restoreAction = action('제출 파일에서 복원', async () => {
      if (busy) return; await flush(); const restored = await api.invoke('student:restore'); if (restored) enter(restored);
    }, 'button subtle full');
    const historyAction = action('작업 기록(되돌리기 지점) 보기', async () => {
      if (busy) return; await flush(); const history = await api.invoke('student:history'), list = el('section', 'result-cards');
      clear(historyHost); historyHost.append(list);
      if (!history.length) list.append(el('p', 'small-muted', '아직 되돌리기 지점이 없습니다. 수업 업데이트·복원 전에 자동으로 만들어집니다.'));
      const reasons = { 'course-update': '수업 업데이트 전', 'result-restore': '제출 파일 복원 전', 'undo-restore': '되돌리기 전', 'resolve-conflict': '충돌 해결 전', 'legacy-progress-import': '이전 진도 가져오기 전' };
      for (const snapshot of history) list.append(action(`${new Date(snapshot.createdAt).toLocaleString()} · ${reasons[snapshot.reason] || snapshot.reason}`, async () => {
        const restored = await api.invoke('student:undo-restore', { id: snapshot.id }); if (restored) { session = restored; workspace(); }
      }, 'button subtle full'));
    }, 'button subtle full');
    const legacyAction = action('기존 진도 코드 이관', async () => {
      if (busy) return; await flush(); const imported = await api.invoke('student:import-legacy-progress');
      if (imported) { session = imported; workspace(); }
    }, 'button subtle full');
    const historyHost = el('div', 'stack-gap');
    if (!preview) {
      timeline = renderStudentTimeline(runView, () => api.invoke('student:timeline', { problemId }));
      timeline.refresh();
      const recovery = el('details', 'answer-card');
      recovery.append(el('summary', '', '복원'), restoreAction, historyAction, legacyAction, historyHost);
      runView.append(recovery);
      workbench.toolbar.append(submit);
    }
    else runView.append(el('p', 'notification', '미리보기에서는 제출과 복원을 사용하지 않습니다.'));
    for (const conflict of (session.conflicts || []).filter(c => c.problemId === selected)) {
      const compare = el('details', 'answer-card');
      compare.append(el('summary', '', `업데이트 충돌 · ${conflict.path}`), el('p', 'small-muted', '새 시작 코드'),
        el('pre', 'code-preview', conflict.incomingStarter), el('p', 'small-muted', '보존한 학생 코드'), el('pre', 'code-preview', conflict.studentCode));
      for (const [useIncoming, label] of [[false, '내 코드 유지'], [true, '새 시작 코드 적용']]) compare.append(action(label, async () => {
        if (busy) return; await flush(); session = await api.invoke('student:resolve-conflict', { fileId: conflict.fileId, useIncoming }); workspace();
      }, 'button subtle'));
      ide.view('properties').append(compare);
    }

    // --- menus and status ----------------------------------------------
    ide.setMenus([
      { label: '파일', icon: 'file', items: [
        { label: '코드 저장', icon: 'save', shortcut: readIdeSettings().shortcuts.save, run: saveNow },
        { label: '제출 파일 저장', icon: 'export', run: () => submit.click(), disabled: preview },
        { separator: true },
        { label: '수업 업데이트 (선생님의 새 파일)…', icon: 'import', disabled: preview, run: async () => {
          if (busy) return; await flush(); const loaded = await api.invoke('student:import'); if (!loaded) return;
          if (loaded.unchanged) { toast('이미 같은 버전의 수업입니다.', 'info'); return; }
          enter(loaded); toast('수업을 새 버전으로 업데이트했습니다.', 'success');
        } },
        { label: '학습 파일 사본 저장…', icon: 'save', disabled: preview, run: async () => { await flush(); const saved = await fileOp('save-copy'); if (saved) toast(`사본을 저장했습니다: ${saved}`, 'success'); } },
        { separator: true },
        { label: '비밀번호 변경…', icon: 'lock', disabled: preview, run: async () => { await flush(); const changed = await askChangePassword(api.invoke); if (changed) { file = changed; toast('비밀번호를 바꿨습니다.', 'success'); } } },
        { label: file?.remembered ? '이 PC에 저장한 로그인 지우기' : '이 PC에 로그인 정보 저장', icon: 'key', disabled: preview || (!file?.remembered && !file?.canRemember), run: async () => {
          file = await fileOp('remember-login', { remember: !file?.remembered });
          toast(file.remembered ? '이 PC에서는 다음부터 로그인 없이 엽니다.' : '이 PC에 저장한 로그인을 지웠습니다.', 'success'); workspace();
        } },
        { separator: true },
        { label: preview ? '미리보기 닫기' : '다른 수업 파일 열기 / 닫기', run: async () => { if (busy) return; if (preview) window.close(); else await home(); } }
      ] },
      { label: '실행', icon: 'play', items: [
        { label: '코드 실행', icon: 'play', shortcut: readIdeSettings().shortcuts.run, run: () => execute(false) },
        { label: '정답 확인', icon: 'check', shortcut: readIdeSettings().shortcuts.check, run: () => execute(true) },
        ...(runConsole ? [{ label: '다시 빌드 후 실행', shortcut: 'Ctrl+F5', run: () => { ide.showPanelTab('console'); runConsole.run({ rebuild: true }); } }] : []),
        { label: '실행 중지', icon: 'stop', shortcut: readIdeSettings().shortcuts.stop, run: () => runConsole?.running ? runConsole.stop() : api.invoke('student:stop') },
        { separator: true },
        { label: '실행 환경 관리…', run: () => openAppSettings({ role: 'student', focus: 'runtime' }) }
      ] },
      { label: '보기', icon: 'panel', items: [
        { label: '문제 목록', icon: 'book', run: () => ide.showView('explorer') },
        { label: '프로젝트 탐색기', icon: 'folderOpen', run: () => ide.showView('project') },
        { label: '학습 기록', icon: 'history', run: () => ide.showView('run') },
        { separator: true },
        { label: '사이드바 표시/숨기기', shortcut: 'Ctrl+B', run: ide.toggleSidebar },
        { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: ide.togglePanel },
        { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
        { label: '사이드바 좌우 이동', run: () => { ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left'); } },
        { separator: true },
        { label: '콘솔', icon: 'terminal', run: () => ide.showPanelTab('console') },
        { label: '테스트 결과', icon: 'checkCircle', run: () => ide.showPanelTab('tests') },
        { label: '진단', icon: 'warning', run: () => ide.showPanelTab('diagnostics') }
      ] },
    ]);
    ide.setStatus('problem', `${active.lesson.title} · ${problem.title}`);
    ide.setStatus('attempts', `남은 확인 ${remaining}회`, { tone: remaining ? '' : 'warn' });
    ide.setStatus('progress', progress.currentPassed ? '정답' : progress.needsCheck ? '재확인 필요' : '진행 중',
      { tone: progress.currentPassed ? 'ok' : progress.needsCheck ? 'warn' : '', icon: progress.currentPassed ? 'check' : undefined });
    ide.setStatus('save', lastSaved ? `저장됨 · ${lastSaved.toLocaleTimeString()}` : '자동 저장 켜짐', { side: 'right' });
    if (session.selectedProblem !== selected) save().catch(showError);
  }
  studentRoots.set(root, beginLearning);
  globalThis.classtimeSettingsScope = preview ? 'preview' : 'student-local';
  if (preview) { session = await api.invoke('student:current'); workspace(); }
  else await beginLearning();
}

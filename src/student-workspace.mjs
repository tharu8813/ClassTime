import { api, el, action, clear, shell, labeled, showError, toast, formatError } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import { readIdeSettings, applyIdeChrome } from './shared/ide-settings.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { renderExternalIdePanel, describeResult } from './shared/external-ide.mjs';
import { renderDbTools } from './shared/db-console.mjs';
import { createRunConsole, renderDiagnosticsList } from './shared/run-console.mjs';
import { describeCheck } from './shared/check-result.mjs';
import { askSubmissionIdentity } from './shared/submission-identity.mjs';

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
  let session = null, selected = null, workbench = null, timer = null, ide = null, lastIdentity;
  let queue = Promise.resolve(), pending = {}, busy = false, closing = false, statusNode = null, stopProjectSync = null, runConsole = null;
  function status(message) {
    if (ide) ide.setStatus('save', message, { side: 'right' });
    if (statusNode?.isConnected) statusNode.textContent = message;
  }
  function renderShell() {
    workbench?.dispose(); workbench = null; ide?.dispose(); ide = null; statusNode = null; clear(root);
    const layout = shell('student', '학생용', '');
    applyIdeChrome(readIdeSettings());
    layout.children[0].append(action('앱 설정', () => openAppSettings({ role: 'student' }), 'button subtle', 'settings'));
    root.append(layout); return layout;
  }
  function save() {
    if (!session) return queue;
    const codes = { ...pending }, problemId = selected;
    queue = queue.catch(() => {}).then(async () => {
      try {
        const result = await api.invoke('student:save', { codes, selectedProblem: problemId });
        for (const [id, code] of Object.entries(codes)) if (pending[id] === code) delete pending[id];
        session.progress = result.session.progress;
        status(result.warning || (Object.keys(pending).length ? '변경됨 · 자동 저장 대기' : '자동 저장됨'));
      } catch (error) { status('저장 실패 · 변경 내용이 아직 저장되지 않았습니다.'); throw error; }
    });
    return queue;
  }
  async function flush() { clearTimeout(timer); timer = null; await save(); }
  function changed(file) {
    session.codes[file.id] = file.content; pending[file.id] = file.content; status('저장 중…');
    clearTimeout(timer); timer = setTimeout(() => { timer = null; save().catch(showError); }, 500);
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
    if (!ide || !event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
    if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
  });
  async function openRecent({ id, ownerId }) {
    session = await api.invoke('student:open', { id, ownerId });
    selected = null; workspace();
  }
  async function beginLearning() {
    if (readIdeSettings().studentStart === 'recent') {
      try {
        const recent = await api.invoke('student:workspaces');
        if (recent[0]) { await openRecent(recent[0]); return; }
      } catch (error) { await home(); showError(error); return; }
    }
    await home();
  }
  async function home() {
    await flush(); session = null; pending = {}; selected = null;
    const layout = renderShell(), page = el('main', 'results-page start-page'); layout.append(page);
    const card = el('section', 'start-card learning-home'); page.append(card);
    const heading = el('header', 'start-heading');
    heading.append(svgIcon('book', 'start-heading-icon'), el('h1', '', '내 학습 공간'));
    card.append(heading);
    const columns = el('div', 'start-columns'); card.append(columns);
    const startColumn = el('section', 'start-actions'), recentColumn = el('section', 'start-recent');
    columns.append(startColumn, recentColumn);
    startColumn.append(el('h2', '', '수업 시작'),
      el('p', 'muted', '선생님이 준 .classworkspace 파일을 선택하세요.'),
      action('수업 가져오기', async () => { const loaded = await api.invoke('student:import'); if (loaded) { session = loaded; workspace(); } }, 'button primary', 'import'),
      action('실행 환경 관리', () => openAppSettings({ role: 'student', focus: 'runtime' }), 'button', 'settings'));
    const recovery = el('details', 'answer-card'), backups = el('div', 'stack-gap');
    recovery.append(el('summary', '', '백업 및 복원'), backups); startColumn.append(recovery);
    backups.append(action('제출 파일에서 복원', async () => { const loaded = await api.invoke('student:restore'); if (loaded) { session = loaded; workspace(); } }, 'button subtle full'),
      action('전체 로컬 학습 DB 백업', async () => { const result = await api.invoke('student:backup'); if (result) toast(`이 PC의 학습 기록 백업 완료: ${result}`, 'success'); }, 'button subtle full'),
      action('자동 백업 관리', async () => {
        const records = await api.invoke('student:backups'), list = el('section', 'result-cards');
        backups.querySelector('.result-cards')?.remove(); backups.append(list);
        list.append(el('p', 'small-muted', '이 PC의 모든 프로필이 포함된 DB 백업입니다. 외부 폴더에 만든 백업과 제출 파일은 파일 탐색기에서 관리하세요.'));
        if (!records.length) list.append(el('p', 'small-muted', '저장된 자동 백업이 없습니다.'));
        for (const record of records) { const row = el('div', 'space-between'); row.append(el('span', 'small-muted', `${new Date(record.createdAt).toLocaleString()} · ${Math.ceil(record.size / 1024)}KB`),
          action('백업 삭제', async () => { if (await api.invoke('student:backup:delete', { name: record.name })) row.remove(); }, 'button danger compact')); list.append(row); }
      }, 'button subtle full'));
    recentColumn.append(el('h2', '', '최근 수업'));
    const recent = await api.invoke('student:workspaces');
    if (!recent.length) recentColumn.append(el('p', 'empty-message muted', '최근에 연 수업이 없습니다.'));
    const copies = new Map();
    for (const item of recent) copies.set(item.id, (copies.get(item.id) || 0) + 1);
    for (const item of recent) {
      const title = copies.get(item.id) > 1 && item.name ? `${item.title} · ${item.name}` : item.title;
      const row = el('div', 'start-recent-row');
      const open = action(title, () => openRecent(item), 'button subtle full', 'book');
      open.title = title;
      row.append(open, el('time', 'small-muted', new Date(item.updatedAt).toLocaleString()));
      recentColumn.append(row);
    }
  }
  function workspace() {
    stopProjectSync?.(); stopProjectSync = null;
    runConsole?.dispose(); runConsole = null;
    workbench?.dispose(); workbench = null; ide?.dispose(); clear(root); statusNode = null;
    const problems = session.workspace.lessons.flatMap(l => l.problems.map(p => ({ lesson: l, problem: p })));
    const active = problems.find(x => x.problem.id === selected && session.progress[x.problem.id].unlocked)
      || problems.find(x => x.problem.id === session.selectedProblem && session.progress[x.problem.id].unlocked)
      || problems.find(x => session.progress[x.problem.id].unlocked);
    ide = createIdeShell({ role: 'student', roleLabel: preview ? '미리보기' : '학생용',
      subtitle: session.workspace.title,
      views: ['explorer', 'properties', 'run'], panels: ['console', 'problems', 'tests', 'diagnostics', ...(usesDatabase(active?.problem) ? ['database'] : [])] });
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
    if (problem.hint) { const hint = el('details', 'hint'); hint.append(el('summary', '', '힌트 보기'), el('p', '', problem.hint)); properties.append(hint); }
    if (session.conflicts?.some(c => c.problemId === selected)) properties.append(el('p', 'warning-note', '수업 업데이트 충돌이 있습니다. 작성한 코드를 보존했습니다.'));
    // Problems solved in Eclipse / Visual Studio: open the generated project; ClassTime's editor
    // stays read-only unless the teacher allowed editing here too.
    if (problem.externalIde?.enabled) {
      // C5: the project folder is auto-saved into ClassTime (watcher in the main process).
      const panel = renderExternalIdePanel(properties, { problem, language: settings.language, disabled: preview,
        open: async () => { await flush(); return api.invoke('student:external-ide', { problemId: selected }); },
        ...(preview ? {} : { sync: () => api.invoke('student:project', { op: 'sync', problemId: problem.id }), subscribe: callback => api.onProjectSync?.(callback) }) });
      stopProjectSync = panel.stopSync;
      if (!problem.externalIde.editInClassTime) for (const file of problem.files) file.readOnly = true;
      ide.showView('properties');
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
    const diagnostics = el('pre', 'terminal', '컴파일 오류와 진단이 여기에 표시됩니다.');
    diagnosticsView.append(diagnostics);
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
        beforeRun: () => flush(),
        onDiagnostics: (items, { runtime }) => {
          workbench?.showDiagnostics(items);
          renderDiagnosticsList(diagnosticsView, items, (file, line, column) => workbench?.reveal(file, line, column));
          if (items.length && !runtime) ide.showPanelTab('diagnostics');
        },
        onStatus: (text, tone) => ide.setStatus('run', text, { tone })
      });
    } else {
      const io = el('div', 'io-layout'), stdinColumn = el('div', 'io-column'), outColumn = el('div', 'io-column');
      input.input.className = 'stdin';
      stdinColumn.append(input.wrap); outColumn.append(output); io.append(stdinColumn, outColumn);
      consoleView.append(io);
    }

    const external = !!problem.externalIde?.enabled;
    async function execute(checking) {
      if (!checking && external) {
        ide.showPanelTab('console');
        const ideName = settings.language === 'csharp' ? 'Visual Studio' : 'Eclipse';
        output.textContent = `이 문제는 ${ideName}에서 실행(F5)합니다.\n속성 뷰의 [${ideName}에서 열기]로 프로젝트를 열고, 채점은 [정답 확인](Ctrl+Enter)을 누르세요.`;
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
        const text = checking && external ? describeResult(response.result) : checking
          ? describeCheck(response.result, problem.tests || [], { language: settings.language })
          : formatError(response.result);
        target.textContent = text;
        diagnostics.textContent = (response.result.details || [response.result]).filter(d => d.stage === 'compile' && d.stderr).map(d => d.stderr).join('\n') || '컴파일 오류가 없습니다.';
        if (response.warning) toast(response.warning, 'error');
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
    workbench = createCodeWorkbench(monaco, ide.editorArea, { problem, workspaceId: session.workspace.id, language: settings.language, editable: false, shell: ide,
      onChange: changed, onSave: flush, onRun: () => execute(false), onCheck: () => execute(true), onStop: () => runConsole?.running ? runConsole.stop() : api.invoke('student:stop') });
    ide.view('properties').append(workbench.preferences);

    // --- run view: submit and recovery ---------------------------------
    const runView = ide.clearView('run');
    const submit = action('제출 파일 저장', async () => {
      if (busy) return;
      busy = true; submit.disabled = true;
      try {
        await flush();
        const identity = await askSubmissionIdentity(lastIdentity);
        if (!identity) return;
        const result = await api.invoke('student:submit', { identity, workspaceId: session.workspace.id });
        if (result) { lastIdentity = identity; toast('제출 파일을 저장했어요. 선생님에게 전달하세요.', 'success'); }
      } finally { busy = false; submit.disabled = false; }
    }, 'button subtle submit-work', 'export');
    const historyAction = action('복원 이전 작업 보기', async () => {
      if (busy) return; await flush(); const history = await api.invoke('student:history'), list = el('section', 'result-cards');
      clear(historyHost); historyHost.append(list);
      for (const snapshot of history) list.append(action(`${new Date(snapshot.createdAt).toLocaleString()} · 복원`, async () => {
        const restored = await api.invoke('student:undo-restore', { id: snapshot.id }); if (restored) { session = restored; workspace(); }
      }, 'button subtle full'));
    }, 'button subtle full');
    const legacyAction = action('기존 진도 코드 이관', async () => {
      if (busy) return; await flush(); const imported = await api.invoke('student:import-legacy-progress');
      if (imported) { session = imported; workspace(); }
    }, 'button subtle full');
    const historyHost = el('div', 'stack-gap');
    if (!preview) {
      const recovery = el('details', 'answer-card');
      recovery.append(el('summary', '', '백업 및 복원'), historyAction, legacyAction, historyHost);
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
      { label: '파일', items: [
        { label: '저장', shortcut: 'Ctrl+S', run: flush },
        { label: '제출 파일 저장', run: () => submit.click(), disabled: preview },
        { separator: true },
        { label: '수업 가져오기', run: async () => { if (busy) return; await flush(); const loaded = await api.invoke('student:import'); if (loaded) { session = loaded; selected = null; workspace(); } }, disabled: preview },
        { separator: true },
        { label: preview ? '미리보기 닫기' : '학습 공간으로', run: async () => { if (busy) return; if (preview) window.close(); else await home(); } }
      ] },
      { label: '실행', items: [
        { label: '코드 실행', shortcut: 'F5', run: () => execute(false) },
        { label: '정답 확인', shortcut: 'Ctrl+Enter', run: () => execute(true) },
        ...(runConsole ? [{ label: '다시 빌드 후 실행', shortcut: 'Ctrl+F5', run: () => { ide.showPanelTab('console'); runConsole.run({ rebuild: true }); } }] : []),
        { label: '실행 중지', shortcut: 'Shift+F5', run: () => runConsole?.running ? runConsole.stop() : api.invoke('student:stop') },
        { separator: true },
        { label: '실행 환경 관리…', run: () => openAppSettings({ role: 'student', focus: 'runtime' }) }
      ] },
      { label: '보기', items: [
        { label: '탐색기 표시/숨기기', shortcut: 'Ctrl+B', run: ide.toggleSidebar },
        { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: ide.togglePanel },
        { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
        { label: '패널 좌우 이동', run: () => { ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left'); } },
        { separator: true },
        { label: '문제 설명 분할/탭 전환', run: () => workbench?.toggleDescriptionView() },
        { label: '콘솔', run: () => ide.showPanelTab('console') },
        { label: '테스트 결과', run: () => ide.showPanelTab('tests') },
        { label: '진단', run: () => ide.showPanelTab('diagnostics') }
      ] },
      { label: '설정', items: [
        { label: '앱 설정', shortcut: 'Ctrl+,', run: () => openAppSettings({ role: 'student' }) },
        { label: '편집기 설정', run: () => { ide.showView('properties'); workbench.preferences.open = true; } }
      ] }
    ]);
    ide.setStatus('problem', `${active.lesson.title} · ${problem.title}`);
    ide.setStatus('attempts', `남은 확인 ${remaining}회`, { tone: remaining ? '' : 'warn' });
    ide.setStatus('progress', progress.currentPassed ? '정답' : progress.needsCheck ? '재확인 필요' : '진행 중',
      { tone: progress.currentPassed ? 'ok' : progress.needsCheck ? 'warn' : '', icon: progress.currentPassed ? 'check' : undefined });
    ide.setStatus('save', '자동 저장 켜짐', { side: 'right' });
    if (session.selectedProblem !== selected) { session.selectedProblem = selected; save().catch(showError); }
  }
  studentRoots.set(root, beginLearning);
  globalThis.classtimeSettingsScope = preview ? 'preview' : 'student-local';
  if (preview) await openRecent({ id: appInfo.workspaceId });
  else await beginLearning();
}

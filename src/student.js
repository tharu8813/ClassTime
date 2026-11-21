import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { registerJavaCompletion } from './java-completion.mjs';
import { setupJavaLsp } from './java-lsp.mjs';
import { api, el, action, clear, shell, badge, formatError, showError, toast, validateName } from './shared/dom.mjs';
import './workspace.css';
import { bootStudentWorkspace } from './student-workspace.mjs';
import { FONT_FAMILIES, readIdeSettings } from './shared/ide-settings.mjs';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
const javaLsp = setupJavaLsp(monaco, api);
registerJavaCompletion(monaco, () => !javaLsp.isActive());
const LANG = {
  java: ['Java', 'Main.java', 'java'], python: ['Python', 'main.py', 'python'],
  c: ['C', 'main.c', 'cpp'], cpp: ['C++', 'main.cpp', 'cpp'], csharp: ['C#', 'Program.cs', 'csharp']
};

const appRoot = document.getElementById('app');
let lesson = null, studentName = '', selected = 0, codes = {}, grades = {}, editor = null;
let saveQueue = Promise.resolve(), saveTimer = null, busy = false, editingTaskId = null;
window.addEventListener('classtime:settings', event => {
  const settings = event.detail.settings; monaco.editor.setTheme(settings.theme);
  editor?.updateOptions({ fontSize: settings.fontSize, fontFamily: FONT_FAMILIES[settings.fontFamily],
    minimap: { enabled: settings.minimap }, lineNumbers: settings.lineNumbers ? 'on' : 'off',
    autoIndent: settings.autoIndent ? 'full' : 'none', quickSuggestions: settings.completion, suggestOnTriggerCharacters: settings.completion });
});
function snapshot() { if (lesson && editor && editingTaskId) codes[editingTaskId] = editor.getValue(); }
async function persist() {
  if (!lesson || !studentName) return;
  snapshot();
  const payload = { lessonId: lesson.id, studentName, codes: { ...codes } };
  saveQueue = saveQueue.catch(() => {}).then(() => api.invoke('progress:save', payload));
  await saveQueue;
}
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(() => persist().catch(showError), 500); }
async function saveNow() { clearTimeout(saveTimer); await persist(); }
function disposeEditor() {
  clearTimeout(saveTimer);
  snapshot(); javaLsp.disposeModel();
  editor?.dispose(); editor = null; editingTaskId = null;
}
function addBanner(host) {
  const banner = el('div', 'notification');
  banner.append(el('strong', '', '코드는 자동 저장됩니다.'),
    el('span', '', '인터넷이나 로그인 없이 실습하고 결과 파일로 제출할 수 있어요.'));
  host.append(banner);
}
function renderHome() {
  disposeEditor(); clear(appRoot);
  const layout = shell('student', 'STUDENT', '학생용 독립 프로그램');
  const page = el('main', 'welcome');
  const card = el('section', 'welcome-card');
  card.append(badge('학습 공간', 'blue'), el('h1', '', '오늘 배울 내용을 시작해 볼까요?'),
    el('p', 'lead', '선생님이 준 .classtime 파일을 열면 문제, 코드 편집기, 테스트가 모두 나타납니다.'));
  const nameRow = el('label', 'field prominent');
  nameRow.append(el('span', 'field-label', '학생 이름'));
  const nameInput = el('input', 'field-input'); nameInput.placeholder = '예: 홍길동';
  nameInput.maxLength = 100; nameInput.value = studentName;
  nameRow.append(nameInput);
  const open = action('수업 파일 열기', async () => {
    const candidate = validateName(nameInput.value);
    const loaded = await api.invoke('lesson:open');
    if (!loaded) return;
    studentName = candidate;
    lesson = loaded; selected = 0; grades = {};
    codes = Object.fromEntries(loaded.tasks.map(task => [task.id, task.starterCode]));
    const progress = await api.invoke('progress:load', { lessonId: lesson.id, studentName });
    if (progress?.codes) {
      const allow = new Set(lesson.tasks.map(t => t.id));
      for (const [id, code] of Object.entries(progress.codes)) if (allow.has(id) && typeof code === 'string') codes[id] = code;
      toast('저장된 학습 내용을 복구했어요.', 'success');
    }
    renderWorkspace();
  }, 'button primary large');
  card.append(nameRow, open);
  card.append(action('새 학습 공간으로 돌아가기', () => bootStudentWorkspace(monaco, appRoot, renderHome), 'button subtle'));
  const info = el('div', 'welcome-info');
  info.append(el('div', 'info-line', '01  수업 파일 열기'), el('div', 'info-line', '02  코드 작성 및 실행'),
    el('div', 'info-line', '03  자동 채점 및 제출 파일 저장'));
  card.append(info); page.append(card);
  const note = el('aside', 'welcome-aside');
  note.append(el('div', 'illustration-symbol', '</>'), el('h2', '', '실습에만 집중하세요'),
    el('p', '', 'Java, Python, C, C++, C# 코드를 로컬에서 실행합니다.'),
    el('p', 'muted', '첫 사용 전 각 언어의 실행 도구가 준비되어 있어야 합니다.'));
  page.append(note); layout.append(page); appRoot.append(layout);
  nameInput.addEventListener('keydown', event => { if (event.key === 'Enter') open.click(); });
}
function renderWorkspace() {
  disposeEditor(); clear(appRoot);
  const layout = shell('student', 'STUDENT', `학습자: ${studentName}`);
  const work = el('div', 'workspace');
  const sidebar = el('aside', 'side-nav');
  const goBack = action('← 수업 닫기', async () => { await saveNow(); renderHome(); }, 'button subtle');
  sidebar.append(goBack, el('span', 'section-label', '현재 수업'), el('h2', 'nav-course-title', lesson.title));
  if (lesson.description) sidebar.append(el('p', 'nav-description', lesson.description));
  const count = el('div', 'course-stat'); sidebar.append(count);
  const progressTrack = el('div', 'progress-track'); const progressValue = el('div', 'progress-value');
  progressTrack.append(progressValue); sidebar.append(progressTrack);
  const navList = el('nav', 'task-nav'); sidebar.append(navList);
  const sidebarFoot = el('div', 'sidebar-foot');
  sidebarFoot.append(el('span', '', `${lesson.tasks.length}개 문제`), badge('OFFLINE'));
  sidebar.append(sidebarFoot);

  const pane = el('main', 'editor-workspace');
  const top = el('div', 'workspace-top'); const crumb = el('div', 'crumb');
  const task = lesson.tasks[selected]; const [langName, fileName, editorLanguage] = LANG[task.language];
  crumb.append(el('span', 'muted', lesson.title), el('span', 'crumb-arrow', '/'),
    el('strong', '', `${selected + 1}. ${task.title}`));
  const status = el('span', 'pill subtle', `${langName} · 로컬 실행`);
  top.append(crumb, status); pane.append(top);

  const problem = el('section', 'problem-card');
  const details = el('div', 'problem-head');
  details.append(badge(`${selected + 1} / ${lesson.tasks.length}`, 'blue'), badge(langName), badge(`${task.points}점`));
  problem.append(details, el('h1', '', task.title), el('p', 'problem-description', task.description));
  if (task.hint) {
    const hint = el('details', 'hint'); hint.append(el('summary', '', '힌트 보기'), el('p', '', task.hint)); problem.append(hint);
  }
  pane.append(problem);

  const editorBar = el('div', 'code-bar');
  const codeTitle = el('div', 'file-label'); codeTitle.append(el('span', 'file-icon', '{ }'), el('strong', '', fileName));
  const lspStatus = el('span', 'editor-help', task.language === 'java' ? 'Java 자동완성 준비 중' : 'Ctrl+Space 자동완성');
  editorBar.append(codeTitle, lspStatus);
  const editorHost = el('div', 'monaco-host');
  pane.append(editorBar, editorHost);

  const output = el('section', 'run-panel');
  const runBar = el('div', 'run-toolbar');
  const runButton = action('▶ 실행 F5', () => runCode(), 'button primary');
  const testButton = action('✓ 테스트·채점 Ctrl+Enter', () => gradeTask(), 'button green');
  const saveButton = action('저장 Ctrl+S', async () => { await saveNow(); toast('작성한 코드가 저장됐어요.', 'success'); }, 'button subtle');
  runBar.append(runButton, testButton, saveButton); output.append(runBar);
  const io = el('div', 'io-layout');
  const stdinArea = el('div', 'io-column'); stdinArea.append(el('label', 'section-label', '표준 입력'));
  const input = el('textarea', 'stdin'); input.placeholder = '예: 3 5'; input.rows = 3;
  stdinArea.append(input);
  const stdoutArea = el('div', 'io-column'); stdoutArea.append(el('span', 'section-label', '출력 및 채점 결과'));
  const consoleBox = el('pre', 'terminal', '실행하거나 테스트하면 이곳에 결과가 표시됩니다.'); stdoutArea.append(consoleBox);
  io.append(stdinArea, stdoutArea); output.append(io);
  const bottom = el('div', 'work-bottom');
  const saveState = el('span', 'small-muted', '수정 내용은 자동 저장돼요.');
  const prev = action('이전 문제', () => move(-1), 'button subtle');
  const next = action('다음 문제', () => move(1), 'button subtle');
  const submit = action('결과 파일 내보내기', () => exportResult(), 'button primary');
  const actions = el('div', 'bottom-actions'); actions.append(prev, next, submit);
  bottom.append(saveState, actions); pane.append(output, bottom);
  work.append(sidebar, pane); layout.append(work); appRoot.append(layout);

  editingTaskId = task.id;
  const preferences = readIdeSettings();
  editor = monaco.editor.create(editorHost, {
    value: codes[task.id] ?? task.starterCode, language: editorLanguage, theme: preferences.theme,
    automaticLayout: true, minimap: { enabled: preferences.minimap }, fontSize: preferences.fontSize,
    lineNumbers: preferences.lineNumbers ? 'on' : 'off', autoIndent: preferences.autoIndent ? 'full' : 'none',
    fontFamily: FONT_FAMILIES[preferences.fontFamily], fontLigatures: true,
    tabSize: 4, insertSpaces: true, scrollBeyondLastLine: false,
    quickSuggestions: preferences.completion ? { other: true, comments: false, strings: false } : false,
    suggestOnTriggerCharacters: preferences.completion, tabCompletion: 'on', wordBasedSuggestions: 'currentDocument'
  });
  editor.onDidChangeModelContent(() => {
    codes[task.id] = editor.getValue();
    if (grades[task.id]) { delete grades[task.id]; refreshNavigation(); }
    saveState.textContent = '저장 중…'; scheduleSave();
    javaLsp.update(editor.getModel());
  });
  if (task.language === 'java') javaLsp.open(editor.getModel(), state => {
    lspStatus.textContent = state?.ready ? 'JDT LS 연결됨' : '기본 Java 자동완성';
    lspStatus.title = state?.reason || '';
  });
  else lspStatus.textContent = 'Ctrl+Space 자동완성 · Ctrl+F 검색';
  editor.addCommand(monaco.KeyCode.F5, () => runButton.click());
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => testButton.click());
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveButton.click());
  refreshNavigation();
  prev.disabled = selected === 0; next.disabled = selected >= lesson.tasks.length - 1;
  const timer = setInterval(() => { if (!editor || !document.contains(editorHost)) { clearInterval(timer); return; }
    if (saveState.textContent === '저장 중…' && !saveTimer) saveState.textContent = '자동 저장됨'; }, 900);

  async function move(offset) {
    if (busy) return;
    const index = selected + offset;
    if (index < 0 || index >= lesson.tasks.length) return;
    await saveNow(); selected = index; renderWorkspace();
  }
  async function runCode() {
    if (busy) return;
    busy = true; runButton.disabled = true; consoleBox.textContent = '실행 중…';
    try {
      const result = await api.invoke('code:run', { language: task.language, code: editor.getValue(), input: input.value });
      consoleBox.textContent = formatError(result);
      applyCompileErrors(result);
    } finally { busy = false; runButton.disabled = false; }
  }
  async function gradeTask() {
    if (busy) return;
    busy = true; testButton.disabled = true; consoleBox.textContent = '테스트 실행 중…';
    try {
      const graded = await api.invoke('code:grade', { language: task.language, code: editor.getValue(), tests: task.tests });
      grades[task.id] = graded;
      const lines = graded.details.map(detail => {
        const name = detail.visibility === 'hidden' ? '비공개 테스트' : `테스트 ${detail.number}`;
        if (detail.passed) return `✓ ${name} 통과`;
        if (detail.stage === 'compile') return `✗ ${name}: 컴파일 오류\n${detail.stderr || detail.error || ''}`;
        if (detail.visibility === 'hidden') return `✗ ${name} 실패: 결과를 확인하고 다시 시도하세요.`;
        return `✗ ${name} 실패\n예상: ${detail.expectedOutput}\n실제: ${detail.stdout}\n${detail.stderr || detail.error || ''}`;
      });
      lines.push(graded.passed ? '\n모든 테스트 통과!' : '\n일부 테스트가 통과하지 못했어요.');
      consoleBox.textContent = lines.join('\n\n');
      refreshNavigation();
    } finally { busy = false; testButton.disabled = false; }
  }
  function applyCompileErrors(result) {
    const markers = [];
    if (result.stage === 'compile' && result.stderr) {
      const pattern = /(?:Main\.java|main\.(?:c|cpp)|Program\.cs):(\d+)(?::(\d+))?/g;
      for (const match of result.stderr.matchAll(pattern)) markers.push({
        severity: monaco.MarkerSeverity.Error, message: result.stderr.slice(0, 4000),
        startLineNumber: Number(match[1]), endLineNumber: Number(match[1]),
        startColumn: Number(match[2] || 1), endColumn: Number(match[2] || 1) + 1
      });
    }
    monaco.editor.setModelMarkers(editor.getModel(), 'classtime-compiler', markers);
  }
  function refreshNavigation() {
    clear(navList);
    const passed = lesson.tasks.filter(item => grades[item.id]?.passed).length;
    count.textContent = `${passed} / ${lesson.tasks.length} 문제 통과`;
    progressValue.style.width = `${Math.round(100 * passed / lesson.tasks.length)}%`;
    for (const [index, t] of lesson.tasks.entries()) {
      const current = index === selected; const success = grades[t.id]?.passed;
      const item = action('', async () => {
        if (busy || index === selected) return;
        await saveNow(); selected = index; renderWorkspace();
      }, `nav-task ${current ? 'selected' : ''}`);
      item.append(el('span', `nav-index ${success ? 'passed' : ''}`, success ? '✓' : String(index + 1)),
        el('span', 'nav-task-title', t.title), el('span', 'nav-task-lang', LANG[t.language][0]));
      navList.append(item);
    }
  }
  async function exportResult() {
    if (busy) return;
    busy = true; submit.disabled = true;
    try {
      await saveNow();
      const snapshotGrades = {};
      for (const [index, t] of lesson.tasks.entries()) {
        consoleBox.textContent = `전체 문제 확인 중: ${index + 1} / ${lesson.tasks.length}`;
        const result = await api.invoke('code:grade', { language: t.language, code: codes[t.id] ?? t.starterCode, tests: t.tests });
        snapshotGrades[t.id] = result;
      }
      grades = snapshotGrades; refreshNavigation();
      const filename = await api.invoke('result:save', { lesson, studentName, codes, grades });
      consoleBox.textContent = filename ? `제출 파일 저장 완료\n${filename}` : '결과 파일 저장을 취소했어요.';
      if (filename) toast('결과 파일이 저장됐어요. 선생님에게 전달하세요.', 'success');
    } finally { busy = false; submit.disabled = false; }
  }
}
bootStudentWorkspace(monaco, appRoot, renderHome).catch(showError);

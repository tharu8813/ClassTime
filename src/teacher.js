import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { api, el, action, iconButton, clear, badge, toast, showError } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import './workspace.css';
import { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor } from './teacher-workspace.mjs';
import { renderGradebook, disposeGradebook } from './teacher-gradebook.mjs';
import { registerJavaCompletion } from './java-completion.mjs';
import { readIdeSettings, FONT_FAMILIES } from './shared/ide-settings.mjs';
self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
registerJavaCompletion(monaco);

const LANG = {
  java: ['Java', 'Main.java', 'java', 'public class Main {\n    public static void main(String[] args) {\n        // 코드를 작성하세요.\n    }\n}\n'],
  python: ['Python', 'main.py', 'python', '# 코드를 작성하세요.\n'],
  c: ['C', 'main.c', 'cpp', '#include <stdio.h>\n\nint main(void) {\n    // 코드를 작성하세요.\n    return 0;\n}\n'],
  cpp: ['C++', 'main.cpp', 'cpp', '#include <iostream>\n\nint main() {\n    // 코드를 작성하세요.\n    return 0;\n}\n'],
  csharp: ['C#', 'Program.cs', 'csharp', 'using System;\n\nConsole.WriteLine("Hello, ClassTime!");\n']
};
const MODE_LABELS = { workspace: '워크스페이스', gradebook: '공식 성적', results: '이전 제출 결과' };
const MODE_ICONS = { workspace: 'folder', gradebook: 'chart', results: 'history' };
const root = document.getElementById('app');
let course = { id: '', title: '새 코딩 수업', description: '', tasks: [] };
let selected = -1, editor = null, records = [], mode = readIdeSettings().teacherStart, ide = null;
if (mode === 'edit') mode = 'workspace';
const uuid = () => crypto.randomUUID();
const createTask = (language = 'java') => ({ id: uuid(), title: '새 문제', language, description: '',
  hint: '', points: 10, starterCode: LANG[language][3], tests: [{ input: '', expectedOutput: '', visibility: 'public' }] });
function dispose() { editor?.dispose(); editor = null; }
function option(value, name) { const item = el('option', '', name); item.value = value; return item; }
function field(label, value, onChange, multi = false) {
  const wrap = el('label', 'field'); wrap.append(el('span', 'field-label', label));
  const input = el(multi ? 'textarea' : 'input', 'field-input');
  input.value = String(value ?? ''); if (multi) input.rows = 3;
  input.addEventListener('input', () => onChange(input.value)); wrap.append(input);
  return { wrap, input };
}
function layout() {
  disposeWorkspaceEditor();
  disposeGradebook();
  dispose(); ide?.dispose(); clear(root);
  const authoring = mode === 'workspace';
  ide = createIdeShell({ role: 'teacher', roleLabel: '교사용',
    views: authoring ? ['explorer', 'properties', 'run'] : [],
    panels: authoring ? ['console', 'problems', 'tests', 'diagnostics'] : [] });
  const tabs = el('nav', 'mode-switch');
  tabs.setAttribute('aria-label', '교사 작업 전환');
  for (const [id, label] of Object.entries(MODE_LABELS)) {
    const tab = action(label, () => switchMode(id), `switch-tab ${mode === id ? 'active' : ''}`, MODE_ICONS[id]);
    if (mode === id) tab.setAttribute('aria-current', 'page');
    tabs.append(tab);
  }
  ide.navigation.append(tabs);
  ide.setStatus('offline', '오프라인', { side: 'right', tone: 'ok', icon: 'offline', title: '모든 기능이 인터넷 없이 동작합니다.' });
  if (mode === 'workspace') renderTeacherWorkspace(ide, monaco);
  else {
    ide.sidebarHeading(MODE_LABELS[mode]);
    const host = el('div', 'ide-page-host');
    ide.editorArea.append(host);
    if (mode === 'gradebook') { ide.setMenus([viewMenu(), gotoMenu()]); renderGradebook(host, monaco).catch(showError); }
    else renderResults(host);
  }
  root.append(ide.element);
}
const switchMode = async next => { if (next === mode) return; syncCode(); await flushWorkspace(); mode = next; layout(); };
// Every mode gets the same view and navigation menus, so the menu bar is never empty
// and the command palette (Ctrl+Shift+P) can reach each command by name.
function viewMenu() {
  return { label: '보기', items: [
    { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
    ...(mode === 'workspace' ? [
      { label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: () => ide.toggleSidebar() },
      { label: '하단 패널 접기/펼치기', shortcut: 'Ctrl+J', run: () => ide.togglePanel() },
      { label: '사이드 패널 좌우 이동', run: () => ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left') },
      { separator: true },
      { label: '탐색기 보기', run: () => ide.showView('explorer') },
      { label: '속성 보기', run: () => ide.showView('properties') }
    ] : [])
  ] };
}
function gotoMenu() {
  return { label: '이동', items: Object.entries(MODE_LABELS)
    .map(([id, label]) => ({ label, checked: mode === id, run: () => switchMode(id) })) };
}
function renderEditor(outer, shell) {
  const content = el('div', shell ? 'ide-page-body' : 'teacher-content');
  const sidebar = shell ? shell.clearView('explorer') : el('aside', 'teacher-sidebar');
  const openLesson = async () => {
    const file = await api.invoke('lesson:open'); if (!file) return;
    course = { id: file.id, title: file.title, description: file.description || '',
      tasks: file.tasks.map(t => ({ ...t, tests: t.tests.map(test => ({ ...test })) })) };
    selected = course.tasks.length ? 0 : -1; layout(); toast('수업 파일을 불러왔어요.', 'success');
  };
  const saveLesson = async () => {
    if (!course.title.trim()) throw new Error('수업 제목을 입력하세요.');
    if (!course.tasks.length) throw new Error('문제를 하나 이상 추가하세요.');
    syncCode();
    const saved = await api.invoke('lesson:save', course);
    if (saved) { course.id = saved.lesson.id; toast('수업 파일을 저장했어요. 학생에게 전달할 수 있습니다.', 'success'); }
  };
  const addTask = () => { syncCode(); course.tasks.push(createTask()); selected = course.tasks.length - 1; layout(); };
  const removeTask = () => {
    if (selected < 0 || !course.tasks.length) return;
    if (!confirm('이 문제를 삭제할까요?')) return;
    course.tasks.splice(selected, 1); selected = Math.min(selected, course.tasks.length - 1); layout();
  };
  if (shell) {
    shell.setMenus([
      { label: '파일', items: [
        { label: '기존 수업 불러오기', run: openLesson },
        { label: '수업 파일 저장', shortcut: 'Ctrl+S', run: saveLesson }
      ] },
      { label: '문제', items: [
        { label: '문제 추가', run: addTask },
        { label: '선택한 문제 삭제', disabled: selected < 0, run: removeTask }
      ] },
      viewMenu(), gotoMenu()
    ]);
    clear(shell.sidebarTools);
    const addButton = iconButton('plus', '문제 추가', addTask, 'ide-icon-button');
    shell.sidebarTools.append(addButton);
    shell.setStatus('counts', `문제 ${course.tasks.length}개`, { side: 'right' });
  }
  // The explorer holds only the lesson tree; lesson fields live in the properties view.
  const tree = el('nav', 'ide-tree');
  const lessonRow = action('', () => { syncCode(); selected = -1; shell?.showView('properties'); layout(); },
    `ide-tree-group ${selected < 0 ? 'selected' : ''}`);
  lessonRow.append(svgIcon('book', 'nav-index'), el('span', 'nav-task-title', course.title || '이름 없는 수업'));
  tree.append(lessonRow);
  course.tasks.forEach((t, index) => {
    const item = action('', () => { syncCode(); selected = index; layout(); },
      `nav-task ide-tree-indent ${selected === index ? 'selected' : ''}`);
    item.append(el('span', 'nav-index', String(index + 1)), el('span', 'nav-task-title', t.title), badge(LANG[t.language][0]));
    tree.append(item);
  });
  if (!course.tasks.length) tree.append(el('p', 'small-muted ide-tree-indent', '문제가 없어요. + 버튼으로 추가하세요.'));
  sidebar.append(tree);
  const info = shell ? shell.clearView('properties') : sidebar;
  info.append(el('span', 'section-label', '수업 정보'));
  info.append(field('수업 제목', course.title, v => {
    course.title = v;
    lessonRow.querySelector('.nav-task-title').textContent = v || '이름 없는 수업';
  }).wrap, field('수업 소개', course.description, v => { course.description = v; }, true).wrap);
  const fileActions = el('div', 'stack-gap');
  fileActions.append(action('기존 수업 불러오기', openLesson, 'button subtle full'));
  fileActions.append(action('수업 파일 저장', saveLesson, 'button primary full'));
  info.append(fileActions);
  const canvas = el('main', 'teacher-canvas');
  if (selected < 0 || !course.tasks.length) {
    const empty = el('div', 'teacher-empty'); empty.append(el('div', 'illustration-symbol', '+'),
      el('h2', '', '첫 문제를 만들어 볼까요?'),
      el('p', 'muted', '문제 설명, 시작 코드, 자동 채점 테스트를 설정할 수 있어요.'),
      action('문제 추가하기', () => { course.tasks.push(createTask()); selected = 0; layout(); }, 'button primary'));
    canvas.append(empty);
  } else renderTaskEditor(canvas);
  if (shell) content.append(canvas); else content.append(sidebar, canvas);
  outer.append(content);
}
function syncCode() { if (editor && selected >= 0 && course.tasks[selected]) course.tasks[selected].starterCode = editor.getValue(); }
function renderTaskEditor(canvas) {
  const t = course.tasks[selected];
  const heading = el('div', 'space-between teacher-task-heading');
  const label = el('div'); label.append(el('span', 'section-label', `문제 ${selected + 1} / ${course.tasks.length}`),
    el('h2', '', t.title));
  heading.append(label, action('문제 삭제', () => {
    if (!confirm('이 문제를 삭제할까요?')) return;
    course.tasks.splice(selected, 1); selected = Math.min(selected, course.tasks.length - 1); layout();
  }, 'button danger'));
  canvas.append(heading);
  const form = el('div', 'task-form');
  const row = el('div', 'form-grid');
  const title = field('문제 제목', t.title, value => { t.title = value; label.querySelector('h2').textContent = value; });
  const langLabel = el('label', 'field'); langLabel.append(el('span', 'field-label', '프로그래밍 언어'));
  const select = el('select', 'field-input');
  for (const [id, entry] of Object.entries(LANG)) select.append(option(id, entry[0]));
  select.value = t.language;
  select.addEventListener('change', () => {
    const oldDefault = LANG[t.language][3]; const code = editor.getValue();
    t.language = select.value;
    t.starterCode = code === oldDefault ? LANG[t.language][3] : code;
    layout();
  });
  langLabel.append(select);
  const points = field('배점', t.points, value => { t.points = Number(value); });
  points.input.type = 'number'; points.input.min = '1'; points.input.max = '100';
  row.append(title.wrap, langLabel, points.wrap); form.append(row);
  const description = field('문제 설명', t.description, v => { t.description = v; }, true);
  description.input.rows = 4; description.input.placeholder = '학생이 수행해야 할 작업을 설명하세요.';
  const hint = field('힌트 (선택)', t.hint, v => { t.hint = v; }, true);
  hint.input.rows = 2;
  form.append(description.wrap, hint.wrap);
  const codebar = el('div', 'space-between section-subhead');
  codebar.append(el('strong', '', `시작 코드 · ${LANG[t.language][1]}`), el('span', 'small-muted', '학생이 수업을 열 때 보게 되는 코드'));
  const codeHost = el('div', 'teacher-code-host');
  form.append(codebar, codeHost);
  const testHead = el('div', 'space-between section-subhead');
  testHead.append(el('strong', '', '자동 채점 테스트'),
    action('테스트 추가', () => { t.tests.push({ input: '', expectedOutput: '', visibility: 'public' }); renderTests(); }, 'button compact', 'plus'));
  form.append(testHead);
  const testHost = el('div', 'test-grid'); form.append(testHost);
  form.append(el('p', 'small-muted', '비공개 테스트도 오프라인 수업 파일 내부에서 확인할 수 있어요. 고신뢰 시험에는 사용하지 마세요.'));
  canvas.append(form);
  // The starter-code editor follows the same appearance settings as the problem editors.
  const preferences = readIdeSettings();
  editor = monaco.editor.create(codeHost, { value: t.starterCode, language: LANG[t.language][2], theme: preferences.theme,
    automaticLayout: true, minimap: { enabled: preferences.minimap }, fontSize: preferences.fontSize, tabSize: 4,
    fontFamily: FONT_FAMILIES[preferences.fontFamily], autoIndent: preferences.autoIndent ? 'full' : 'none',
    lineNumbers: preferences.lineNumbers ? 'on' : 'off', scrollBeyondLastLine: false,
    quickSuggestions: preferences.completion, suggestOnTriggerCharacters: preferences.completion });
  editor.onDidChangeModelContent(() => { t.starterCode = editor.getValue(); });
  function renderTests() {
    clear(testHost);
    t.tests.forEach((test, index) => {
      const card = el('div', 'test-card');
      const top = el('div', 'space-between');
      const vis = el('select', 'test-select');
      vis.append(option('public', '공개 테스트'), option('hidden', '비공개 테스트'));
      vis.value = test.visibility || 'public'; vis.addEventListener('change', () => { test.visibility = vis.value; });
      top.append(el('strong', '', `테스트 ${index + 1}`), vis,
        action('삭제', () => { if (t.tests.length === 1) return toast('최소 하나의 테스트가 필요해요.', 'error');
          t.tests.splice(index, 1); renderTests(); }, 'button compact danger'));
      const columns = el('div', 'test-columns');
      const inp = field('표준 입력', test.input, v => { test.input = v; }, true);
      const out = field('예상 출력', test.expectedOutput, v => { test.expectedOutput = v; }, true);
      inp.input.rows = 2; out.input.rows = 2;
      columns.append(inp.wrap, out.wrap); card.append(top, columns); testHost.append(card);
    });
  }
  renderTests();
}
function renderResults(outer) {
  const page = el('main', 'results-page');
  const openResults = async () => {
    const loaded = await api.invoke('result:open-many'); if (!loaded) return;
    records = loaded; layout(); toast(`${loaded.length}개 결과를 불러왔어요.`, 'success');
  };
  const exportCsv = async () => {
    if (!records.some(r => r.result)) throw new Error('내보낼 결과가 없습니다.');
    const file = await api.invoke('report:csv', records);
    if (file) toast('CSV 결과가 저장됐어요.', 'success');
  };
  ide?.setMenus([{ label: '파일', items: [
    { label: '결과 파일 여러 개 열기', run: openResults },
    { label: 'CSV 내보내기', disabled: !records.length, run: exportCsv }
  ] }, viewMenu(), gotoMenu()]);
  const overview = el('div', 'space-between');
  const left = el('div'); left.append(el('h2', '', '제출 파일 확인'),
    el('p', 'muted', '여러 학생의 .classresult 파일을 한 번에 불러와 성적을 비교하세요.'));
  const right = el('div', 'row-buttons');
  right.append(action('결과 파일 여러 개 열기', openResults, 'button primary', 'folderOpen'));
  right.append(action('CSV 내보내기', exportCsv, 'button subtle', 'export'));
  overview.append(left, right); page.append(overview);
  if (!records.length) {
    const empty = el('div', 'teacher-empty'); empty.append(svgIcon('file', 'illustration-symbol'),
      el('h2', '', '아직 불러온 제출 파일이 없어요'),
      el('p', 'muted', '학생들이 제출한 결과 파일을 선택하면 여기서 확인할 수 있어요.'));
    page.append(empty);
  } else {
    const list = el('div', 'result-cards');
    records.forEach(record => {
      const item = el('details', 'result-card');
      const name = record.result?.studentName || '읽을 수 없는 결과';
      const title = record.result?.lessonTitle || record.filename.split(/[\\/]/).pop();
      const summary = el('summary', 'result-summary');
      summary.append(el('strong', '', name), el('span', 'muted', title));
      if (record.summary) summary.append(badge(`${record.summary.passed}/${record.summary.total} 통과`, record.summary.passed === record.summary.total ? 'success' : ''),
        badge(`${record.summary.score}/${record.summary.max}점`));
      if (record.error) summary.append(badge('파일 오류', 'danger'));
      item.append(summary);
      if (record.error) item.append(el('p', 'error-text', record.error));
      if (record.result) {
        for (const [index, task] of record.result.tasks.entries()) {
          const sub = el('details', 'answer-card');
          sub.append(el('summary', '', `${index + 1}. ${task.title || task.id} · ${task.passed ? '통과' : '미통과'}`),
            el('pre', 'code-preview', task.code)); item.append(sub);
        }
      }
      list.append(item);
    });
    page.append(list);
  }
  page.append(el('p', 'warning-note', '오프라인 제출 결과는 수정·위조할 수 있습니다. 참고용 학습 기록으로 사용하세요.'));
  outer.append(page);
}
// Layout shortcuts are registered once at boot so re-rendering never stacks listeners.
window.addEventListener('keydown', event => {
  if (!ide || !event.ctrlKey || event.shiftKey || event.altKey) return;
  if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
  if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
});
window.addEventListener('classtime:settings', event => {
  const settings = event.detail.settings; monaco.editor.setTheme(settings.theme);
  editor?.updateOptions({ fontSize: settings.fontSize, fontFamily: FONT_FAMILIES[settings.fontFamily],
    minimap: { enabled: settings.minimap }, lineNumbers: settings.lineNumbers ? 'on' : 'off',
    autoIndent: settings.autoIndent ? 'full' : 'none', quickSuggestions: settings.completion, suggestOnTriggerCharacters: settings.completion });
});
layout();

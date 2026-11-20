import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { registerJavaCompletion } from './java-completion.mjs';
import { setupJavaLsp } from './java-lsp.mjs';
import './style.css';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
const api = window.classTime;
const javaLsp = setupJavaLsp(monaco, api);
registerJavaCompletion(monaco, () => !javaLsp.isActive());
const root = document.getElementById('app');
const blankCode = `public class Main {\n    public static void main(String[] args) {\n        // 코드를 작성하세요.\n    }\n}\n`;
let view = 'student';
let studentName = '';
let lesson = null;
let selected = 0;
let codes = {};
let grades = {};
let editor = null;
let saveTimer = null;
let saveQueue = Promise.resolve();
let draftTasks = [];
let lastResult = null;

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, cb, className = 'btn') {
  const b = make('button', className, text);
  b.type = 'button';
  b.addEventListener('click', () => Promise.resolve().then(cb).catch(showError));
  return b;
}
function field(label, initial = '', multiline = false) {
  const wrapper = make('label', 'field');
  wrapper.append(make('span', 'field-label', label));
  const input = make(multiline ? 'textarea' : 'input', 'input');
  input.value = initial;
  if (multiline) input.rows = 5;
  wrapper.append(input);
  return { wrapper, input };
}
function clear(node) { node.replaceChildren(); }
function showError(err) { alert(err?.message || String(err)); }
function saveSnapshot() {
  if (!lesson || !studentName.trim()) return Promise.resolve(false);
  const payload = { lessonId: lesson.id, studentName: studentName.trim(), codes: { ...codes } };
  saveQueue = saveQueue.catch(() => {}).then(() => api.invoke('progress:save', payload));
  return saveQueue;
}
function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveSnapshot().catch(showError); }, 700);
}
async function flushSave() {
  clearTimeout(saveTimer);
  await saveSnapshot();
}
function openMode(next) {
  javaLsp.disposeModel();
  if (editor) { codes[lesson.tasks[selected].id] = editor.getValue(); editor.dispose(); editor = null; }
  if (lesson) queueSave();
  view = next;
  render();
}
function render() {
  javaLsp.disposeModel();
  if (editor) { editor.dispose(); editor = null; }
  clear(root);
  const appShell = make('div', 'shell');
  const top = make('header', 'topbar');
  const brand = make('div', 'brand');
  brand.append(make('div', 'brand-icon', 'C'), make('strong', '', 'ClassTime'), make('span', 'tag', 'OFFLINE'));
  const nav = make('nav', 'nav');
  nav.append(button('학생 모드', () => openMode('student'), view === 'student' ? 'tab active' : 'tab'));
  nav.append(button('선생님 모드', () => openMode('teacher'), view === 'teacher' ? 'tab active' : 'tab'));
  top.append(brand, nav);
  appShell.append(top);
  root.append(appShell);
  if (view === 'student') renderStudent(appShell);
  else renderTeacher(appShell);
}
function renderStudent(shell) {
  const toolbar = make('div', 'toolbar');
  const name = field('학생 이름', studentName);
  name.wrapper.classList.add('student-name');
  name.input.placeholder = '이름을 입력하세요';
  name.input.maxLength = 100;
  name.input.addEventListener('change', () => { studentName = name.input.value.trim(); });
  toolbar.append(name.wrapper);
  toolbar.append(button('수업 열기', async () => {
    const data = await api.invoke('lesson:open');
    if (!data) return;
    if (editor && lesson) {
      codes[lesson.tasks[selected].id] = editor.getValue();
      await flushSave();
    }
    lesson = data;
    selected = 0;
    grades = {};
    codes = Object.fromEntries(data.tasks.map(t => [t.id, t.starterCode]));
    render();
  }, 'btn primary'));
  toolbar.append(button('저장된 진도 불러오기', async () => {
    studentName = name.input.value.trim();
    if (!lesson) throw new Error('먼저 수업 파일을 열어주세요.');
    if (!studentName) throw new Error('학생 이름을 입력하세요.');
    const progress = await api.invoke('progress:load', { lessonId: lesson.id, studentName });
    if (!progress) { alert('저장된 진도가 없습니다. 새 수업으로 진행할 수 있습니다.'); return; }
    codes = { ...codes, ...progress.codes };
    grades = {};
    render();
  }));
  toolbar.append(button('결과 파일 제출', async () => {
    studentName = name.input.value.trim();
    if (!lesson || !studentName) throw new Error('수업을 열고 학생 이름을 입력하세요.');
    if (editor) codes[lesson.tasks[selected].id] = editor.getValue();
    await flushSave();
    const status = document.getElementById('status');
    const tasks = [];
    for (const [index, t] of lesson.tasks.entries()) {
      status.textContent = `최종 채점 중... ${index + 1}/${lesson.tasks.length}`;
      const graded = await api.invoke('java:grade', { code: codes[t.id], tests: t.tests });
      grades[t.id] = graded;
      tasks.push({ id: t.id, title: t.title, code: codes[t.id], passed: graded.passed,
        tests: graded.details.map(d => ({ number: d.number, passed: d.passed })) });
    }
    const path = await api.invoke('result:save', {
      lessonId: lesson.id, lessonTitle: lesson.title, studentName,
      submittedAt: new Date().toISOString(), tasks
    });
    status.textContent = path ? `제출 파일 저장: ${path}` : '내보내기를 취소했습니다.';
    renderTaskButtons();
  }, 'btn primary'));
  shell.append(toolbar);

  if (!lesson) {
    const empty = make('div', 'empty');
    empty.append(make('div', 'empty-icon', '⌘'), make('h2', '', '수업을 열어 시작하세요'),
      make('p', '', '선생님에게 받은 .classtime 파일을 불러오세요. 인터넷 연결은 필요하지 않습니다.'));
    shell.append(empty);
    return;
  }
  const frame = make('div', 'student-frame');
  const aside = make('aside', 'sidebar');
  aside.append(make('div', 'small-heading', '현재 수업'), make('h2', 'lesson-title', lesson.title), make('div', 'subheading', `${lesson.tasks.length}개 문제 · Java`));
  const list = make('div', 'task-list');
  list.id = 'task-list';
  aside.append(list);
  const main = make('main', 'main-panel');
  const task = lesson.tasks[selected];
  const description = make('section', 'problem');
  description.append(make('div', 'eyebrow', `문제 ${selected + 1} / ${lesson.tasks.length}`),
    make('h2', '', task.title), make('div', 'description', task.description));
  main.append(description);
  const editorHead = make('div', 'editor-bar');
  const javaStatus = make('span', 'muted', '기본 Java 자동완성');
  editorHead.append(make('span', '', 'Main.java'), javaStatus, make('span', 'muted', 'Ctrl+Space 자동완성 · Ctrl+F 검색 · Ctrl+H 바꾸기 · F5 실행'));
  const editorHost = make('div', 'editor'); editorHost.id = 'editor';
  main.append(editorHead, editorHost);
  const consolePane = make('div', 'console-pane');
  const runButtons = make('div', 'run-buttons');
  const stdin = field('직접 실행 입력 (표준 입력)', '', true);
  stdin.input.rows = 2;
  stdin.input.placeholder = '예: 3 5';
  const feedback = make('pre', 'console-output', '실행 결과가 여기에 표시됩니다.');
  const status = make('div', 'status', '진행도는 이름을 입력한 뒤 자동 저장됩니다.');
  status.id = 'status';
  runButtons.append(button('▶ 실행 (F5)', async () => {
    feedback.textContent = '실행 중...';
    const result = await api.invoke('java:run', { code: editor.getValue(), input: stdin.input.value });
    feedback.textContent = formatRun(result);
    applyCompileMarkers(result);
  }, 'btn primary'));
  runButtons.append(button('✓ 테스트 · 채점', async () => {
    feedback.textContent = '테스트 진행 중...';
    const graded = await api.invoke('java:grade', { code: editor.getValue(), tests: task.tests });
    grades[task.id] = graded;
    feedback.textContent = graded.details.map(d =>
      `테스트 ${d.number}: ${d.passed ? '통과' : '실패'}${d.timedOut ? ' (시간 초과)' : ''}\n${!d.passed ? (d.stderr || `예상: ${d.expectedOutput}\n실제: ${d.stdout}`) : ''}`
    ).join('\n\n') + `\n\n최종 결과: ${graded.passed ? '통과' : '다시 시도'}`;
    renderTaskButtons();
  }, 'btn accent'));
  consolePane.append(runButtons, stdin.wrapper, feedback, status);
  main.append(consolePane);
  frame.append(aside, main); shell.append(frame);
  editor = monaco.editor.create(editorHost, {
    value: codes[task.id] ?? task.starterCode, language: 'java', theme: 'vs-dark',
    automaticLayout: true, minimap: { enabled: false }, fontSize: 14, tabSize: 4,
    wordWrap: 'on', scrollBeyondLastLine: false,
    quickSuggestions: { other: true, comments: false, strings: false },
    suggestOnTriggerCharacters: true, tabCompletion: 'on',
    snippetSuggestions: 'inline', wordBasedSuggestions: 'currentDocument'
  });
  javaLsp.open(editor.getModel(), status => {
    javaStatus.textContent = status?.ready ? 'JDT LS 정밀 자동완성 활성화' : '기본 Java 자동완성 (JDT LS 미연결)';
    javaStatus.title = status?.reason || '';
  });
  editor.onDidChangeModelContent(() => {
    javaLsp.update(editor.getModel());
    codes[task.id] = editor.getValue();
    if (grades[task.id]) { delete grades[task.id]; renderTaskButtons(); }
    queueSave();
  });
  editor.addCommand(monaco.KeyCode.F5, () => runButtons.querySelector('button').click());
  renderTaskButtons();
  function renderTaskButtons() {
    clear(list);
    lesson.tasks.forEach((t, index) => {
      const passed = grades[t.id]?.passed;
      const label = `${passed ? '✓ ' : ''}${index + 1}. ${t.title}`;
      list.append(button(label, async () => {
        codes[task.id] = editor.getValue();
        await flushSave();
        selected = index;
        render();
      }, index === selected ? 'task-btn selected' : 'task-btn'));
    });
  }
  function applyCompileMarkers(result) {
    const markers = [];
    if (result.stage === 'compile') {
      for (const line of result.stderr.split('\n')) {
        const match = line.match(/Main\.java:(\d+): error:/);
        if (match) markers.push({
          severity: monaco.MarkerSeverity.Error, message: result.stderr.trim(),
          startLineNumber: Number(match[1]), endLineNumber: Number(match[1]),
          startColumn: 1, endColumn: 100
        });
      }
    }
    monaco.editor.setModelMarkers(editor.getModel(), 'javac', markers);
  }
}
function formatRun(result) {
  if (result.error) return `실행 실패: ${result.error}`;
  let text = result.stage === 'compile' ? '[컴파일 오류]\n' : '[프로그램 출력]\n';
  text += result.stdout || '';
  if (result.stderr) text += `\n[오류 출력]\n${result.stderr}`;
  if (result.timedOut) text += '\n[5초 제한 초과: 강제 종료]';
  if (result.overflow) text += '\n[출력 용량 초과: 강제 종료]';
  text += `\n[종료 코드: ${result.exitCode}]`;
  return text;
}
function renderTeacher(shell) {
  const panel = make('div', 'teacher-grid');
  const left = make('section', 'teacher-panel');
  left.append(make('div', 'eyebrow', '선생님 도구'), make('h2', '', '수업 제작'));
  const title = field('수업 제목', 'Java 기초 실습 1교시');
  const question = field('문제 제목', '두 정수의 합');
  const description = field('문제 설명', '표준 입력으로 두 정수를 받아 합계를 출력하세요.', true);
  const starter = field('시작 코드 (Main 클래스)', blankCode, true);
  starter.input.rows = 9;
  const cases = field('테스트 케이스 (JSON 배열)', JSON.stringify([
    { input: '3 5\n', expectedOutput: '8\n' },
    { input: '-5 3\n', expectedOutput: '-2\n' }
  ], null, 2), true);
  cases.input.rows = 9;
  left.append(title.wrapper, question.wrapper, description.wrapper, starter.wrapper, cases.wrapper);
  left.append(button('문제 추가', () => {
    let parsed;
    try { parsed = JSON.parse(cases.input.value); }
    catch { throw new Error('테스트 JSON을 확인하세요.'); }
    if (!Array.isArray(parsed) || parsed.length < 1) throw new Error('테스트를 1개 이상 입력하세요.');
    if (!question.input.value.trim()) throw new Error('문제 제목을 입력하세요.');
    draftTasks.push({ title: question.input.value.trim(), description: description.input.value,
      starterCode: starter.input.value, tests: parsed });
    refreshDraft();
    question.input.value = '';
    description.input.value = '';
  }, 'btn accent'));
  left.append(button('수업 파일 저장 (.classtime)', async () => {
    if (!draftTasks.length) throw new Error('먼저 문제를 추가하세요.');
    const result = await api.invoke('lesson:save', { title: title.input.value, tasks: draftTasks });
    if (result) alert(`수업 파일을 저장했습니다.\n${result.path}`);
  }, 'btn primary'));
  const right = make('section', 'teacher-panel');
  right.append(make('div', 'eyebrow', '수업 구성'), make('h2', '', '추가된 문제'));
  const draftList = make('div', 'draft-list');
  right.append(draftList);
  right.append(make('hr'));
  right.append(make('h2', '', '학생 제출 결과 확인'));
  right.append(button('결과 파일 열기 (.classresult)', async () => {
    const data = await api.invoke('result:open');
    if (data) { lastResult = data; refreshResult(); }
  }, 'btn'));
  const resultPane = make('div', 'result-pane');
  right.append(resultPane);
  panel.append(left, right);
  shell.append(panel);
  refreshDraft();
  refreshResult();
  function refreshDraft() {
    clear(draftList);
    if (!draftTasks.length) { draftList.append(make('p', 'muted', '추가된 문제가 없습니다.')); return; }
    draftTasks.forEach((task, index) => {
      const item = make('div', 'draft-item');
      item.append(make('span', '', `${index + 1}. ${task.title} (${task.tests.length}개 테스트)`));
      item.append(button('삭제', () => { draftTasks.splice(index, 1); refreshDraft(); }, 'btn small'));
      draftList.append(item);
    });
  }
  function refreshResult() {
    clear(resultPane);
    if (!lastResult) { resultPane.append(make('p', 'muted', '아직 결과 파일을 열지 않았습니다.')); return; }
    resultPane.append(make('h3', '', `${lastResult.studentName} · ${lastResult.lessonTitle}`));
    resultPane.append(make('p', 'muted', `제출: ${lastResult.submittedAt || '날짜 정보 없음'}`));
    lastResult.tasks.forEach((t, index) => {
      const details = make('details', 'result-item');
      const summary = make('summary', '', `${index + 1}. ${t.title || t.id} : ${t.passed ? '통과' : '미통과'}`);
      const pre = make('pre', 'code-preview', t.code);
      details.append(summary, pre);
      resultPane.append(details);
    });
    resultPane.append(make('p', 'warning', '오프라인 결과 파일은 학생 PC에서 수정할 수 있습니다. 시험 성적의 위·변조 방지 수단으로 사용하지 마세요.'));
  }
}
render();

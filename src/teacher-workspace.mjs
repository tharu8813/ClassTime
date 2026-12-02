import { api, el, action, clear, labeled, showError, toast, formatError } from './shared/dom.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';
import { readIdeSettings, writeIdeSettings } from './shared/ide-settings.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { authoringPolicy } from './shared/authoring-policy.mjs';
import { renderExternalIdeOptions, describeResult } from './shared/external-ide.mjs';
import { renderGuiScenarioEditor } from './shared/gui-scenario.mjs';
import { createRunConsole, renderDiagnosticsList } from './shared/run-console.mjs';
import { describeCheck } from './shared/check-result.mjs';

// This view owns the new local workspace format; legacy course editing stays independent.
let state = null, timer = null, queue = Promise.resolve(), generation = 0;
let saveStatus = '워크스페이스를 생성하거나 열어 주세요.', statusNode = null, shellStatus = null;
let closing = false, switching = false;
let activeProblem = null, workbench = null, teacherRun = null;
const starters = {
  java: { label: 'Java', path: 'Main.java', helper: 'Helper.java', content: 'public class Main {\n    public static void main(String[] args) {\n    }\n}\n' },
  python: { label: 'Python', path: 'main.py', helper: 'helper.py', content: 'def main():\n    pass\n\n\nif __name__ == "__main__":\n    main()\n' },
  csharp: { label: 'C#', path: 'Program.cs', helper: 'Helper.cs', content: 'public class Program\n{\n    public static void Main()\n    {\n    }\n}\n' },
  // R5: C/C++ (GCC) — console tests only.
  c: { label: 'C', path: 'main.c', helper: 'helper.c', content: '#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n' },
  cpp: { label: 'C++', path: 'main.cpp', helper: 'helper.cpp', content: '#include <iostream>\n\nint main() {\n    return 0;\n}\n' }
};
export function disposeWorkspaceEditor() { teacherRun?.dispose(); teacherRun = null; workbench?.dispose(); workbench = null; }
window.addEventListener('beforeunload', event => {
  if (!state || closing) return;
  event.preventDefault(); event.returnValue = false;
  flushWorkspace().then(() => { closing = true; window.close(); }).catch(error => {
    showError(error);
    if (confirm('변경 내용을 저장하지 못했습니다. 저장되지 않은 변경 내용을 버리고 닫을까요?')) {
      closing = true; window.close();
    }
  });
});
function status(message) {
  saveStatus = message;
  if (statusNode?.isConnected) statusNode.textContent = message;
  shellStatus?.(message);
}
function persist() {
  if (!state) return queue;
  const document = structuredClone(state.workspace), session = generation;
  queue = queue.catch(() => {}).then(async () => {
    if (session !== generation) return;
    status('저장 중…');
    try {
      const saved = await api.invoke('workspace:save', { workspace: document, revision: state.revision });
      state.revision = saved.revision;
      status(saved.warning || `자동 저장됨 · 저장본 ${saved.revision}`);
    } catch (error) { status('저장 실패 · 변경 내용이 아직 저장되지 않았습니다.'); throw error; }
  });
  return queue;
}
function changed() {
  status('변경됨 · 자동 저장 대기');
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; persist().catch(showError); }, 500);
}
export async function flushWorkspace() {
  clearTimeout(timer); timer = null;
  await persist();
}
function edit(host, title, value, change) {
  const field = labeled(title, value);
  field.input.maxLength = 150;
  field.input.addEventListener('input', () => { change(field.input.value); changed(); });
  host.append(field.wrap);
}
function progression(host, target, inherited, refresh) {
  const wrap = el('label', 'field'); wrap.append(el('span', 'field-label', '문제 진행 방식'));
  const select = el('select', 'field-input');
  for (const [value, label] of [['', `상속 (${inherited === 'sequential' ? '순차형' : '자유형'})`], ['free', '자유형'], ['sequential', '순차형']]) {
    const item = el('option', '', label); item.value = value; select.append(item);
  }
  select.value = target.settings.progression || '';
  select.addEventListener('change', () => {
    if (select.value) target.settings.progression = select.value; else delete target.settings.progression;
    changed(); refresh();
  });
  wrap.append(select); host.append(wrap);
}
// `outer` is either an IDE shell (src/shared/ide-shell.mjs) or a plain host element.
// The plain-host path keeps the headless save-boundary tests working without the IDE chrome.
export function renderTeacherWorkspace(outer, monaco) {
  const ide = typeof outer?.view === 'function' ? outer : null;
  shellStatus = ide ? message => ide.setStatus('save', message, { side: 'right' }) : null;
  const page = el('main', ide ? 'ide-toolbar-wrap' : 'results-page');
  if (!ide) page.classList.add('workspace-page');
  (ide ? ide.editorArea : outer).append(page);
  function render() {
    disposeWorkspaceEditor();
    clear(page);
    // The editor area also holds the welcome screen and the Monaco workbench, so clear
    // everything except this view's toolbar before drawing the next state.
    if (ide) { clear(ide.editorArea); ide.editorArea.append(page); }
    const runners = {};
    const baseMenus = () => ([
      { label: '파일', items: [
        { label: '새 워크스페이스', run: () => controls.children[0].dispatchEvent(new Event('click')) },
        { label: '워크스페이스 열기', run: () => controls.children[1].dispatchEvent(new Event('click')) }
      ] },
      { label: '보기', items: [
        { label: '탐색기 표시/숨기기', shortcut: 'Ctrl+B', run: ide.toggleSidebar },
        { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: ide.togglePanel },
        { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
        { label: '패널 좌우 이동', run: () => { ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left'); } }
      ] }
    ]);
    const navigation = ide ? ide.clearView('explorer') : el('aside', 'workspace-navigation');
    // In the IDE frame the editor owns the centre, so authoring forms live in the properties view.
    const canvas = el('section', 'workspace-authoring');
    const controls = el('div', ide ? 'ide-toolbar' : 'row-buttons');
    const historyHost = el('section', 'result-cards');
    // With the IDE frame these commands live in the menu bar, so the page keeps only the editor.
    if (!ide) page.append(el('h2', '', '워크스페이스'), controls);
    else ide.sidebarHeading('워크스페이스');
    for (const [channel, label] of [['workspace:create', '새 워크스페이스'], ['workspace:open', '워크스페이스 열기']]) {
      controls.append(action(label, async () => {
        if (switching) return;
        switching = true;
        try {
          await flushWorkspace();
          const loaded = await api.invoke(channel);
          if (!loaded) return;
          state = loaded; generation++; status(`저장본 ${state.revision} 열림`); render();
        } finally { switching = false; }
      }, 'button primary'));
    }
    controls.append(action('실행 환경 관리 (Java·Python·.NET)', () => openAppSettings({ role: 'teacher', focus: 'runtime' }), 'button subtle'));
    statusNode = el('p', 'small-muted', saveStatus); statusNode.setAttribute('role', 'status');
    if (!ide) page.append(statusNode); else shellStatus(saveStatus);
    if (!state) {
      const recent = el('section', 'result-cards');
      (ide ? navigation : page).append(recent);
      if (ide) {
        const welcome = el('div', 'ide-page-host');
        const empty = el('div', 'teacher-empty');
        empty.append(el('div', 'illustration-symbol', '{ }'), el('h2', '', '워크스페이스를 생성하거나 열어 주세요.'),
          el('p', 'muted', '교사의 작업 파일(.classworkspace)에 수업·문제·테스트와 저장 이력이 들어갑니다.'),
          action('새 워크스페이스', () => controls.children[0].dispatchEvent(new Event('click')), 'button primary'),
          action('워크스페이스 열기', () => controls.children[1].dispatchEvent(new Event('click')), 'button subtle'));
        welcome.append(empty); ide.editorArea.append(welcome);
        ide.setMenus(baseMenus());
        ide.setStatus('workspace', '열린 워크스페이스 없음');
        ide.setStatus('counts', '');
      }
      api.invoke('workspace:recent').then(records => {
        for (const record of records) {
          const open = action(`${record.title}`, async () => {
            state = await api.invoke('workspace:open-recent', { id: record.id }); activeProblem = null; generation++; status(`저장본 ${state.revision} 열림`); render();
          }, 'button subtle full');
          open.title = record.path;
          recent.append(open);
        }
      }).catch(showError);
      if (!ide) page.append(navigation, canvas);
      return;
    }
    const w = state.workspace;
    if (monaco && !w.lessons.some(l => l.problems.some(p => p.id === activeProblem))) activeProblem = w.lessons.flatMap(l => l.problems)[0]?.id || null;
    const saveNow = async () => { await flushWorkspace(); render(); };
    const backup = async () => {
      await flushWorkspace();
      const destination = await api.invoke('workspace:backup');
      if (destination) toast(`백업 완료: ${destination}`, 'success');
    };
    const importLegacy = async () => {
      await flushWorkspace();
      const imported = await api.invoke('workspace:import-legacy');
      if (imported) { state = imported; activeProblem = null; generation++; render(); }
    };
    const publish = async () => {
      await flushWorkspace(); const result = await api.invoke('workspace:publish');
      if (result) toast('비공개 테스트를 제외한 수업 파일을 저장했어요.', 'success');
    };
    const showHistory = async () => {
      await flushWorkspace();
      const history = await api.invoke('workspace:history');
      clear(historyHost);
      historyHost.append(el('h3', '', '저장 이력'));
      for (const item of history) {
        const row = el('div', 'space-between');
        row.append(el('span', '', `저장본 ${item.revision} · ${new Date(item.createdAt).toLocaleString()}`));
        if (item.revision !== state.revision) row.append(action('이 상태로 복원', async () => {
          if (!confirm(`저장본 ${item.revision}로 복원할까요? 현재 작업은 저장 이력에 보존됩니다.`)) return;
          await flushWorkspace();
          state = await api.invoke('workspace:restore', { targetRevision: item.revision, revision: state.revision });
          generation++; status(`저장본 ${state.revision}로 복원됨`); render();
          toast('이전 작업을 보존하고 복원했어요.', 'success');
        }, 'button subtle'));
        historyHost.append(row);
      }
    };
    controls.append(action('지금 저장', saveNow, 'button subtle'), action('별도 폴더에 백업', backup, 'button subtle'),
      action('기존 수업 이관', importLegacy, 'button subtle'), action('학생용 수업 배포', publish, 'button primary'),
      action('저장 이력 · 복원', showHistory, 'button subtle'));
    const settings = readIdeSettings();
    const split = el('div', `workspace-layout side-${settings.panelSide}`);
    if (!ide) split.style.setProperty('--sidebar-width', `${settings.sidebarWidth}px`);
    edit(navigation, '워크스페이스 이름', w.title, value => { w.title = value; });
    progression(navigation, w, 'free', render);
    const defaults = el('details', 'test-card'); defaults.append(el('summary', '', '워크스페이스 기본 채점 정책'));
    authoringPolicy(defaults, w, {}, changed);
    navigation.append(defaults);
    let propertyPanel = null;
    if (!ide) {
      const resize = el('input', 'panel-resize'); resize.type = 'range'; resize.min = 220; resize.max = 500;
      resize.value = settings.sidebarWidth; resize.setAttribute('aria-label', '탐색기 너비');
      resize.addEventListener('input', () => { settings.sidebarWidth = Number(resize.value); split.style.setProperty('--sidebar-width', `${resize.value}px`); writeIdeSettings(settings); });
      navigation.append(action('패널 좌우 이동', () => { settings.panelSide = settings.panelSide === 'left' ? 'right' : 'left'; writeIdeSettings(settings); render(); }, 'button subtle'), resize);
    }
    navigation.append(action('+ 수업 추가', () => {
      w.lessons.push({ id: crypto.randomUUID(), title: '새 수업', settings: {}, problems: [] }); changed(); render();
    }, 'button primary'));
    for (const lesson of w.lessons) {
      const section = el('section', 'result-card');
      edit(section, '수업 이름', lesson.title, value => { lesson.title = value; });
      progression(section, lesson, w.settings.progression || 'free', render);
      const lessonPolicy = el('details', 'test-card'); lessonPolicy.append(el('summary', '', '수업 채점 정책 · 설정 상속'));
      authoringPolicy(lessonPolicy, lesson, w.settings, changed); section.append(lessonPolicy);
      const moveLesson = offset => { const index = w.lessons.indexOf(lesson), target = index + offset; if (target < 0 || target >= w.lessons.length) return; w.lessons.splice(index, 1); w.lessons.splice(target, 0, lesson); changed(); render(); };
      section.append(action('↑ 수업', () => moveLesson(-1), 'button compact'), action('↓ 수업', () => moveLesson(1), 'button compact'),
        action('수업 복제', () => { const clone = structuredClone(lesson); clone.id = crypto.randomUUID(); clone.title += ' (복사)';
          clone.problems.forEach(p => { p.id = crypto.randomUUID(); p.files.forEach(f => { f.id = crypto.randomUUID(); }); (p.tests || []).forEach(t => { t.id = crypto.randomUUID(); }); });
          w.lessons.push(clone); changed(); render(); }, 'button compact'),
        action('수업 삭제', async () => { if (!confirm('수업을 삭제할까요? 현재 상태를 저장한 뒤 이력에서 복원할 수 있습니다.')) return; await flushWorkspace(); w.lessons = w.lessons.filter(l => l.id !== lesson.id); activeProblem = null; changed(); render(); }, 'button compact danger'));
      section.draggable = true; section.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', `lesson:${lesson.id}`));
      section.addEventListener('dragover', event => event.preventDefault()); section.addEventListener('drop', event => {
        event.preventDefault(); const incoming = event.dataTransfer.getData('text/plain');
        if (!incoming.startsWith('lesson:')) return; const item = w.lessons.find(l => l.id === incoming.slice(7)); if (!item || item === lesson) return;
        w.lessons = w.lessons.filter(l => l !== item); w.lessons.splice(w.lessons.indexOf(lesson), 0, item); changed(); render();
      });
      const addProblems = el('div', 'row-buttons');
      for (const [language, { label, path, content }] of Object.entries(starters)) {
        addProblems.append(action(`+ ${label} 문제 추가`, () => {
          const id = crypto.randomUUID();
          lesson.problems.push({ id, title: '새 문제', description: '', type: 'console', points: 10, tests: [],
            settings: { language }, files: [{ id: crypto.randomUUID(), path, content, readOnly: false }] });
          activeProblem = id; changed(); render();
        }, 'button subtle'));
      }
      section.append(addProblems);
      for (const problem of lesson.problems) {
        edit(section, '문제 이름', problem.title, value => { problem.title = value; });
        const editButton = action('문제 편집 · 드래그로 이동', () => { activeProblem = problem.id; render(); }, 'button subtle');
        editButton.draggable = true; editButton.addEventListener('dragstart', event => { event.stopPropagation(); event.dataTransfer.setData('text/plain', `problem:${problem.id}`); });
        editButton.addEventListener('dragover', event => event.preventDefault()); editButton.addEventListener('drop', event => {
          event.preventDefault(); event.stopPropagation(); const value = event.dataTransfer.getData('text/plain');
          if (!value.startsWith('problem:')) return; const moved = lesson.problems.find(p => p.id === value.slice(8)); if (!moved || moved === problem) return;
          lesson.problems = lesson.problems.filter(p => p !== moved); lesson.problems.splice(lesson.problems.indexOf(problem), 0, moved); changed(); render();
        }); section.append(editButton);
        const moveProblem = offset => { const index = lesson.problems.indexOf(problem), target = index + offset; if (target < 0 || target >= lesson.problems.length) return; lesson.problems.splice(index, 1); lesson.problems.splice(target, 0, problem); changed(); render(); };
        section.append(action('↑', () => moveProblem(-1), 'button compact'), action('↓', () => moveProblem(1), 'button compact'),
          action('복제', () => { const clone = structuredClone(problem); clone.id = crypto.randomUUID(); clone.title += ' (복사)'; clone.files.forEach(f => { f.id = crypto.randomUUID(); }); (clone.tests || []).forEach(t => { t.id = crypto.randomUUID(); }); lesson.problems.push(clone); activeProblem = clone.id; changed(); render(); }, 'button compact'),
          action('문제 삭제', async () => { if (!confirm('문제를 삭제할까요? 현재 코드를 먼저 저장합니다.')) return; await flushWorkspace(); lesson.problems = lesson.problems.filter(p => p.id !== problem.id); if (activeProblem === problem.id) activeProblem = null; changed(); render(); }, 'button compact danger'));
        if (problem.id === activeProblem && monaco) renderProblem(canvas, lesson, problem);
      }
      navigation.append(section);
    }
    if (ide) {
      ide.setMenus([
        { label: '파일', items: [
          { label: '새 워크스페이스', run: () => controls.children[0].dispatchEvent(new Event('click')) },
          { label: '워크스페이스 열기', run: () => controls.children[1].dispatchEvent(new Event('click')) },
          { separator: true },
          { label: '지금 저장', shortcut: 'Ctrl+S', run: saveNow },
          { label: '별도 폴더에 백업', run: backup },
          { label: '기존 수업 이관', run: importLegacy },
          { separator: true },
          { label: '저장 이력 · 복원', run: showHistory }
        ] },
        { label: '배포', items: [
          { label: '학생용 수업 배포', run: publish },
          { label: '학생 화면으로 미리보기', run: async () => { if (!activeProblem) return toast('문제를 먼저 선택하세요.', 'error'); await flushWorkspace(); await api.invoke('workspace:preview', { problemId: activeProblem }); } }
        ] },
        { label: '실행', items: [
          { label: '코드 실행', shortcut: 'F5', run: () => runners.run?.() },
          { label: '교사 테스트로 채점', shortcut: 'Ctrl+Enter', run: () => runners.check?.() },
          { label: '실행 중지', shortcut: 'Shift+F5', run: () => api.invoke('workspace:stop') },
          { separator: true },
          { label: '실행 환경 관리…', run: () => openAppSettings({ role: 'teacher', focus: 'runtime' }) }
        ] },
        { label: '보기', items: [
          { label: '탐색기 표시/숨기기', shortcut: 'Ctrl+B', run: ide.toggleSidebar },
          { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: ide.togglePanel },
          { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
          { label: '패널 좌우 이동', run: () => { ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left'); render(); } },
          { separator: true },
          { label: '문제 설명 분할/탭 전환', run: () => workbench?.toggleDescriptionView() },
          { label: '콘솔', run: () => ide.showPanelTab('console') },
          { label: '테스트 결과', run: () => ide.showPanelTab('tests') }
        ] },
        { label: '설정', items: [
          { label: '앱 설정', shortcut: 'Ctrl+,', run: () => ide.openSettings() },
          { label: '편집기 설정', run: () => { if (workbench) { ide.showView('properties'); workbench.preferences.open = true; } } }
        ] }
      ]);
      ide.setStatus('workspace', `${w.title} · 저장본 ${state.revision}`);
      ide.setStatus('counts', `수업 ${w.lessons.length} · 문제 ${w.lessons.reduce((sum, l) => sum + l.problems.length, 0)}`);
      ide.view('run') && clear(ide.view('run'));
      ide.view('run')?.append(action('학생용 수업 배포', publish, 'button primary full'),
        action('학생 화면으로 미리보기', async () => { if (!activeProblem) return toast('문제를 먼저 선택하세요.', 'error'); await flushWorkspace(); await api.invoke('workspace:preview', { problemId: activeProblem }); }, 'button subtle full'),
        action('저장 이력 · 복원', showHistory, 'button subtle full'), historyHost);
    }
    if (!activeProblem) {
      canvas.append(el('p', 'muted', '문제를 선택하면 여러 Java 파일과 테스트를 편집할 수 있습니다.'));
      if (ide) ide.clearView('properties').append(canvas);
    }
    if (!ide) { split.append(navigation, canvas); page.append(split, historyHost); }
    function renderProblem(host, lesson, problem) {
      const propertiesHost = ide ? ide.clearView('properties') : host;
      const testHost = ide ? ide.clearPanel('tests') : host;
      if (ide) propertiesHost.append(canvas);
      if (!ide) host.append(el('h2', '', problem.title));
      const descriptionDetails = el('details', 'answer-card'); descriptionDetails.append(el('summary', '', '문제 설명 편집'));
      const description = labeled('문제 설명 (Markdown)', problem.description, true);
      description.input.addEventListener('input', () => { problem.description = description.input.value; workbench?.refreshDescription(); changed(); }); descriptionDetails.append(description.wrap); host.append(descriptionDetails);
      const objectives = labeled('학습 목표', problem.learningObjectives || '', true); objectives.input.maxLength = 10000;
      objectives.input.addEventListener('input', () => { problem.learningObjectives = objectives.input.value; workbench?.refreshDescription(); changed(); }); descriptionDetails.append(objectives.wrap);
      const difficultyField = el('label', 'field'); difficultyField.append(el('span', 'field-label', '난이도'));
      const difficulty = el('select', 'field-input');
      for (const [value, label] of [['', '지정 안 함'], ['beginner', '기초'], ['intermediate', '중급'], ['advanced', '고급']]) {
        const option = el('option', '', label); option.value = value; difficulty.append(option);
      }
      difficulty.value = problem.difficulty || '';
      difficulty.addEventListener('change', () => { problem.difficulty = difficulty.value; workbench?.refreshDescription(); changed(); });
      difficultyField.append(difficulty); descriptionDetails.append(difficultyField);
      const examples = el('section', 'test-grid'); descriptionDetails.append(examples);
      for (const [index, example] of (problem.examples || []).entries()) {
        const card = el('div', 'test-card'); card.append(el('h4', '', `예제 ${index + 1}`));
        for (const [key, title] of [['input', '예제 입력'], ['output', '예제 출력']]) {
          const field = labeled(title, example[key], true); field.input.maxLength = 10000;
          field.input.addEventListener('input', () => { example[key] = field.input.value; workbench?.refreshDescription(); changed(); }); card.append(field.wrap);
        }
        card.append(action('예제 삭제', () => { problem.examples.splice(index, 1); changed(); render(); }, 'button danger compact'));
        examples.append(card);
      }
      const addExample = action('+ 예제 추가', () => { (problem.examples ||= []).push({ input: '', output: '' }); changed(); render(); }, 'button subtle');
      addExample.disabled = (problem.examples || []).length >= 30; examples.append(addExample);
      for (const [key, title] of [['hint', '학생 힌트'], ['teacherNotes', '교사 전용 메모']]) {
        const f = labeled(title, problem[key] || '', true); f.input.addEventListener('input', () => { problem[key] = f.input.value; changed(); }); descriptionDetails.append(f.wrap);
      }
      const fileDetails = el('details', 'answer-card'); fileDetails.append(el('summary', '', '소스 파일 관리')); host.append(fileDetails);
      const sourceActions = el('div', 'row-buttons');
      const problemLanguage = problem.settings.language || lesson.settings.language || w.settings.language || 'java';
      const csharpProject = problem.externalIde?.enabled && problemLanguage === 'csharp';
      const starter = starters[problemLanguage];
      sourceActions.append(action('+ 파일', () => {
        const example = csharpProject ? 'Form2.cs' : starter?.helper || '';
        const name = prompt('상대 경로와 파일명을 입력하세요.', example); if (!name) return;
        problem.files.push({ id: crypto.randomUUID(), path: name, content: '', readOnly: false }); changed(); render();
      }, 'button subtle'));
      for (const file of problem.files) {
        const row = el('div', 'source-properties');
        row.append(action(file.path, () => workbench?.selectFile(file), 'button compact'),
          action(file.readOnly ? '읽기 전용 해제' : '읽기 전용 설정', () => { file.readOnly = !file.readOnly; changed(); render(); }, 'button compact'),
          action('이름 변경', () => { const name = prompt('새 상대 경로', file.path); if (!name) return; file.path = name; changed(); render(); }, 'button compact'),
          action('파일 삭제', async () => { if (!confirm(`${file.path} 파일을 삭제할까요? 저장 이력에서 복원할 수 있습니다.`)) return; await flushWorkspace();
            problem.files = problem.files.filter(f => f.id !== file.id); changed(); render(); }, 'button compact danger'));
        fileDetails.append(row);
      }
      fileDetails.append(sourceActions);
      const stdin = labeled('표준 입력', '', true), output = el('pre', 'terminal', '실행 또는 학생 로컬 테스트를 선택하세요.');
      stdin.input.className = 'stdin';
      let running = false;
      const execute = async mode => {
        if (mode === 'run' && teacherRun) { ide?.showPanelTab('console'); return teacherRun.run(); }
        if (running) return; running = true;
        if (ide) ide.showPanelTab(mode === 'check' && !teacherRun ? 'tests' : 'console');
        output.textContent = '실행 중…';
        try {
          await flushWorkspace();
          const result = await api.invoke('workspace:execute', { lessonId: lesson.id, problemId: problem.id, mode, input: stdin.input.value });
          if (activeProblem === problem.id) workbench?.setDiagnostics(result);
          output.textContent = mode === 'check' && problem.externalIde?.enabled ? describeResult(result, { title: '모든 테스트 · ', teacher: true }) : mode === 'check' ? describeCheck(result, problem.tests || [], { teacher: true, language: problemLanguage }) : formatError(result);
        } finally { running = false; }
      };
      runners.run = () => execute('run'); runners.check = () => execute('check');
      workbench = createCodeWorkbench(monaco, ide ? ide.editorArea : host, { problem, workspaceId: w.id, editable: true, shell: ide,
        language: problem.settings.language || lesson.settings.language || w.settings.language || 'java', onChange: changed, onSave: flushWorkspace,
        onRun: () => execute('run'), onCheck: () => execute('check'), onStop: () => teacherRun?.running ? teacherRun.stop() : api.invoke('workspace:stop') });
      if (ide) {
        const consoleView = ide.clearPanel('console');
        // R3: the teacher runs the problem files interactively, exactly like a student would.
        if (!problem.externalIde?.enabled && ['java', 'python', 'csharp', 'c', 'cpp'].includes(problemLanguage) && typeof api.onRunEvent === 'function') {
          teacherRun?.dispose();
          const ids = { lessonId: lesson.id, problemId: problem.id };
          teacherRun = createRunConsole(consoleView, {
            start: config => api.invoke('run:start', { ...ids, config }),
            input: (runId, text) => api.invoke('run:input', { runId, text }),
            eof: runId => api.invoke('run:eof', { runId }),
            stop: runId => api.invoke('run:stop', { runId }),
            subscribe: callback => api.onRunEvent(callback)
          }, {
            language: problemLanguage,
            beforeRun: () => flushWorkspace(),
            onDiagnostics: (items, { runtime }) => {
              workbench?.showDiagnostics(items);
              const view = ide.clearPanel('diagnostics');
              renderDiagnosticsList(view, items, (file, line, column) => workbench?.reveal(file, line, column));
              if (items.length && !runtime) ide.showPanelTab('diagnostics');
            },
            onStatus: (text, tone) => ide.setStatus('run', text, { tone })
          });
          output.classList.add('run-check-output'); consoleView.append(output);
        } else {
          const io = el('div', 'io-layout'), left = el('div', 'io-column'), right = el('div', 'io-column');
          left.append(stdin.wrap); right.append(output); io.append(left, right); consoleView.append(io);
        }
        propertiesHost.append(workbench.preferences);
      } else host.append(stdin.wrap, output);
      if (problemLanguage === 'java') sourceActions.append(action('JAR 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id }); if (saved) { state = saved; generation++; render(); } }, 'button subtle'),
        action('JUnit JAR 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id, purpose: 'junit' }); if (saved) { state = saved; generation++; render(); } }, 'button subtle'));
      if (!ide) host.prepend(action('학생 화면으로 미리보기', async () => { await flushWorkspace(); await api.invoke('workspace:preview', { problemId: problem.id }); }, 'button primary'));
      const properties = el('details', 'test-card'); properties.append(el('summary', '', '문제 속성 · 설정 상속'));
      if (ide) properties.open = true;
      const points = labeled('문제 배점', problem.points); points.input.type = 'number'; points.input.min = 1; points.input.max = 10000;
      points.input.addEventListener('change', () => { problem.points = Number(points.input.value); changed(); }); properties.append(points.wrap);
      authoringPolicy(properties, problem, { ...w.settings, ...lesson.settings }, changed, problemLanguage);
      propertyPanel = properties;
      propertiesHost.append(properties);
      renderExternalIdeOptions(propertiesHost, problem, { language: problemLanguage, changed, rerender: render,
        preview: async () => { await flushWorkspace(); return api.invoke('workspace:external-ide', { lessonId: lesson.id, problemId: problem.id }); } });
      const tests = el('section', 'test-grid'); testHost.append(tests);
      tests.append(action('+ 콘솔 테스트', () => { (problem.tests ||= []).push({ id: crypto.randomUUID(), type: 'console', visibility: 'public', input: '', expectedOutput: '', weight: 1, required: true }); problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render(); }, 'button subtle'));
      const external = !!problem.externalIde?.enabled;
      const usesDb = external && ['mysql', 'mssql'].includes(problem.externalIde.database?.engine);
      if (external) {
        // C6: GUI scenarios open the student's form and drive it by control name.
        tests.append(action('+ 화면 테스트', () => {
          (problem.tests ||= []).push({ id: crypto.randomUUID(), type: 'gui', visibility: 'public', form: problemLanguage === 'csharp' ? 'Form1' : '',
            steps: [{ action: 'set', target: '', value: '' }, { action: 'click', target: '', value: '' }, { action: 'message', target: '', value: '' }], weight: 1, required: true });
          problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render();
        }, 'button subtle'));
        tests.append(el('p', 'small-muted', `외부 IDE 문제는 콘솔 테스트(표준 입력 → 출력)와 화면 테스트(폼을 열어 입력·클릭·확인)로 채점합니다.${usesDb ? ' 테스트마다 DB를 정의대로 다시 만든 뒤 실행하고, "DB 검사 쿼리" 결과도 비교합니다.' : ''} 교사 미리보기 프로젝트에서 정답을 작성한 뒤 [정답 확인]으로 모든 테스트를 확인하세요.`));
      }
      function addTest(type, fields, problemType) {
        (problem.tests ||= []).push({ id: crypto.randomUUID(), type, weight: 1, required: true, ...fields });
        problem.type = problemType; problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render();
      }
      if (!external && starter && !['c', 'cpp'].includes(problemLanguage)) {
        const python = problemLanguage === 'python';
        tests.append(action(python ? '+ 함수 테스트' : '+ 메서드 테스트', () => addTest('method', {
          visibility: 'public', className: python ? 'main' : problemLanguage === 'csharp' ? 'Program' : 'Main',
          methodName: 'solve', arguments: [], expected: null, isStatic: true, expectedException: ''
        }, 'method'), 'button subtle'));
        if (python) tests.append(action('+ unittest 테스트', () => addTest('unittest', { visibility: 'private',
          source: 'import unittest\n\n\nclass MainTest(unittest.TestCase):\n    def test_solution(self):\n        self.fail("테스트를 작성하세요.")\n'
        }, 'class'), 'button subtle'));
        if (problemLanguage === 'java') tests.append(action('+ 클래스/JUnit 테스트', () => addTest('junit', { visibility: 'private',
          className: 'MainTest', source: 'import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\npublic class MainTest {\n    @Test void test() {\n        // 생성자·메서드·객체 상태를 검사하세요.\n        fail("테스트를 작성하세요.");\n    }\n}\n'
        }, 'class'), 'button subtle'));
      }
      for (const test of problem.tests || []) {
        const box = el('div', 'test-card');
        const visibility = el('select', 'field-input'); visibility.setAttribute('aria-label', '테스트 공개 여부');
        for (const [v, title] of [['public', '학생 로컬 테스트'], ['private', '교사 비공개 테스트']]) { const o = el('option', '', title); o.value = v; visibility.append(o); }
        visibility.value = test.visibility; visibility.addEventListener('change', () => { test.visibility = visibility.value; problem.gradingVersion++; changed(); }); box.append(visibility);
        if (test.type === 'gui') { box.append(el('h4', '', '화면 테스트')); renderGuiScenarioEditor(box, test, { changed: () => { problem.gradingVersion++; changed(); }, language: problemLanguage, usesDb }); }
        const fields = {
          console: [['input', '입력'], ['expectedOutput', '예상 출력']],
          junit: [['className', '테스트 클래스'], ['source', 'JUnit 테스트 코드']],
          unittest: [['source', 'Python unittest 테스트 코드']],
          method: problemLanguage === 'python' ? [['className', '대상 모듈 (예: main, package.solution)'], ['methodName', '함수']]
            : [['className', '대상 클래스'], ['methodName', '메서드']]
        };
        for (const [key, title] of fields[test.type] || []) {
          const f = labeled(title, test[key], true); f.input.addEventListener('input', () => { test[key] = f.input.value; problem.gradingVersion++; changed(); }); box.append(f.wrap);
        }
        // C5: DB state check after the student's program ran (external-IDE DB problems).
        if (test.type === 'console' && usesDb) {
          const compareOutput = labeled('출력도 비교'); compareOutput.input.type = 'checkbox'; compareOutput.input.checked = test.compareOutput !== false;
          compareOutput.input.addEventListener('change', () => {
            if (!compareOutput.input.checked && !test.database?.query?.trim()) { toast('출력 비교를 끄려면 DB 검사 쿼리를 먼저 넣으세요.', 'error'); compareOutput.input.checked = true; return; }
            if (compareOutput.input.checked) delete test.compareOutput; else test.compareOutput = false;
            problem.gradingVersion++; changed();
          });
          const query = labeled('DB 검사 쿼리 (실행 후 확인할 SELECT · ORDER BY로 순서 고정)', test.database?.query || '', true);
          const expected = labeled('기대 결과 (SSMS·Workbench 결과 표를 복사해 붙여넣기 · 탭 구분 · 첫 줄 열 이름 가능)', test.database?.expected || '', true);
          query.input.spellcheck = false; expected.input.spellcheck = false; query.input.classList.add('code-input'); expected.input.classList.add('code-input');
          const sync = () => {
            if (query.input.value.trim()) test.database = { query: query.input.value, expected: expected.input.value };
            else { delete test.database; delete test.compareOutput; compareOutput.input.checked = true; }
            problem.gradingVersion++; changed();
          };
          query.input.addEventListener('input', sync); expected.input.addEventListener('input', sync);
          box.append(compareOutput.wrap, query.wrap, expected.wrap);
        }
        if (test.type === 'method') {
          for (const [key, title] of [['arguments', '인수 (JSON 배열)'], ['expected', '기대 반환값 (JSON)']]) {
            const f = labeled(title, JSON.stringify(test[key]), true); f.input.addEventListener('change', () => {
              try { test[key] = JSON.parse(f.input.value); problem.gradingVersion++; changed(); } catch { toast('올바른 JSON을 입력하세요.', 'error'); }
            }); box.append(f.wrap);
          }
          if (problemLanguage !== 'python') {
            const isStatic = labeled('static 메서드'); isStatic.input.type = 'checkbox'; isStatic.input.checked = test.isStatic;
            isStatic.input.addEventListener('change', () => { test.isStatic = isStatic.input.checked; problem.gradingVersion++; changed(); }); box.append(isStatic.wrap);
          }
          const exception = labeled('기대 예외 클래스 (선택)', test.expectedException || ''); exception.input.addEventListener('change', () => { test.expectedException = exception.input.value; problem.gradingVersion++; changed(); }); box.append(exception.wrap);
        }
        const weight = labeled('테스트 배점', test.weight); weight.input.type = 'number'; weight.input.min = 1; weight.input.max = 10000;
        weight.input.addEventListener('change', () => { test.weight = Number(weight.input.value); problem.gradingVersion++; changed(); }); box.append(weight.wrap);
        const required = labeled('필수 테스트'); required.input.type = 'checkbox'; required.input.checked = test.required;
        required.input.addEventListener('change', () => { test.required = required.input.checked; problem.gradingVersion++; changed(); }); box.append(required.wrap);
        const duplicate = action('테스트 복제', () => {
          const copy = structuredClone(test); copy.id = crypto.randomUUID();
          problem.tests.splice(problem.tests.indexOf(test) + 1, 0, copy); problem.gradingVersion++; changed(); render();
        }, 'button subtle');
        duplicate.disabled = problem.tests.length >= 100;
        box.append(duplicate, action('테스트 삭제', () => { problem.tests = problem.tests.filter(t => t.id !== test.id); problem.gradingVersion++; changed(); render(); }, 'button danger'));
        tests.append(box);
      }
    }
  }
  render();
}

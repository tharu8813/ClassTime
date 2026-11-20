import { api, el, action, clear, labeled, showError, toast, formatError } from './shared/dom.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';
import { readIdeSettings, writeIdeSettings } from './shared/ide-settings.mjs';
import { authoringPolicy } from './shared/authoring-policy.mjs';

// This view owns the new local workspace format; legacy course editing stays independent.
let state = null, timer = null, queue = Promise.resolve(), generation = 0;
let saveStatus = '워크스페이스를 생성하거나 열어 주세요.', statusNode = null;
let closing = false, switching = false;
let activeProblem = null, workbench = null;
export function disposeWorkspaceEditor() { workbench?.dispose(); workbench = null; }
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
export function renderTeacherWorkspace(outer, monaco) {
  const page = el('main', 'results-page');
  page.classList.add('workspace-page');
  outer.append(page);
  function render() {
    disposeWorkspaceEditor();
    clear(page);
    page.append(el('h2', '', '워크스페이스'));
    const controls = el('div', 'row-buttons');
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
    page.append(controls);
    controls.append(action('외부 JDK 선택', async () => { const runtime = await api.invoke('toolchains:select-jdk'); if (runtime) toast(runtime.javaVersion, 'success'); }, 'button subtle'));
    statusNode = el('p', 'small-muted', saveStatus); statusNode.setAttribute('role', 'status'); page.append(statusNode);
    if (!state) {
      const recent = el('section', 'result-cards'); page.append(recent);
      api.invoke('workspace:recent').then(records => {
        for (const record of records) recent.append(action(`${record.title} · ${record.path}`, async () => {
          state = await api.invoke('workspace:open-recent', { id: record.id }); activeProblem = null; generation++; status(`저장본 ${state.revision} 열림`); render();
        }, 'button subtle'));
      }).catch(showError);
      return;
    }
    const w = state.workspace;
    if (monaco && !w.lessons.some(l => l.problems.some(p => p.id === activeProblem))) activeProblem = w.lessons.flatMap(l => l.problems)[0]?.id || null;
    controls.append(action('지금 저장', async () => { await flushWorkspace(); render(); }, 'button subtle'));
    controls.append(action('별도 폴더에 백업', async () => {
      await flushWorkspace();
      const destination = await api.invoke('workspace:backup');
      if (destination) toast(`백업 완료: ${destination}`, 'success');
    }, 'button subtle'));
    controls.append(action('기존 수업 이관', async () => {
      await flushWorkspace();
      const imported = await api.invoke('workspace:import-legacy');
      if (imported) { state = imported; activeProblem = null; generation++; render(); }
    }, 'button subtle'));
    controls.append(action('학생용 수업 배포', async () => {
      await flushWorkspace(); const result = await api.invoke('workspace:publish');
      if (result) toast('비공개 테스트를 제외한 수업 파일을 저장했어요.', 'success');
    }, 'button primary'));
    controls.append(action('저장 이력 · 복원', async () => {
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
    }, 'button subtle'));
    const settings = readIdeSettings();
    const split = el('div', `workspace-layout side-${settings.panelSide}`);
    split.style.setProperty('--sidebar-width', `${settings.sidebarWidth}px`);
    const navigation = el('aside', 'workspace-navigation'), canvas = el('main', 'workspace-authoring');
    edit(navigation, '워크스페이스 이름', w.title, value => { w.title = value; });
    progression(navigation, w, 'free', render);
    const defaults = el('details', 'test-card'); defaults.append(el('summary', '', '워크스페이스 기본 채점 정책'));
    authoringPolicy(defaults, w, {}, changed);
    navigation.append(defaults);
    let propertyPanel = null;
    const resize = el('input', 'panel-resize'); resize.type = 'range'; resize.min = 220; resize.max = 500;
    resize.value = settings.sidebarWidth; resize.setAttribute('aria-label', '탐색기 너비');
    resize.addEventListener('input', () => { settings.sidebarWidth = Number(resize.value); split.style.setProperty('--sidebar-width', `${resize.value}px`); writeIdeSettings(settings); });
    navigation.append(action('패널 좌우 이동', () => { settings.panelSide = settings.panelSide === 'left' ? 'right' : 'left'; writeIdeSettings(settings); render(); }, 'button subtle'), resize);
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
      section.append(action('+ Java 문제 추가', () => {
        lesson.problems.push({ id: crypto.randomUUID(), title: '새 문제', description: '', type: 'console', points: 10, tests: [],
          settings: {}, files: [{ id: crypto.randomUUID(), path: 'Main.java', readOnly: false,
            content: 'public class Main {\n    public static void main(String[] args) {\n    }\n}\n' }] });
        activeProblem = lesson.problems.at(-1).id; changed(); render();
      }, 'button subtle'));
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
    if (propertyPanel) navigation.append(propertyPanel);
    if (!activeProblem) canvas.append(el('p', 'muted', '문제를 선택하면 여러 Java 파일과 테스트를 편집할 수 있습니다.'));
    split.append(navigation, canvas); page.append(split);
    const historyHost = el('section', 'result-cards'); page.append(historyHost);
    function renderProblem(host, lesson, problem) {
      host.append(el('h2', '', problem.title));
      const descriptionDetails = el('details', 'answer-card'); descriptionDetails.append(el('summary', '', '문제 설명 편집'));
      const description = labeled('문제 설명 (Markdown)', problem.description, true);
      description.input.addEventListener('input', () => { problem.description = description.input.value; changed(); }); descriptionDetails.append(description.wrap); host.append(descriptionDetails);
      for (const [key, title] of [['hint', '학생 힌트'], ['teacherNotes', '교사 전용 메모']]) {
        const f = labeled(title, problem[key] || '', true); f.input.addEventListener('input', () => { problem[key] = f.input.value; changed(); }); descriptionDetails.append(f.wrap);
      }
      const fileDetails = el('details', 'answer-card'); fileDetails.append(el('summary', '', '소스 파일 관리')); host.append(fileDetails);
      const sourceActions = el('div', 'row-buttons');
      sourceActions.append(action('+ Java 파일', () => {
        const name = prompt('상대 경로와 Java 파일명을 입력하세요.', 'Helper.java'); if (!name) return;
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
      let running = false;
      const execute = async mode => {
        if (running) return; running = true; output.textContent = '실행 중…';
        try {
          await flushWorkspace();
          const result = await api.invoke('workspace:execute', { lessonId: lesson.id, problemId: problem.id, mode, input: stdin.input.value });
          if (activeProblem === problem.id) workbench?.setDiagnostics(result);
          output.textContent = mode === 'check' ? `${result.passed ? '통과' : '미통과'} · ${result.score ?? '채점 불가'}점\n${result.error || ''}\n` + result.details.map(d => `${d.passed ? '✓' : '✗'} ${d.stage}\n${d.stderr || d.error || d.stdout || ''}`).join('\n') : formatError(result);
        } finally { running = false; }
      };
      workbench = createCodeWorkbench(monaco, host, { problem, editable: true,
        language: problem.settings.language || lesson.settings.language || w.settings.language || 'java', onChange: changed, onSave: flushWorkspace,
        onRun: () => execute('run'), onCheck: () => execute('check'), onStop: () => api.invoke('workspace:stop') });
      host.append(stdin.wrap, output);
      sourceActions.append(action('JAR 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id }); if (saved) { state = saved; generation++; render(); } }, 'button subtle'),
        action('JUnit JAR 연결', async () => { await flushWorkspace(); const saved = await api.invoke('workspace:library', { problemId: problem.id, purpose: 'junit' }); if (saved) { state = saved; generation++; render(); } }, 'button subtle'));
      host.prepend(action('학생 화면으로 미리보기', async () => { await flushWorkspace(); await api.invoke('workspace:preview', { problemId: problem.id }); }, 'button primary'));
      const properties = el('details', 'test-card'); properties.append(el('summary', '', '문제 속성 · 설정 상속'));
      const points = labeled('문제 배점', problem.points); points.input.type = 'number'; points.input.min = 1; points.input.max = 10000;
      points.input.addEventListener('change', () => { problem.points = Number(points.input.value); changed(); }); properties.append(points.wrap);
      authoringPolicy(properties, problem, { ...w.settings, ...lesson.settings }, changed);
      propertyPanel = properties;
      const tests = el('section', 'test-grid'); host.append(tests);
      tests.append(action('+ 콘솔 테스트', () => { (problem.tests ||= []).push({ id: crypto.randomUUID(), type: 'console', visibility: 'public', input: '', expectedOutput: '', weight: 1, required: true }); problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render(); }, 'button subtle'));
      tests.append(action('+ 메서드 테스트', () => { (problem.tests ||= []).push({ id: crypto.randomUUID(), type: 'method', visibility: 'public', className: 'Main', methodName: 'solve', arguments: [], expected: null, isStatic: true, expectedException: '', weight: 1, required: true }); problem.type = 'method'; problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render(); }, 'button subtle'),
        action('+ 클래스/JUnit 테스트', () => { (problem.tests ||= []).push({ id: crypto.randomUUID(), type: 'junit', visibility: 'private', className: 'MainTest', source: 'import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\npublic class MainTest {\n    @Test void test() {\n        // 생성자·메서드·객체 상태를 검사하세요.\n        fail("테스트를 작성하세요.");\n    }\n}\n', weight: 1, required: true }); problem.type = 'class'; problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); render(); }, 'button subtle'));
      for (const test of problem.tests || []) {
        const box = el('div', 'test-card');
        const visibility = el('select', 'field-input'); visibility.setAttribute('aria-label', '테스트 공개 여부');
        for (const [v, title] of [['public', '학생 로컬 테스트'], ['private', '교사 비공개 테스트']]) { const o = el('option', '', title); o.value = v; visibility.append(o); }
        visibility.value = test.visibility; visibility.addEventListener('change', () => { test.visibility = visibility.value; problem.gradingVersion++; changed(); }); box.append(visibility);
        for (const [key, title] of (test.type === 'console' ? [['input', '입력'], ['expectedOutput', '예상 출력']] : test.type === 'junit' ? [['className', '테스트 클래스'], ['source', 'JUnit 테스트 코드']] : [['className', '대상 클래스'], ['methodName', '메서드']])) {
          const f = labeled(title, test[key], true); f.input.addEventListener('input', () => { test[key] = f.input.value; problem.gradingVersion++; changed(); }); box.append(f.wrap);
        }
        if (test.type === 'method') {
          for (const [key, title] of [['arguments', '인수 (JSON 배열)'], ['expected', '기대 반환값 (JSON)']]) {
            const f = labeled(title, JSON.stringify(test[key]), true); f.input.addEventListener('change', () => {
              try { test[key] = JSON.parse(f.input.value); problem.gradingVersion++; changed(); } catch { toast('올바른 JSON을 입력하세요.', 'error'); }
            }); box.append(f.wrap);
          }
          const isStatic = labeled('static 메서드'); isStatic.input.type = 'checkbox'; isStatic.input.checked = test.isStatic;
          isStatic.input.addEventListener('change', () => { test.isStatic = isStatic.input.checked; problem.gradingVersion++; changed(); }); box.append(isStatic.wrap);
          const exception = labeled('기대 예외 클래스 (선택)', test.expectedException || ''); exception.input.addEventListener('change', () => { test.expectedException = exception.input.value; problem.gradingVersion++; changed(); }); box.append(exception.wrap);
        }
        const weight = labeled('테스트 배점', test.weight); weight.input.type = 'number'; weight.input.min = 1; weight.input.max = 10000;
        weight.input.addEventListener('change', () => { test.weight = Number(weight.input.value); problem.gradingVersion++; changed(); }); box.append(weight.wrap);
        const required = labeled('필수 테스트'); required.input.type = 'checkbox'; required.input.checked = test.required;
        required.input.addEventListener('change', () => { test.required = required.input.checked; problem.gradingVersion++; changed(); }); box.append(required.wrap);
        box.append(action('테스트 삭제', () => { problem.tests = problem.tests.filter(t => t.id !== test.id); problem.gradingVersion++; changed(); render(); }, 'button danger'));
        tests.append(box);
      }
    }
  }
  render();
}

import { api, el, action, clear, shell, labeled, showError, toast, formatError } from './shared/dom.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';

export async function bootStudentWorkspace(monaco, root, legacyHome) {
  const appInfo = await api.invoke('app:info');
  const preview = appInfo?.preview === true;
  let student = null, session = null, selected = null, workbench = null, timer = null;
  let queue = Promise.resolve(), pending = {}, busy = false, closing = false, statusNode = null;
  function status(message) { if (statusNode?.isConnected) statusNode.textContent = message; }
  function renderShell() {
    workbench?.dispose(); workbench = null; clear(root);
    const layout = shell('student', 'STUDENT', student ? `${student.className}반 ${student.number}번 ${student.name}` : '학생 정보 확인');
    root.append(layout); return layout;
  }
  function save() {
    if (!session) return queue;
    const codes = { ...pending }, problemId = selected;
    queue = queue.catch(() => {}).then(async () => {
      const result = await api.invoke('student:save', { codes, selectedProblem: problemId });
      for (const [id, code] of Object.entries(codes)) if (pending[id] === code) delete pending[id];
      session.progress = result.session.progress; status(result.warning || '자동 저장됨');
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
  async function chooseProfile() {
    await flush(); session = null; pending = {}; selected = null;
    const layout = renderShell(), page = el('main', 'results-page'); layout.append(page);
    page.append(el('h1', '', '학생 로그인'), el('p', 'muted', '이름·반·번호를 확인한 후 내 학습 공간을 엽니다.'));
    const profiles = await api.invoke('student:profiles');
    async function select(profile) {
      if (!confirm(`${profile.className}반 ${profile.number}번 ${profile.name}\n이 정보로 학습할까요?`)) return;
      student = await api.invoke('student:profile:select', { id: profile.id }); globalThis.classtimeSettingsScope = student.id; await home();
    }
    for (const profile of profiles) {
      const row = el('div', 'row-buttons'); row.append(action(`${profile.className}반 ${profile.number}번 ${profile.name}`, () => select(profile), 'button subtle'),
        action('프로필 삭제', async () => { if (await api.invoke('student:profile:delete', { id: profile.id })) await chooseProfile(); }, 'button danger')); page.append(row);
    }
    const form = el('form', 'profile-form'), fields = Object.fromEntries([['name', '이름'], ['className', '반'], ['number', '번호']].map(([key, label]) => [key, labeled(label)]));
    for (const field of Object.values(fields)) { field.input.required = true; field.input.maxLength = 100; form.append(field.wrap); }
    const create = el('button', 'button primary', '새 프로필로 로그인'); create.type = 'submit'; form.append(create);
    form.addEventListener('submit', event => {
      event.preventDefault(); const info = Object.fromEntries(Object.entries(fields).map(([key, f]) => [key, f.input.value.trim()]));
      if (!confirm(`${info.className}반 ${info.number}번 ${info.name}\n입력한 정보가 맞나요?`)) return;
      api.invoke('student:profile:create', info).then(async profile => {
        student = await api.invoke('student:profile:select', { id: profile.id }); globalThis.classtimeSettingsScope = student.id; await home();
      }).catch(showError);
    });
    if (!profiles.length) {
      const dialog = el('dialog', 'profile-dialog'); dialog.append(el('h2', '', '첫 학생 로그인'), form); page.append(dialog); dialog.showModal();
    } else page.append(form);
  }
  async function home() {
    await flush(); session = null; pending = {}; selected = null;
    const layout = renderShell(), page = el('main', 'results-page'); layout.append(page); page.append(el('h1', '', '내 학습 공간'));
    const actions = el('div', 'row-buttons');
    actions.append(action('수업 가져오기', async () => { const loaded = await api.invoke('student:import'); if (loaded) { session = loaded; workspace(); } }, 'button primary'),
      action('결과 파일에서 복원', async () => { const loaded = await api.invoke('student:restore'); if (loaded) { session = loaded; workspace(); } }, 'button subtle'),
      action('프로필 전환', chooseProfile, 'button subtle'),
      action('외부 JDK 선택', async () => { const runtime = await api.invoke('toolchains:select-jdk'); if (runtime) toast(runtime.javaVersion, 'success'); }, 'button subtle'),
      action('기존 다섯 언어 실습 화면', () => { renderShell(); legacyHome(); }, 'button subtle'));
    page.append(actions);
    actions.append(action('전체 로컬 학습 DB 백업', async () => { const result = await api.invoke('student:backup'); if (result) toast(`이 PC의 모든 프로필 백업 완료: ${result}`, 'success'); }, 'button subtle'),
      action('자동 백업 관리', async () => {
        const records = await api.invoke('student:backups'), list = el('section', 'result-cards'); page.append(list);
        list.append(el('p', 'muted', '이 PC의 모든 프로필이 포함된 DB 백업입니다. 외부 폴더에 만든 백업과 제출 파일은 파일 탐색기에서 관리하세요.'));
        for (const record of records) { const row = el('div', 'space-between'); row.append(el('span', '', `${new Date(record.createdAt).toLocaleString()} · ${Math.ceil(record.size / 1024)}KB`),
          action('백업 삭제', async () => { if (await api.invoke('student:backup:delete', { name: record.name })) row.remove(); }, 'button danger')); list.append(row); }
      }, 'button subtle'));
    for (const recent of await api.invoke('student:workspaces')) page.append(action(`${recent.title} · ${new Date(recent.updatedAt).toLocaleString()}`, async () => {
      session = await api.invoke('student:open', { id: recent.id }); workspace();
    }, 'button full subtle'));
  }
  function workspace() {
    const layout = renderShell(), content = el('div', 'workspace'), navigation = el('aside', 'side-nav'), canvas = el('main', 'learning-canvas');
    const problems = session.workspace.lessons.flatMap(l => l.problems.map(p => ({ lesson: l, problem: p })));
    const active = problems.find(x => x.problem.id === selected && session.progress[x.problem.id].unlocked) || problems.find(x => x.problem.id === session.selectedProblem && session.progress[x.problem.id].unlocked) || problems.find(x => session.progress[x.problem.id].unlocked);
    if (!active) { canvas.append(el('p', '', '열 수 있는 문제가 없습니다. 교사에게 수업을 확인해 달라고 요청하세요.')); content.append(navigation, canvas); layout.append(content); return; }
    selected = active.problem.id;
    navigation.append(action(preview ? '미리보기 닫기' : '학습 공간으로', async () => { if (!busy) { if (preview) window.close(); else await home(); } }, 'button subtle'), el('h2', '', session.workspace.title));
    if (preview) navigation.append(el('p', 'notification', '학생 미리보기 · 실제 성적에 반영되지 않습니다.'));
    for (const lesson of session.workspace.lessons) {
      navigation.append(el('h3', '', lesson.title));
      for (const problem of lesson.problems) {
        const progress = session.progress[problem.id];
        const button = action(`${progress.currentPassed ? '✓ ' : progress.unlocked ? '' : '🔒 '}${problem.title}`, async () => {
          if (busy || !progress.unlocked) return; await flush(); selected = problem.id; workspace();
        }, `nav-task ${problem.id === selected ? 'selected' : ''}`);
        button.disabled = !progress.unlocked; navigation.append(button);
      }
    }
    const problem = structuredClone(active.problem);
    for (const file of problem.files) file.content = session.codes[file.id] ?? file.content;
    const settings = { attemptLimit: 3, exhaustionAction: 'practice', feedback: 'basic', language: 'java', ...session.workspace.settings, ...active.lesson.settings, ...problem.settings };
    const progress = session.progress[selected], remaining = Math.max(0, settings.attemptLimit - progress.used);
    canvas.append(el('h1', '', problem.title));
    if (problem.hint) { const hint = el('details', 'hint'); hint.append(el('summary', '', '힌트 보기'), el('p', '', problem.hint)); canvas.append(hint); }
    canvas.append(el('p', 'attempt-count', `남은 확인 ${remaining}회${progress.bonusUsed ? ' · 추가 기회 사용함' : progress.everPassed && !progress.currentPassed && remaining === 0 ? ' · 추가 확인 1회 가능' : ''}${progress.needsCheck ? ' · 수정 후 재확인 필요' : ''}`));
    statusNode = el('p', 'small-muted', '작업을 자동 저장합니다.'); statusNode.setAttribute('role', 'status'); canvas.append(statusNode);
    if (session.conflicts?.some(c => c.problemId === selected)) canvas.append(el('p', 'warning-note', '수업 업데이트 충돌이 있습니다. 작성한 코드를 보존했습니다. 아래에서 시작 코드를 비교할 수 있습니다.'));
    const input = labeled('표준 입력', '', true), output = el('pre', 'terminal learning-output', '실행하거나 정답을 확인하면 결과가 표시됩니다.');
    async function execute(checking) {
      if (busy) return; busy = true; output.textContent = checking ? '정답 확인 중…' : '실행 중…';
      try {
        await flush();
        const response = await api.invoke(checking ? 'student:check' : 'student:run', { problemId: selected, input: input.input.value });
        output.textContent = checking ? `${response.result.passed ? '통과' : response.result.infrastructure ? '채점 환경 오류 · 횟수 복구' : '미통과'}${response.result.score === undefined ? '' : ` · ${response.result.score ?? '-'}점`}\n${response.result.error || ''}\n` + response.result.details.map(d => `${d.passed ? '✓' : '✗'} ${d.stage}\n${d.stderr || d.error || ''}${d.stdout === undefined ? '' : '\n실제: ' + d.stdout}${d.expectedOutput === undefined ? '' : '\n예상: ' + d.expectedOutput}`).join('\n') : formatError(response.result);
        if (response.warning) toast(response.warning, 'error');
        await flush(); session = await api.invoke('student:current');
        if (checking) {
          const text = output.textContent;
          if (!session.progress[selected].currentPassed && !response.availability.remaining && settings.exhaustionAction === 'auto') {
            const next = problems[problems.findIndex(x => x.problem.id === selected) + 1];
            if (next && session.progress[next.problem.id].unlocked) selected = next.problem.id;
          }
          workspace(); const target = root.querySelector('.learning-output'); if (target) target.textContent = text;
        }
        workbench?.setDiagnostics(response.result);
      } finally { busy = false; }
    }
    workbench = createCodeWorkbench(monaco, canvas, { problem, language: settings.language, editable: false, onChange: changed, onSave: flush,
      onRun: () => execute(false), onCheck: () => execute(true), onStop: () => api.invoke('student:stop') });
    canvas.append(input.wrap, output);
    const actions = el('div', 'row-buttons');
    actions.append(action('전체 결과 제출 파일 저장', async () => { if (busy) return; await flush(); const result = await api.invoke('student:submit'); if (result) toast('제출 파일을 저장했어요. 선생님에게 전달하세요.', 'success'); }, 'button primary'),
      action('복원 이전 작업 보기', async () => {
        if (busy) return; await flush(); const history = await api.invoke('student:history'), list = el('section', 'result-cards');
        for (const snapshot of history) list.append(action(`${new Date(snapshot.createdAt).toLocaleString()} · 복원`, async () => {
          const restored = await api.invoke('student:undo-restore', { id: snapshot.id }); if (restored) { session = restored; workspace(); }
        }, 'button subtle'));
        canvas.append(list);
      }, 'button subtle'));
    if (!preview) canvas.append(actions);
    if (!preview) actions.append(action('기존 진도 코드 이관', async () => {
      if (busy) return; await flush(); const imported = await api.invoke('student:import-legacy-progress');
      if (imported) { session = imported; workspace(); }
    }, 'button subtle'));
    for (const conflict of (session.conflicts || []).filter(c => c.problemId === selected)) {
      const compare = el('details', 'answer-card'); compare.append(el('summary', '', `업데이트 충돌 · ${conflict.path}`),
        el('p', '', '새 시작 코드'), el('pre', 'code-preview', conflict.incomingStarter), el('p', '', '보존한 학생 코드'), el('pre', 'code-preview', conflict.studentCode)); canvas.append(compare);
      for (const [useIncoming, label] of [[false, '내 코드 유지'], [true, '새 시작 코드 적용']]) compare.append(action(label, async () => {
        if (busy) return; await flush(); session = await api.invoke('student:resolve-conflict', { fileId: conflict.fileId, useIncoming }); workspace();
      }, 'button subtle'));
    }
    content.append(navigation, canvas); layout.append(content);
    if (session.selectedProblem !== selected) { session.selectedProblem = selected; save().catch(showError); }
  }
  if (preview) { student = appInfo.profile; globalThis.classtimeSettingsScope = 'preview'; session = await api.invoke('student:open', { id: appInfo.workspaceId }); workspace(); }
  else await chooseProfile();
}

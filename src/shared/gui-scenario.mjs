import { el, action, iconButton, labeled, clear, toast, confirmAction } from './dom.mjs';

// C6: the teacher's GUI scenario table (core/external-ide/gui-harness.cjs) — no test code to write.
export const GUI_ACTIONS = [
  ['set', '입력·선택', '텍스트 상자에 입력, 콤보·목록 항목 선택, 체크(예/아니오), 표 행 선택(1부터)'],
  ['click', '클릭', '버튼·메뉴를 누릅니다'],
  ['read', '값 확인', '컨트롤 값이 같아야 합니다. 표(JTable·DataGridView)는 결과 표를 붙여 넣습니다'],
  ['message', '메시지 확인', '직전 메시지 확인 이후에 뜬 메시지 상자에 이 글자가 들어 있어야 합니다'],
  ['answer', '대화 상자 응답', '다음 대화 상자에 누를 버튼 또는 입력할 글자'],
  ['enabled', '활성화 상태 확인', '활성화 여부를 확인합니다'],
  ['visible', '표시 상태 확인', '화면에 표시되는지 확인합니다'],
  ['count', '항목 수 확인', '목록 또는 표의 항목 수를 확인합니다'],
  ['doubleClick', '더블 클릭', '더블 클릭 이벤트를 실행합니다'],
  ['focus', '포커스 이동', '컨트롤에 포커스를 줍니다'],
  ['wait', '대기', '0~5000ms 대기'],
  ['close', '폼 닫기', '현재 폼을 닫습니다'],
  ['key', '키 이벤트', '선택한 컨트롤의 키 이벤트를 실행합니다'],
  ['formOpen', '폼 열림 확인', '선택한 폼의 표시 여부'],
  ['messageTitle', '대화 상자 제목 확인', '표시된 대화 상자의 제목을 확인합니다']
];
const needsTarget = action => !['message', 'messageTitle', 'answer', 'wait', 'close'].includes(action);
const needsValue = action => !['click', 'doubleClick', 'focus', 'close'].includes(action);
const CONTROL_TYPES = ['Button', 'TextBox', 'RichTextBox', 'MaskedTextBox', 'Label', 'LinkLabel', 'ComboBox', 'ListBox', 'CheckedListBox', 'CheckBox', 'RadioButton', 'NumericUpDown', 'DateTimePicker', 'DataGridView', 'ListView', 'TreeView', 'PictureBox', 'Panel', 'GroupBox', 'TabControl', 'TabPage', 'ProgressBar', 'TrackBar', 'MenuStrip', 'ToolStrip', 'ToolStripMenuItem', 'ToolStripButton', 'StatusStrip'];
const ID = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
function inferredForm(file) {
  if (file.allowStudentDelete || file.allowStudentRename || !/\.cs$/i.test(file.path) || /\.Designer\.cs$/i.test(file.path)) return '';
  if (file.guiForm) return file.guiForm.className;
  const source = file.content || '';
  const found = /\bclass\s+([\p{L}_][\p{L}\p{N}_]*)\s*:\s*(?:System\.Windows\.Forms\.)?Form\b/u.exec(source);
  if (!found) return '';
  const ns = /\bnamespace\s+([\p{L}\p{N}_.]+)\s*[;{]/u.exec(source)?.[1];
  return ns ? ns + '.' + found[1] : found[1];
}
export function guiForms(problem) {
  return (problem?.files || []).map(file => ({ file, className: inferredForm(file), controls: file.guiForm?.controls || [] })).filter(f => f.className);
}
function selectField(choices, value) {
  const field = el('select', 'field-input');
  for (const [v, label] of choices) { const option = el('option', '', label); option.value = v; field.append(option); }
  field.value = value;
  return field;
}
export function renderRequiredControls(host, problem, file, changed) {
  const className = inferredForm(file);
  if (!className) return;
  const section = el('details', 'test-card');
  section.append(el('summary', '', '필수 폼·컨트롤 · ' + className), el('p', 'small-muted', '학생이 직접 만들 컨트롤입니다. 이름과 종류가 일치하지 않으면 정답 확인 횟수를 차감하지 않습니다.'));
  section.open = !!file.guiForm;
  const list = el('div', 'stack-gap'); section.append(list);
  function save(controls) {
    file.guiForm = { className, controls };
    problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed();
  }
  function draw() {
    clear(list);
    for (const control of file.guiForm?.controls || []) {
      const row = el('div', 'row-buttons'), type = selectField(CONTROL_TYPES.map(t => [t, t]), control.type);
      const name = el('input', 'field-input'); name.value = control.name; name.setAttribute('aria-label', '필수 컨트롤 이름');
      type.setAttribute('aria-label', '필수 컨트롤 종류');
      name.addEventListener('change', () => {
        const value = name.value.trim();
        if (!ID.test(value) || file.guiForm.controls.some(c => c !== control && c.name === value)) { toast('올바른 고유 컨트롤 이름을 입력하세요.', 'error'); name.value = control.name; return; }
        const old = control.name; control.name = value;
        for (const test of problem.tests || []) if (test.type === 'gui' && (test.form === className || test.form === className.split('.').pop())) for (const step of test.steps) if (step.target === old) step.target = value;
        save(file.guiForm.controls);
      });
      type.addEventListener('change', () => { control.type = type.value; save(file.guiForm.controls); });
      row.append(type, name, iconButton('trash', '필수 컨트롤 삭제', async () => {
        const used = problem.tests?.some(t => t.type === 'gui' && (t.form === className || t.form === className.split('.').pop()) && t.steps.some(s => s.target === control.name));
        if (used) { toast('이 컨트롤을 사용하는 화면 테스트를 먼저 변경하세요.', 'error'); return; }
        if (!await confirmAction('필수 컨트롤을 삭제할까요?', '삭제')) return;
        save(file.guiForm.controls.filter(c => c !== control)); draw();
      }));
      list.append(row);
    }
    const add = el('div', 'row-buttons'), type = selectField(CONTROL_TYPES.map(t => [t,t]), 'Button'), name = el('input', 'field-input');
    name.placeholder = '예: btnSubmit'; name.setAttribute('aria-label', '추가할 컨트롤 이름');
    type.setAttribute('aria-label', '추가할 컨트롤 종류');
    add.append(type, name, action('컨트롤 추가', () => {
      const value = name.value.trim(), controls = file.guiForm?.controls || [];
      if (!ID.test(value) || controls.some(c => c.name === value) || controls.length >= 100) { toast('고유한 컨트롤 이름을 입력하세요. 최대 100개입니다.', 'error'); return; }
      save([...controls, { name: value, type: type.value }]); draw();
    }, 'button subtle compact', 'plus'));
    list.append(add);
  }
  draw(); host.append(section);
}
function compatible(type, action) {
  if (action === 'count') return ['ComboBox','ListBox','CheckedListBox','DataGridView','ListView'].includes(type);
  if (action === 'set') return ['TextBox','RichTextBox','MaskedTextBox','ComboBox','ListBox','CheckedListBox','CheckBox','RadioButton','NumericUpDown','DateTimePicker','DataGridView'].includes(type);
  return true;
}

/**
 * @param host     the test card
 * @param test     { form, steps: [{ action, target, value }], database? }
 * @param changed  called after every edit (the caller bumps the grading version)
 */
export function renderGuiScenarioEditor(host, test, { changed, language, usesDb, problem }) {
  test.steps ||= [];
  let forms = language === 'csharp' ? guiForms(problem) : [];
  const choices = [['', '폼 클래스 선택'], ...forms.map(f => [f.className, f.className])];
  if (test.form && !choices.some(c => c[0] === test.form)) choices.push([test.form, test.form + ' (기존 설정)']);
  const form = language === 'csharp' ? { wrap: el('label', 'field'), input: selectField(choices, test.form || '') } : labeled('창 클래스 (예: MemberFrame, view.MainFrame)', test.form || '');
  if (language === 'csharp') form.wrap.append(el('span', 'field-label', '폼 클래스'), form.input);
  form.input.spellcheck = false;
  form.input.addEventListener(language === 'csharp' ? 'change' : 'input', () => {
    test.form = form.input.value.trim();
    if (language === 'csharp') {
      const selected = guiForms(problem).find(f => f.className === test.form);
      if (selected && !selected.file.guiForm) selected.file.guiForm = { className: selected.className, controls: [] };
      for (const step of test.steps) if (needsTarget(step.action) && step.action !== 'formOpen' && !selected?.file.guiForm?.controls.some(c => c.name === step.target)) step.target = '';
    }
    changed(); draw();
  });
  host.append(el('p', 'small-muted', `채점할 때 이 ${language === 'csharp' ? '폼' : '창'}을 바로 열고 아래 단계를 차례로 실행합니다. 컨트롤은 명세의 변수 이름(${language === 'csharp' ? 'Name' : '필드 이름'})으로 찾고, "텍스트:등록"처럼 쓰면 글자로 찾습니다. 메시지 상자는 자동으로 닫습니다.`), form.wrap);
  const table = el('div', 'gui-steps');
  host.append(table);
  function draw() {
    forms = language === 'csharp' ? guiForms(problem) : [];
    if (language === 'csharp') {
      const entries = [['', '폼 클래스 선택'], ...forms.map(f => [f.className, f.className])];
      if (test.form && !entries.some(c => c[0] === test.form)) entries.push([test.form, test.form + ' (기존 설정)']);
      clear(form.input);
      for (const [v, label] of entries) { const o = el('option', '', label); o.value = v; form.input.append(o); }
      form.input.value = test.form || '';
    }
    clear(table);
    const head = el('div', 'gui-step gui-step-head');
    head.append(el('span', '', '#'), el('span', '', '동작'), el('span', '', '컨트롤'), el('span', '', '값 · 기대값'), el('span', '', ''));
    table.append(head);
    test.steps.forEach((step, index) => {
      const row = el('div', 'gui-step');
      const kind = el('select', 'field-input'); kind.setAttribute('aria-label', `${index + 1}단계 동작`);
      for (const [value, label, hint] of GUI_ACTIONS) { const o = el('option', '', label); o.value = value; o.title = hint; kind.append(o); }
      kind.value = step.action;
      kind.title = GUI_ACTIONS.find(a => a[0] === step.action)?.[2] || '';
      const selected = forms.find(f => f.className === test.form || f.className.split('.').pop() === test.form);
      const controls = selected?.controls || [];
      const candidates = step.action === 'formOpen' ? [['', '폼 선택'], ...forms.map(f => [f.className,f.className])] : [['', '컨트롤 선택'], ...controls.filter(c => compatible(c.type, step.action)).map(c => [c.name, c.name + ' (' + c.type + ')'])];
      if (step.target && !candidates.some(c => c[0] === step.target)) candidates.push([step.target, step.target + ' (기존 설정)']);
      const target = language === 'csharp' ? selectField(candidates, step.target || '') : el('input', 'field-input code-input');
      target.value = step.target || ''; target.placeholder = needsTarget(step.action) ? 'txtName' : '(없음)'; target.disabled = !needsTarget(step.action);
      target.spellcheck = false; target.setAttribute('aria-label', (index + 1) + '단계 컨트롤');
      const replies = [['', '기본 응답'], ['예', '예'], ['아니요', '아니요'], ['확인', '확인'], ['취소', '취소'], ...(language === 'csharp' ? [['retry','다시 시도'],['abort','중단'],['ignore','무시']] : [])];
      if (step.action === 'answer' && step.value && !replies.some(c => c[0] === step.value)) replies.push([step.value, step.value + ' (기존 응답)']);
      const value = step.action === 'answer' && language === 'csharp' ? selectField(replies, step.value || '') : ['enabled','visible','formOpen'].includes(step.action) ? selectField([['true','예'],['false','아니요']], step.value || 'true') : step.action === 'key' ? selectField(['ENTER','TAB','ESCAPE','SPACE','UP','DOWN','LEFT','RIGHT','DELETE','BACK_SPACE'].map(k => [k,k]), step.value || 'ENTER') : el('textarea', 'field-input code-input gui-step-value');
      if (value.tagName === 'TEXTAREA') value.rows = Math.min(6, Math.max(1, (step.value || '').split('\n').length));
      value.value = step.value || (['enabled','visible','formOpen'].includes(step.action) ? 'true' : step.action === 'key' ? 'ENTER' : ''); value.disabled = !needsValue(step.action); value.spellcheck = false; value.setAttribute('aria-label', (index + 1) + '단계 값');
      value.placeholder = { set: '홍길동', read: '회원 수: 2', message: '등록되었습니다', answer: '예' }[step.action] || '';
      kind.addEventListener('change', () => { step.action = kind.value; if (!needsTarget(step.action)) step.target = ''; if (!needsValue(step.action)) step.value = ''; else if (['enabled','visible','formOpen'].includes(step.action)) step.value = 'true'; else if (step.action === 'key') step.value = 'ENTER'; else if (step.action === 'wait') step.value = '500'; changed(); draw(); });
      target.addEventListener(target.tagName === 'SELECT' ? 'change' : 'input', () => { step.target = target.value; changed(); });
      value.addEventListener(value.tagName === 'SELECT' ? 'change' : 'input', () => { step.value = value.value; if (value.tagName === 'TEXTAREA') value.rows = Math.min(6, Math.max(1, value.value.split('\n').length)); changed(); });
      const tools = el('span', 'gui-step-tools');
      const move = (delta, icon, label) => {
        const to = index + delta;
        const button = iconButton(icon, `${index + 1}단계 ${label}`, () => { [test.steps[index], test.steps[to]] = [test.steps[to], test.steps[index]]; changed(); draw(); });
        button.disabled = to < 0 || to >= test.steps.length;
        return button;
      };
      tools.append(move(-1, 'up', '위로 이동'), move(1, 'down', '아래로 이동'),
        iconButton('trash', `${index + 1}단계 삭제`, () => { test.steps.splice(index, 1); changed(); draw(); }));
      row.append(el('span', 'gui-step-index', String(index + 1)), kind, target, value, tools);
      table.append(row);
    });
    const add = action('단계 추가', () => {
      if (test.steps.length >= 100) { toast('단계는 100개까지입니다.', 'error'); return; }
      const last = test.steps[test.steps.length - 1];
      test.steps.push({ action: last?.action === 'set' ? 'click' : last?.action === 'click' ? 'message' : 'set', target: '', value: '' }); changed(); draw();
    }, 'button subtle compact', 'plus');
    table.append(add);
  }
  draw();
  host.refreshGuiScenario = draw;
  if (usesDb) {
    const query = labeled('DB 검사 쿼리 (시나리오가 끝난 뒤 확인할 SELECT · 선택)', test.database?.query || '', true);
    const expected = labeled('기대 결과 (SSMS·Workbench 결과 표를 복사해 붙여넣기)', test.database?.expected || '', true);
    for (const f of [query, expected]) { f.input.spellcheck = false; f.input.classList.add('code-input'); }
    const sync = () => { if (query.input.value.trim()) test.database = { query: query.input.value, expected: expected.input.value }; else delete test.database; changed(); };
    query.input.addEventListener('input', sync); expected.input.addEventListener('input', sync);
    host.append(query.wrap, expected.wrap);
  }
}

/** Result lines of a GUI scenario test (student [정답 확인] and the teacher's check). */
export function describeGuiResult(gui) {
  const label = Object.fromEntries(GUI_ACTIONS.map(([value, text]) => [value, text]));
  const lines = [];
  if (gui.error) lines.push(gui.error);
  gui.steps.forEach((step, i) => {
    const what = [step.target, step.action === 'click' ? '' : step.value].filter(Boolean).join(': ');
    lines.push(`  ${i + 1}. ${step.passed ? '통과' : '미통과'} · ${label[step.action] || step.action}${what ? ` ${what.replaceAll('\n', ' / ').replaceAll('\t', ' | ')}` : ''}${step.message ? ` — ${step.message}` : ''}`);
    if (!step.passed && step.actual && step.action === 'read' && step.actual.includes('\n')) lines.push(`     실제 표:\n${step.actual.split('\n').map(l => `       ${l}`).join('\n')}`);
  });
  return lines.join('\n');
}

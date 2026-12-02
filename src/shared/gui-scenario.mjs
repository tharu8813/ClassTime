import { el, action, iconButton, labeled, clear, toast } from './dom.mjs';

// C6: the teacher's GUI scenario table (core/external-ide/gui-harness.cjs) — no test code to write.
export const GUI_ACTIONS = [
  ['set', '입력·선택', '텍스트 상자에 입력, 콤보·목록 항목 선택, 체크(예/아니오), 표 행 선택(1부터)'],
  ['click', '클릭', '버튼·메뉴를 누릅니다'],
  ['read', '값 확인', '컨트롤 값이 같아야 합니다. 표(JTable·DataGridView)는 결과 표를 붙여 넣습니다'],
  ['message', '메시지 확인', '직전 메시지 확인 이후에 뜬 메시지 상자에 이 글자가 들어 있어야 합니다'],
  ['answer', '대화 상자 응답', '이후 메시지 상자에 누를 버튼(예/아니오/확인/취소) 또는 입력 상자에 넣을 글자']
];
const needsTarget = action => !['message', 'answer'].includes(action);

/**
 * @param host     the test card
 * @param test     { form, steps: [{ action, target, value }], database? }
 * @param changed  called after every edit (the caller bumps the grading version)
 */
export function renderGuiScenarioEditor(host, test, { changed, language, usesDb }) {
  test.steps ||= [];
  const form = labeled(language === 'csharp' ? '폼 클래스 (예: Form1, 회원관리.MemberForm)' : '창 클래스 (예: MemberFrame, view.MainFrame)', test.form || '');
  form.input.spellcheck = false;
  form.input.addEventListener('input', () => { test.form = form.input.value.trim(); changed(); });
  host.append(el('p', 'small-muted', `채점할 때 이 ${language === 'csharp' ? '폼' : '창'}을 바로 열고 아래 단계를 차례로 실행합니다. 컨트롤은 명세의 변수 이름(${language === 'csharp' ? 'Name' : '필드 이름'})으로 찾고, "텍스트:등록"처럼 쓰면 글자로 찾습니다. 메시지 상자는 자동으로 닫습니다.`), form.wrap);
  const table = el('div', 'gui-steps');
  host.append(table);
  function draw() {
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
      const target = el('input', 'field-input code-input'); target.value = step.target || ''; target.placeholder = needsTarget(step.action) ? 'txtName' : '(없음)'; target.disabled = !needsTarget(step.action);
      target.spellcheck = false; target.setAttribute('aria-label', `${index + 1}단계 컨트롤`);
      const value = el('textarea', 'field-input code-input gui-step-value'); value.rows = Math.min(6, Math.max(1, (step.value || '').split('\n').length));
      value.value = step.value || ''; value.disabled = step.action === 'click'; value.spellcheck = false; value.setAttribute('aria-label', `${index + 1}단계 값`);
      value.placeholder = { set: '홍길동', read: '회원 수: 2', message: '등록되었습니다', answer: '예' }[step.action] || '';
      kind.addEventListener('change', () => { step.action = kind.value; if (!needsTarget(step.action)) step.target = ''; if (step.action === 'click') step.value = ''; changed(); draw(); });
      target.addEventListener('input', () => { step.target = target.value; changed(); });
      value.addEventListener('input', () => { step.value = value.value; value.rows = Math.min(6, Math.max(1, value.value.split('\n').length)); changed(); });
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

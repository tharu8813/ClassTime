import { bindContextMenu, textMenuActions } from './context-menu.mjs';
// 객관식 · 빈칸 채우기 · 단답형 problems (core/quiz.cjs): the teacher's answer editor and the student's
// answer form. The student's answer is the JSON { values: [...] } kept in the problem's answer file.
import { el, action, labeled, iconButton } from './dom.mjs';
import { renderMarkdown } from './markdown.mjs';

export const QUIZ_TYPES = ['choice', 'blank', 'short', 'theory'];
export const QUIZ_LABEL = { choice: '객관식', blank: '빈칸 채우기', short: '단답형', theory: '이론' };
export const isQuiz = problem => QUIZ_TYPES.includes(problem?.type);
export function problemFormat(problem) {
  const kind = isQuiz(problem) ? problem.type : 'code';
  const icon = { code: 'code', choice: 'quizChoice', blank: 'quizBlank', short: 'quizShort', theory: 'book' }[kind];
  return { kind, icon, label: QUIZ_LABEL[kind] || '코드 문제' };
}
export const answerFileId = problem => `answer.${problem.id}`;
const BLANK = /\{\{([^{}]*)\}\}/g;

/**
 * A new quiz of the given type with a small example the teacher edits. 객관식 starts empty: "보기 1" as the
 * saved answer would count as ready and could be published without the teacher ever opening the answer tab.
 */
export function newQuiz(type) {
  if (type === 'theory') return {};
  const id = () => `o${Math.random().toString(36).slice(2, 10)}`;
  if (type === 'choice') return { multiple: false, shuffle: false, options: [
    { id: id(), text: '', correct: false }, { id: id(), text: '', correct: false },
    { id: id(), text: '', correct: false }, { id: id(), text: '', correct: false }] };
  if (type === 'blank') return { template: 'int total = {{}};\nfor (int i = 1; i {{}} 10; i++) total += i;', code: true, caseSensitive: false,
    blanks: [{ answers: ['0'] }, { answers: ['<='] }] };
  return { answers: [''], caseSensitive: false, multiline: false };
}

/** "{{정답|별해}}" inline ⇄ template "{{}}" + blanks (the stored form, core/quiz.cjs). */
export function parseBlankSource(source) {
  const blanks = [];
  const template = String(source).replace(BLANK, (_, inner) => { blanks.push({ answers: inner.split('|').map(a => a.trim()).filter(Boolean) }); return '{{}}'; });
  return { template, blanks };
}
export function blankSource(quiz) {
  let index = 0;
  return String(quiz.template || '').replace(BLANK, () => `{{${(quiz.blanks?.[index++]?.answers || []).join('|')}}}`);
}

/** Why the quiz is not ready yet (same rules as core/quiz.cjs quizIssue), or ''. */
export function quizIssue(problem) {
  const quiz = problem.quiz || {};
  if (problem.type === 'choice') {
    const options = quiz.options || [], correct = options.filter(o => o.correct).length;
    if (options.length < 2) return '객관식 보기를 2개 이상 넣으세요.';
    if (options.some(o => !String(o.text || '').trim())) return '내용이 빈 객관식 보기가 있습니다.';
    if (!quiz.sealed && !correct) return '객관식 정답을 하나 이상 고르세요.';
    if (!quiz.sealed && !quiz.multiple && correct > 1) return '정답이 여러 개면 [복수 정답 허용]을 켜세요.';
  }
  if (problem.type === 'blank') {
    if (!(quiz.blanks || []).length) return '본문에 {{정답}} 형식으로 빈칸을 하나 이상 넣으세요.';
    const empty = quiz.blanks.findIndex(b => !(b.answers || b.keys || []).length);
    if (empty >= 0) return `${empty + 1}번 빈칸의 정답을 입력하세요.`;
  }
  if (problem.type === 'short' && !(quiz.answers || quiz.keys || []).filter(a => String(a).trim()).length) return '단답형 정답을 하나 이상 입력하세요.';
  return '';
}

export function parseAnswer(content) {
  try { const parsed = JSON.parse(content); return Array.isArray(parsed?.values) ? parsed.values.map(v => typeof v === 'string' ? v : '') : []; }
  catch { return []; }
}
export const answerContent = values => JSON.stringify({ values });

/** One-text summary of a quiz check result for the 테스트 panel. */
export function describeQuiz(result) {
  if (!result) return '';
  if (result.error && !result.details?.length) return `확인하지 못했습니다: ${result.error}`;
  const lines = [result.passed ? '✔ 정답입니다.' : '✘ 아직 정답이 아닙니다.'];
  if (Number.isFinite(result.score)) lines.push(`점수: ${result.score}점`);
  if (result.quiz) lines.push(`맞힌 항목: ${result.quiz.correct} / ${result.quiz.total}`);
  for (const detail of result.details || []) if (detail.stage === 'answer') lines.push(`${detail.passed ? '✔' : '✘'} ${detail.label}${detail.stderr ? ` · ${detail.stderr}` : ''}`);
  return lines.join('\n');
}

// Same order on every render for one student, different between students (seeded by the file/profile).
function shuffled(options, seed) {
  const hash = text => { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.codePointAt(0), 16777619) >>> 0; return h; };
  return [...options].sort((a, b) => hash(`${seed}:${a.id}`) - hash(`${seed}:${b.id}`));
}

/** The problem statement shown above the student's answer form. */
export function renderQuizStatement(host, problem) {
  const describe = el('aside', 'workbench-description quiz-statement');
  bindContextMenu(describe, () => textMenuActions(describe, '문제 설명 복사'));
  describe.setAttribute('aria-label', '문제 설명');
  const heading = el('header', 'statement-header');
  heading.append(el('div', 'statement-label', `문제 설명 · ${QUIZ_LABEL[problem.type] || ''}`), el('h2', '', problem.title || '문제'));
  const difficulty = { beginner: '기초', intermediate: '중급', advanced: '고급' }[problem.difficulty];
  if (difficulty) heading.append(el('p', 'statement-difficulty', difficulty));
  describe.append(heading);
  if (problem.learningObjectives) {
    const objectives = el('section', 'statement-objectives');
    objectives.append(el('h3', '', '학습 목표'), el('p', 'markdown-line', problem.learningObjectives));
    describe.append(objectives);
  }
  const content = el('div', 'statement-text');
  if (problem.description?.trim()) renderMarkdown(content, problem.description);
  else content.append(el('p', 'small-muted', '작성된 문제 설명이 없습니다.'));
  describe.append(content);
  if (problem.hint) {
    const hint = el('details', 'hint');
    hint.append(el('summary', '', '힌트 보기'), el('p', '', problem.hint));
    describe.append(hint);
  }
  host.append(describe);
  return describe;
}

/**
 * The student's answer form. onChange(values) fires on every edit; onCheck runs [정답 확인].
 * Returns { values() }.
 */
export function renderQuizSolver(host, problem, { values = [], onChange = () => {}, onCheck = null, disabled = false, seed = '', checkLabel = '정답 확인' } = {}) {
  const quiz = problem.quiz || {}, state = [...values];
  const box = el('section', `quiz-solver quiz-${problem.type}`);
  const emit = () => onChange([...state]);
  if (problem.type === 'choice') {
    const list = el('div', 'quiz-options');
    list.setAttribute('role', quiz.multiple ? 'group' : 'radiogroup');
    list.setAttribute('aria-label', quiz.multiple ? '보기 (여러 개 고를 수 있음)' : '보기 (하나만 고름)');
    box.append(el('p', 'small-muted quiz-instruction', quiz.multiple ? '알맞은 답을 모두 고르세요.' : '알맞은 답을 하나 고르세요.'));
    const options = quiz.shuffle ? shuffled(quiz.options || [], `${seed}:${problem.id}`) : (quiz.options || []);
    const inputs = [];
    options.forEach((option, index) => {
      const row = el('label', 'quiz-option'), input = el('input', 'quiz-option-input');
      input.type = quiz.multiple ? 'checkbox' : 'radio'; input.name = `quiz-${problem.id}`; input.value = option.id;
      input.checked = state.includes(option.id); input.disabled = disabled;
      row.classList?.toggle?.('selected', input.checked);
      input.addEventListener('change', () => {
        if (quiz.multiple) {
          const at = state.indexOf(option.id);
          if (input.checked && at < 0) state.push(option.id); else if (!input.checked && at >= 0) state.splice(at, 1);
        } else { state.length = 0; if (input.checked) state.push(option.id); }
        for (const item of inputs) { if (!quiz.multiple && item.input !== input) item.input.checked = false; item.row.classList?.toggle?.('selected', item.input.checked); }
        emit();
      });
      inputs.push({ input, row });
      row.append(input, el('span', 'quiz-option-mark', String.fromCharCode(9312 + index)), el('span', 'quiz-option-text', option.text));
      list.append(row);
    });
    box.append(list);
  } else if (problem.type === 'blank') {
    box.append(el('p', 'small-muted quiz-instruction', '빈칸에 알맞은 답을 입력하세요.'));
    const body = el(quiz.code ? 'pre' : 'div', quiz.code ? 'quiz-template code' : 'quiz-template');
    const parts = String(quiz.template || '').split('{{}}');
    parts.forEach((part, index) => {
      if (part) body.append(el('span', '', part));
      if (index === parts.length - 1) return;
      const input = el('input', 'quiz-blank'); input.type = 'text'; input.value = state[index] || ''; input.disabled = disabled;
      input.setAttribute('aria-label', `${index + 1}번 빈칸`); input.placeholder = String(index + 1);
      input.spellcheck = false; input.autocomplete = 'off';
      const fit = () => { input.size = Math.max(4, Math.min(40, (input.value || '').length + 2)); };
      fit();
      input.addEventListener('input', () => { while (state.length <= index) state.push(''); state[index] = input.value; fit(); emit(); });
      body.append(input);
    });
    box.append(body);
  } else {
    const field = labeled('답', state[0] || '', quiz.multiline === true);
    field.wrap.classList?.add('quiz-short');
    field.input.disabled = disabled; field.input.spellcheck = false;
    field.input.addEventListener('input', () => { state[0] = field.input.value; state.length = 1; emit(); });
    box.append(field.wrap);
  }
  let checkButton = null;
  if (onCheck) {
    const foot = el('div', 'row-buttons quiz-foot');
    const check = action(checkLabel, onCheck, 'button green quiz-check', 'checkCircle');
    check.disabled = disabled;
    checkButton = check;
    foot.append(check); box.append(foot);
  }
  host.append(box);
  return { values: () => [...state], element: box, checkButton };
}

/**
 * The teacher's answer editor for a quiz problem. changed() saves; check(values) grades in the main
 * process (workspace:execute) for the preview at the bottom.
 */
export function renderQuizEditor(host, problem, { changed, check = null, card }) {
  problem.quiz ||= newQuiz(problem.type);
  const quiz = problem.quiz;
  let redraw = null, redrawTimer = null;
  const bump = () => {
    problem.gradingVersion = (problem.gradingVersion || 1) + 1; changed(); refreshIssue();
    clearTimeout(redrawTimer); if (redraw) redrawTimer = setTimeout(redraw, 300);
  };
  const issueNote = el('p', 'warning-note quiz-issue');
  const refreshIssue = () => { const issue = quizIssue(problem); issueNote.textContent = issue; issueNote.hidden = !issue; };
  const toggle = (label, key, title) => {
    const field = labeled(label); field.input.type = 'checkbox'; field.input.checked = quiz[key] === true;
    field.wrap.classList?.add('checkbox-field'); if (title) field.wrap.title = title;
    field.input.addEventListener('change', () => { quiz[key] = field.input.checked; bump(); });
    return field.wrap;
  };
  if (problem.type === 'choice') {
    const box = card('객관식 보기', '정답인 보기에 표시하세요. 학생은 보기를 골라 [정답 확인]을 누릅니다.', 'quiz-editor');
    const options = el('div', 'quiz-option-editor');
    const draw = () => {
      options.replaceChildren();
      quiz.options.forEach((option, index) => {
        const row = el('div', 'quiz-option-row');
        const correct = el('input', 'quiz-correct'); correct.type = quiz.multiple ? 'checkbox' : 'radio'; correct.name = `correct-${problem.id}`;
        correct.checked = option.correct === true; correct.setAttribute('aria-label', `${index + 1}번 보기를 정답으로`);
        correct.title = '정답';
        correct.addEventListener('change', () => {
          if (!quiz.multiple) for (const other of quiz.options) other.correct = false;
          option.correct = correct.checked; bump(); if (!quiz.multiple) draw();
        });
        const text = el('input', 'field-input quiz-option-text-input'); text.value = option.text; text.maxLength = 2000;
        text.setAttribute('aria-label', `${index + 1}번 보기 내용`); text.placeholder = `${index + 1}번 보기`;
        text.addEventListener('input', () => { option.text = text.value; bump(); });
        const move = offset => { const to = index + offset; if (to < 0 || to >= quiz.options.length) return; quiz.options.splice(index, 1); quiz.options.splice(to, 0, option); bump(); draw(); };
        const up = iconButton('up', '보기 위로 이동', () => move(-1)), down = iconButton('down', '보기 아래로 이동', () => move(1));
        up.disabled = index === 0; down.disabled = index === quiz.options.length - 1;
        const remove = action('보기 삭제', () => { quiz.options.splice(quiz.options.indexOf(option), 1); bump(); draw(); }, 'button subtle compact danger-text', 'trash');
        row.append(correct, el('span', 'quiz-option-mark', String.fromCharCode(9312 + index)), text, up, down, remove);
        options.append(row);
      });
      add.disabled = quiz.options.length >= 20;
    };
    const add = action('보기 추가', () => { quiz.options.push({ id: `o${Math.random().toString(36).slice(2, 10)}`, text: '', correct: false }); bump(); draw(); }, 'button subtle compact', 'plus');
    const multiple = labeled('복수 정답 허용'); multiple.input.type = 'checkbox'; multiple.input.checked = quiz.multiple === true; multiple.wrap.classList?.add('checkbox-field');
    multiple.wrap.title = '정답 보기를 모두 고르고 다른 보기는 고르지 않아야 정답입니다.';
    multiple.input.addEventListener('change', () => { quiz.multiple = multiple.input.checked; bump(); draw(); });
    const options2 = el('div', 'row-buttons quiz-flags');
    options2.append(multiple.wrap, toggle('학생마다 보기 순서 섞기', 'shuffle'));
    box.append(options2, options, add, issueNote);
    draw();
  } else if (problem.type === 'blank') {
    const box = card('빈칸 본문과 정답', '빈칸 자리에 {{정답}}을 쓰세요. 정답이 여러 개면 {{정답|별해}}처럼 | 로 나눕니다. 학생에게는 빈칸만 보입니다.', 'quiz-editor');
    const source = labeled('본문 ({{정답}} = 빈칸)', blankSource(quiz), true);
    source.input.rows = 8; source.input.spellcheck = false; source.input.maxLength = 20000;
    source.input.classList?.add('code-input');
    const list = el('ol', 'quiz-blank-list');
    const drawList = () => {
      list.replaceChildren();
      quiz.blanks.forEach((blank, index) => list.append(el('li', blank.answers.length ? '' : 'warn', `${index + 1}번 빈칸 · ${blank.answers.length ? blank.answers.join(' 또는 ') : '정답 없음'}`)));
      if (!quiz.blanks.length) list.append(el('li', 'warn', '아직 빈칸이 없습니다.'));
    };
    source.input.addEventListener('input', () => { Object.assign(quiz, parseBlankSource(source.input.value)); drawList(); bump(); });
    const flags = el('div', 'row-buttons quiz-flags');
    flags.append(toggle('코드로 표시 (고정폭 글꼴)', 'code'), toggle('대소문자 구분', 'caseSensitive', '끄면 영문 대소문자를 가리지 않습니다. 앞뒤 공백과 연속 공백은 늘 무시합니다.'));
    box.append(source.wrap, flags, el('h4', '', '빈칸 정답'), list, issueNote);
    drawList();
  } else {
    const box = card('단답형 정답', '인정할 답을 한 줄에 하나씩 입력하세요. 앞뒤 공백과 연속 공백은 무시합니다.', 'quiz-editor');
    const answers = labeled('정답 (한 줄에 하나)', (quiz.answers || []).join('\n'), true);
    answers.input.rows = 4; answers.input.spellcheck = false;
    answers.input.addEventListener('input', () => { quiz.answers = answers.input.value.split(/\r?\n/).map(a => a.trim()).filter(Boolean); bump(); });
    const flags = el('div', 'row-buttons quiz-flags');
    flags.append(toggle('대소문자 구분', 'caseSensitive'), toggle('여러 줄 답 입력란', 'multiline'));
    box.append(answers.wrap, flags, issueNote);
  }
  refreshIssue();
  if (check) {
    const preview = card('학생 화면 미리 보기', '답을 넣고 [정답 확인]을 눌러 채점을 시험해 보세요. 성적에는 반영되지 않습니다.', 'quiz-preview');
    const slot = el('div', 'quiz-preview-slot'), output = el('pre', 'terminal quiz-result', '');
    output.hidden = true;
    let solver;
    const draw = () => {
      slot.replaceChildren(); output.hidden = true;
      solver = renderQuizSolver(slot, problem, { onCheck: async () => {
        const result = await check(solver.values());
        output.hidden = false; output.textContent = describeQuiz(result);
      }, checkLabel: '미리 정답 확인' });
    };
    preview.append(slot, output);
    draw(); redraw = draw;
    return { redrawPreview: draw };
  }
  return { redrawPreview: () => {} };
}

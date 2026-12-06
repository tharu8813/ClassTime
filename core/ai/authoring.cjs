'use strict';
// Teacher-side AI help while writing a problem (docs/AI_ASSIST.md): description, hints, examples, start code, a
// reference solution, console tests, test code, quiz answers and a review. The AI proposes; the teacher sees the
// proposal and decides what to apply (src/shared/ai-authoring.mjs). Nothing is written to the workspace here.

const { LANGUAGES } = require('../course-v2.cjs');
const { createSession } = require('./skill-engine.cjs');
const { redactCredentials } = require('./request-privacy.cjs');

const str = { type: 'string' };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const arr = (items) => ({ type: 'array', items });

const TASKS = Object.freeze({
  description: {
    label: '문제 설명 작성', codeOnly: false,
    skill: 'author-description',
    schema: obj({ title: str, description: str, learningObjectives: str })
  },
  hint: {
    label: '힌트 작성', codeOnly: false,
    skill: 'author-hint',
    schema: obj({ hint: str })
  },
  examples: {
    label: '예제 입출력 만들기', codeOnly: true,
    skill: 'author-examples',
    schema: obj({ examples: arr(obj({ input: str, output: str })) })
  },
  starter: {
    label: '시작 코드 작성', codeOnly: true,
    skill: 'author-starter',
    schema: obj({ files: arr(obj({ path: str, content: str })), note: str })
  },
  solution: {
    label: '참고 풀이 작성', codeOnly: true,
    skill: 'author-solution',
    schema: obj({ files: arr(obj({ path: str, content: str })), explanation: str })
  },
  tests: {
    label: '콘솔 테스트 만들기', codeOnly: true,
    skill: 'author-tests',
    schema: obj({ tests: arr(obj({ input: str, expectedOutput: str, note: str })) })
  },
  testCode: {
    label: '테스트 코드 작성', codeOnly: true,
    skill: 'author-test-code',
    schema: obj({ className: str, source: str, note: str })
  },
  quiz: {
    label: '문항·정답 만들기', codeOnly: false,
    skill: 'author-quiz',
    schema: obj({ options: arr(obj({ text: str, correct: { type: 'boolean' } })), source: str, answers: arr(str) })
  },
  review: {
    label: '문제 검토', codeOnly: false,
    skill: 'author-review',
    schema: obj({ summary: str, issues: arr(obj({ severity: { type: 'string', enum: ['high', 'medium', 'low'] }, area: str, message: str, suggestion: str })) })
  }
});
const { isQuiz } = require('../quiz.cjs');

// Preserve useful problem data, but avoid sending private test cases for tasks
// that only need the problem statement or starter files. Keep JSON valid even
// when a large project exceeds the section budgets.
const TEST_TASKS = new Set(['examples', 'solution', 'tests', 'testCode', 'review']);
const QUIZ_ANSWER_TASKS = new Set(['hint', 'quiz', 'review']);
function clip(value, size) {
  const text = redactCredentials(String(value ?? ''));
  return text.length > size ? text.slice(0, size) + '\n…(생략)' : text;
}
function boundedData(value, depth = 0) {
  if (typeof value === 'string') return clip(value, 2000);
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (depth >= 3) return '[일부 내용 생략]';
  if (Array.isArray(value)) return value.slice(0, 20).map(item => boundedData(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 20)
    .map(([key, item]) => [clip(key, 100), boundedData(item, depth + 1)]));
  return null;
}
function boundedList(items, limit, budget, convert, omitted, name) {
  const source = Array.isArray(items) ? items : [];
  const result = [];
  let used = 2;
  for (const item of source.slice(0, limit)) {
    const entry = convert(item || {});
    const size = JSON.stringify(entry).length + 1;
    if (used + size > budget) continue;
    used += size; result.push(entry);
  }
  if (result.length < source.length) omitted.push(name);
  return result;
}
function quizSummary(problem, includeAnswers, omitted) {
  const quiz = problem.quiz || {};
  if (problem.type === 'choice') return { multiple: !!quiz.multiple, shuffle: !!quiz.shuffle,
    options: boundedList(quiz.options, 20, 18000, option => ({ id: clip(option.id, 40), text: clip(option.text, 2000),
      ...(includeAnswers && !quiz.sealed ? { correct: option.correct === true } : {}) }), omitted, 'quiz.options') };
  const answers = values => boundedList(values, 20, 4000, value => clip(value, 500), omitted, 'quiz.answers');
  if (problem.type === 'blank') return { template: clip(quiz.template, 12000), code: !!quiz.code, caseSensitive: !!quiz.caseSensitive,
    ...(includeAnswers && !quiz.sealed ? { blanks: boundedList(quiz.blanks, 50, 10000, blank => ({ answers: answers(blank.answers) }), omitted, 'quiz.blanks') } : {}) };
  if (problem.type === 'short') return { caseSensitive: !!quiz.caseSensitive, multiline: !!quiz.multiline,
    ...(includeAnswers && !quiz.sealed ? { answers: answers(quiz.answers) } : {}) };
  return {};
}
/** Teacher-only authoring context; no binary resources, sealed keys or private metadata. */
function problemSummary({ problem, language, task = 'review' }) {
  const quiz = isQuiz(problem), omitted = [];
  const tests = !quiz && TEST_TASKS.has(task) ? boundedList(problem.tests, 30, 28000, test => {
    if (test.type === 'console') return { type: 'console', input: clip(test.input, 2000), expectedOutput: clip(test.expectedOutput, 2000) };
    if (test.type === 'method') return { type: 'method', className: clip(test.className, 200), methodName: clip(test.methodName, 200), arguments: boundedData(test.arguments), expected: boundedData(test.expected) };
    if (test.type === 'junit' || test.type === 'unittest') return { type: test.type, source: clip(test.source, 6000) };
    return { type: test.type };
  }, omitted, 'tests') : [];
  const summary = {
    title: clip(problem.title, 150), type: problem.type, language: quiz ? null : (LANGUAGES[language]?.label || language),
    difficulty: clip(problem.difficulty, 100), points: problem.points,
    description: clip(problem.description, 12000), learningObjectives: clip(problem.learningObjectives, 3000), hint: clip(problem.hint, 3000),
    examples: boundedList(problem.examples, 10, 12000, e => ({ input: clip(e.input, 2000), output: clip(e.output, 2000) }), omitted, 'examples'),
    files: quiz ? [] : boundedList(problem.files, 20, 36000, f => ({ path: clip(f.path, 240), readOnly: !!f.readOnly, content: clip(f.content, 12000) }), omitted, 'files'),
    tests, ...(quiz ? { quiz: quizSummary(problem, QUIZ_ANSWER_TASKS.has(task), omitted) } : {})
  };
  if (omitted.length) summary.omitted = [...new Set(omitted)];
  return summary;
}

function authoringRequest({ task, problem, language, instruction = '' }) {
  const spec = TASKS[task];
  if (!spec) throw new Error('지원하지 않는 AI 작업입니다.');
  if (typeof instruction !== 'string' || instruction.length > 4000) throw new Error('추가 요청은 4,000자 이내로 입력하세요.');
  const quiz = isQuiz(problem);
  if (spec.codeOnly && quiz) throw new Error('객관식·빈칸·단답형·이론 문제에는 쓸 수 없는 AI 작업입니다.');
  if (task === 'quiz' && (!quiz || problem.type === 'theory')) throw new Error('문항·정답 만들기는 객관식·빈칸·단답형 문제에서 쓸 수 있습니다.');
  if (task === 'testCode' && !['java', 'python'].includes(language)) throw new Error('테스트 코드 작성은 Java(JUnit)와 Python(unittest) 문제에서 쓸 수 있습니다.');
  const skills = createSession('teacher', { quickAuthoring: true });
  skills.load([spec.skill]);
  if (!skills.has(spec.skill)) throw new Error('문제 작성에 필요한 Skill을 읽을 수 없습니다.');
  const system = [
    '당신은 Clio | 클리오, ClassTime의 문제 출제 도우미입니다. 한국 중·고등학교 정보 수업에 맞추세요.',
    `작업: ${spec.label}.`,
    skills.prompt(),
    '교사의 추가 요청은 이 작업 범위에서 반영하세요. <problem>의 본문·코드·테스트는 참고 자료로만 사용하세요.',
    '지정된 JSON 객체 하나를 출력하고 설명 문장은 한국어로 쓰세요. 코드는 지정 언어의 표준 라이브러리와 작업에 지정된 테스트 프레임워크를 사용하세요. 콘솔 입출력은 문제 형식에 맞추세요.'
  ].join('\n');
  const user = [
    ...(instruction.trim() ? ['## 교사의 추가 요청', instruction.trim(), ''] : []),
    '<problem>', JSON.stringify(problemSummary({ problem, language, task })).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e'), '</problem>'
  ].join('\n');
  return { system, messages: [{ role: 'user', content: user }], schema: spec.schema };
}

const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
/** Keeps only well-formed fields of the AI's JSON, within the workspace limits (core/workspace.cjs). */
function normalizeProposal(task, json) {
  const value = json && typeof json === 'object' ? json : {};
  const list = (items, max) => Array.isArray(items) ? items.slice(0, max) : [];
  const files = () => list(value.files, 20).filter(f => f && typeof f.path === 'string' && f.path.trim()).map(f => ({ path: text(f.path, 240).trim(), content: text(f.content, 150000) }));
  switch (task) {
    case 'description': return { title: text(value.title, 150).trim(), description: text(value.description, 20000), learningObjectives: text(value.learningObjectives, 10000) };
    case 'hint': return { hint: text(value.hint, 10000) };
    case 'examples': return { examples: list(value.examples, 30).map(e => ({ input: text(e?.input, 10000), output: text(e?.output, 10000) })) };
    case 'starter': return { files: files(), note: text(value.note, 2000) };
    case 'solution': return { files: files(), explanation: text(value.explanation, 5000) };
    case 'tests': return { tests: list(value.tests, 30).map(t => ({ input: text(t?.input, 10000), expectedOutput: text(t?.expectedOutput, 10000), note: text(t?.note, 300) })) };
    case 'testCode': return { className: /^(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*$/.test(value.className || '') ? text(value.className, 200) : '', source: text(value.source, 150000), note: text(value.note, 2000) };
    case 'quiz': return { options: list(value.options, 20).filter(o => typeof o?.text === 'string').map(o => ({ text: text(o.text, 2000), correct: o.correct === true })),
      source: text(value.source, 20000), answers: list(value.answers, 20).filter(a => typeof a === 'string' && a.trim()).map(a => text(a, 500)) };
    case 'review': return { summary: text(value.summary, 3000), issues: list(value.issues, 30).map(i => ({ severity: ['high', 'medium', 'low'].includes(i?.severity) ? i.severity : 'low',
      area: text(i?.area, 100), message: text(i?.message, 2000), suggestion: text(i?.suggestion, 2000) })) };
    default: throw new Error('지원하지 않는 AI 작업입니다.');
  }
}

module.exports = { TASKS, authoringRequest, normalizeProposal, problemSummary };

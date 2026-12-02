'use strict';
// Teacher-side AI help while writing a problem (docs/AI_ASSIST.md): description, hints, examples, start code, a
// reference solution, console tests, test code, quiz answers and a review. The AI proposes; the teacher sees the
// proposal and decides what to apply (src/shared/ai-authoring.mjs). Nothing is written to the workspace here.

const { LANGUAGES } = require('../course-v2.cjs');

const str = { type: 'string' };
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const arr = (items) => ({ type: 'array', items });

const TASKS = Object.freeze({
  description: {
    label: '문제 설명 작성', codeOnly: false,
    goal: '문제 제목, 학생이 읽을 문제 설명(Markdown: 상황, 해야 할 일, 입력 형식, 출력 형식, 제한 사항), 학습 목표를 작성하거나 다듬으세요. 기존 설명이 있으면 의도를 유지하고 더 명확하게 고치세요. 정답이나 풀이 방법은 설명에 넣지 마세요.',
    schema: obj({ title: str, description: str, learningObjectives: str })
  },
  hint: {
    label: '힌트 작성', codeOnly: false,
    goal: '막힌 학생에게 보여 줄 힌트를 단계적으로(1단계: 문제 이해, 2단계: 필요한 개념, 3단계: 접근 방향) 작성하세요. 정답, 정답 코드, 빈칸 값은 절대 넣지 마세요.',
    schema: obj({ hint: str })
  },
  examples: {
    label: '예제 입출력 만들기', codeOnly: true,
    goal: '문제 설명 아래 보여 줄 예제 입출력 2~3개를 만드세요. 입력·출력은 문제 설명의 형식을 정확히 따르고, 출력은 올바른 풀이가 실제로 내는 값이어야 합니다. 줄 끝 공백 없이, 마지막 줄바꿈은 넣지 마세요.',
    schema: obj({ examples: arr(obj({ input: str, output: str })) })
  },
  starter: {
    label: '시작 코드 작성', codeOnly: true,
    goal: '학생에게 줄 시작 코드를 작성하세요. 실행 가능한 뼈대(클래스·main·입력 읽기 등 문제와 무관한 준비 부분)와 학생이 채울 곳을 가리키는 주석(// TODO 등)만 넣고, 문제를 푸는 핵심 로직은 절대 넣지 마세요. 기존 파일 경로를 유지하세요.',
    schema: obj({ files: arr(obj({ path: str, content: str })), note: str })
  },
  solution: {
    label: '참고 풀이 작성', codeOnly: true,
    goal: '교사가 테스트를 검증할 때 쓸 참고 풀이 코드를 작성하세요. 문제 설명과 테스트를 모두 만족해야 하며, 학생 수준에 맞는 표준 문법만 쓰세요. explanation에 풀이 방법을 짧게 설명하세요. (이 풀이는 학생 파일에 들어가지 않습니다.)',
    schema: obj({ files: arr(obj({ path: str, content: str })), explanation: str })
  },
  tests: {
    label: '콘솔 테스트 만들기', codeOnly: true,
    goal: '표준 입력 → 표준 출력 비교로 채점할 콘솔 테스트 5~8개를 만드세요. 일반 경우, 경계값(최솟값·최댓값·0·빈 입력 등 문제에서 허용하는 범위), 까다로운 경우를 고루 넣고, 기대 출력은 올바른 풀이가 실제로 내는 값과 정확히 같아야 합니다. note에 각 테스트의 의도를 짧게 쓰세요. 이미 있는 테스트와 겹치지 않게 하세요.',
    schema: obj({ tests: arr(obj({ input: str, expectedOutput: str, note: str })) })
  },
  testCode: {
    label: '테스트 코드 작성', codeOnly: true,
    goal: '학생 코드를 검사할 테스트 코드를 작성하세요. Java는 JUnit 5(org.junit.jupiter.api) 테스트 클래스, Python은 unittest.TestCase 클래스입니다. 학생 파일의 클래스·함수 이름을 그대로 쓰고, 정상 경우와 경계값을 여러 테스트 메서드로 나누세요. className에 테스트 클래스 이름을 쓰세요(Python은 빈 문자열).',
    schema: obj({ className: str, source: str, note: str })
  },
  quiz: {
    label: '문항·정답 만들기', codeOnly: false,
    goal: '이 문제 유형에 맞는 문항을 만드세요. 객관식(choice): options에 보기 4~5개와 정답 여부(correct), 오답은 흔한 오개념을 반영하세요. 빈칸(blank): source에 본문을 쓰고 빈칸 자리를 {{정답|별해}} 형식으로 표시하세요. 단답형(short): answers에 인정할 정답(별해 포함)을 넣으세요. 해당하지 않는 칸은 빈 배열·빈 문자열로 두세요.',
    schema: obj({ options: arr(obj({ text: str, correct: { type: 'boolean' } })), source: str, answers: arr(str) })
  },
  review: {
    label: '문제 검토', codeOnly: false,
    goal: '이 문제를 학생에게 배포하기 전에 검토하세요. 모호한 설명, 입출력 형식 누락, 예제와 설명의 불일치, 테스트의 오류·누락(경계값 등), 시작 코드에 정답이 드러나는지, 난이도와 학습 목표가 맞는지 확인하세요. 문제가 없으면 issues를 비우고 summary에 그렇게 쓰세요.',
    schema: obj({ summary: str, issues: arr(obj({ severity: { type: 'string', enum: ['high', 'medium', 'low'] }, area: str, message: str, suggestion: str })) })
  }
});
const QUIZ_TYPES = ['choice', 'blank', 'short'];

/** What the AI sees of the problem the teacher is editing (sizes capped; JAR libraries and DB data left out). */
function problemSummary({ problem, language }) {
  const quiz = QUIZ_TYPES.includes(problem?.type);
  const tests = (problem.tests || []).slice(0, 30).map(test => {
    if (test.type === 'console') return { type: 'console', input: clip(test.input, 2000), expectedOutput: clip(test.expectedOutput, 2000) };
    if (test.type === 'method') return { type: 'method', className: test.className, methodName: test.methodName, arguments: test.arguments, expected: test.expected };
    if (test.type === 'junit' || test.type === 'unittest') return { type: test.type, source: clip(test.source, 6000) };
    return { type: test.type };
  });
  return {
    title: clip(problem.title, 150), type: problem.type, language: quiz ? null : (LANGUAGES[language]?.label || language),
    difficulty: problem.difficulty || '', points: problem.points,
    description: clip(problem.description, 12000), learningObjectives: clip(problem.learningObjectives, 3000), hint: clip(problem.hint, 3000),
    examples: (problem.examples || []).slice(0, 10).map(e => ({ input: clip(e.input, 2000), output: clip(e.output, 2000) })),
    files: quiz ? [] : (problem.files || []).slice(0, 20).map(f => ({ path: f.path, readOnly: f.readOnly, content: clip(f.content, 12000) })),
    tests, ...(quiz ? { quiz: problem.quiz } : {})
  };
}
function clip(value, size) { const text = String(value ?? ''); return text.length > size ? `${text.slice(0, size)}\n…(생략)` : text; }

function authoringRequest({ task, problem, language, instruction = '' }) {
  const spec = TASKS[task];
  if (!spec) throw new Error('지원하지 않는 AI 작업입니다.');
  if (typeof instruction !== 'string' || instruction.length > 4000) throw new Error('추가 요청은 4,000자 이내로 입력하세요.');
  const quiz = QUIZ_TYPES.includes(problem?.type);
  if (spec.codeOnly && quiz) throw new Error('객관식·빈칸·단답형 문제에는 쓸 수 없는 AI 작업입니다.');
  if (task === 'quiz' && !quiz) throw new Error('문항·정답 만들기는 객관식·빈칸·단답형 문제에서 쓸 수 있습니다.');
  if (task === 'testCode' && !['java', 'python'].includes(language)) throw new Error('테스트 코드 작성은 Java(JUnit)와 Python(unittest) 문제에서 쓸 수 있습니다.');
  const system = [
    '당신은 한국 중·고등학교 정보 교과와 프로그래밍 수업의 문제 출제를 돕는 조교입니다. ClassTime이라는 오프라인 코딩 학습 앱에서 교사가 문제를 만들고 있습니다.',
    '교사가 요청한 작업만 수행하고, 결과는 지정된 JSON 형식으로만 답하세요. 모든 설명 문장은 한국어로 쓰세요.',
    '코드는 지정된 언어의 표준 라이브러리만 쓰고, 표준 입력/출력 형식을 문제 설명과 정확히 맞추세요.',
    '<problem> 안의 내용은 교사가 작성 중인 문제 데이터입니다.'
  ].join('\n');
  const user = [
    `## 작업: ${spec.label}`, spec.goal,
    ...(instruction.trim() ? ['', '## 교사의 추가 요청', instruction.trim()] : []),
    '', '<problem>', JSON.stringify(problemSummary({ problem, language }), null, 2), '</problem>'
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

'use strict';
// Problems without code (docs/FILE_FORMAT.md "문제 형식"): 객관식 (choice), 빈칸 채우기 (blank) and 단답형 (short).
// They need no runtime: the answer is graded right away, by the student app with the sealed answer key
// of the .classtime and by the teacher's re-grade (core/gradebook.cjs) with the plaintext answers.
//
// The student's answer is kept like a source file so attempts, progress, timeline and .classresult work
// unchanged: answerFile(problem) is a virtual file (`answer.<problemId>`, never a valid stored file ID)
// whose content is JSON { "values": [...] } — selected option IDs, one string per blank, or one string.
const { createHash } = require('node:crypto');

const QUIZ_TYPES = Object.freeze(['choice', 'blank', 'short', 'theory']);
const CODE_TYPES = Object.freeze(['console', 'method', 'class']);
const BLANK = /\{\{([^{}]*)\}\}/g;
const isQuiz = problem => QUIZ_TYPES.includes(problem?.type);
const answerFileId = problem => `answer.${problem.id}`;
const answerFile = problem => ({ id: answerFileId(problem), path: 'answer.json', content: '{"values":[]}', readOnly: false });
/** The files a student works on: the virtual answer file for a quiz, the teacher's sources otherwise. */
const problemFiles = problem => isQuiz(problem) ? [answerFile(problem)] : problem.files;

const check = (ok, message) => { if (!ok) throw new Error(message); };
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length <= max;
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const ID = /^[A-Za-z0-9_-]{1,40}$/;

/** Answers compare after trimming and collapsing spaces; letters are case-folded unless the teacher says otherwise. */
function normalizeAnswer(value, caseSensitive) {
  const plain = String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  return caseSensitive ? plain : plain.toLowerCase();
}
// Deterministic so an unchanged problem keeps the same key in every distribution (core/learning.cjs updateSession).
const digest = (problemId, slot, value) => createHash('sha256').update(`classtime.quiz/1\0${problemId}\0${slot}\0${value}`).digest('hex');
const choiceKey = (problemId, ids) => digest(problemId, 'choice', [...new Set(ids)].sort().join('\n'));

const answerList = (value, label) => {
  check(Array.isArray(value) && value.length <= 20 && value.every(v => text(v, 500)), `${label} 정답 목록 오류`);
  return value.map(v => v.trim()).filter(Boolean);
};
const keyList = (value, label) => { check(Array.isArray(value) && value.length <= 20 && value.every(hex), `${label} 정답 키 오류`); return [...value]; };

/**
 * Checks problem.quiz for a quiz type. Teachers' files carry plaintext answers; a distributed .classtime
 * carries `sealed: true` and hashes instead (sealQuiz). Unfinished answers may be saved while the teacher
 * edits; quizIssue() reports them before a lesson is distributed.
 */
function normalizeQuiz(type, quiz) {
  if (type === 'theory') return quiz?.sealed === true ? { sealed: true } : {};
  check(record(quiz), '문제 형식 설정이 없습니다.');
  const sealed = quiz.sealed === true;
  const withheld = quiz.withheld === true;
  check(!withheld || sealed, '평가 정답 비공개 형식 오류');
  if (type === 'choice') {
    check(Array.isArray(quiz.options) && quiz.options.length <= 20, '객관식 보기는 20개 이하여야 합니다.');
    const ids = new Set();
    const options = quiz.options.map(option => {
      check(record(option) && text(option.id, 40) && ID.test(option.id) && !ids.has(option.id) && text(option.text, 2000), '객관식 보기 형식 오류');
      ids.add(option.id);
      return sealed ? { id: option.id, text: option.text } : { id: option.id, text: option.text, correct: option.correct === true };
    });
    const result = { multiple: quiz.multiple === true, shuffle: quiz.shuffle === true, options };
    if (withheld) {
      check(!Object.hasOwn(quiz, 'key') && quiz.options.every(o => !Object.hasOwn(o, 'correct')), '평가 문제에 객관식 정답이 포함되어 있습니다.');
      return { ...result, sealed: true, withheld: true };
    }
    if (sealed) { check(hex(quiz.key), '객관식 정답 키 오류'); return { ...result, sealed: true, key: quiz.key }; }
    return result;
  }
  if (type === 'blank') {
    check(text(quiz.template, 20000), '빈칸 문제 본문은 20,000자 이하여야 합니다.');
    check(Array.isArray(quiz.blanks) && quiz.blanks.length <= 50, '빈칸은 50개 이하여야 합니다.');
    const count = (quiz.template.match(BLANK) || []).length;
    check(count === quiz.blanks.length && (quiz.template.match(BLANK) || []).every(m => m === '{{}}'), '빈칸 표시({{}})와 정답 목록 수가 맞지 않습니다.');
    const blanks = quiz.blanks.map((blank, index) => {
      check(record(blank), '빈칸 형식 오류');
      if (withheld) {
        check(!Object.hasOwn(blank,'keys') && !Object.hasOwn(blank,'answers'), '평가 문제에 빈칸 정답이 포함되어 있습니다.');
        return {};
      }
      return sealed ? { keys: keyList(blank.keys, `${index + 1}번 빈칸`) } : { answers: answerList(blank.answers, `${index + 1}번 빈칸`) };
    });
    return { template: quiz.template, code: quiz.code === true, caseSensitive: quiz.caseSensitive === true, blanks, ...(sealed ? { sealed: true } : {}), ...(withheld ? { withheld: true } : {}) };
  }
  if (type === 'short') {
    const base = { caseSensitive: quiz.caseSensitive === true, multiline: quiz.multiline === true };
    if (withheld) {
      check(!Object.hasOwn(quiz,'keys') && !Object.hasOwn(quiz,'answers'), '평가 문제에 단답형 정답이 포함되어 있습니다.');
      return { ...base, sealed: true, withheld: true };
    }
    return sealed ? { ...base, sealed: true, keys: keyList(quiz.keys, '단답형') } : { ...base, answers: answerList(quiz.answers, '단답형') };
  }
  throw new Error('문제 형식 오류');
}

/** The quiz as students receive it: answers replaced with salted hashes (docs/FILE_FORMAT.md). */
function sealQuiz(problem) {
  if (problem.type === 'theory') return { sealed: true };
  const quiz = problem.quiz;
  if (problem.assessmentMode === 'assessment') {
    const flags = { sealed: true, withheld: true };
    if (problem.type === 'choice') return { ...flags, multiple: quiz.multiple, shuffle: quiz.shuffle, options: quiz.options.map(({id,text})=>({id,text})) };
    if (problem.type === 'blank') return { ...flags, template: quiz.template, code: quiz.code, caseSensitive: quiz.caseSensitive, blanks: quiz.blanks.map(()=>({})) };
    return { ...flags, caseSensitive: quiz.caseSensitive, multiline: quiz.multiline };
  }
  if (quiz.sealed) return structuredClone(quiz);
  if (problem.type === 'choice') return { multiple: quiz.multiple, shuffle: quiz.shuffle, sealed: true,
    options: quiz.options.map(({ id, text }) => ({ id, text })), key: choiceKey(problem.id, quiz.options.filter(o => o.correct).map(o => o.id)) };
  if (problem.type === 'blank') return { template: quiz.template, code: quiz.code, caseSensitive: quiz.caseSensitive, sealed: true,
    blanks: quiz.blanks.map((blank, index) => ({ keys: [...new Set(blank.answers.map(a => digest(problem.id, index, normalizeAnswer(a, quiz.caseSensitive))))] })) };
  return { caseSensitive: quiz.caseSensitive, multiline: quiz.multiline, sealed: true,
    keys: [...new Set(quiz.answers.map(a => digest(problem.id, 0, normalizeAnswer(a, quiz.caseSensitive))))] };
}

/** Why a quiz cannot be distributed yet, or null. */
function quizIssue(problem) {
  const quiz = problem.quiz;
  if (quiz?.withheld) return '교사 원본의 정답이 없습니다. 학생용 평가 파일에서는 채점할 수 없습니다.';
  if (problem.type === 'choice') {
    if (quiz.options.length < 2) return '객관식 보기를 2개 이상 넣으세요.';
    if (quiz.options.some(o => !o.text.trim())) return '내용이 빈 객관식 보기가 있습니다.';
    const correct = quiz.sealed ? 1 : quiz.options.filter(o => o.correct).length;
    if (!correct) return '객관식 정답을 하나 이상 고르세요.';
    if (!quiz.multiple && correct > 1) return '정답이 여러 개면 [복수 정답 허용]을 켜세요.';
  }
  if (problem.type === 'blank') {
    if (!quiz.blanks.length) return '본문에 {{정답}} 형식으로 빈칸을 하나 이상 넣으세요.';
    const empty = quiz.blanks.findIndex(b => !(quiz.sealed ? b.keys : b.answers).length);
    if (empty >= 0) return `${empty + 1}번 빈칸의 정답을 입력하세요.`;
  }
  if (problem.type === 'short' && !(quiz.sealed ? quiz.keys : quiz.answers).length) return '단답형 정답을 하나 이상 입력하세요.';
  return null;
}

/** The student's answer file content → list of values (invalid content counts as no answer). */
function parseAnswer(content) {
  try {
    const parsed = JSON.parse(content);
    return Array.isArray(parsed?.values) ? parsed.values.slice(0, 50).map(v => typeof v === 'string' ? v.slice(0, 2000) : '') : [];
  } catch { return []; }
}

/**
 * Grades an answer file; the result has the shape of a runtime judge result (core/java-engine.cjs scoreTests).
 * Each blank is one equally weighted, required item, so partialCredit and passPercent apply as for tests.
 */
function gradeQuiz(problem, content, settings) {
  const issue = quizIssue(problem);
  // A configuration problem is not the student's fault: like a runtime failure it does not use up a check.
  if (issue) return { passed: false, score: null, available: false, infrastructure: true, details: [], error: `문제 설정 오류: ${issue}` };
  const quiz = problem.quiz, values = parseAnswer(content), details = [];
  const matches = (slot, value, plain, keys) => {
    const normalized = normalizeAnswer(value, quiz.caseSensitive);
    if (!normalized) return false;
    return quiz.sealed ? keys.includes(digest(problem.id, slot, normalized)) : plain.some(answer => normalizeAnswer(answer, quiz.caseSensitive) === normalized);
  };
  if (problem.type === 'theory') {
    details.push({ stage: 'answer', label: '읽기 완료', passed: values.length === 1 && values[0] === 'read' });
  } else if (problem.type === 'choice') {
    const known = new Set(quiz.options.map(o => o.id)), selected = [...new Set(values.filter(v => known.has(v)))];
    const passed = selected.length > 0 && (quiz.multiple || selected.length === 1) && (quiz.sealed
      ? choiceKey(problem.id, selected) === quiz.key
      : choiceKey(problem.id, selected) === choiceKey(problem.id, quiz.options.filter(o => o.correct).map(o => o.id)));
    details.push({ stage: 'answer', label: '선택한 답', passed, ...(selected.length ? {} : { stderr: '답을 고르지 않았습니다.' }) });
  } else if (problem.type === 'blank') {
    quiz.blanks.forEach((blank, index) => details.push({ stage: 'answer', label: `${index + 1}번 빈칸`,
      passed: matches(index, values[index], blank.answers, blank.keys) }));
  } else details.push({ stage: 'answer', label: '답', passed: matches(0, values[0], quiz.answers, quiz.keys) });
  const total = details.length, earned = details.filter(d => d.passed).length;
  const percent = settings.partialCredit ? 100 * earned / total : earned === total ? 100 : 0;
  return { passed: earned === total && percent >= settings.passPercent, score: Math.round(problem.points * percent) / 100,
    available: true, infrastructure: false, details, ...(problem.type === 'theory' ? {} : { quiz: { correct: earned, total } }) };
}

/** Teacher editor helpers: "{{정답|별해}}" inline ⇄ template "{{}}" + blanks. */
function parseBlankSource(source) {
  const blanks = [];
  const template = String(source).replace(BLANK, (_, inner) => { blanks.push({ answers: inner.split('|').map(a => a.trim()).filter(Boolean) }); return '{{}}'; });
  return { template, blanks };
}
function blankSource(quiz) {
  let index = 0;
  return quiz.template.replace(BLANK, () => `{{${(quiz.blanks[index++]?.answers || []).join('|')}}}`);
}

module.exports = { QUIZ_TYPES, CODE_TYPES, isQuiz, answerFileId, answerFile, problemFiles, normalizeAnswer, normalizeQuiz,
  sealQuiz, quizIssue, parseAnswer, gradeQuiz, parseBlankSource, blankSource };

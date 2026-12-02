'use strict';
// AI 도우미 workspace agent (core/ai/agent.cjs): actions, permission levels and the step loop. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const agent = require('../core/ai/agent.cjs');
const { createWorkspace } = require('../core/workspace.cjs');

const act = (op, fields = {}) => ({ op, lessonId: '', problemId: '', data: '', index: -1, ...fields, ...(fields.data && typeof fields.data !== 'string' ? { data: JSON.stringify(fields.data) } : {}) });
function sample() {
  let w = createWorkspace('정보 수업');
  w = agent.applyAction(w, act('create_lesson', { data: { title: '반복문' } })).workspace;
  const lessonId = w.lessons[0].id;
  w = agent.applyAction(w, act('create_problem', { lessonId, data: { title: '합 구하기', description: '1부터 N까지 합', tests: [{ type: 'console', input: '3', expectedOutput: '6' }] } })).workspace;
  return { w, lessonId, problemId: w.lessons[0].problems[0].id };
}

test('워크스페이스 동작: 수업·문제를 추가·수정·이동·삭제하고, 잘못된 변경은 적용하지 않는다', () => {
  const { w, lessonId, problemId } = sample();
  const problem = w.lessons[0].problems[0];
  assert.equal(problem.files[0].path, 'Main.java', '코드 문제에 파일이 없으면 시작 파일을 만든다');
  assert.ok(problem.tests[0].id && problem.tests[0].weight === 1 && problem.tests[0].required === true, '테스트 ID·기본값을 채운다');
  const quiz = agent.applyAction(w, act('create_problem', { lessonId, index: 0, data: { title: '퀴즈', type: 'choice', quiz: { multiple: false, shuffle: false, options: [{ text: 'A', correct: true }, { text: 'B' }] } } })).workspace;
  assert.equal(quiz.lessons[0].problems[0].title, '퀴즈');
  assert.deepEqual(quiz.lessons[0].problems[0].quiz.options.map(o => o.id), ['o1', 'o2']);
  const edited = agent.applyAction(w, act('update_problem', { problemId, data: { hint: '반복문을 쓰세요', aiHelp: true, settings: { language: 'python' } } })).workspace;
  const after = edited.lessons[0].problems[0];
  assert.equal(after.hint, '반복문을 쓰세요'); assert.equal(after.aiHelp, true); assert.equal(after.settings.language, 'python');
  assert.equal(after.tests.length, 1, '보내지 않은 필드는 그대로 둔다');
  assert.throws(() => agent.applyAction(w, act('update_problem', { problemId, data: { points: -5 } })), /배점/);
  assert.throws(() => agent.applyAction(w, act('update_problem', { problemId, data: { id: 'x' } })), /바꿀 수 없는 필드/);
  assert.throws(() => agent.applyAction(w, act('update_problem', { problemId: 'nope', data: { hint: '' } })), /찾을 수 없습니다/);
  assert.throws(() => agent.applyAction(w, act('update_problem', { problemId, data: '{broken' })), /JSON/);
  const second = agent.applyAction(w, act('create_lesson', { data: { title: '조건문' }, index: 0 })).workspace;
  const moved = agent.applyAction(second, act('move_problem', { problemId, lessonId: second.lessons[0].id })).workspace;
  assert.equal(moved.lessons[0].problems[0].id, problemId); assert.equal(moved.lessons[1].problems.length, 0);
  assert.equal(agent.applyAction(w, act('delete_problem', { problemId })).workspace.lessons[0].problems.length, 0);
  assert.equal(agent.applyAction(w, act('delete_lesson', { lessonId })).workspace.lessons.length, 0);
  assert.equal(w.lessons[0].problems.length, 1, '원본은 바뀌지 않는다');
  assert.match(agent.outline(w), new RegExp(problemId));
});

test('허용 단계: 묻기는 모든 변경, 자동은 삭제만, 항상은 묻지 않는다 (읽기는 묻지 않음)', () => {
  const table = [['ask', [false, true, true]], ['auto', [false, false, true]], ['always', [false, false, false]]];
  for (const [mode, expected] of table) assert.deepEqual(['read', 'change', 'delete'].map(kind => agent.needsApproval(mode, kind)), expected, mode);
});

/** A scripted model: each call returns the next step; records what it was sent. */
function scripted(steps) {
  const calls = [];
  return { calls, run: async request => { calls.push(structuredClone(request)); const next = steps.shift(); if (!next) throw new Error('no more steps'); return { json: next }; } };
}

test('AI 도우미 실행: 읽고 → 결과를 보고 → 바꾸며, 묻기 단계에서는 교사 승인을 기다리고 거부를 존중한다', async () => {
  const { w, lessonId, problemId } = sample();
  const model = scripted([
    { message: '문제를 확인할게요.', done: false, actions: [act('read_problem', { problemId })] },
    { message: '힌트와 새 문제를 넣고, 빈 수업은 지울게요.', done: false, actions: [
      act('update_problem', { problemId, data: { hint: '누적 변수' } }),
      act('create_problem', { lessonId, data: { title: '곱 구하기' } }),
      act('delete_lesson', { lessonId: 'missing' })] },
    { message: '힌트를 추가했습니다.', done: true, actions: [] }
  ]);
  const events = [], asked = [];
  const result = await agent.runAgent({ workspace: w, activeProblemId: problemId, message: '힌트 추가해 줘', getMode: () => 'ask', run: model.run,
    emit: event => events.push(event), approve: async step => { asked.push(step.label); return !step.label.startsWith('새 문제'); } });
  assert.equal(result.reply, '힌트를 추가했습니다.');
  assert.deepEqual(result.changes, ['문제 수정: "합 구하기" (hint)']);
  assert.equal(result.workspace.lessons[0].problems[0].hint, '누적 변수');
  assert.equal(result.workspace.lessons[0].problems.length, 1, '거부한 문제 추가는 적용하지 않는다');
  assert.equal(asked.length, 3, '읽기는 묻지 않고, 변경·삭제는 모두 묻는다');
  assert.match(model.calls[1].messages.at(-1).content, /\[실행 결과\][\s\S]*"title": "합 구하기"/, '읽은 내용을 다음 단계에 준다');
  assert.match(model.calls[2].messages.at(-1).content, /교사가 거부함/);
  assert.match(model.calls[2].messages.at(-1).content, /실패 — 수업 ID "missing"/);
  assert.equal(events.filter(e => e.type === 'workspace').length, 1, '적용된 변경마다 화면에 새 워크스페이스를 보낸다');
  assert.ok(events.some(e => e.type === 'step' && e.status === 'pending'));
  assert.match(model.calls[0].system, /현재 허용 단계: 묻기/);
  assert.match(model.calls[0].system, /교사가 지금 보고 있는 문제/);
  assert.deepEqual(model.calls[0].schema, agent.STEP_SCHEMA);
});

test('AI 도우미 실행: 자동 단계는 추가·수정은 바로, 항상 단계는 삭제도 묻지 않으며, 작업 중 단계를 바꿀 수 있다', async () => {
  const { w, lessonId, problemId } = sample();
  let mode = 'auto';
  const asked = [];
  const model = scripted([
    { message: '', done: false, actions: [act('update_problem', { problemId, data: { points: 20 } }), act('delete_problem', { problemId })] },
    { message: '', done: false, actions: [act('delete_lesson', { lessonId })] },
    { message: '정리했습니다.', done: true, actions: [] }
  ]);
  const result = await agent.runAgent({ workspace: w, message: '정리해 줘', getMode: () => mode, run: model.run,
    approve: async step => { asked.push(step.label); mode = 'always'; return true; } });
  assert.equal(asked.length, 1, '자동: 첫 삭제만 묻고, 그 뒤 [항상]으로 바뀌어 다음 삭제는 묻지 않는다');
  assert.equal(result.workspace.lessons.length, 0);
  assert.equal(result.changes.length, 3);
});

test('AI 도우미 실행: 빈 요청·취소·읽을 수 없는 응답, 대화 기억', async () => {
  const { w } = sample();
  await assert.rejects(agent.runAgent({ workspace: w, message: '  ', getMode: () => 'ask', run: async () => ({}) }), /요청을 입력/);
  await assert.rejects(agent.runAgent({ workspace: w, message: 'x', getMode: () => 'ask', run: async () => ({ json: null }) }), /읽을 수 없습니다/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(agent.runAgent({ workspace: w, message: 'x', getMode: () => 'ask', run: async () => ({}), signal: controller.signal }), /취소/);
  const history = agent.remember([], '힌트 추가', { reply: '추가했어요', changes: ['문제 수정'] });
  assert.deepEqual(history.map(m => m.role), ['user', 'assistant']);
  assert.match(history[1].content, /적용한 변경: 문제 수정/);
  const model = scripted([{ message: '네', done: true, actions: [] }]);
  await agent.runAgent({ workspace: w, history, message: '고마워', getMode: () => 'ask', run: model.run });
  assert.deepEqual(model.calls[0].messages.map(m => m.role), ['user', 'assistant', 'user'], '이전 대화를 이어서 보낸다');
});

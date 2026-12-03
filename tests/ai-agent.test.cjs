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
  return { calls, run: async request => { const { onText, ...rest } = request; calls.push(structuredClone(rest)); const next = steps.shift(); if (!next) throw new Error('no more steps'); return { json: next }; } };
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
  assert.deepEqual(result.changes, ['문제 수정: "합 구하기" — 힌트']);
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

test('@ 태그와 보는 범위: 지정한 수업·문제만 넣고, 끈 항목은 프롬프트와 다시 읽기에서 빠진다', async () => {
  const { w, problemId } = sample();
  const mentions = agent.parseMentions(w, ' @수업:반복문 의 @문제:합 구하기 를 봐 줘');
  assert.deepEqual(mentions.map(item => item.title), ['반복문', '합 구하기']);
  assert.equal(agent.parseMentions(w, '메일 teacher@school 은 태그가 아니다').length, 0);
  const prompt = agent.systemPrompt(w, problemId, 'ask', { sections: ['description', 'tests'], mentions });
  assert.match(prompt, /1부터 N까지 합/);
  assert.match(prompt, /expectedOutput/);
  assert.match(prompt, /@로 지정한 대상/);
  assert.doesNotMatch(prompt, /public class Main/);
  const model = scripted([
    { message: '읽었습니다.', done: false, actions: [act('read_problem', { problemId })] },
    { message: '끝', done: true, actions: [] }
  ]);
  await agent.runAgent({ workspace: w, activeProblemId: problemId, message: '@문제:합 구하기', focus: { sections: ['description'] }, getMode: () => 'always', run: model.run, approve: async () => true });
  assert.match(model.calls[0].system, /문제 설명/);
  assert.doesNotMatch(model.calls[1].messages.at(-1).content, /public class Main|expectedOutput/);
});

test('테스트 기준 코드는 파일 경로로 저장되고, 빈 값은 지운다', () => {
  const { w, lessonId, problemId } = sample();
  const source = 'public class Main {\n    public static void main(String[] args) {\n        System.out.println(1);\n    }\n}\n';
  const updated = agent.applyAction(w, act('update_problem', { problemId, data: {
    tests: [{ type: 'console', input: '1', expectedOutput: '1' }, { type: 'console', input: '2', expectedOutput: '2' }],
    referenceCode: { 'Main.java': source }
  } }));
  const problem = updated.workspace.lessons[0].problems[0];
  assert.equal(problem.referenceCode[problem.files[0].id], source);
  assert.match(updated.summary, /채점 테스트 2개/);
  assert.match(updated.summary, /테스트 기준 코드 Main.java/);
  const cleared = agent.applyAction(updated.workspace, act('update_problem', { problemId, data: { referenceCode: { 'Main.java': '' } } }));
  assert.equal(cleared.workspace.lessons[0].problems[0].referenceCode, undefined);
  const csharp = agent.applyAction(w, act('create_problem', { lessonId, data: {
    title: '한 줄 출력', settings: { language: 'csharp' },
    files: [{ path: 'Program.cs', content: 'public class Program\n{\n    public static void Main()\n    {\n    }\n}\n', readOnly: false }],
    referenceCode: { 'Program.cs': 'public class Program\n{\n    public static void Main()\n    {\n        System.Console.WriteLine("ok");\n    }\n}\n' },
    tests: [{ type: 'console', input: '', expectedOutput: 'ok' }]
  } }));
  const created = csharp.workspace.lessons[0].problems.at(-1);
  assert.equal(created.referenceCode[created.files[0].id].includes('WriteLine'), true);
  assert.throws(() => agent.applyAction(w, act('update_problem', { problemId, data: { referenceCode: { 'Missing.java': 'x' } } })), /파일 "Missing.java"/);
});

test('AI가 객관식·서술형으로 물으면 답을 받은 뒤에 이어서 작업한다', async () => {
  const { w } = sample();
  const model = scripted([
    { message: '어느 언어로 채울까요?', done: true, questions: [
      { id: 'lang', kind: 'choice', prompt: '언어를 골라 주세요', options: ['Java', 'C#'], multiple: false },
      { id: 'note', kind: 'text', prompt: '더 넣을 조건이 있나요?', options: [], multiple: false }
    ], actions: [] },
    { message: 'Java 기초 수업을 만들었습니다.', done: true, actions: [act('create_lesson', { data: { title: 'Java 기초' } })], questions: [] }
  ]);
  let asked = null;
  const result = await agent.runAgent({ workspace: w, message: '기초 문제로 채워 줘', getMode: () => 'always', run: model.run, approve: async () => true,
    answer: async batch => { asked = batch; return { answers: [{ id: 'lang', text: 'Java' }, { id: 'note', text: '반복문만' }] }; } });
  assert.equal(asked.questions[0].kind, 'choice');
  assert.match(model.calls[1].messages.at(-1).content, /\[교사 답변\][\s\S]*Java[\s\S]*반복문만/);
  assert.equal(result.workspace.lessons.at(-1).title, 'Java 기초');
  assert.equal(result.asked.length, 1);
  const history = agent.remember([], '기초 문제로 채워 줘', result);
  assert.match(history[1].content, /교사 답변/);
});

test('답변은 생성 중에 흘러나오고, 읽기·수정·삭제는 본 항목을 카드에 적는다', async () => {
  assert.equal(agent.messageSoFar('{"message": "안녕'), '안녕');
  assert.equal(agent.messageSoFar('{"message": "안녕\\n다음", "actions": []}'), '안녕\n다음');
  assert.equal(agent.messageSoFar('{"actions": []'), null);
  const { w, lessonId, problemId } = sample();
  const seen = agent.watched(w, act('read_problem', { problemId }), null);
  assert.ok(seen.some(line => line.includes('합 구하기') && line.includes('반복문')));
  assert.ok(seen.some(line => line.startsWith('문제 설명')));
  const lesson = agent.watched(w, act('read_lesson', { lessonId }), null);
  assert.ok(lesson.some(line => line.includes('수업 속성')));
  assert.ok(lesson.some(line => line.includes('합 구하기')));
  const workspace = agent.watched(w, act('read_workspace'), null);
  assert.ok(workspace.some(line => line.includes('워크스페이스 속성')));
  assert.ok(agent.watched(w, act('delete_problem', { problemId }), null).some(line => line.includes('삭제')));
  const events = [];
  const model = scripted([
    { message: '문제를 확인했습니다.', done: true, actions: [act('read_problem', { problemId })] }
  ]);
  await agent.runAgent({ workspace: w, activeProblemId: problemId, message: '확인해 줘', getMode: () => 'always', approve: async () => true,
    emit: event => events.push(event),
    run: async request => {
      request.onText?.('{"message": "문제');
      request.onText?.('{"message": "문제를 확인했습니다."');
      return model.run(request);
    } });
  assert.ok(events.some(event => event.type === 'draft' && event.text === '문제'));
  assert.ok(events.some(event => event.type === 'draft' && event.text === '문제를 확인했습니다.'));
  const card = events.find(event => event.type === 'step' && event.status === 'done');
  assert.ok(card.items.some(line => line.includes('채점 테스트')));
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

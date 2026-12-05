'use strict';
// AI 도우미 workspace agent (core/ai/agent.cjs): actions, permission levels and the step loop. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const agent = require('../core/ai/agent.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { registerAiHandlers } = require('../electron/ai-ipc.cjs');
// Predetermined workflow fixtures simulate regeneration without consuming the next fixture.
const runFixtureAgent = options => {
  let last;
  return agent.runAgent({ ...options, run: async request => {
    if (request.messages.at(-1)?.content.startsWith('[Clio Skill 재생성]')) return last;
    last = await options.run(request); return last;
  } });
};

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
    { message: '빈 수업을 찾을 수 없어요.', done: false, actions: [act('delete_lesson', { lessonId: 'missing' })] },
    { message: '힌트를 추가했습니다.', done: true, actions: [] }
  ]);
  const events = [], asked = [];
  const result = await runFixtureAgent({ workspace: w, activeProblemId: problemId, message: '힌트 추가해 줘', getMode: () => 'ask', run: model.run,
    emit: event => events.push(event), approve: async step => { asked.push(step.label); return step.op !== 'create_problem'; } });
  assert.match(result.reply, /변경 1건을 반영했습니다/);
  assert.equal(result.outcome.rejected, 1);
  assert.equal(result.outcome.failed, 1);
  assert.deepEqual(result.changes, ['문제 수정: "합 구하기" — 힌트']);
  assert.equal(result.workspace.lessons[0].problems[0].hint, '누적 변수');
  assert.equal(result.workspace.lessons[0].problems.length, 1, '거부한 문제 추가는 적용하지 않는다');
  assert.equal(asked.length, 2, '유효한 변경만 승인 요청한다');
  assert.match(model.calls[1].messages.at(-1).content, /\[실행 결과\][\s\S]*"title": "합 구하기"/, '읽은 내용을 다음 단계에 준다');
  assert.match(model.calls[2].messages.at(-1).content, /교사가 거부함/);
  assert.match(model.calls[2].messages.at(-1).content, /다음 단계/);
  assert.match(model.calls[3].messages.at(-1).content, /실패 — 수업 ID "missing"/);
  assert.equal(events.filter(e => e.type === 'workspace').length, 1, '적용된 변경마다 화면에 새 워크스페이스를 보낸다');
  assert.ok(events.some(e => e.type === 'step' && e.status === 'pending'));
  assert.match(model.calls[0].system, /현재 허용 단계: 묻기/);
  assert.match(model.calls[0].system, /교사가 지금 보고 있는 문제/);
  assert.deepEqual(model.calls[0].schema.properties.actions.items.properties.op.enum, ['read_workspace', 'read_lesson', 'read_problem', 'read_skill']);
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
  const result = await runFixtureAgent({ workspace: w, message: '정리해 줘', getMode: () => mode, run: model.run,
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
  await runFixtureAgent({ workspace: w, activeProblemId: problemId, message: '@문제:합 구하기', focus: { sections: ['description'] }, getMode: () => 'always', run: model.run, approve: async () => true });
  assert.match(model.calls[0].system, /문제 설명/);
  assert.doesNotMatch(model.calls[1].messages.at(-1).content, /public class Main|expectedOutput/);
});

test('채팅 태그는 공백이 있는 제목과 반복된 태그도 각각 한 번에 지울 수 있다', async () => {
  const { w, problemId } = sample();
  const { mentionRanges } = require('../core/ai/scope.cjs');
  const { mentionDeletion } = await import('../src/shared/ai-mention-input.mjs');
  const first = '@문제:합 구하기';
  const second = `@문제:#${problemId}`;
  const text = `${first} ${second} 검토해 줘`;
  const ranges = mentionRanges(w, text);
  const secondStart = first.length + 1;
  const secondEnd = secondStart + second.length;
  assert.deepEqual(ranges.map(({ start, end }) => text.slice(start, end)), [first, second]);
  assert.deepEqual(mentionDeletion(text, ranges, secondStart, secondStart, 'Backspace'), [0, secondStart]);
  assert.deepEqual(mentionDeletion(text, ranges, secondStart, secondStart, 'Delete'), [secondStart, secondEnd]);
  assert.deepEqual(mentionDeletion(text, ranges, 2, secondStart + 2, 'Delete'), [0, secondEnd]);
  assert.equal(mentionDeletion(text, ranges, text.length, text.length, 'Backspace'), null);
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
  const result = await runFixtureAgent({ workspace: w, message: '기초 문제로 채워 줘', getMode: () => 'always', run: model.run, approve: async () => true,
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
  await runFixtureAgent({ workspace: w, activeProblemId: problemId, message: '확인해 줘', getMode: () => 'always', approve: async () => true,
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
  await assert.rejects(runFixtureAgent({ workspace: w, message: '  ', getMode: () => 'ask', run: async () => ({}) }), /요청을 입력/);
  await assert.rejects(runFixtureAgent({ workspace: w, message: 'x', getMode: () => 'ask', run: async () => ({ json: null }) }), /읽을 수 없습니다/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runFixtureAgent({ workspace: w, message: 'x', getMode: () => 'ask', run: async () => ({}), signal: controller.signal }), /취소/);
  const history = agent.remember([], '힌트 추가', { reply: '추가했어요', changes: ['문제 수정'] });
  assert.deepEqual(history.map(m => m.role), ['user', 'assistant']);
  assert.match(history[1].content, /적용한 변경: 문제 수정/);
  const model = scripted([{ message: '네', done: true, actions: [] }]);
  await runFixtureAgent({ workspace: w, history, message: '고마워', getMode: () => 'ask', run: model.run });
  assert.deepEqual(model.calls[0].messages.map(m => m.role), ['user', 'assistant', 'user'], '이전 대화를 이어서 보낸다');
});

test('스트리밍 중에는 실제 작업 종류와 질문 준비를 알리고, 완성된 응답만 실행한다', async () => {
  const { w } = sample();
  const events = [];
  const expected = ['create_lesson', 'update_lesson', 'delete_lesson', 'read_lesson', 'create_problem',
    'update_problem', 'delete_problem', 'read_problem', 'read_workspace', 'update_workspace', 'move_problem', 'question'];
  let round = 0;
  await runFixtureAgent({ workspace: w, message: '작업 상태 확인', getMode: () => 'ask', emit: event => events.push(event),
    run: async ({ onText }) => {
      const activity = expected[round++];
      const prefix = activity === 'question'
        ? '{"actions":[],"questions":[{"id":"q"'
        : `{"actions":[{"op":"${activity}","data":"`;
      onText('{"actions":[');
      assert.notEqual(events.at(-1).type, 'preparing');
      onText(prefix);
      onText(prefix + '다음 조각');
      assert.deepEqual(events.at(-1), { type: 'preparing', activity });
      assert.equal(events.filter(event => event.type === 'preparing').length, round);
      assert.equal(events.some(event => event.type === 'workspace'), false);
      const questions = round < expected.length ? [{ id: 'q', kind: 'text', prompt: '계속할까요?' }] : [];
      return { json: { message: '확인', actions: [], questions, done: !questions.length } };
    },
    answer: async () => ({ answers: [{ id: 'q', text: '계속' }] })
  });
  assert.equal(round, expected.length);
});

test('승인 직후 중지하면 워크스페이스를 바꾸지 않는다', async () => {
  const { w, lessonId } = sample();
  const controller = new AbortController();
  const model = scripted([{ done: true, actions: [act('create_problem', { lessonId, data: { title: '새 문제' } })] }]);
  const events = [];
  await assert.rejects(runFixtureAgent({ workspace: w, message: '문제를 추가해 줘', getMode: () => 'ask',
    signal: controller.signal, run: model.run, emit: event => events.push(event),
    approve: async () => { controller.abort(); return true; } }), /취소/);
  assert.equal(events.some(event => event.type === 'workspace'), false);
});

test('승인 대기와 실제 적용 중 상태를 구분한다', async () => {
  const { w } = sample();
  const events = [];
  const model = scripted([{ done: true, actions: [act('create_lesson', { data: { title: '새 수업' } })] }]);
  await runFixtureAgent({ workspace: w, message: '수업을 만들어 줘', getMode: () => 'ask',
    run: model.run, emit: event => events.push(event),
    approve: async () => { assert.equal(events.at(-1).status, 'pending'); return true; },
    commitWorkspace: async () => { assert.equal(events.at(-1).status, 'working'); return true; }
  });
  assert.deepEqual(events.filter(event => event.type === 'step').map(event => event.status), ['pending', 'working', 'done']);
});

test('생성 카드에는 짧은 제목과 이동 대상, 읽기 카드에는 수업 개수를 보낸다', async () => {
  const { w, lessonId } = sample();
  const events = [];
  const model = scripted([
    { done: true, actions: [
      act('read_workspace'),
      act('create_problem', { lessonId, data: { title: '클릭 횟수 세기', points: 8, description: '클릭 횟수를 표시하세요.' } }),
      act('create_lesson', { data: { title: '새 GUI 수업' } })
    ] },
    { done: true, actions: [act('create_lesson', { data: { title: '새 GUI 수업' } })] }
  ]);
  const result = await runFixtureAgent({ workspace: w, message: '추가해 줘', getMode: () => 'always', run: model.run, emit: event => events.push(event) });
  const [read, problem, lesson] = events.filter(event => event.type === 'step' && event.status === 'done');
  assert.equal(read.caption, '수업 1개');
  assert.equal(problem.label, '클릭 횟수 세기');
  assert.equal(problem.caption, '반복문');
  assert.deepEqual(problem.target, { workspaceId: w.id, kind: 'problem', id: result.workspace.lessons[0].problems.at(-1).id });
  assert.equal(lesson.label, '새 GUI 수업');
  assert.deepEqual(lesson.target, { workspaceId: w.id, kind: 'lesson', id: result.workspace.lessons.at(-1).id });
});

test('문제 생성은 한 번에 하나씩 순서대로 적용한다', async () => {
  const { w, lessonId } = sample();
  const events = [];
  const model = scripted([
    { done: true, actions: [
      act('create_problem', { lessonId, data: { title: '첫 번째 문제' } }),
      act('create_problem', { lessonId, data: { title: '두 번째 문제' } })
    ] },
    { done: true, actions: [act('create_problem', { lessonId, data: { title: '두 번째 문제' } })] }
  ]);
  const result = await runFixtureAgent({ workspace: w, message: '문제 두 개를 만들어 줘', getMode: () => 'always', run: model.run, emit: event => events.push(event) });
  assert.deepEqual(result.workspace.lessons[0].problems.slice(-2).map(problem => problem.title), ['첫 번째 문제', '두 번째 문제']);
  assert.deepEqual(events.filter(event => event.type === 'step' && event.status === 'done').map(event => event.label),
    ['첫 번째 문제', '두 번째 문제']);
  assert.match(model.calls[1].messages.at(-1).content, /방금 생성된 항목과 ID/);
});

test('생성 검증 오류는 완료 응답이어도 한 번 수정 재시도한다', async () => {
  const { w } = sample();
  const events = [];
  const model = scripted([
    { done: true, actions: [act('create_lesson', { data: { title: '자바 자료형', settings: { language: 'java', aiHelp: true } } })] },
    { done: true, actions: [act('create_lesson', { data: { title: '자바 자료형', settings: { language: 'java' } } })] }
  ]);
  const result = await runFixtureAgent({ workspace: w, message: '자바 자료형 수업을 만들어 줘', getMode: () => 'always', run: model.run, emit: event => events.push(event) });
  assert.equal(result.workspace.lessons.at(-1).title, '자바 자료형');
  assert.equal(model.calls.length, 2);
  assert.match(model.calls[1].messages.at(-1).content, /지원하지 않는 설정: aiHelp/);
  assert.equal(events.filter(event => event.type === 'step' && event.status === 'failed').length, 1);
  assert.equal(events.filter(event => event.type === 'step' && event.status === 'done').length, 1);
});

test('교사 화면이 적용을 거절하면 다음 변경을 실행하지 않는다', async () => {
  const { w, lessonId } = sample();
  const action = act('create_problem', { lessonId, data: { title: '새 문제' } });
  const model = scripted([{ done: true, actions: [action, action] }]);
  const events = [];
  const attempts = [];
  await assert.rejects(runFixtureAgent({ workspace: w, message: '문제를 추가해 줘', getMode: () => 'always',
    run: model.run, emit: event => events.push(event),
    commitWorkspace: async event => { attempts.push(event); return false; } }), /워크스페이스/);
  assert.equal(attempts.length, 1);
  assert.equal(events.some(event => event.type === 'step' && event.status === 'done'), false);
});

test('수업 읽기에 숨긴 설명을 보내지 않고 태그 밖 수정은 승인 전에 차단한다', async () => {
  const { w, lessonId, problemId } = sample();
  const model = scripted([
    { done: false, actions: [act('read_lesson', { lessonId })] },
    { done: true, actions: [act('delete_lesson', { lessonId })] }
  ]);
  const result = await runFixtureAgent({ workspace: w, message: '@문제:합 구하기 를 점검해 줘', focus: { sections: [] },
    getMode: () => 'ask', run: model.run, approve: async () => assert.fail('태그 밖 작업을 승인 요청함') });
  assert.doesNotMatch(model.calls[1].messages.at(-1).content, /1부터 N까지 합/);
  assert.equal(result.outcome.failed, 1);
  assert.equal(result.changes.length, 0);
  assert.equal(result.workspace.lessons[0].problems[0].id, problemId);
  assert.doesNotMatch(result.reply, /^작업을 마쳤습니다/);

  const referenceOnly = scripted([{ done: true, actions: [act('create_lesson', { data: { title: '새 수업' } })] }]);
  const expanded = await runFixtureAgent({ workspace: w, message: '@문제:합 구하기 를 참고해 새 수업 만들기',
    focus: { restrictEdits: false }, getMode: () => 'always', run: referenceOnly.run });
  assert.equal(expanded.workspace.lessons.at(-1).title, '새 수업');
});

test('계획 검토 전에는 적용하지 않고 선택한 작업을 한 번에 반영한다', async () => {
  const { w } = sample();
  const model = scripted([
    { done: false, actions: [
      act('create_lesson', { data: { title: '첫 수업' } }),
      act('create_lesson', { data: { title: '둘째 수업' } })
    ] },
    { done: true, actions: [act('create_lesson', { data: { title: '둘째 수업' } })] }
  ]);
  let reviewed = false, commits = 0;
  const result = await runFixtureAgent({ workspace: w, message: '수업 2개 만들기', plan: true, getMode: () => 'always', run: model.run,
    review: async ({ entries }) => {
      assert.equal(commits, 0);
      assert.deepEqual(entries.map(entry => entry.label), ['첫 수업', '둘째 수업']);
      assert.equal(entries[0].diff[0].after, '첫 수업');
      reviewed = true;
      return [entries[1].id];
    },
    commitWorkspace: async ({ workspace }) => { assert.equal(reviewed, true); commits++; assert.equal(workspace.lessons.at(-1).title, '둘째 수업'); return true; }
  });
  assert.equal(commits, 1);
  assert.equal(result.changes.length, 1);
  assert.equal(result.workspace.lessons.some(lesson => lesson.title === '첫 수업'), false);
});

test('계획에서 코드와 테스트가 있는 문제를 적용하고, 선행 수업을 빼면 전체 적용을 멈춘다', async () => {
  const { w } = sample();
  const runPlan = async includeLesson => {
    let round = 0;
    return runFixtureAgent({ workspace: w, message: '새 수업과 문제를 만들기', plan: true, getMode: () => 'ask',
      run: async ({ messages }) => {
        if (!round++) return { json: { done: false, actions: [act('create_lesson', { data: { title: '새 수업' } })] } };
        const lessonId = /새 ID ([\w-]+)/.exec(messages.at(-1).content)[1];
        return { json: { done: true, actions: [act('create_problem', { lessonId, data: { title: '출력 연습',
          files: [{ path: 'Main.java', content: 'class Main {}' }],
          referenceCode: { 'Main.java': 'class Main { public static void main(String[] a) { System.out.println(1); } }' },
          tests: [{ type: 'console', input: '', expectedOutput: '1' }] } })] } };
      },
      review: async ({ entries }) => (includeLesson ? entries : entries.slice(1)).map(entry => entry.id),
      commitWorkspace: async () => { assert.equal(includeLesson, true); return true; }
    });
  };
  const result = await runPlan(true);
  const created = result.workspace.lessons.at(-1).problems[0];
  assert.match(created.referenceCode[created.files[0].id], /println/);
  assert.equal(result.outcome.applied, 2);
  await assert.rejects(runPlan(false), /선택한 변경을 함께 적용할 수 없습니다/);
});

test('이름이 겹치는 태그는 직접 고른 ID로만 변경할 수 있다', async () => {
  const { w, lessonId, problemId } = sample();
  const duplicate = agent.applyAction(w, act('create_problem', { lessonId, data: { title: '합 구하기' } })).workspace;
  const model = scripted([{ done: true, actions: [act('update_problem', { problemId, data: { hint: '힌트' } })] }]);
  await assert.rejects(runFixtureAgent({ workspace: duplicate, message: '@문제:합 구하기 수정', getMode: () => 'always', run: model.run }), /같은 이름/);
  assert.equal(model.calls.length, 0);
  const result = await runFixtureAgent({ workspace: duplicate, message: `@문제:#${problemId} 수정`, getMode: () => 'always', run: model.run });
  assert.equal(result.outcome.applied, 1);
  assert.equal(result.workspace.lessons[0].problems[0].hint, '힌트');
});

test('모델 응답 대기 중 받은 추가 지시는 이전 동작을 건너뛰고 같은 요청에 반영된다', async () => {
  const { w } = sample();
  const commands = [], events = [];
  let round = 0;
  const result = await runFixtureAgent({ workspace: w, message: '수업 만들기', getMode: () => 'always',
    takeGuidance: () => commands.splice(0), emit: event => events.push(event),
    run: async ({ messages }) => {
      if (!round++) {
        commands.push({ id: 'guide', text: '새 수업 제목은 GUI로 해 줘' });
        return { json: { done: true, actions: [act('create_lesson', { data: { title: '옛 제목' } })] } };
      }
      assert.match(messages.at(-1).content, /새 수업 제목은 GUI/);
      return { json: { done: true, actions: [act('create_lesson', { data: { title: 'GUI' } })] } };
    }
  });
  assert.equal(result.workspace.lessons.at(-1).title, 'GUI');
  assert.equal(result.changes.length, 1);
  assert.equal(events.filter(event => event.type === 'workspace').length, 1);
  assert.ok(events.some(event => event.type === 'guidance' && event.id === 'guide' && event.status === 'applied'));
  assert.match(agent.remember([], '수업 만들기', result)[1].content, /새 수업 제목은 GUI/);
});

test('계획 작성 중 새 지시가 오면 기존 초안의 적용을 제외한다', async () => {
  const { w } = sample();
  const commands = [], events = [];
  let round = 0;
  const result = await runFixtureAgent({ workspace: w, message: '수업 만들기', getMode: () => 'ask', plan: true,
    takeGuidance: () => commands.splice(0), emit: event => events.push(event),
    run: async () => {
      round++;
      if (round === 2) commands.push({ id: 'guide', text: 'Swing으로 다시 계획해 줘' });
      const title = round < 3 ? '이전 초안' : 'Swing';
      return { json: { done: round > 1, actions: [act('create_lesson', { data: { title } })] } };
    },
    review: async ({ entries }) => { assert.deepEqual(entries.map(entry => entry.label), ['Swing']); return entries.map(entry => entry.id); }
  });
  assert.ok(events.some(event => event.type === 'step' && event.label === '이전 초안' && event.status === 'skipped'));
  assert.equal(result.workspace.lessons.at(-1).title, 'Swing');
  assert.equal(result.outcome.skipped, 1);
});

test('변경 저장 중 접수한 지시는 이미 적용한 변경을 보존하고 나머지 동작을 바꾼다', async () => {
  const { w } = sample();
  const commands = [];
  let commits = 0, round = 0;
  const result = await runFixtureAgent({ workspace: w, message: '수업 추가', getMode: () => 'always',
    takeGuidance: () => commands.splice(0),
    commitWorkspace: async () => {
      if (++commits === 1) commands.push({ id: 'guide', text: '둘째 수업을 Swing으로 바꿔 줘' });
      return true;
    },
    run: async ({ messages }) => {
      if (!round++) return { json: { done: true, actions: [
        act('create_lesson', { data: { title: '첫 수업' } }),
        act('create_lesson', { data: { title: '이전 둘째 수업' } })
      ] } };
      assert.match(messages.at(-1).content, /첫 수업.*적용됨/);
      assert.match(messages.at(-1).content, /둘째 수업을 Swing/);
      return { json: { done: true, actions: [act('create_lesson', { data: { title: 'Swing' } })] } };
    }
  });
  assert.deepEqual(result.workspace.lessons.slice(-2).map(lesson => lesson.title), ['첫 수업', 'Swing']);
  assert.equal(commits, 2);
});

test('교사 IPC는 변경 적용 확인을 기다리고, 응답 없는 모델을 중지한 뒤 다시 요청할 수 있다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-ai-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { w, lessonId } = sample();
  const sender = new EventEmitter();
  sender.isDestroyed = () => false;
  sender.send = (_channel, event) => sender.emit(event.type, event);
  const handlers = new Map();
  registerAiHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    userData: dir, role: 'teacher', getMainWindow: () => ({ webContents: sender })
  });
  const invoke = (channel, payload) => handlers.get(`ai:agent-${channel}`)({ sender }, payload);
  const request = { workspace: w, message: '새 문제', mode: 'always', provider: 'cloudflare' };
  const action = act('create_problem', { lessonId, data: { title: '새 문제' } });
  const response = value => Response.json({ choices: [{ message: { content: JSON.stringify(value) }, finish_reason: 'stop' }] });
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/models/search')) return Response.json({ success: true, result: [{ name: '@cf/openai/gpt-oss-20b' }] });
    return response({ message: '문제를 추가했습니다.', done: true, actions: [action] });
  });
  await handlers.get('ai:login')({ sender }, { provider: 'cloudflare', accountId: 'a'.repeat(32), apiKey: 'test-token-'.repeat(4) });
  const checkpoint = once(sender, 'workspace');
  const completed = invoke('send', request);
  const [change] = await checkpoint;
  assert.throws(() => invoke('steer', { workspaceId: 'another', text: '범위 변경' }), /현재 작업/);
  assert.equal(invoke('applied', { id: 'stale', applied: true }), false);
  assert.throws(() => invoke('reset'), /작업 중/);
  assert.equal(invoke('applied', { id: change.id, applied: true, checkpoint: 4, saved: true }), true);
  const outcome = await completed;
  assert.equal(outcome.changes.length, 1);
  assert.equal(outcome.outcome.saved, true);

  fetch.mock.mockImplementation(() => new Promise(() => {}));
  const stalled = invoke('send', request);
  invoke('cancel');
  await assert.rejects(stalled, /취소/);
  fetch.mock.mockImplementation(async () => response({ message: '확인했습니다.', done: true, actions: [] }));
  assert.equal((await invoke('send', request)).reply, '확인했습니다.');
  let resolveModel, issued = 0;
  fetch.mock.mockImplementation((_url, options) => {
    if (issued++ === 0) return new Promise(resolve => { resolveModel = resolve; });
    assert.match(JSON.parse(options.body).messages.at(-1).content, /수업 이름만 알려 줘/);
    return Promise.resolve(response({ message: '수업 이름을 확인했습니다.', done: true, actions: [] }));
  });
  const steered = invoke('send', request);
  assert.equal(invoke('steer', { workspaceId: w.id, text: '수업 이름만 알려 줘' }), true);
  resolveModel(response({ done: true, actions: [action] }));
  assert.equal((await steered).changes.length, 0);
  assert.equal(issued, 2);
  const [saved] = invoke('sessions');
  assert.equal(invoke('sessions', { workspaceId: 'another' }).length, 0);
  assert.throws(() => invoke('open', { id: saved.id, workspaceId: 'another' }), /워크스페이스/);
  invoke('reset');
  const restored = invoke('open', { id: saved.id });
  const restoredStep = restored.messages[1].entries.find(entry => entry.type === 'step');
  assert.equal(restoredStep.status, 'done');
  assert.equal(restoredStep.target.id, change.workspace.lessons[0].problems.at(-1).id);
  assert.equal(restored.messages[1].checkpoint, 4);
  assert.equal(restoredStep.checkpoint, 4);
  assert.equal(restoredStep.checkpointWorkspaceId, w.id);
  const restoredEntries = restored.messages.at(-1).entries;
  assert.deepEqual(restoredEntries.filter(entry => entry.type === 'guidance'), [{ type: 'guidance', text: '수업 이름만 알려 줘', status: 'applied' }]);
  assert.ok(restoredEntries.some(entry => entry.type === 'skill' && entry.reason === 'assisted' && entry.names.includes('problem-authoring')), '자동 로드된 Skill 기록도 복원한다');
  assert.equal(sender.listenerCount('destroyed'), 0);
});


test('태그된 수업을 다시 만들 때 기존 수업을 보존하고 같은 ID 및 위치에서만 교체한다', async () => {
  const { w, lessonId } = sample();
  const extra = agent.applyAction(w, act('create_lesson', { data: { title: '다른 수업' } })).workspace;
  const events = [];
  const model = scripted([
    { done: false, actions: [act('delete_lesson', { lessonId })] },
    { done: false, actions: [act('create_lesson', { data: { title: '반복문', settings: { language: 'csharp' } } })] },
    { done: true, actions: [act('create_problem', { lessonId, data: { title: '화면 실습', externalIde: { enabled: true } } })] }
  ]);
  const result = await runFixtureAgent({ workspace: extra, message: '@수업:반복문 을 다시 처음부터 만들어줘', getMode: () => 'always', run: model.run, emit: event => events.push(event) });
  assert.equal(result.workspace.lessons.length, 2);
  assert.equal(result.workspace.lessons[0].id, lessonId);
  assert.deepEqual(result.workspace.lessons[1], extra.lessons[1]);
  assert.equal(result.workspace.lessons[0].problems[0].externalIde.enabled, true);
  assert.equal(events.filter(e => e.type === 'workspace').length, 2, '삭제만 별도로 적용하지 않는다');
  assert.equal(events.find(e => e.type === 'workspace').workspace.lessons[0].id, lessonId);
});

test('태그 재구성이 실패하거나 범위 밖 작업을 반복하면 원본을 보존하고 종료한다', async () => {
  const { w, lessonId } = sample();
  const events = [];
  const denied = act('create_lesson', { data: { title: '다른 수업' } });
  const model = scripted([
    { done: false, actions: [act('delete_lesson', { lessonId })] },
    { done: false, actions: [denied] },
    { done: false, actions: [denied] }
  ]);
  const result = await runFixtureAgent({ workspace: w, message: '@수업:반복문 다시 처음부터 만들어줘', getMode: () => 'always', run: model.run, emit: event => events.push(event) });
  assert.deepEqual(result.workspace, w);
  assert.match(result.reply, /기존 수업을 보존/);
  assert.equal(model.calls.length, 3);
  assert.equal(events.filter(e => e.type === 'step' && e.status === 'failed').length, 1);
  assert.equal(events.filter(e => e.type === 'workspace').length, 0);
});

test('태그 재구성 도중 API 오류가 발생해도 수업 삭제를 적용하지 않는다', async () => {
  const { w, lessonId } = sample();
  let calls = 0; const commits = [];
  await assert.rejects(runFixtureAgent({ workspace: w, message: '@수업:반복문 다시 처음부터 만들어줘', getMode: () => 'always',
    run: async () => { if (calls++ === 0) return { json: { done: false, actions: [act('delete_lesson', { lessonId })] } }; throw new Error('HTTP 503'); },
    commitWorkspace: async event => { commits.push(event); return true; }
  }), /503/);
  assert.equal(commits.length, 0);
});

test('교사 IPC는 연속 추가·수정·삭제의 복원 지점을 각 카드에 구분해 저장한다', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-ai-restore-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { w, lessonId, problemId } = sample();
  const sender = new EventEmitter(); sender.isDestroyed = () => false;
  sender.send = (_channel, event) => sender.emit(event.type, event);
  const handlers = new Map();
  registerAiHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    userData: dir, role: 'teacher', getMainWindow: () => ({ webContents: sender })
  });
  const invoke = (channel, payload) => handlers.get(`ai:agent-${channel}`)({ sender }, payload);
  const steps = [
    { done: false, actions: [act('create_problem', { lessonId, data: { title: '추가' } })] },
    { done: true, actions: [act('update_problem', { problemId, data: { title: '수정' } }), act('delete_problem', { problemId })] }
  ];
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/models/search')
    ? Response.json({ success: true, result: [{ name: '@cf/openai/gpt-oss-20b' }] })
    : Response.json({ choices: [{ message: { content: JSON.stringify(steps.shift()) }, finish_reason: 'stop' }] }));
  await handlers.get('ai:login')({ sender }, { provider: 'cloudflare', accountId: 'a'.repeat(32), apiKey: 'test-token-'.repeat(4) });
  let revision = 4;
  sender.on('workspace', event => invoke('applied', { id: event.id, applied: true, saved: true, checkpoint: revision++ }));
  const done = [];
  sender.on('step', event => { if (event.status === 'done') done.push(event); });
  const result = await invoke('send', { workspace: w, message: '추가 수정 삭제', mode: 'always', provider: 'cloudflare' });
  assert.equal(result.changes.length, 3);
  assert.deepEqual(done.map(event => event.checkpoint), [4, 5, 6]);
  assert.ok(done.every(event => event.checkpointWorkspaceId === w.id));
  const [session] = invoke('sessions');
  invoke('reset');
  const restored = invoke('open', { id: session.id });
  assert.deepEqual(restored.messages[1].entries.filter(entry => entry.type === 'step').map(entry => entry.checkpoint), [4, 5, 6]);
});

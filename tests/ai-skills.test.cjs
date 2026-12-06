'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSession, parseDiscovery } = require('../core/ai/skill-engine.cjs');
const guard = require('../core/ai/tutor-guard.cjs');
const agent = require('../core/ai/agent.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const { tutorAsk } = require('../core/ai/tutor.cjs');

test('skills: catalog is metadata only, scoped and isolated per request', () => {
  const student = createSession('student');
  assert.match(student.catalog(), /code-comment/);
  assert.doesNotMatch(student.catalog(), /test-authoring|author-solution/);
  assert.equal(student.prompt(), '');
  const first = student.load(['code-comment', '../agent.cjs', 'test-authoring', 'code-comment']);
  assert.deepEqual(first.added, ['code-comment']);
  assert.equal(first.rejected.length, 2);
  assert.match(student.prompt(), /100자 이내/);
  assert.equal(student.load(['code-comment']).added.length, 0);
  assert.equal(createSession('student').prompt(), '');
  assert.doesNotMatch(createSession('student', { canFocus: false }).catalog(), /code-comment/);
  assert.doesNotMatch(createSession('teacher').catalog(), /code-comment|author-solution/);
  const quick = createSession('teacher', { quickAuthoring: true });
  assert.deepEqual(quick.load(['author-solution']).added, ['author-solution']);
  assert.equal(quick.load(['test-authoring']).rejected.length, 1);
});

test('skills: strict internal discovery marker', () => {
  assert.deepEqual(parseDiscovery('[[CLIO_SKILLS:code-highlight, code-note]]'), ['code-highlight', 'code-note']);
  assert.equal(parseDiscovery('일반 답변'), null);
  assert.deepEqual(parseDiscovery('앞 문장 [[CLIO_SKILLS:code-note]]'), []);
  assert.deepEqual(parseDiscovery('[[CLIO_SKILLS:../secret]]'), []);
});

test('skills: teacher reads only chosen instructions then resumes normal loop', async () => {
  const calls = [];
  const w = createWorkspace('Skill test');
  const result = await agent.runAgent({ workspace: w, message: '테스트 작성법을 설명해 줘', getMode: () => 'ask',
    run: async request => {
      calls.push(request);
      if (calls.length === 1) return { json: { actions: [{ op: 'read_skill', lessonId: '', problemId: '', data: '{"name":"test-authoring"}', index: -1 }], questions: [], message: '', done: false } };
      return { json: { actions: [], questions: [], message: '테스트 안내', done: true } };
    }, approve: () => { throw new Error('read_skill must not ask for change approval'); } });
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[0].system, /JUnit\(Java\)/);
  assert.match(calls[1].system, /JUnit\(Java\)/);
  assert.doesNotMatch(calls[1].system, /framework:"v4/);
  assert.equal(result.reply, '테스트 안내');
  assert.equal(result.changes.length, 0);
});

test('skills: student requests one skill before reviewed answer; no marker is published', async () => {
  const calls = [], published = [];
  const service = { resolve: () => ({ provider: 'openai' }), run: async (_target, request) => {
    calls.push(request);
    if (request.schema === guard.REVIEW_SCHEMA) return { json: { approved: true, reason: '' } };
    if (calls.length === 1) return { text: '[[CLIO_SKILLS:learning-guide]]' };
    return { text: '변수는 값을 저장하는 이름입니다.' };
  } };
  const item = { problem: { id: 'p', title: '변수', type: 'theory', description: '변수 학습', aiHelp: true }, settings: { language: 'java' }, files: [] };
  const answer = await tutorAsk(service, { item, history: [], question: '변수가 뭐야?', onText: s => published.push(s) });
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls[0].system, /학생의 현재 이해 수준/);
  assert.match(calls[1].system, /학생의 현재 이해 수준/);
  assert.equal(answer.reply, '변수는 값을 저장하는 이름입니다.');
  assert.deepEqual(published, [answer.reply]);
});

test('tool runtime: dynamic schemas and field-specific teacher dependencies', () => {
  const tools = require('../core/ai/tool-registry.cjs');
  const teacher = createSession('teacher');
  const ops = () => tools.teacherSchema(agent.STEP_SCHEMA, teacher).properties.actions.items.properties.op.enum;
  assert.deepEqual(ops(), ['read_workspace', 'read_lesson', 'read_problem', 'read_skill']);
  teacher.load(['problem-authoring']);
  assert.ok(ops().includes('create_problem'));
  assert.ok(!ops().includes('delete_lesson'));
  assert.deepEqual(tools.teacherRequired({ op: 'update_problem', data: '{"tests":[],"externalIde":{}}' }), ['problem-authoring','test-authoring','external-ide']);
  const student = createSession('student');
  assert.deepEqual(tools.studentSchema(guard.CODE_REPLY_SCHEMA, student).required, ['reply']);
  student.load(['code-comment','code-note']);
  assert.deepEqual(tools.studentSchema(guard.CODE_REPLY_SCHEMA, student, ['comment']).required, ['reply','comments']);
  assert.deepEqual(tools.studentSchema(guard.CODE_REPLY_SCHEMA, student, ['note']).required, ['reply','highlights']);
});
test('tool runtime: invalid repeated discovery recovers without enabling further discovery', async () => {
  const events = [], calls = [], usages = [];
  const result = await agent.runAgent({ workspace: createWorkspace('Skill test'), message: '수업을 알려 줘',
    getMode: () => 'ask', emit: e => events.push(e), onRequest: info => usages.push(info),
    run: async request => {
      calls.push(request);
      if (calls.length === 1) return { json: { actions: [{ op: 'read_skill', data: '{"name":"../bad"}' }], questions: [], message: '', done: false } };
      return { json: { actions: [], questions: [], message: '확인했습니다.', done: true } };
    } });
  assert.equal(result.reply, '확인했습니다.');
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].schema.properties.actions.items.properties.op.enum.includes('read_skill'));
  assert.ok(events.some(e => e.type === 'skill' && e.reason === 'fallback'));
  assert.equal(usages.length, 2);
  assert.match(calls[1].system, /Clio Skill: workspace-management/);
  const { requestUsage } = require('../core/ai/context.cjs');
  for (let i = 0; i < calls.length; i++) {
    const expected = requestUsage(calls[i]);
    assert.equal(usages[i].systemTokens, expected.systemTokens);
    assert.equal(usages[i].used, expected.used);
    assert.equal(usages[i].requests, i + 1);
  }
  assert.equal(usages[1].total, usages[0].used + usages[1].used);
  assert.equal(usages[1].peak, Math.max(usages[0].used, usages[1].used));
});
test('tool runtime: local routing skips discovery and explicit tools stay isolated', () => {
  const router = require('../core/ai/skill-router.cjs');
  assert.equal(router.routeMode({ provider: 'ollama' }), 'automatic');
  assert.equal(router.routeMode({ model: 'qwen3.5' }), 'assisted');
  assert.deepEqual(router.studentSkills('@주석', { canFocus: true, explicit: ['comment'], mode: 'automatic' }), ['code-comment']);
  assert.ok(router.teacherSkills('C# Visual Studio 테스트 문제 생성').includes('external-ide'));
});
test('tool runtime: actual request estimate includes system and schema', () => {
  const { requestUsage } = require('../core/ai/context.cjs');
  const usage = requestUsage({ system: 'abcd', messages: [{ role: 'user', content: 'abcd' }], schema: { type: 'object' } });
  assert.equal(usage.systemTokens, 1);
  assert.equal(usage.messageTokens, 5);
  assert.ok(usage.schemaTokens > 0);
  assert.equal(usage.used, usage.systemTokens + usage.messageTokens + usage.schemaTokens);
});

test('teacher must regenerate with Skill before approval and commit', async () => {
  let w = createWorkspace('Skill test');
  w = agent.applyAction(w, { op: 'create_lesson', data: '{"title":"수업"}' }).workspace;
  const lessonId = w.lessons[0].id, events = [];
  let calls = 0;
  const result = await agent.runAgent({ workspace: w, message: '문제 추가', getMode: () => 'ask', emit: e => events.push(e),
    run: async request => {
      if (++calls === 1) return { json: { actions: [{ op: 'create_problem', lessonId, data: '{"title":"실행 금지"}' }], done: true } };
      assert.match(request.system, /Clio Skill: problem-authoring/);
      assert.ok(!events.some(e => e.type === 'workspace'));
      return { json: { actions: [{ op: 'create_problem', lessonId, data: '{"title":"재생성"}' }], done: true } };
    }, approve: async () => { assert.equal(calls, 2); return true; } });
  assert.equal(calls, 2);
  assert.equal(result.workspace.lessons[0].problems[0].title, '재생성');
});
test('student must regenerate with Skill before independent review', async () => {
  const item = { problem: { id: 'p', title: '변수', type: 'console', description: '변수 학습' }, settings: { language: 'java' }, files: [{ path: 'Main.java', content: 'int count;' }] };
  let calls = 0; const published = [];
  const service = { resolve: () => ({ provider: 'openai' }), run: async (_target, request) => {
    calls++;
    if (request.schema === guard.REVIEW_SCHEMA) return { json: { approved: true, reason: '' } };
    if (calls === 1) return { json: { reply: '공개 금지', highlights: [{ file: 'Main.java', startLine: 1 }] } };
    assert.match(request.system, /Clio Skill: code-highlight/);
    return { json: { reply: '변수 선언을 살펴보세요.', highlights: [{ file: 'Main.java', startLine: 1 }] } };
  } };
  const answer = await tutorAsk(service, { item, history: [], question: '이 코드를 알려줘', onText: s => published.push(s) });
  assert.equal(calls, 3);
  assert.deepEqual(published, ['변수 선언을 살펴보세요.']);
  assert.equal(answer.highlights.length, 1);
});
test('routing uses recent intent and usage accumulates review separately', () => {
  const router = require('../core/ai/skill-router.cjs');
  const { createUsageTracker } = require('../core/ai/context.cjs');
  assert.ok(router.studentSkills('아까처럼 다시 해줘', { canFocus: true, mode: 'automatic', history: [{ role: 'user', content: '주석 추가' }] }).includes('code-comment'));
  const tracker = createUsageTracker();
  tracker.add({ system: 'abcd' }, 'answer');
  const info = tracker.add({ system: 'abcdefgh' }, 'review');
  assert.equal(info.total, 3); assert.equal(info.answerTokens, 1); assert.equal(info.reviewTokens, 2);
});
test('latest teacher fields respect section visibility', () => {
  const { focusProblem } = require('../core/ai/scope.cjs');
  let w = agent.applyAction(createWorkspace('Skill test'), { op: 'create_lesson', data: '{"title":"수업"}' }).workspace;
  w = agent.applyAction(w, { op: 'create_problem', lessonId: w.lessons[0].id, data: JSON.stringify({ title: '화면', aiHelp: true, aiTutorGuidance: '힌트만 제공', deferredGrading: true, projectFolders: ['src'], externalIde: { enabled: false, java: { projectType: 'swing' } }, files: [{ path: 'src/Main.java', content: 'class Main {}' }] }) }).workspace;
  const p = w.lessons[0].problems[0];
  assert.equal(p.aiTutorGuidance, '힌트만 제공');
  assert.equal(p.deferredGrading, true);
  assert.deepEqual(focusProblem(p, ['files']).projectFolders, ['src']);
  assert.equal(focusProblem(p, ['description']).aiTutorGuidance, undefined);
  assert.equal(focusProblem(p, ['settings']).aiTutorGuidance, '힌트만 제공');
  assert.equal(focusProblem(p, ['tests']).deferredGrading, true);
});

test('metadata resolves dependent skills and role-scoped tool bindings', () => {
  const { metadata, bindingsFor } = require('../core/ai/skill-engine.cjs');
  const teacher = createSession('teacher');
  assert.deepEqual(metadata('test-authoring').dependencies, ['problem-authoring']);
  assert.deepEqual(teacher.load(['test-authoring']).added, ['problem-authoring','test-authoring']);
  assert.equal(bindingsFor('teacher').create_problem, 'problem-authoring');
  assert.equal(bindingsFor('student').comment, 'code-comment');
  assert.equal(bindingsFor('student').create_problem, undefined);
  assert.equal(createSession('student').load(['test-authoring']).rejected.length, 1);
});
test('skill records survive chat storage without becoming model instructions', () => {
  const chats = require('../core/ai/chats.cjs');
  const doc = chats.upsert({}, { owner: 'teacher', id: 's', user: '문제 작성', assistant: '완료', entries: [{ type: 'skill', names: ['problem-authoring', '../secret'], reason: 'model' }] });
  const messages = chats.read(doc, 'teacher', 's').messages;
  assert.deepEqual(messages[1].entries, [{ type: 'skill', names: ['problem-authoring'], reason: 'model' }]);
  assert.equal(chats.modelHistory(messages)[1].content, '완료');
});


test('teacher assessment settings are readable, writable, skill-gated and scoped', () => {
  const { focusProblem } = require('../core/ai/scope.cjs');
  const registry = require('../core/ai/tool-registry.cjs');
  const router = require('../core/ai/skill-router.cjs');
  let w = agent.applyAction(createWorkspace('평가'), { op: 'create_lesson', data: '{"title":"시험"}' }).workspace;
  w = agent.applyAction(w, { op: 'create_problem', lessonId: w.lessons[0].id, data: JSON.stringify({
    title: '시험 문제', assessmentMode: 'assessment', requireIdentityConfirmation: true,
    tests: [{ type: 'console', input: '', expectedOutput: 'ok', officialOnly: true }]
  }) }).workspace;
  let p = w.lessons[0].problems[0];
  assert.equal(p.assessmentMode, 'assessment');
  assert.equal(p.requireIdentityConfirmation, true);
  assert.equal(p.tests[0].officialOnly, true);
  assert.equal(focusProblem(p, ['settings']).assessmentMode, 'assessment');
  assert.equal(focusProblem(p, ['settings']).requireIdentityConfirmation, true);
  assert.equal(focusProblem(p, ['description']).assessmentMode, undefined);
  assert.equal(focusProblem(p, ['description']).requireIdentityConfirmation, undefined);
  assert.equal(focusProblem(p, ['tests']).tests[0].officialOnly, true);
  assert.deepEqual(registry.teacherRequired({ op: 'update_problem', data: '{"assessmentMode":"assignment"}' }), ['problem-authoring', 'test-authoring']);
  assert.ok(router.teacherSkills('본인 확인 설정').includes('test-authoring'));
  assert.ok(router.teacherSkills('MSSQL 데이터베이스').includes('external-ide'));
  assert.ok(router.teacherSkills('NuGet 패키지').includes('problem-authoring'));
  w = agent.applyAction(w, { op: 'update_problem', problemId: p.id, data: '{"assessmentMode":"assignment"}' }).workspace;
  p = w.lessons[0].problems[0];
  assert.equal(p.assessmentMode, 'assignment');
  assert.equal(p.requireIdentityConfirmation, undefined);
  assert.equal(p.tests[0].officialOnly, true);
  assert.throws(() => agent.applyAction(w, { op: 'update_problem', problemId: p.id, data: '{"requireIdentityConfirmation":true}' }), /평가 모드/);
  assert.equal(createSession('student').load(['test-authoring']).added.length, 0);
});

test('teacher library context exposes metadata only when settings are included', () => {
  const w = createWorkspace('라이브러리');
  w.libraries = [{ id: 'lib1', name: 'helper.jar', purpose: 'classpath', data: 'DO_NOT_SEND_BINARY' }];
  const shown = agent.systemPrompt(w, null, 'ask', { sections: ['settings'] });
  assert.match(shown, /helper\.jar/);
  assert.match(shown, /lib1/);
  assert.doesNotMatch(shown, /DO_NOT_SEND_BINARY/);
  assert.doesNotMatch(agent.systemPrompt(w, null, 'ask', { sections: ['description'] }), /helper\.jar/);
});

test('new student skill mentions and scoped annotation schema', () => {
  const { parseToolMentions, toolMentionQuery, ANNOTATION_TOOLS } = require('../core/ai/tutor-tools.cjs');
  const { studentSchema, studentProposed } = require('../core/ai/tool-registry.cjs');
  const ids = ANNOTATION_TOOLS.map(tool => tool.id);
  assert.deepEqual(parseToolMentions('@하이라이트+메모 @연결 @집중 @힌트 @체크리스트 @변수 @오류추적 @비교'), ['note', ...ids]);
  assert.equal(toolMentionQuery('@연', 2).items[0].id, 'relation');
  assert.equal(ANNOTATION_TOOLS.length, 7);
  assert.equal(parseToolMentions('@진단 @흐름 @질문 @북마크 @구조 @개념 @이해도 @복습 @연습').length, 0);
  for (const id of ['diagnosis','flow','question','bookmark','structure','concept','understanding','review','practice']) assert.equal(createSession('student').load(['code-' + id]).added.length, 0);
  assert.equal(parseToolMentions('메일@연결').length, 0);
  assert.equal(require('../core/ai/tutor-tools.cjs').TOOL_MENTIONS.length, 10);
  assert.deepEqual(studentProposed({ annotations: [{kind:'diagnosis'},{kind:'flow'},{kind:'practice'}] }), []);
  const session = createSession('student');
  assert.equal(session.load(ids.map(id => 'code-' + id)).added.length, ids.length);
  assert.deepEqual(studentSchema(guard.CODE_REPLY_SCHEMA, session, ['relation']).properties.annotations.items.properties.kind.enum, ['relation']);
  assert.equal(studentSchema(guard.CODE_REPLY_SCHEMA, session, ['highlight']).properties.annotations, undefined);
  assert.deepEqual(studentProposed({ annotations: [{ kind: 'relation' }, { kind: 'unknown' }] }), ['relation']);
  assert.equal(createSession('teacher').load(['code-relation']).added.length, 0);
  assert.equal(createSession('student', { canFocus: false }).load(['code-relation']).added.length, 0);
});

test('all ten student tools can be loaded within the existing token budget',()=>{
  const {TOOL_MENTIONS}=require('../core/ai/tutor-tools.cjs');
  const {STUDENT}=require('../core/ai/tool-registry.cjs');
  const session=createSession('student');
  const ids=TOOL_MENTIONS.map(tool=>STUDENT[tool.id]);
  assert.equal(ids.every(Boolean),true);
  const result=session.load(ids);
  assert.deepEqual(result.rejected,[]);
  assert.equal(ids.every(id=>session.has(id)),true);
  assert.equal(session.usage().estimatedTokens<=session.usage().budget,true);
});

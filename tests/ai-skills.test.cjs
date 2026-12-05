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

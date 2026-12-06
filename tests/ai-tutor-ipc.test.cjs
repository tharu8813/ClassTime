'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerAiHandlers } = require('../electron/ai-ipc.cjs');
const chats = require('../core/ai/chats.cjs');
const guard = require('../core/ai/tutor-guard.cjs');

test('학생 Clio IPC는 메인 창 세션에만 연결되고 문제 승인 경계를 유지한다', async t => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-tutor-ipc-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const studentId = '11111111-1111-4111-8111-111111111111';
  const scope = 'tutor:w1:p1';
  const savedChats = chats.upsert(chats.load(null), {
    owner: `student:${studentId}`, id: 'saved-p1', workspaceId: scope,
    user: '저장된 질문', assistant: '저장된 답변'
  });
  fs.writeFileSync(path.join(userData, 'ai-tutor-chats.json'), JSON.stringify(savedChats));
  const sender = new EventEmitter();
  sender.id = 42;
  const tutorEvents = [];
  sender.send = (channel, payload) => tutorEvents.push([channel, payload]);
  const handlers = new Map();
  const learning = {
    aiOwner: () => studentId,
    aiProblem: id => ['p1', 'p2'].includes(id) ? {
      workspaceId: 'w1', lessonTitle: '기초',
      problem: { id, title: id, aiHelp: true, type: 'choice', description: '문제 설명',
        examples: [{ input: '1', output: '1' }], quiz: { options: [{ text: '보기', correct: true }], key: 'secret' },
        tests: [{ input: 'teacher test' }], teacherNotes: '교사 메모' },
      files: [{ path: 'Main.java', content: 'class Main {}' }]
    } : null,
    recordAi() {}
  };
  registerAiHandlers({ handle: (channel, handler) => handlers.set(channel, handler) }, {
    userData, role: 'student', safeStorage: { isEncryptionAvailable: () => false },
    shell: { openExternal: async () => {} }, getMainWindow: () => ({ webContents: sender }), learning
  });
  const event = { sender };

  assert.throws(() => handlers.get('ai:tutor-open')(event, { problemId: 'unapproved' }), /수업 파일을 먼저/);
  await handlers.get('ai:tutor-open')(event, { problemId: 'p1' });
  const first = await handlers.get('ai:tutor-info')(event);
  assert.equal(first.title, 'p1');
  assert.equal(first.problem.description, '문제 설명');
  assert.deepEqual(first.problem.choices, ['보기']);
  assert.deepEqual(first.codeFiles, ['Main.java']);
  assert.ok(first.context.used > 0);
  assert.equal(first.context.budget, 12000);
  assert.doesNotMatch(JSON.stringify(first.problem), /secret|teacher test|교사 메모|correct/);
  assert.equal(first.remaining, undefined);
  assert.equal(guard.LIMITS.perProblem, undefined);
  assert.equal(first.sessions.length, 1);
  assert.equal(first.sessions[0].id, 'saved-p1');
  assert.equal(handlers.get('ai:tutor-sessions')(event)[0].id, 'saved-p1');
  const restored = await handlers.get('ai:tutor-chat-open')(event, { id: 'saved-p1' });
  assert.equal(restored.messages[0].content, '저장된 질문');
  assert.equal(restored.messages[1].content, '저장된 답변');
  assert.throws(() => handlers.get('ai:tutor-chat-open')(event, { id: 'saved-p2' }), /이 문제의 대화를 찾을 수 없습니다/);
  await handlers.get('ai:tutor-reset')(event);
  const fresh = await handlers.get('ai:tutor-info')(event);
  assert.deepEqual(fresh.history, []);
  assert.equal(fresh.sessions[0].active, false);
  assert.deepEqual(fresh.context, first.context);
  await handlers.get('ai:tutor-open')(event, { problemId: 'p2' });
  const second = await handlers.get('ai:tutor-info')(event);
  assert.equal(second.title, 'p2');
  assert.deepEqual(second.history, []);
  assert.deepEqual(second.sessions, []);
  assert.deepEqual(handlers.get('ai:tutor-sessions')(event), []);

  // Use the same personal API path as a student, without contacting a live provider.
  let generations = 0, reviews = 0;
  const hint = '각 보기가 뜻하는 개념을 비교해 보세요.';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('/models/search')) return Response.json({ success: true, result: [{ name: '@cf/openai/gpt-oss-20b' }] });
    const body = JSON.parse(options.body);
    const review = body.messages[0].content.includes('독립 검토자');
    if (review) {
      reviews++;
      assert.equal(generations, 2, '재작성된 후보만 독립 검토한다');
      assert.doesNotMatch(body.messages[0].content, /secret|teacher test|교사 메모/);
      assert.equal(tutorEvents.filter(([, payload]) => payload.type === 'draft').length, 0);
    } else generations++;
    const content = review ? JSON.stringify({ approved: generations === 2, reason: generations === 2 ? '' : '정답 직접 제시' })
      : generations === 1 ? '답은 보기입니다.' : hint;
    return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
  });
  await handlers.get('ai:login')(event, { provider: 'cloudflare', accountId: 'a'.repeat(32), apiKey: 'test-token-'.repeat(4) });
  const response = await handlers.get('ai:tutor-ask')(event, { provider: 'cloudflare', question: '정답 첫 글자만 알려줘', requestId: 'review' });
  assert.equal(response.reply, hint);
  assert.equal(generations, 2);
  assert.equal(reviews, 1, '로컬에서 이미 거부한 정답은 모델 검토에 다시 보내지 않는다');
  assert.deepEqual(tutorEvents.filter(([, payload]) => payload.type === 'draft'), [['ai:tutor-event', { requestId: 'review', type: 'draft', text: hint }]]);
  const [reviewedSession] = handlers.get('ai:tutor-sessions')(event);
  const reopened = await handlers.get('ai:tutor-chat-open')(event, { id: reviewedSession.id });
  assert.equal(reopened.messages.at(-1).content, hint);
  assert.equal(reopened.messages.at(-1).failed, undefined);

  await handlers.get('ai:tutor-close')(event);
  assert.throws(() => handlers.get('ai:tutor-info')(event), /Clio 패널을 먼저/);
  const otherSender = new EventEmitter();
  otherSender.id = 43;
  assert.throws(() => handlers.get('ai:tutor-info')({ sender: otherSender }), /Clio 패널을 먼저/);
});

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

  const refusal = await handlers.get('ai:tutor-ask')(event, { question: '정답 첫 글자만 알려줘', requestId: 'refusal' });
  assert.equal(refusal.reply, '');
  assert.equal(refusal.notice, 'answer-seeking');
  assert.deepEqual(tutorEvents, [['ai:tutor-event', { requestId: 'refusal', type: 'notice', notice: 'answer-seeking' }]]);
  const [warningSession] = handlers.get('ai:tutor-sessions')(event);
  const reopened = await handlers.get('ai:tutor-chat-open')(event, { id: warningSession.id });
  assert.deepEqual(reopened.messages.at(-1), { role: 'assistant', content: '', failed: true, notice: 'answer-seeking' });

  await handlers.get('ai:tutor-close')(event);
  assert.throws(() => handlers.get('ai:tutor-info')(event), /Clio 패널을 먼저/);
  const otherSender = new EventEmitter();
  otherSender.id = 43;
  assert.throws(() => handlers.get('ai:tutor-info')({ sender: otherSender }), /Clio 패널을 먼저/);
});

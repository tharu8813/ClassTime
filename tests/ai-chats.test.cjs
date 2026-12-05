'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const chats = require('../core/ai/chats.cjs');

test('AI 대화는 7일 동안만 남고 제목은 첫 요청에서 만든다', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  let doc = chats.load(null, now);
  doc = chats.upsert(doc, { owner: 'teacher', id: 'old', user: '지난 대화', assistant: '지난 답', now: now - 8 * day });
  doc = chats.upsert(doc, { owner: 'teacher', id: 'week', user: '이번 주 수업 채워 줘', assistant: '수업을 추가했습니다.', now: now - 6 * day });
  doc = chats.upsert(doc, { owner: 'teacher', id: 'week', user: '테스트도 넣어 줘', assistant: '테스트를 넣었습니다.', now: now - 2 * day });
  doc = chats.upsert(doc, { owner: 'nope', id: 'x', user: '버림', assistant: '버림', now });
  const saved = chats.load(doc, now);
  assert.deepEqual(saved.owners.teacher.sessions.map(session => session.id), ['week']);
  const session = chats.read(saved, 'teacher', 'week');
  assert.equal(session.title, '이번 주 수업 채워 줘');
  assert.equal(session.messages.length, 4);
  assert.equal(session.messages[2].content, '테스트도 넣어 줘');
  assert.deepEqual(chats.list(saved, 'teacher', 'week'), [{ id: 'week', title: session.title, updatedAt: session.updatedAt, active: true }]);
  assert.equal(chats.read(saved, 'teacher', 'missing'), null);
});

test('작업 카드와 질문·답변은 저장 후에도 같은 순서로 복원된다', () => {
  const entries = [
    { type: 'step', op: 'read_workspace', kind: 'read', label: '워크스페이스 구조', status: 'done', caption: '수업 1개' },
    { type: 'qa', questions: [{ id: 'lang', prompt: '언어를 골라 주세요.' }], answers: [{ id: 'lang', text: 'Java' }] },
    { type: 'step', op: 'create_problem', kind: 'change', label: '반복문 문제', status: 'done',
      target: { workspaceId: 'ws', kind: 'problem', id: 'p' } },
    { type: 'step', op: 'delete_problem', kind: 'delete', label: '이전 문제', status: 'pending' }
  ];
  const now = Date.now();
  const doc = chats.upsert(chats.load(null), {
    owner: 'teacher', id: 'work', user: '문제를 만들어 줘', assistant: 'AI 요청을 취소했습니다.', failed: true, entries, now
  });
  const session = chats.read(chats.load(JSON.parse(JSON.stringify(doc)), now), 'teacher', 'work');
  const reply = session.messages[1];
  assert.equal(reply.failed, true);
  assert.deepEqual(reply.entries.map(entry => entry.type), ['step', 'qa', 'step', 'step']);
  assert.equal(reply.entries[0].caption, '수업 1개');
  assert.deepEqual(reply.entries[1].answers, [{ id: 'lang', text: 'Java' }]);
  assert.deepEqual(reply.entries[2].target, entries[2].target);
  assert.equal(reply.entries[3].status, 'interrupted');
  assert.deepEqual(chats.modelHistory(session.messages), []);

  const continued = chats.upsert(doc, { owner: 'teacher', id: 'work', user: '다시 진행', assistant: '완료했습니다.', entries, now });
  const restored = chats.modelHistory(chats.read(continued, 'teacher', 'work').messages);
  assert.equal(restored.length, 2);
  assert.match(restored[1].content, /언어를 골라 주세요\. → Java/);
  assert.match(restored[1].content, /create_problem 반복문 문제/);
  assert.doesNotMatch(restored[1].content, /이전 문제|워크스페이스 구조/);
});

test('진행 내역을 다시 저장해도 현재 요청을 중복 추가하지 않는다', () => {
  const first = { owner: 'teacher', id: 'chat', workspaceId: 'ws', turnId: 'turn', user: '작업을 시작해 줘' };
  let doc = chats.upsert(chats.load(null), { ...first, assistant: '진행 중', failed: true });
  doc = chats.upsert(doc, { ...first, assistant: '완료', checkpoint: 3, outcome: { applied: 1, saved: true } });
  const saved = chats.read(doc, 'teacher', 'chat');
  assert.deepEqual(saved.messages.map(message => message.content), [first.user, '완료']);
  assert.equal(saved.messages[1].checkpoint, 3);
  assert.equal(saved.messages[1].failed, undefined);
  assert.equal(chats.list(doc, 'teacher', null, 'other').length, 0);
});

test('학생 대화의 정답 요청 안내는 저장되고 알 수 없는 안내 값은 버린다', () => {
  const owner = 'student:00000000-0000-4000-8000-000000000001';
  let doc = chats.upsert(chats.load(null), { owner, id: 'chat', user: '정답 알려줘', assistant: '개념부터 볼게요.', notice: 'answer-seeking' });
  doc = chats.upsert(doc, { owner, id: 'chat', user: '힌트 줘', assistant: '반복문을 떠올려 보세요.', notice: '<script>' });
  const reloaded = chats.read(chats.load(JSON.parse(JSON.stringify(doc))), owner, 'chat');
  assert.deepEqual(reloaded.messages.map(message => message.notice), [undefined, 'answer-seeking', undefined, undefined]);
  assert.deepEqual(chats.modelHistory(reloaded.messages).map(message => message.content),
    ['정답 알려줘', '개념부터 볼게요.', '힌트 줘', '반복문을 떠올려 보세요.'], '안내 표시는 모델 대화 기록에 섞이지 않는다');
});

test('학생 튜터의 새 경고와 이전 실패 문구는 다시 열어도 답변이 없는 경고다', () => {
  const owner = 'student:00000000-0000-4000-8000-000000000001';
  const session = { owner, id: 'chat', workspaceId: 'tutor:ws:p' };
  let doc = chats.upsert(chats.load(null), { ...session, user: '메모 붙여줘', assistant: '이번에는 코드에 붙일 메모를 만들지 못했어요.' });
  doc = chats.upsert(doc, { ...session, user: '힌트 줘', assistant: '', notice: 'no-reply' });
  const reloaded = chats.read(chats.load(JSON.parse(JSON.stringify(doc))), owner, 'chat');
  assert.deepEqual(reloaded.messages.filter(message => message.role === 'assistant'), [
    { role: 'assistant', content: '', failed: true, notice: 'code-action-failed' },
    { role: 'assistant', content: '', failed: true, notice: 'no-reply' }
  ]);
  assert.deepEqual(chats.modelHistory(reloaded.messages), []);
});

test('개별 작업 복원 지점과 계획 일괄 복원 지점은 저장된 카드에 남는다', () => {
  const entries = [
    { type: 'step', op: 'delete_lesson', kind: 'delete', label: '삭제', status: 'done', checkpoint: 4, checkpointWorkspaceId: 'ws' },
    { type: 'step', op: 'create_problem', kind: 'change', label: '추가', status: 'done', checkpoint: 5, checkpointWorkspaceId: 'ws', checkpointBatch: true },
    { type: 'step', op: 'read_workspace', kind: 'read', label: '읽기', status: 'done', checkpoint: 6, checkpointWorkspaceId: 'ws' },
    { type: 'step', op: 'update_problem', kind: 'change', label: '실패', status: 'failed', checkpoint: 7, checkpointWorkspaceId: 'ws' }
  ];
  const doc = chats.upsert(chats.load(null), { owner: 'teacher', id: 'restore', workspaceId: 'ws', user: '수업 수정', assistant: '완료', entries });
  const restored = chats.read(chats.load(JSON.parse(JSON.stringify(doc))), 'teacher', 'restore').messages[1].entries;
  assert.deepEqual(restored.map(entry => entry.checkpoint), [4, 5, undefined, undefined]);
  assert.equal(restored[1].checkpointBatch, true);
  assert.equal(restored[0].checkpointWorkspaceId, 'ws');
});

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

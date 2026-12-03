'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BUDGET, estimateTokens, usage, compressHistory } = require('../core/ai/context.cjs');

test('대화가 짧으면 그대로 두고, 길어지면 최근 교환은 남기고 앞부분을 요약한다', () => {
  const short = [{ role: 'user', content: '힌트만 고쳐 줘' }, { role: 'assistant', content: '힌트를 고쳤습니다.' }];
  const kept = compressHistory(short);
  assert.equal(kept.compressed, false);
  assert.equal(kept.history.length, 2);
  assert.ok(kept.used < BUDGET * 0.7);

  const history = [];
  for (let index = 0; index < 8; index++) {
    history.push({ role: 'user', content: `요청 ${index} ${'가'.repeat(1800)}` });
    history.push({ role: 'assistant', content: `답변 ${index} ${'나'.repeat(1800)}` });
  }
  const packed = compressHistory(history);
  assert.equal(packed.compressed, true);
  assert.ok(packed.used < estimateTokens(history.map(message => message.content).join('')));
  assert.equal(packed.history.at(-1).content, history.at(-1).content);
  assert.equal(packed.history.at(-2).content, history.at(-2).content);
  assert.match(packed.history[0].content, /이전 대화 요약/);
  assert.ok(packed.ratio < 1);
  const empty = usage([]);
  assert.equal(empty.used, 0);
  assert.equal(empty.ratio, 0);
});

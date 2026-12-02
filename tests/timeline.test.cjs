const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { LearningStore, TIMELINE_LIMIT } = require('../core/learning-store.cjs');

function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-timeline-'));
  const store = new LearningStore(path.join(dir, 'learn.db'));
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return store;
}
const code = (title, text) => ({ kind: 'code', title, text });

test('학습 기록: 자동 저장은 1분 안에서 한 항목으로 합치고, 실행·다른 파일·Ctrl+S는 새 항목', t => {
  const store = open(t), merge = { mergeWithinMs: 60_000 };
  store.addTimeline('s', 'w', 'p', code('Main.java', 'a'), merge);
  store.addTimeline('s', 'w', 'p', code('Main.java', 'ab'), merge);
  store.addTimeline('s', 'w', 'p', code('Main.java', 'abc'), merge);
  assert.deepEqual(store.timeline('s', 'w', 'p').map(e => e.text), ['abc'], '타이핑 중 저장은 최신 코드 한 항목');

  store.addTimeline('s', 'w', 'p', code('Helper.java', 'h'), merge);
  store.addTimeline('s', 'w', 'p', { kind: 'run', title: '프로그램 출력', text: 'ok' });
  store.addTimeline('s', 'w', 'p', code('Main.java', 'abcd'), merge);
  assert.deepEqual(store.timeline('s', 'w', 'p').map(e => `${e.kind}:${e.text}`), ['code:abc', 'code:h', 'run:ok', 'code:abcd']);

  store.sealTimeline('s', 'w', 'p');
  store.addTimeline('s', 'w', 'p', code('Main.java', 'abcde'), merge);
  assert.deepEqual(store.timeline('s', 'w', 'p').slice(-2).map(e => e.text), ['abcd', 'abcde'], 'Ctrl+S 뒤의 편집은 새 항목');
  assert.equal(store.timeline('s', 'w', 'other').length, 0, '다른 문제와 섞이지 않음');
});

test('학습 기록: 1분이 지나면 새 항목, 개수 제한은 문제마다 따로', t => {
  const store = open(t);
  store.addTimeline('s', 'w', 'p', code('Main.java', 'old'), { mergeWithinMs: 60_000 });
  store.db.prepare("UPDATE timeline SET created_at = '2000-01-01T00:00:00.000Z'").run();
  store.addTimeline('s', 'w', 'p', code('Main.java', 'new'), { mergeWithinMs: 60_000 });
  assert.deepEqual(store.timeline('s', 'w', 'p').map(e => e.text), ['old', 'new']);

  for (let i = 0; i < TIMELINE_LIMIT + 10; i++) store.addTimeline('s', 'w', 'busy', { kind: 'run', title: String(i), text: '' });
  assert.equal(store.timeline('s', 'w', 'busy').length, TIMELINE_LIMIT);
  assert.equal(store.timeline('s', 'w', 'busy').at(-1).title, String(TIMELINE_LIMIT + 9), '가장 최근 기록을 남김');
  assert.equal(store.timeline('s', 'w', 'p').length, 2, '바쁜 문제가 다른 문제의 기록을 밀어내지 않음');
});

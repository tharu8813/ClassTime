'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.textContent = '';
    this.value = '';
    this.className = '';
    this.isConnected = true;
    this.style = {};
    const classes = new Set();
    this.classList = { add: name => classes.add(name), contains: name => classes.has(name) };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this[`attr:${name}`] = String(value); }
  getAttribute(name) { return this[`attr:${name}`]; }
  closest() { return null; }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all ? node.all(predicate) : [])]; }
  find(predicate) { return this.all(predicate)[0]; }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const text = node => [node.textContent, ...(node.children || []).flatMap(text)].join('\n');

test('저장 이유는 한국어로, 자동 저장은 묶고, 변화는 수업·문제 수로 요약한다', async () => {
  const { reasonLabel, groupHistory, changeNote, formatWhen, filterEntries } = await import('../src/shared/save-history.mjs');
  assert.equal(reasonLabel('manual'), '직접 저장');
  assert.equal(reasonLabel('restore:3'), '저장본 3 복원');
  assert.equal(reasonLabel('import-legacy'), '수업 이관');
  const now = Date.parse('2026-12-03T03:00:00Z');
  assert.equal(formatWhen(new Date(now - 10_000).toISOString(), now).rel, '방금');
  assert.equal(formatWhen(new Date(now - 5 * 60_000).toISOString(), now).rel, '5분 전');
  const outline = problems => ({ title: '파이썬', lessons: [{ title: '1교시', problems }] });
  const entries = [
    { revision: 4, reason: 'manual', outline: outline(['출력', '입력']) },
    { revision: 3, reason: 'autosave', outline: outline(['출력', '입력']) },
    { revision: 2, reason: 'save', outline: outline(['출력']) },
    { revision: 1, reason: 'create', outline: { title: '새 워크스페이스', lessons: [] } }
  ];
  assert.deepEqual(groupHistory(entries, 4).map(group => [group.kind, group.items.map(item => item.revision)]), [
    ['entry', [4]], ['autosave', [3, 2]], ['entry', [1]]
  ]);
  assert.equal(changeNote(entries[1], entries[3]), '이름 「새 워크스페이스」→「파이썬」 · 수업 0→1 · 문제 0→2');
  assert.equal(changeNote(entries[0], entries[1]), '코드·설정 수정');
  assert.deepEqual(filterEntries(entries, { filter: 'checkpoint' }).map(item => item.revision), [4, 1]);
  assert.deepEqual(filterEntries(entries, { query: '입력' }).map(item => item.revision), [4, 3]);
});

test('저장 이력에서 내용을 펼치고 확인한 뒤에만 복원한다', async t => {
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  const host = new Element('section');
  global.window = {};
  global.document = {
    createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
    getElementById: () => host,
    body: host
  };
  const { mountSaveHistory } = await import('../src/shared/save-history.mjs');
  const now = Date.parse('2026-12-03T03:00:00Z');
  const at = minutes => new Date(now - minutes * 60_000).toISOString();
  const outline = problems => ({ title: '파이썬', lessons: [{ title: '1교시', problems }] });
  const entries = [
    { revision: 5, createdAt: at(1), reason: 'manual', outline: outline(['출력', '입력']) },
    { revision: 4, createdAt: at(2), reason: 'autosave', outline: outline(['출력', '입력']) },
    { revision: 3, createdAt: at(3), reason: 'autosave', outline: outline(['출력']) },
    { revision: 2, createdAt: at(4), reason: 'autosave', outline: outline(['출력']) },
    { revision: 1, createdAt: at(20), reason: 'create', outline: { title: '새 워크스페이스', lessons: [] } }
  ];
  let restored = null;
  mountSaveHistory(host, { entries, currentRevision: 5, workspaceId: 'workspace-test', now, onRestore: revision => { restored = revision; } });
  assert.match(text(host), /저장본 5개 · 현재 #5/);
  assert.match(text(host), /현재/);
  assert.match(text(host), /직접 저장/);
  assert.match(text(host), /자동 저장 3건/);
  assert.match(text(host), /문제 0→2/);
  assert.equal(host.find(node => node.textContent === '이 저장본으로 복원'), undefined);
  const older = host.find(node => node.tag === 'button' && node.getAttribute('data-revision') === '1');
  older.dispatchEvent(new Event('click'));
  const arm = host.find(node => node.textContent === '이 저장본으로 복원');
  assert.ok(arm);
  assert.match(text(host), /수업이 없습니다/);
  arm.dispatchEvent(new Event('click'));
  await tick();
  assert.match(text(host), /새 저장본으로 남습니다/);
  host.find(node => node.textContent === '복원').dispatchEvent(new Event('click'));
  await tick();
  assert.equal(restored, 1);
});

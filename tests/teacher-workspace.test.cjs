'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace } = require('../core/workspace.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));

// A minimal DOM surface lets us exercise the save/close boundary without launching a GUI.
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.textContent = ''; this.isConnected = true; this.style = { setProperty() {} }; this.classList = { add() {} }; }
  append(...children) { this.children.push(...children); }
  replaceChildren() { this.children = []; }
  setAttribute() {}
  remove() {}
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) { const found = child.find(predicate); if (found) return found; }
  }
}
test('교사 화면은 대기 중 편집을 저장하고 정상 종료하며 저장 실패 시 종료하지 않음', async t => {
  const original = { window: global.window, document: global.document, confirm: global.confirm };
  t.after(() => Object.assign(global, original));
  const events = new Map(), saves = []; let fail = false, backupWarning = false, closed = false, stored = createWorkspace();
  global.window = { addEventListener: (name, handler) => events.set(name, handler), close: () => { closed = true; },
    classTime: { invoke: async (channel, payload) => {
      if (channel === 'workspace:recent') return [];
      if (channel === 'workspace:open') return { workspace: structuredClone(stored), revision: 1 };
      assert.equal(channel, 'workspace:save');
      if (fail) throw new Error('저장 공간 부족');
      saves.push(payload); stored = structuredClone(payload.workspace);
      return { workspace: stored, revision: payload.revision + 1, ...(backupWarning ? { warning: '작업은 저장되었으나 별도 백업 생성에 실패했습니다.' } : {}) };
    } } };
  const host = new Element('div');
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host };
  global.confirm = () => false;
  // Avoid the toast timer: only error text matters in this isolated save-boundary test.
  const savedTimeout = global.setTimeout;
  t.after(() => { global.setTimeout = savedTimeout; });
  global.setTimeout = (fn, ms) => { const timer = savedTimeout(fn, ms); timer.unref(); return timer; };
  const { renderTeacherWorkspace, flushWorkspace } = await import('../src/teacher-workspace.mjs');
  renderTeacherWorkspace(host);
  host.find(e => e.textContent === '워크스페이스 열기').dispatchEvent(new Event('click'));
  await tick();
  const title = host.find(e => e.tag === 'label' && e.children.some(child => child.textContent === '워크스페이스 이름')).find(e => e.tag === 'input');
  title.value = '저장할 이름'; title.dispatchEvent(new Event('input'));
  await flushWorkspace();
  assert.equal(saves.at(-1).workspace.title, '저장할 이름');
  backupWarning = true;
  const checkpoint = await flushWorkspace('manual');
  assert.match(checkpoint.warning, /백업 생성에 실패/);
  assert.equal(saves.at(-1).reason, 'manual');
  assert.equal(stored.title, '저장할 이름');
  backupWarning = false;
  title.value = '마지막 편집'; title.dispatchEvent(new Event('input'));
  fail = true; let prevented = false;
  const event = { preventDefault: () => { prevented = true; } };
  events.get('beforeunload')(event); await tick();
  assert.equal(prevented, true); assert.equal(closed, false);
  assert.equal(stored.title, '저장할 이름');
  fail = false;
  events.get('beforeunload')(event); await tick();
  assert.equal(stored.title, '마지막 편집'); assert.equal(closed, true);
});

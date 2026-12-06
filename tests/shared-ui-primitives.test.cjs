'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('common dialog helper names the dialog and closes before removal with focus restoration', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  const events = [];
  global.document = { createElement(tag) { return { tag, attrs: {}, open: true,
    setAttribute(k,v) { this.attrs[k] = v; },
    close() { events.push('close'); this.open = false; },
    remove() { events.push('remove'); }
  }; } };
  const { createDialog, closeDialog, removeDialog } = await import('../src/shared/dom.mjs');
  const dialog = createDialog('app-settings-dialog', { label: '새 파일' });
  assert.equal(dialog.tag, 'dialog');
  assert.equal(dialog.attrs['aria-label'], '새 파일');
  const prior = { isConnected: true, focus(options) { assert.equal(options.preventScroll, true); events.push('focus'); } };
  closeDialog(dialog, prior);
  assert.deepEqual(events, ['close','remove','focus']);
  const named = createDialog('test', { labelledBy: 'title', label: 'ignored' });
  assert.equal(named.attrs['aria-labelledby'], 'title');
  assert.equal(named.attrs['aria-label'], undefined);
  removeDialog(named, { isConnected: false, focus() { assert.fail('detached focus'); } });
  assert.equal(events.at(-1), 'remove');
});
test('status tone aliases distinguish running from success', async () => {
  const { normalizeStatusTone } = await import('../src/shared/dom.mjs');
  for (const [input, expected] of [['running','info'],['success','ok'],['warning','warn'],['error','err'],['ok','ok'],['warn','warn'],['err','err'],['neutral',''],['unknown',''],['constructor','']]) assert.equal(normalizeStatusTone(input), expected);
});

test('dialog removal skips disabled, hidden and unrelated modal focus targets', async () => {
  const { removeDialog } = await import('../src/shared/dom.mjs');
  let removed = 0;
  const dialog = { remove() { removed++; } };
  const fail = () => assert.fail('unexpected focus');
  removeDialog(dialog, { isConnected: true, disabled: true, focus: fail });
  removeDialog(dialog, { isConnected: true, closest: () => ({}), focus: fail });
  dialog.ownerDocument = { activeElement: { closest: () => ({ contains: () => false }) } };
  removeDialog(dialog, { isConnected: true, focus: fail });
  assert.equal(removed, 3);
});

test('toast targets the open modal and reuses its own host without duplicate global id', async () => {
  const { toastTarget } = await import('../src/shared/dom.mjs');
  const outside = {}, body = {};
  const modal = { children: [], querySelector() { return this.children[0] || null; }, append(node) { this.children.push(node); } };
  const doc = { activeElement: { closest: () => modal }, getElementById: () => outside, body, createElement: () => ({}) };
  const first = toastTarget(doc);
  assert.equal(first.className, 'toast-host'); assert.equal(first.id, undefined);
  assert.equal(toastTarget(doc), first); assert.equal(modal.children.length, 1);
  doc.activeElement = null; assert.equal(toastTarget(doc), outside);
  doc.getElementById = () => null; assert.equal(toastTarget(doc), body);
});

test('popup focus restoration rejects controls disabled through fieldsets or hidden by CSS', async () => {
  const { restorePopupFocus } = await import('../src/shared/dom.mjs');
  const base = { isConnected: true, focus() { assert.fail('unavailable control focused'); } };
  assert.equal(restorePopupFocus({ ...base, matches: s => s === ':disabled' }), false);
  assert.equal(restorePopupFocus({ ...base, getClientRects: () => [] }), false);
});

test('keyboard tooltip placement stays inside the viewport and flips above near the bottom', async () => {
  const { tooltipPosition } = await import('../src/shared/keyboard-tooltip.mjs');
  const tip = {width: 100,height: 30};
  assert.deepEqual(tooltipPosition({left:10,right:30,top:12,bottom:32},tip,300,200),{left:8,top:38});
  assert.deepEqual(tooltipPosition({left:280,right:300,top:170,bottom:190},tip,300,200),{left:192,top:134});
  assert.deepEqual(tooltipPosition({left:100,right:120,top:80,bottom:100},tip,300,200),{left:60,top:106});
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
test('backup password dialog identifies mismatches and restores focus on cancel', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  const doc = {};
  class Element extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.children = []; this.attrs = {}; this.value = ''; this.isConnected = true; this.ownerDocument = doc; }
    append(...items) { this.children.push(...items); }
    setAttribute(k,v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    removeAttribute(k) { delete this.attrs[k]; }
    focus() { doc.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
    remove() { this.isConnected = false; }
    all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(child => child.all(predicate))]; }
  }
  doc.createElement = tag => new Element(tag);
  doc.body = new Element('body'); const trigger = new Element('button'); trigger.focus();
  global.document = doc;
  const { requestBackupPassword } = await import('../src/shared/portable-backup-dialog.mjs');
  const result = requestBackupPassword();
  const dialog = doc.body.children[0], [password,confirm] = dialog.all(node => node.type === 'password');
  const form = dialog.all(node => node.tag === 'form')[0];
  const error = dialog.all(node => node.getAttribute('role') === 'alert')[0];
  password.value = 'long-password-123'; confirm.value = 'different';
  form.dispatchEvent(new Event('submit', {cancelable:true}));
  assert.equal(confirm.getAttribute('aria-invalid'), 'true');
  assert.equal(confirm.getAttribute('aria-describedby'), error.id);
  assert.equal(doc.activeElement, confirm);
  confirm.dispatchEvent(new Event('input'));
  assert.equal(confirm.getAttribute('aria-invalid'), null);
  dialog.dispatchEvent(new Event('cancel', {cancelable:true}));
  assert.equal(await result, null);
  assert.equal(password.value, ''); assert.equal(confirm.value, '');
  assert.equal(doc.activeElement, trigger);
});

'use strict';
// Phase 8 post-integration gate. Run explicitly on the integrated candidate, not the baseline QA branch.
// Focus DOM fixture adapted from Phase 1 tests/context-menu.test.cjs, pinned f2fea85.
const { test } = require('node:test');
const assert = require('node:assert/strict');
function installFocusDom(t) {
  const original = { document: global.document, window: global.window };
  t.after(() => Object.assign(global, original));
  class Events {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    fire(type, init = {}) {
      const event = { target: this, type, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...init };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
      return event;
    }
  }
  const doc = new Events(), win = new Events();
  win.innerWidth = 1000; win.innerHeight = 800; doc.defaultView = win;
  class Element extends Events {
    constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = doc;
      this.children = []; this.parentNode = null; this.style = {}; this.disabled = false; this.attrs = {}; }
    get isConnected() { return this === doc.body || !!this.parentNode?.isConnected; }
    setAttribute(key, value) { this.attrs[key] = String(value); }
    getAttribute(key) { return this.attrs[key] ?? null; }
    append(...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node); } }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    closest() { return null; }
    querySelectorAll(selector) {
      const found = [];
      for (const child of this.children) {
        if (selector === 'button:not(:disabled)' && child.tagName === 'BUTTON' && !child.disabled) found.push(child);
        found.push(...child.querySelectorAll(selector));
      }
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { return { left: 20, right: 120, top: 20, bottom: 50, width: 100, height: 100 }; }
    focus() { doc.setFocus(this); }
    blur() { if (doc.activeElement === this) doc.setFocus(doc.body); }
    remove() {
      const parent = this.parentNode;
      if (!parent) return;
      this.removals = (this.removals || 0) + 1;
      if (this.contains(doc.activeElement)) doc.activeElement.blur();
      this.onRemoving?.();
      if (this.parentNode !== parent) throw new Error("The node to be removed is no longer a child of this node. Perhaps it was moved in a 'blur' event handler?");
      parent.children.splice(parent.children.indexOf(this), 1); this.parentNode = null;
    }
  }
  doc.createElement = tag => new Element(tag);
  doc.body = doc.createElement('body'); doc.activeElement = doc.body;
  doc.setFocus = next => {
    const old = doc.activeElement; if (old === next) return;
    doc.activeElement = next;
    for (let node = old; node; node = node.parentNode) node.fire('focusout', { target: old, relatedTarget: next });
  };
  global.document = doc; global.window = win;
  return { doc, win, element: tag => doc.createElement(tag) };
}

test('integrated context menu combines Phase 1 focus and Phase 4 IME guards', async t => {
  const { doc, win, element } = installFocusDom(t);
  const { bindContextMenu, menuAction } = await import('../src/shared/context-menu.mjs');
  const anchor = element('button'), other = element('button');
  doc.body.append(anchor, other); anchor.focus();
  let ran = 0;
  bindContextMenu(anchor, () => [menuAction('실행', () => ran++), menuAction('삭제', () => ran++)]);
  anchor.fire('keydown', { key:'ContextMenu', isComposing:true }); assert.equal(doc.body.children.length,2);
  anchor.fire('keydown', { key:'F10', shiftKey:true, keyCode:229 }); assert.equal(doc.body.children.length,2);
  anchor.fire('keydown', { key:'ContextMenu', defaultPrevented:true }); assert.equal(doc.body.children.length,2);
  anchor.fire('keydown', { key:'ContextMenu' }); let menu = doc.body.children.at(-1);
  assert.equal(menu.getAttribute('role'),'menu'); assert.equal(menu.children[0].tabIndex,-1);
  menu.fire('keydown', { key:'End', keyCode:229 }); assert.equal(doc.activeElement,menu.children[0]);
  menu.fire('keydown', { key:'Escape', isComposing:true }); assert.equal(menu.parentNode,doc.body);
  menu.fire('keydown', { key:'End' }); assert.equal(doc.activeElement,menu.children[1]);
  menu.fire('keydown', { key:'Escape', defaultPrevented:true }); assert.equal(menu.parentNode,doc.body);
  menu.fire('keydown', { key:'Escape' }); assert.equal(menu.parentNode,null); assert.equal(doc.activeElement,anchor);
  anchor.fire('keydown', { key:'ContextMenu' }); menu = doc.body.children.at(-1);
  other.focus(); assert.equal(menu.parentNode,null); assert.equal(doc.activeElement,other);
  anchor.focus(); anchor.fire('keydown', { key:'ContextMenu' }); menu = doc.body.children.at(-1);
  const stale = [...win.listeners.get('blur')][0];
  menu.onRemoving = () => { stale(); win.fire('resize'); };
  const button = menu.children[0]; button.fire('click'); button.fire('click'); await Promise.resolve();
  assert.equal(ran,1); assert.equal(menu.removals,1); assert.equal(win.listeners.get('blur').size,0);
});

test('integrated submission summary is accepted by the unchanged native confirmation contract', async () => {
  const { studentSubmissionSummary, formatStudentSubmissionReview, studentSubmissionSavedNotice } = await import('../src/shared/student-submission-summary.mjs');
  const { createNativeDialogs } = require('../electron/native-dialogs.cjs');
  let calls = 0;
  const { confirm } = createNativeDialogs({ showMessageBox: async () => { calls++; return { response:0 }; } }, { getFocusedWindow: () => null });
  for (const count of [0,1,200,5000]) {
    const problems = Array.from({ length:count }, (_,i) => ({ id:String(i), title:'아주 긴 문제 이름'.repeat(20), ...(i<20 ? { assessmentMode:'assessment' } : {}) }));
    const summary = studentSubmissionSummary({ lessons:[{ title:'수업', problems }] }, {});
    assert.equal(summary.total, summary.passed + summary.deferred + summary.assessment + summary.incomplete);
    for (const warning of ['저장 실패','저장 실패'.repeat(300)]) {
      const detail = formatStudentSubmissionReview(summary,{ saveWarning:warning });
      assert.ok(detail.length <= 4000);
      assert.ok(detail.includes('평가 전용 '+summary.assessment));
      assert.match(detail,/저장 상태: 저장 실패/);
      assert.match(detail,/교사에게 전달된 상태가 아닙니다/);
      if (count >= 200) assert.match(detail,/외 \d+문제/);
      assert.equal(await confirm(null,{message:'제출 전 검토',action:'제출 파일 만들기',detail,warning:true}),true);
    }
  }
  assert.equal(calls,8);
  assert.match(studentSubmissionSavedNotice,/아직 전달되지 않았습니다/);
});

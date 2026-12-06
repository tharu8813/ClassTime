const test = require('node:test');
const assert = require('node:assert/strict');
test('context menu stays inside the viewport', async () => {
  const { menuPosition } = await import('../src/shared/context-menu.mjs');
  assert.deepEqual(menuPosition(990, 790, 220, 160, 1000, 800), { left: 776, top: 636 });
  assert.deepEqual(menuPosition(2, 1, 100, 50, 1000, 800), { left: 4, top: 4 });
});
test('context menu keyboard wraps and handles empty menus', async () => {
  const { menuIndex, buttonMenuAction } = await import('../src/shared/context-menu.mjs');
  assert.equal(menuIndex(2, 3, 'ArrowDown'), 0);
  assert.equal(menuIndex(0, 3, 'ArrowUp'), 2);
  assert.equal(menuIndex(-1, 3, 'ArrowUp'), 2);
  assert.equal(menuIndex(1, 3, 'Home'), 0);
  assert.equal(menuIndex(1, 3, 'End'), 2);
  assert.equal(menuIndex(0, 0, 'Home'), -1);
  let clicked = 0;
  const button = { disabled: true, getAttribute: () => null, textContent: '삭제', click: () => clicked++ };
  const entry = buttonMenuAction(button);
  assert.equal(entry.disabled, true); entry.run(); assert.equal(clicked, 0);
  button.disabled = false; buttonMenuAction(button).run(); assert.equal(clicked, 1);
});

// Mimic Chromium's synchronous focusout inside remove(): re-entering removal of
// the same focused popup detaches it under the outer removal and throws NotFoundError.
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

test('shared menu closes once even when blur/resize callbacks re-enter it during removal', async t => {
  const { doc, win, element } = installFocusDom(t);
  const { bindContextMenu, menuAction } = await import('../src/shared/context-menu.mjs');
  const anchor = element('button'); doc.body.append(anchor); anchor.focus();
  let ran = 0;
  bindContextMenu(anchor, () => [menuAction('실행', () => ran++)]);
  anchor.fire('contextmenu', { clientX: 30, clientY: 40 });
  const popup = doc.body.children.at(-1), button = popup.children[0];
  const queuedBlur = [...win.listeners.get('blur')][0];
  popup.onRemoving = () => { queuedBlur(); win.fire('resize'); };
  button.fire('click'); button.fire('click');
  await Promise.resolve();
  assert.equal(ran, 1); assert.equal(popup.removals, 1);
  assert.equal(popup.parentNode, null); assert.equal(doc.activeElement, anchor);
  assert.equal(win.listeners.get('blur').size, 0);
  assert.equal(doc.listeners.get('pointerdown').size, 0);
  anchor.fire('contextmenu', { clientX: 30, clientY: 40 });
  const next = doc.body.children.at(-1);
  queuedBlur(); // stale callbacks cannot close a new menu
  assert.equal(next.parentNode, doc.body);
  doc.fire('pointerdown', { target: anchor });
  assert.equal(next.removals, 1); assert.equal(next.parentNode, null);
});

test('project tree menu click and Escape do not remove the focused popup twice', async t => {
  const { doc, element } = installFocusDom(t);
  const { attachTreeActions } = await import('../src/shared/project-tree-actions.mjs');
  const host = element('div'), row = element('button'), label = element('span');
  doc.body.append(host); host.append(row); row.append(label); row.focus();
  let copied = 0;
  const bind = attachTreeActions(host, { language: 'java', containers: new Map(),
    revealFolder() {}, operations: { canPaste: () => false, copy: () => { copied++; } } });
  bind(row, label, { kind: 'file', path: 'Main.java' });
  row.fire('contextmenu', { clientX: 30, clientY: 40 });
  const popup = host.children.at(-1);
  const copy = popup.children.find(child => child.textContent === '복사');
  copy.focus(); // focus moving within the menu must not dismiss it
  assert.equal(popup.parentNode, host);
  copy.fire('click'); await Promise.resolve(); await Promise.resolve();
  assert.equal(copied, 1); assert.equal(popup.removals, 1); assert.equal(popup.parentNode, null);
  row.focus(); row.fire('contextmenu', { clientX: 30, clientY: 40 });
  const second = host.children.at(-1);
  second.fire('keydown', { key: 'Escape' });
  assert.equal(second.removals, 1); assert.equal(second.parentNode, null);
  assert.equal(doc.activeElement, row);
  row.fire('contextmenu', { clientX: 30, clientY: 40 });
  const third = host.children.at(-1);
  row.focus(); // ordinary focusout also closes once
  assert.equal(third.removals, 1); assert.equal(third.parentNode, null);
});

test('popup removal tolerates another blur handler removing it first', async t => {
  const { doc, element } = installFocusDom(t);
  const { removeFocusedPopup } = await import('../src/shared/context-menu.mjs');
  const popup = element('div'), button = element('button');
  doc.body.append(popup); popup.append(button); button.focus();
  button.addEventListener('focusout', () => popup.remove());
  removeFocusedPopup(popup);
  assert.equal(popup.removals, 1); assert.equal(popup.parentNode, null);
});

test('shared context menu restores focus on Escape and dismisses on external keyboard focus', async t => {
  const { doc, element } = installFocusDom(t);
  const { bindContextMenu, menuAction } = await import('../src/shared/context-menu.mjs');
  const anchor = element('button'), other = element('button'); doc.body.append(anchor, other); anchor.focus();
  bindContextMenu(anchor, () => [menuAction('실행', () => {}), menuAction('삭제', () => {})]);
  anchor.fire('keydown', { key: 'ContextMenu' });
  let menu = doc.body.children.at(-1);
  assert.equal(menu.children[0].tabIndex, -1);
  menu.fire('keydown', { key: 'End' }); assert.equal(doc.activeElement, menu.children[1]);
  assert.equal(menu.fire('keydown', { key: 'Escape' }).defaultPrevented, true);
  assert.equal(doc.activeElement, anchor); assert.equal(menu.parentNode, null);
  anchor.fire('keydown', { key: 'ContextMenu' }); menu = doc.body.children.at(-1);
  other.focus(); assert.equal(menu.parentNode, null); assert.equal(doc.activeElement, other);
});


test('project tree menu Home/End skip disabled entries and IME Escape does not close it', async t => {
  const { doc, element } = installFocusDom(t);
  const { attachTreeActions } = await import('../src/shared/project-tree-actions.mjs');
  const host = element('div'), row = element('button'), label = element('span');
  doc.body.append(host); host.append(row); row.append(label); row.focus();
  const bind = attachTreeActions(host, { language: 'java', containers: new Map(), revealFolder() {},
    operations: { canPaste: () => false, canRemove: () => false, copy() {} } });
  bind(row, label, { kind: 'file', path: 'Main.java' });
  row.fire('contextmenu', { clientX: 30, clientY: 40 });
  const popup = host.children.at(-1), enabled = popup.querySelectorAll('button:not(:disabled)');
  popup.fire('keydown', { key: 'End' });
  assert.equal(doc.activeElement, enabled.at(-1));
  popup.fire('keydown', { key: 'Home' });
  assert.equal(doc.activeElement, enabled[0]);
  popup.fire('keydown', { key: 'Escape', keyCode: 229 });
  assert.equal(popup.parentNode, host);
  popup.fire('keydown', { key: 'Escape' });
  assert.equal(doc.activeElement, row);
});

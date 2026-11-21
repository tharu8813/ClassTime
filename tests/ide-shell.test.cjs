'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

// A small DOM stand-in: enough for the IDE frame without launching Electron.
class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.textContent = ''; this.hidden = false; this.isConnected = true;
    this.dataset = {}; this.attributes = {}; this.value = ''; this._classes = new Set(); this.style = { properties: {}, setProperty(key, value) { this.properties[key] = value; } };
    this.classList = {
      add: (...names) => names.forEach(name => this._classes.add(name)),
      remove: (...names) => names.forEach(name => this._classes.delete(name)),
      contains: name => this._classes.has(name),
      toggle: (name, on) => { if (on) this._classes.add(name); else this._classes.delete(name); }
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
  insertBefore(node, before) { const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, node); node.parentElement = this; }
  replaceChildren() { this.children = []; }
  remove() { const siblings = this.parentElement?.children; if (siblings) siblings.splice(siblings.indexOf(this), 1); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() { this.focused = true; }
  select() {}
  contains(node) { return node === this || this.children.some(child => child.contains?.(node)); }
  getBoundingClientRect() { return { left: 0, top: 0, right: 1400, bottom: 900 }; }
  all(predicate, found = []) {
    if (predicate(this)) found.push(this);
    for (const child of this.children) child.all?.(predicate, found);
    return found;
  }
  find(predicate) { return this.all(predicate)[0]; }
}

function installDom(t) {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  const store = new Map();
  const listeners = new Map();
  global.localStorage = { getItem: key => (store.has(key) ? store.get(key) : null), setItem: (key, value) => store.set(key, String(value)) };
  global.window = {
    addEventListener: (name, handler) => { (listeners.get(name) || listeners.set(name, []).get(name)).push(handler); },
    removeEventListener: (name, handler) => {
      const list = listeners.get(name) || [];
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
    },
    classTime: { invoke: async () => null }
  };
  const body = new Element('body');
  global.document = { createElement: tag => new Element(tag), getElementById: () => null, body, documentElement: new Element('html') };
  return { store, body, fire: (name, event) => (listeners.get(name) || []).forEach(handler => handler(event)) };
}

test('IDE 프레임은 메뉴·사이드 뷰·하단 패널·상태 표시줄을 구성한다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student', roleLabel: 'STUDENT', subtitle: '수업', menus: [
    { label: '파일', items: [{ label: '저장', shortcut: 'Ctrl+S', run: () => { saved = true; } }, { separator: true }, { label: '종료', run: () => {} }] }
  ] });
  t.after(() => ide.dispose());
  let saved = false;
  assert.ok(ide.element.find(node => node.classList.contains('ide-titlebar')), '제목 줄이 있어야 한다');
  assert.ok(ide.element.find(node => node.classList.contains('ide-activitybar')), '활동 막대가 있어야 한다');
  assert.ok(ide.element.find(node => node.classList.contains('ide-statusbar')), '상태 표시줄이 있어야 한다');
  assert.equal(ide.element.all(node => node.classList.contains('ide-menu-item')).length, 2);
  ide.element.find(node => node.textContent === '저장' && node.classList.contains('ide-menu-label')).parentElement.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(saved, true, '메뉴 항목이 동작을 실행해야 한다');
  // Every declared side view and panel tab gets its own mountable region.
  for (const id of ['explorer', 'properties', 'tests', 'run']) assert.ok(ide.view(id), `${id} 뷰가 있어야 한다`);
  for (const id of ['console', 'problems', 'tests', 'diagnostics']) assert.ok(ide.panelView(id), `${id} 패널이 있어야 한다`);
  assert.equal(ide.view('explorer').hidden, false);
  assert.equal(ide.view('properties').hidden, true);
  ide.showView('properties');
  assert.equal(ide.view('explorer').hidden, true);
  assert.equal(ide.view('properties').hidden, false);
  ide.showPanelTab('tests');
  assert.equal(ide.panelView('console').hidden, true);
  assert.equal(ide.panelView('tests').hidden, false);
  ide.setStatus('save', '자동 저장됨', { side: 'right' });
  assert.ok(ide.element.find(node => node.textContent === '자동 저장됨'));
  ide.setStatus('save', '');
  assert.equal(ide.element.find(node => node.classList.contains('ide-status-item')).hidden, true);
});

test('패널 배치·접힘·활성 뷰는 다시 열어도 유지된다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const first = createIdeShell({ role: 'teacher' });
  first.showView('properties');
  first.showPanelTab('diagnostics');
  first.dockSidebar('right');
  first.togglePanel();
  first.toggleSidebar();
  first.dispose();
  const { readIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const stored = readIdeSettings();
  assert.equal(stored.activeView, 'properties');
  assert.equal(stored.activePanelTab, 'diagnostics');
  assert.equal(stored.panelSide, 'right');
  assert.equal(stored.panelCollapsed, true);
  assert.equal(stored.sidebarCollapsed, true);
  const second = createIdeShell({ role: 'teacher' });
  t.after(() => second.dispose());
  // A collapsed sidebar stays collapsed, and reopening the saved view expands it again.
  assert.equal(second.element.classList.contains('side-right'), true);
  assert.equal(second.element.classList.contains('panel-collapsed'), true);
  second.showView('properties');
  assert.equal(second.element.classList.contains('sidebar-collapsed'), false);
  assert.equal(second.view('properties').hidden, false);
});

test('분할선 드래그는 저장된 너비와 높이를 허용 범위로 제한한다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student' });
  t.after(() => ide.dispose());
  const vertical = ide.element.find(node => node.classList.contains('ide-splitter-vertical'));
  const horizontal = ide.element.find(node => node.classList.contains('ide-splitter-horizontal'));
  vertical.dispatchEvent(new Event('mousedown'));
  dom.fire('mousemove', { clientX: 9000, clientY: 0, preventDefault() {} });
  dom.fire('mouseup', {});
  horizontal.dispatchEvent(new Event('mousedown'));
  dom.fire('mousemove', { clientX: 0, clientY: -9000, preventDefault() {} });
  dom.fire('mouseup', {});
  const { readIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const stored = readIdeSettings();
  assert.equal(stored.sidebarWidth, 620);
  assert.equal(stored.outputHeight, 640);
  // Pointer moves after release must not keep resizing the layout.
  dom.fire('mousemove', { clientX: 100, clientY: 100, preventDefault() {} });
  assert.equal(readIdeSettings().sidebarWidth, 620);
});

test('저장된 레이아웃 값이 범위를 벗어나면 기본값으로 복구한다', async t => {
  const { readIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const settings = readIdeSettings({ getItem: () => JSON.stringify({ sidebarWidth: 5000, outputHeight: 1, activePanelTab: '../etc', activeView: 'unknown' }) });
  assert.equal(settings.sidebarWidth, 620);
  assert.equal(settings.outputHeight, 90);
  assert.equal(settings.activePanelTab, 'console');
  assert.equal(settings.activeView, 'explorer');
});

test('명령 팔레트는 메뉴와 레이아웃 명령을 찾아 실행한다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  let ran = 0;
  const ide = createIdeShell({ role: 'student', menus: [
    { label: '실행', items: [
      { label: '정답 확인', shortcut: 'Ctrl+Enter', run: () => { ran += 1; } },
      { separator: true },
      { label: '중지', run: () => {} }
    ] }
  ] });
  t.after(() => ide.dispose());
  const labels = ide.palette.commands().map(command => `${command.group}/${command.label}`);
  assert.ok(labels.includes('실행/정답 확인'), '메뉴 항목이 명령으로 등록돼야 한다');
  assert.ok(labels.some(label => label.startsWith('패널/')), '패널 전환 명령이 있어야 한다');
  assert.equal(labels.some(label => label.includes('undefined')), false, '구분선은 명령이 되지 않아야 한다');
  // Ctrl+Shift+P opens it, typing filters, Enter runs the top match.
  assert.equal(ide.palette.isOpen, false);
  dom.fire('keydown', { ctrlKey: true, shiftKey: true, key: 'P', preventDefault() {} });
  assert.equal(ide.palette.isOpen, true);
  ide.palette.input.value = '정답';
  ide.palette.input.dispatchEvent(new Event('input'));
  assert.equal(ide.palette.list.children.length, 1);
  ide.palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  await Promise.resolve();
  assert.equal(ran, 1, '선택한 명령이 실행돼야 한다');
  assert.equal(ide.palette.isOpen, false, '실행 후에는 닫혀야 한다');
  // Escape closes it, and a disposed shell no longer answers the shortcut.
  dom.fire('keydown', { ctrlKey: true, shiftKey: true, key: 'P', preventDefault() {} });
  ide.palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(ide.palette.isOpen, false);
  ide.dispose();
  dom.fire('keydown', { ctrlKey: true, shiftKey: true, key: 'P', preventDefault() {} });
  assert.equal(ide.palette.isOpen, false, '정리된 프레임은 단축키에 반응하지 않아야 한다');
});

test('프레임은 보조 기술을 위한 역할과 상태 속성을 노출한다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'teacher', menus: [{ label: '보기', items: [{ label: '설명 탭', checked: true, run: () => {} }] }] });
  t.after(() => ide.dispose());
  const find = predicate => ide.element.find(predicate);
  assert.equal(find(node => node.classList.contains('ide-menubar')).getAttribute('role'), 'menubar');
  assert.equal(find(node => node.classList.contains('ide-menu-list')).getAttribute('role'), 'menu');
  assert.equal(find(node => node.classList.contains('ide-menu-item')).getAttribute('aria-checked'), 'true');
  const menuButton = find(node => node.classList.contains('ide-menu-button'));
  assert.equal(menuButton.getAttribute('aria-expanded'), 'false');
  menuButton.dispatchEvent(new Event('click'));
  assert.equal(menuButton.getAttribute('aria-expanded'), 'true');
  assert.equal(find(node => node.classList.contains('ide-activitybar')).getAttribute('role'), 'tablist');
  const activeTab = ide.element.all(node => node.classList.contains('ide-activity-item'))[0];
  assert.equal(activeTab.getAttribute('role'), 'tab');
  assert.equal(activeTab.getAttribute('aria-controls'), 'ide-view-explorer');
  assert.equal(activeTab.getAttribute('aria-selected'), 'true');
  assert.equal(ide.view('explorer').getAttribute('role'), 'tabpanel');
  const panelTab = ide.element.find(node => node.classList.contains('ide-panel-tab'));
  assert.equal(panelTab.getAttribute('aria-controls'), 'ide-panel-console');
  ide.showPanelTab('tests');
  assert.equal(panelTab.getAttribute('aria-selected'), 'false');
  // Splitters report their current size so a screen reader can announce the change.
  const splitter = ide.element.find(node => node.classList.contains('ide-splitter-vertical'));
  assert.equal(splitter.getAttribute('role'), 'separator');
  assert.equal(splitter.getAttribute('aria-valuemax'), '620');
  assert.equal(splitter.getAttribute('aria-valuenow'), String(ide.settings.sidebarWidth));
  assert.ok(splitter.getAttribute('aria-label'));
});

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
  insertBefore(node, before) { node.remove(); const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, node); node.parentElement = this; }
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
    dispatchEvent: event => (listeners.get(event.type) || []).forEach(handler => handler(event)),
    classTime: { invoke: async () => null }
  };
  const body = new Element('body');
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => null, body, documentElement: new Element('html') };
  return { store, body, listeners, fire: (name, event) => (listeners.get(name) || []).forEach(handler => handler(event)) };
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

test('문제 목록을 별도 창으로 옮기고 끌어서 복귀한 뒤 배치만 초기화한다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const { writeIdeSettings, readIdeSettings } = await import('../src/shared/ide-settings.mjs');
  writeIdeSettings({ theme: 'vs', sidebarWidth: 410 });
  const popup = Object.assign(new EventTarget(), {
    document: { body: new Element('body'), head: new Element('head'), documentElement: new Element('html'), createElement: tag => new Element(tag) },
    focus() {}, close() { this.closed = true; this.dispatchEvent(new Event('pagehide')); }
  });
  window.open = () => popup;
  const ide = createIdeShell({ role: 'student', views: ['explorer', 'project'], panels: ['console', 'tests'] });
  t.after(() => ide.dispose());
  const explorer = ide.view('explorer');
  const button = name => ide.element.find(node => node.getAttribute('aria-label') === name);
  button('별도 창으로 열기 · 문제 목록').dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.ok(popup.document.body.contains(explorer));
  const types = [], values = new Map();
  const dataTransfer = { types, setData(type, value) { types.push(type); values.set(type, value); }, getData: type => values.get(type) };
  const drag = (node, type) => node.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { dataTransfer }));
  drag(popup.document.body.find(node => node.draggable), 'dragstart');
  drag(button('오른쪽 사이드 패널에 놓기'), 'drop');
  assert.ok(ide.sidebar.contains(explorer));
  assert.equal(popup.closed, true);
  assert.equal(ide.settings.panelSide, 'right');

  const tabs = ide.activityBar.children;
  drag(tabs[1], 'dragstart');
  drag(tabs[0], 'drop');
  assert.equal(ide.activityBar.children[0].getAttribute('aria-controls'), 'ide-view-project');
  assert.deepEqual(readIdeSettings().dockOrder.sidebar, ['project', 'explorer']);

  ide.setMenus([{ label: '보기', items: [] }]);
  ide.element.find(node => node.textContent === '패널 배치 초기화').parentElement.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(ide.settings.panelSide, 'left');
  assert.equal(ide.settings.sidebarWidth, 285);
  assert.equal(ide.settings.theme, 'vs');
  assert.equal(ide.activityBar.children[0].getAttribute('aria-controls'), 'ide-view-explorer');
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
  vertical.parentElement.clientWidth = 1600;
  ide.sidebar.getBoundingClientRect = () => ({ width: 285 });
  ide.panel.getBoundingClientRect = () => ({ height: 210 });
  vertical.dispatchEvent(Object.assign(new Event('mousedown'), { clientX: 457 }));
  dom.fire('mousemove', { clientX: 9000, clientY: 0, preventDefault() {} });
  dom.fire('mouseup', {});
  horizontal.dispatchEvent(Object.assign(new Event('mousedown'), { clientY: 690 }));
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

test('문제 목록 분할선은 양쪽 배치에서 현재 경계와 커서 이동량을 따른다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student' });
  t.after(() => ide.dispose());
  const handle = ide.element.find(node => node.classList.contains('ide-splitter-vertical'));
  const body = handle.parentElement;
  body.clientWidth = 1000;
  ide.sidebar.getBoundingClientRect = () => ({ width: Math.min(420, ide.settings.sidebarWidth) });
  const start = clientX => handle.dispatchEvent(Object.assign(new Event('mousedown'), { clientX }));
  const move = clientX => dom.fire('mousemove', { clientX });

  start(455); // 172px 활동 막대 + 285px 목록에서 분할선 가장자리를 잡는다.
  move(455);
  assert.equal(ide.settings.sidebarWidth, 285);
  move(495);
  assert.equal(ide.settings.sidebarWidth, 325);
  move(900);
  assert.equal(ide.settings.sidebarWidth, 420, '화면에 실제로 보이는 최대 너비까지만 조절한다');
  dom.fire('mouseup', {});

  ide.dockSidebar('right');
  const main = body.find(node => node.classList.contains('ide-main'));
  assert.ok(body.children.indexOf(main) < body.children.indexOf(handle));
  assert.ok(body.children.indexOf(handle) < body.children.indexOf(ide.sidebar));
  start(581);
  move(621);
  assert.equal(ide.settings.sidebarWidth, 380);
  dom.fire('mouseup', {});
  handle.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowRight' }));
  assert.equal(ide.settings.sidebarWidth, 364);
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
  assert.equal(activeTab.tabIndex, 0);
  assert.equal(activeTab.children[0].tag, 'svg');
  assert.equal(activeTab.children[0].getAttribute('aria-hidden'), 'true');
  const nextTab = ide.element.all(node => node.classList.contains('ide-activity-item'))[1];
  const arrowDown = new Event('keydown', { cancelable: true });
  Object.defineProperties(arrowDown, { key: { value: 'ArrowDown' }, target: { value: activeTab } });
  ide.activityBar.dispatchEvent(arrowDown);
  assert.equal(arrowDown.defaultPrevented, true);
  assert.equal(nextTab.getAttribute('aria-selected'), 'true');
  assert.equal(nextTab.tabIndex, 0);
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

test('메뉴 막대는 키보드만으로 열고 이동할 수 있다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  let ran = '';
  const ide = createIdeShell({ role: 'teacher', menus: [
    { label: '파일', items: [
      { label: '저장', run: () => { ran = '저장'; } },
      { separator: true },
      { label: '닫기', disabled: true, run: () => { ran = '닫기'; } },
      { label: '내보내기', run: () => { ran = '내보내기'; } }
    ] },
    { label: '보기', items: [{ label: '패널', run: () => { ran = '패널'; } }] }
  ] });
  t.after(() => ide.dispose());
  const buttons = ide.element.all(node => node.classList.contains('ide-menu-button'));
  const lists = ide.element.all(node => node.classList.contains('ide-menu-list'));
  // One tab stop for the whole bar.
  assert.equal(buttons[0].tabIndex, 0);
  assert.equal(buttons[1].tabIndex, -1);
  const key = (node, k) => node.dispatchEvent(Object.assign(new Event('keydown'), { key: k, preventDefault() {} }));
  key(buttons[0], 'ArrowDown');
  assert.equal(lists[0].hidden, false, '아래 화살표가 메뉴를 열어야 한다');
  assert.equal(buttons[0].getAttribute('aria-expanded'), 'true');
  const items = lists[0].all(node => node.classList.contains('ide-menu-item'));
  assert.equal(items[0].focused, true, '첫 항목으로 초점이 가야 한다');
  key(lists[0], 'ArrowDown');
  assert.equal(items[2].focused, true, '사용할 수 없는 항목은 건너뛴다');
  key(lists[0], 'End');
  items[2].dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(ran, '내보내기');
  assert.equal(lists[0].hidden, true, '항목 실행 후 메뉴가 닫혀야 한다');
  // Arrow keys move between menus, Escape returns focus to the menu button.
  key(buttons[0], 'ArrowDown');
  key(lists[0], 'ArrowRight');
  assert.equal(lists[0].hidden, true);
  assert.equal(lists[1].hidden, false, '오른쪽 화살표가 다음 메뉴를 열어야 한다');
  assert.equal(buttons[1].tabIndex, 0);
  key(lists[1], 'Escape');
  assert.equal(lists[1].hidden, true);
  assert.equal(buttons[1].focused, true);
});

test('팔레트는 최근 실행한 명령을 먼저 보여 준다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student', menus: [
    { label: '실행', items: [{ label: '정답 확인', run: () => {} }, { label: '중지', run: () => {} }] }
  ] });
  t.after(() => ide.dispose());
  const labels = () => [...ide.palette.list.children].map(row => row.find(node => node.classList.contains('ide-palette-label')).textContent);
  ide.openPalette();
  const before = labels();
  assert.notEqual(before[0], '중지');
  // Running a command moves it to the top of the unfiltered list and marks it.
  ide.palette.input.value = '중지';
  ide.palette.input.dispatchEvent(new Event('input'));
  ide.palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  await Promise.resolve();
  ide.openPalette();
  assert.equal(labels()[0], '중지', '최근 실행한 명령이 맨 위로 와야 한다');
  assert.equal(ide.palette.list.children[0].classList.contains('recent'), true);
  assert.deepEqual(ide.palette.recent(), ['실행/중지']);
  // The order survives a new frame because it is stored, and typing restores match order.
  ide.palette.input.value = '정답';
  ide.palette.input.dispatchEvent(new Event('input'));
  assert.equal(labels()[0], '정답 확인');
  const second = createIdeShell({ role: 'student', menus: [
    { label: '실행', items: [{ label: '정답 확인', run: () => {} }, { label: '중지', run: () => {} }] }
  ] });
  t.after(() => second.dispose());
  second.openPalette();
  assert.equal([...second.palette.list.children].map(row => row.find(node => node.classList.contains('ide-palette-label')).textContent)[0], '중지');
  assert.ok(dom.store.get('classtime.palette.recent'));
});

test('역할 메뉴가 이미 제공하는 레이아웃 명령은 팔레트에 중복되지 않는다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'teacher', menus: [
    { label: '보기', items: [
      { label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: () => {} },
      { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: () => {} },
      { label: '사이드 패널 좌우 이동', run: () => {} },
      { label: '콘솔', run: () => {} }
    ] }
  ] });
  t.after(() => ide.dispose());
  const labels = ide.palette.commands().map(command => command.label);
  const count = text => labels.filter(label => label.includes(text)).length;
  assert.equal(count('접기/펼치기'), 1, '메뉴에 있는 명령을 프레임이 다시 넣지 않아야 한다');
  assert.equal(count('표시/숨기기'), 1);
  assert.equal(count('좌우 이동'), 1);
  assert.equal(count('콘솔'), 1);
  // Commands the role does not offer still come from the frame.
  assert.ok(labels.includes('진단 패널 열기'));
  assert.ok(labels.includes('탐색기 뷰 열기'));
});

test('IDE 재생성 후 전역 리스너가 남지 않는다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  for (let i = 0; i < 5; i++) {
    const ide = createIdeShell({ role: 'student' });
    ide.dispose();
    for (const [name, handlers] of dom.listeners) assert.equal(handlers.length, 0, `${name} 리스너 정리`);
  }
});

test('팔레트는 비활성 명령을 건너뛰고 한글 조합 중 Enter를 무시한다', async t => {
  installDom(t);
  const { createCommandPalette } = await import('../src/shared/command-palette.mjs');
  const palette = createCommandPalette();
  const ran = [];
  palette.setCommands([
    { label: '사용 불가', disabled: true, run: () => ran.push('disabled') },
    { label: '저장', run: () => ran.push('save') },
    { label: '실행', run: () => ran.push('run') }
  ]);
  const key = (value, extra = {}) => palette.input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: value, ...extra }));
  palette.open();
  assert.equal(palette.list.children[1].getAttribute('aria-selected'), 'true');
  assert.equal(palette.input.getAttribute('aria-activedescendant'), palette.list.children[1].id);
  key('ArrowUp');
  assert.equal(palette.list.children[2].getAttribute('aria-selected'), 'true');
  key('ArrowDown');
  assert.equal(palette.list.children[1].getAttribute('aria-selected'), 'true');
  key('Enter', { isComposing: true });
  await Promise.resolve();
  assert.deepEqual(ran, []);
  assert.equal(palette.isOpen, true);
  key('Enter');
  await Promise.resolve();
  assert.deepEqual(ran, ['save']);
});

test('팔레트는 닫을 때 초점을 복원하고 Tab 초점을 내부에 유지한다', async t => {
  installDom(t);
  const previous = new Element('textarea');
  document.activeElement = previous;
  const { createCommandPalette } = await import('../src/shared/command-palette.mjs');
  const palette = createCommandPalette();
  palette.open();
  const tab = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Tab', shiftKey: true });
  palette.element.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, true);
  assert.equal(palette.input.focused, true);
  palette.element.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(palette.isOpen, false);
  assert.equal(previous.focused, true);
  assert.equal(palette.input.getAttribute('aria-expanded'), 'false');
});

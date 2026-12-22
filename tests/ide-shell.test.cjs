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
  get localName() { return this.tag; }
  replaceWith(replacement) {
    this.parentElement?.insertBefore(replacement, this);
    this.remove();
  }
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
  // The declared 파일 menu (2 items) plus the 도움말 menu every screen gets (3 items).
  assert.equal(ide.element.all(node => node.classList.contains('ide-menu-item')).length, 5);
  for (const label of ['사용 방법 안내', '시작 마법사 다시 열기', '단축키 바꾸기…'])
    assert.ok(ide.element.find(node => node.textContent === label && node.classList.contains('ide-menu-label')), `도움말 메뉴에 ${label} 항목이 있어야 한다`);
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
  ide.setRunActive(true);
  assert.equal(ide.element.classList.contains('is-running'), true);
  ide.setRunActive(false);
  assert.equal(ide.element.classList.contains('is-running'), false);
  ide.setStatus('save', '자동 저장됨', { side: 'right' });
  assert.ok(ide.element.find(node => node.textContent === '자동 저장됨'));
  ide.setStatus('save', '');
  assert.equal(ide.element.find(node => node.classList.contains('ide-status-item')).hidden, true);

  const actions = [];
  const conflict = ide.setStatus('save', '충돌 발생', { run: () => actions.push('conflict') });
  assert.equal(conflict.localName, 'button');
  await conflict.onclick();
  const retry = ide.setStatus('save', '다시 동기화', { run: () => actions.push('retry') });
  assert.equal(retry, conflict, 'An actionable status keeps its focus when its action changes');
  await retry.onclick();
  assert.deepEqual(actions, ['conflict', 'retry']);
  assert.equal(ide.setStatus('save', '저장됨').localName, 'span');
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
  horizontal.dispatchEvent(Object.assign(new Event('mousedown'), { clientY: 650 }));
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
  const settings = readIdeSettings({ getItem: () => JSON.stringify({ sidebarWidth: 5000, aiPanelWidth: 900, outputHeight: 1, activePanelTab: '../etc', activeView: 'unknown' }) });
  assert.equal(settings.sidebarWidth, 620);
  assert.equal(settings.aiPanelWidth, 640);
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

test('Clio는 왼쪽 문제 목록과 별개로 편집기 안의 문제 설명 패널과 탭을 공유한다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs?right-ai-panel');
  const ide = createIdeShell({ role: 'student', views: ['explorer', 'run'] });
  t.after(() => ide.dispose());
  const aiPanel = new Element('section');
  aiPanel.className = 'aia aia-tutor is-docked';
  let activated = 0;
  const registration = ide.registerAiPanel(aiPanel, { onActivate: () => { activated++; registration.setVisible(true); } });
  const find = predicate => ide.element.find(predicate);
  const pane = new Element('div'), statement = new Element('aside');
  pane.append(statement);
  ide.editorArea.append(pane);
  const release = ide.registerEditorRightPane(pane, statement, '문제 설명');

  registration.setVisible(true);
  assert.equal(aiPanel.parentElement === pane, true);
  assert.ok(ide.element.classList.contains('side-left'));
  assert.equal(ide.sidebar.hidden, false);
  assert.equal(find(node => node.classList.contains('ide-ai-splitter')), undefined);
  const tabs = find(node => node.classList.contains('ide-right-pane-tabs'));
  assert.equal(tabs.hidden, false);
  assert.equal(aiPanel.hidden, false);
  assert.equal(statement.hidden, true);

  const statementTab = tabs.find(node => node.textContent === '문제 설명');
  statementTab.dispatchEvent(new Event('click'));
  registration.setVisible(true, { activate: false });
  assert.equal(aiPanel.hidden, true);
  assert.equal(statement.hidden, false);
  const aiTab = tabs.find(node => node.textContent === 'Clio');
  aiTab.dispatchEvent(new Event('click'));
  assert.equal(activated, 1);
  assert.equal(aiPanel.hidden, false);
  ide.viewButton('explorer').dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(aiPanel.hidden, false);

  const nextPane = new Element('div'), answer = new Element('section');
  nextPane.append(answer);
  ide.editorArea.append(nextPane);
  nextPane.hidden = true;
  const releaseNext = ide.registerEditorRightPane(nextPane, answer, '답안');
  pane.hidden = true;
  nextPane.hidden = false;
  ide.refreshAiDock();
  assert.equal(aiPanel.parentElement === nextPane, true);
  assert.equal(statement.hidden, false);
  assert.equal(answer.hidden, true);
  assert.equal(statementTab.textContent, '답안');

  registration.setDocked(false);
  assert.equal(aiPanel.parentElement === ide.body, true);
  assert.equal(answer.hidden, false);
  registration.setDocked(true);
  assert.equal(aiPanel.parentElement === nextPane, true);

  registration.setVisible(false);
  assert.equal(aiPanel.hidden, true);
  assert.equal(answer.hidden, false);
  releaseNext();
  release();
  assert.ok(ide.element.classList.contains('side-left'));
});

test('편집기 오른쪽 패널이 없는 페이지에서는 Clio의 독립 패널 너비를 조절한다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const pageIde = createIdeShell({ role: 'teacher', views: ['explorer'], pages: true, onPage() {} });
  t.after(() => pageIde.dispose());
  const pageAi = new Element('section');
  const pageRegistration = pageIde.registerAiPanel(pageAi);
  pageRegistration.setVisible(true);
  const splitter = pageIde.element.find(node => node.classList.contains('ide-ai-splitter'));
  assert.equal(splitter.hidden, false);
  pageIde.settings.aiPanelWidth = 380;
  const key = new Event('keydown', { cancelable: true });
  Object.defineProperty(key, 'key', { value: 'ArrowLeft' });
  splitter.dispatchEvent(key);
  assert.equal(pageIde.settings.aiPanelWidth, 396);
  assert.equal(splitter.getAttribute('aria-valuenow'), '396');
});

test('문제 설명 경계를 끌거나 방향키로 옮기면 너비가 저장된다', async t => {
  const dom = installDom(t);
  const { addStatementSplitter } = await import('../src/shared/ide-shell.mjs');
  const row = new Element('div');
  const statement = new Element('aside');
  statement.getBoundingClientRect = () => ({ left: 0, right: 560 });
  row.append(statement);
  const release = addStatementSplitter(row, statement);
  t.after(release);
  const splitter = row.children[1];
  splitter.dispatchEvent(new Event('mousedown', { cancelable: true }));
  dom.fire('mousemove', { clientX: 700 });
  dom.fire('mouseup', {});
  assert.equal(row.style.properties['--statement-width'], '50%');
  assert.equal(splitter.getAttribute('aria-valuenow'), '50');
  statement.getBoundingClientRect = () => ({ left: 0, right: 700 });
  splitter.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowRight' }));
  assert.equal(splitter.getAttribute('aria-valuenow'), '51');
  const next = new Element('div');
  next.append(statement);
  t.after(addStatementSplitter(next, statement));
  assert.equal(next.style.properties['--statement-width'], '51%');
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
  const closeButton = palette.element.find(node => node.getAttribute('aria-label') === '명령 팔레트 닫기');
  assert.equal(closeButton.focused, true);
  palette.element.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(palette.isOpen, false);
  assert.equal(previous.focused, true);
  assert.equal(palette.input.getAttribute('aria-expanded'), 'false');
});

test('과제 확인 창은 학생 IDE와 같은 프레임에서 문제·확인 이력·테스트 결과를 보여 준다', async t => {
  const dom = installDom(t);
  const detail = { id: 'r2', sequence: 2, receivedAt: '2026-11-22T00:00:00Z', score: 10, status: 'verified', profile: { name: '학생', className: '1', number: '1' },
    summary: { total: 2, attempted: 1, correct: 1, wrong: 0, unattempted: 1, unavailable: 0, maxScore: 20 },
    lessons: [{ id: 'l', title: '1차시', problems: [
      { id: 'p', title: '덧셈', points: 10, files: [{ id: 'f', path: 'Main.java', starter: 'start', content: 'final' }], project: null,
        result: { state: 'correct', score: 10, maxScore: 10, error: null, details: [{ name: '예제 1', passed: true, message: '' }] },
        attempts: [{ id: 'a', startedAt: '2026-11-21T00:00:00Z', status: 'finished', score: 5, passed: false, files: [{ id: 'f', path: 'Main.java', content: 'first try' }] }] },
      { id: 'q', title: '곱셈', points: 10, files: [{ id: 'g', path: 'Two.java', starter: 's2', content: 's2' }], project: null, result: { state: 'unattempted', score: 0, maxScore: 10, error: null, details: [] }, attempts: [] }] }] };
  global.window.classTime.invoke = async channel => channel === 'teacher:submission-detail' ? detail
    : channel === 'teacher:gradebook' ? { records: [{ id: 'r2', sequence: 2, studentId: 's', score: 10, receivedAt: detail.receivedAt }, { id: 'r1', sequence: 1, studentId: 's', score: 0, receivedAt: detail.receivedAt }] } : null;
  global.document.title = '';
  let shown, diffModels;
  const monaco = { editor: { create: (_h, o) => { shown = o.model.value; return { dispose() {} }; }, createDiffEditor: () => ({ setModel(m) { diffModels = m; }, dispose() {} }),
    createModel: value => ({ value, dispose() {} }), defineTheme() {}, setTheme() {} } };
  const { renderReviewWindow } = await import('../src/teacher-review.mjs');
  const root = new Element('div');
  await renderReviewWindow(root, monaco, 'r2');
  const text = node => [node.textContent, ...node.children.map(text)].join(' ');
  assert.ok(root.find(node => node.classList.contains('ide-titlebar')), '커스텀 제목 줄');
  for (const label of ['문제 목록', '제출·확인 이력', '테스트 결과', '채점 요약', '✔ 예제 1', '확인 1회', '제출 1', '푼 문제 1/2 · 정답 1 · 오답 0']) assert.ok(text(root).includes(label), label);
  assert.equal(shown, 'final');
  const source = root.find(node => node.attributes['aria-label'] === '풀이 시점');
  source.value = 'attempt-0'; source.dispatchEvent(new Event('change'));
  assert.equal(shown, 'first try');
  const compare = root.find(node => node.tag === 'input' && node.type === 'checkbox');
  source.value = 'final'; compare.checked = true; compare.dispatchEvent(new Event('change'));
  assert.equal(diffModels.original.value, 'start'); assert.equal(diffModels.modified.value, 'final');
});

test('팔레트는 파일 범위에서 경로로 검색하고 현재 작업의 파일을 연다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student', menus: [
    { label: '파일', items: [{ label: '저장', shortcut: 'Ctrl+S', run: () => {} }] }
  ] });
  t.after(() => ide.dispose());
  const opened = [];
  const unregister = ide.registerPaletteFiles(() => [
    { label: 'src/Main.java', run: () => opened.push('main') },
    { label: 'test/Main.java', run: () => opened.push('test') }
  ]);
  ide.openPalette();
  const search = query => {
    ide.palette.input.value = query;
    ide.palette.input.dispatchEvent(new Event('input'));
  };
  search('@ java test');
  assert.equal(ide.palette.list.children.length, 1);
  ide.palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  await Promise.resolve();
  assert.deepEqual(opened, ['test']);
  ide.openPalette();
  search('> ctrl+s');
  assert.equal(ide.palette.list.children.length, 1);
  assert.match(ide.palette.recent()[0], /test\/Main\.java/);
  search('');
  const recent = ide.element.find(node => node.classList.contains('ide-palette-filter') && node.textContent === '최근 실행');
  recent.dispatchEvent(new Event('click'));
  assert.equal(recent.getAttribute('aria-pressed'), 'true');
  assert.equal(ide.palette.list.children.length, 1);
  assert.equal(ide.palette.list.children[0].title, 'test/Main.java');
  unregister();
  search('@');
  assert.equal(ide.palette.list.children.length, 0);
});


test('학생 공통 작업 영역은 문제를 바꿔도 오른쪽 패널과 하단 패널을 재배치하지 않는다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student', studentProblemLayout: true });
  t.after(() => ide.dispose());
  const find = predicate => ide.element.find(predicate);
  const right = find(node => node.classList.contains('student-right-pane'));
  const row = right.parentElement;
  const clio = new Element('aside');
  const registration = ide.registerAiPanel(clio, { onActivate: () => registration.setVisible(true) });
  ide.setProblemStatement(new Element('aside'), { allowAi: true });
  registration.setVisible(true);
  assert.equal(clio.parentElement, right);
  assert.equal(clio.hidden, false);
  const next = new Element('aside');
  ide.setProblemStatement(next, { allowAi: true });
  assert.equal(clio.parentElement, right);
  assert.equal(clio.hidden, false);
  assert.equal(right.parentElement, row);
  assert.equal(ide.editorArea.parentElement, row);
  assert.equal(ide.problemHeader.parentElement, row.parentElement);
  assert.equal(ide.panel.parentElement, row.parentElement);
  registration.setVisible(false);
  assert.equal(next.parentElement.hidden, false);
  ide.setProblemStatement(new Element('aside'), { allowAi: false });
  assert.equal(find(node => node.textContent === 'Clio').hidden, true);
  assert.equal(clio.hidden, true);
  registration.detach();
});
test('공통 브랜드는 역할별 이름, 아이콘과 실제 앱 버전을 표시한다', async t => {
  installDom(t);
  global.window.classTime.invoke = async () => ({ version: '1.2.3' });
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const student = createIdeShell({ role: 'student', roleLabel: '학생용' });
  const editor = createIdeShell({ role: 'teacher', roleLabel: '교사용' });
  t.after(() => { student.dispose(); editor.dispose(); });
  await new Promise(resolve => setImmediate(resolve));
  for (const [ide, name, image] of [[student, 'Student', 'student.png'], [editor, 'Editor', 'teacher.png']]) {
    assert.equal(ide.element.find(node => node.className === 'ide-product').textContent, 'ClassTime ' + name);
    assert.ok(ide.element.find(node => node.className === 'ide-logo').src.endsWith(image));
    assert.equal(ide.element.find(node => node.className === 'app-brand-version').textContent, 'v1.2.3');
    assert.equal(ide.element.find(node => node.className === 'ide-role'), undefined);
  }
});


test('교사 시작 화면은 작업 패널만 숨기고 Clio는 수동으로 열 수 있다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'teacher', views: ['explorer', 'packs'], panels: ['console'] });
  t.after(() => ide.dispose());
  ide.showView('explorer');
  const saved = [...dom.store.entries()];
  ide.setWorkAreaVisible(false);
  assert.equal(ide.activityBar.hidden, true);
  assert.equal(ide.sidebar.hidden, true);
  assert.equal(ide.panel.hidden, true);
  ide.toggleSidebar(); ide.togglePanel(); ide.showView('packs'); ide.dockSidebar('right');
  assert.deepEqual([...dom.store.entries()], saved, '시작 화면은 기존 배치를 바꾸지 않는다');
  const ai = new Element('section');
  const clio = ide.registerAiPanel(ai);
  assert.equal(ai.hidden, true);
  clio.setVisible(true);
  assert.equal(ai.hidden, false);
  assert.equal(ide.activityBar.hidden, true);
  clio.setVisible(false);
  assert.equal(ai.hidden, true);
  ide.setWorkAreaVisible(true);
  assert.equal(ide.activityBar.hidden, false);
  assert.equal(ide.sidebar.hidden, false);
  assert.equal(ide.panel.hidden, false);
  assert.equal(ide.view('explorer').hidden, false);
});

test('학생 문제 설명 팝업: 독립 창에 표시, 문제 변경 반영, 복귀 및 닫기', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student', roleLabel: 'STUDENT', studentProblemLayout: true });
  t.after(() => ide.dispose());
  const first = new Element('aside'); first.textContent = '첫 문제';
  ide.setProblemStatement(first);
  const dock = ide.element.find(n => n.classList.contains('student-statement-content'));
  assert.ok(dock.children.includes(first));
  ide.openProblemStatement();
  const popup = ide.element.find(n => n.classList.contains('student-statement-popup'));
  const body = popup.find(n => n.classList.contains('student-statement-popup-body'));
  assert.equal(popup.hidden, false);
  assert.ok(body.children.includes(first));
  assert.ok(!dock.children.includes(first));
  const second = new Element('aside'), full = new Element('aside');
  second.textContent = '문제 안내'; full.textContent = '두 번째 문제의 전체 설명';
  ide.setProblemStatement(second, { label: '문제 안내', popupContent: full });
  assert.ok(body.children.includes(full));
  assert.ok(!body.children.includes(first));
  ide.closeProblemStatement();
  assert.equal(popup.hidden, true);
  assert.ok(dock.children.includes(second));
  ide.openProblemStatement();
  assert.ok(body.children.includes(full));
  ide.setProblemStatement(null);
  assert.equal(popup.hidden, true);
  assert.equal(body.children.length, 0);
});

test('메뉴와 명령 팔레트는 같은 실시간 실행 가능 조건을 사용하고 비활성 명령을 실행하지 않는다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  let busy = true, ran = 0;
  const ide = createIdeShell({ role: 'student', menus: [{ label: '실행', items: [
    { label: '코드 실행', disabled: () => busy, run: () => { ran++; } }
  ] }] });
  t.after(() => ide.dispose());
  const entry = ide.element.find(node => node.classList.contains('ide-menu-item'));
  assert.equal(entry.disabled, true);
  entry.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(ran, 0);
  ide.openPalette();
  ide.palette.input.value = '코드 실행';
  ide.palette.input.dispatchEvent(new Event('input'));
  assert.equal(ide.palette.list.children[0].disabled, true);
  busy = false; ide.refreshCommandAvailability();
  assert.equal(entry.disabled, false);
  assert.equal(ide.palette.list.children[0].disabled, false);
  busy = true;
  ide.palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  await Promise.resolve();
  assert.equal(ran, 0, '열린 팔레트에서 상태가 바뀌어도 실행 직전에 막아야 한다');
  busy = false; ide.refreshCommandAvailability();
  ide.palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  await Promise.resolve();
  assert.equal(ran, 1);
});

test('학생 집중 모드와 패널 접기는 저장된 너비를 변경하지 않고 필요한 뷰를 다시 열 수 있다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'student', studentProblemLayout: true, views: ['explorer', 'project'], panels: ['console', 'tests', 'diagnostics'] });
  t.after(() => ide.dispose());
  const width = ide.settings.sidebarWidth;
  ide.toggleStudentFocus();
  assert.equal(ide.element.dataset.studentFocus, 'true');
  ide.showView('explorer');
  assert.equal(ide.element.dataset.studentFocus, 'false');
  assert.equal(ide.settings.sidebarWidth, width);
  ide.setViewAvailable('project', false);
  assert.equal(ide.viewButton('project').hidden, true);
  ide.showView('project');
  assert.equal(ide.settings.activeView, 'explorer');
  ide.setPanelAvailable('console', false);
  ide.setPanelAvailable('diagnostics', false);
  assert.equal(ide.settings.activePanelTab, 'tests');
  ide.setPanelAvailable('console', true);
  ide.showPanelTab('console');
  assert.equal(ide.settings.activePanelTab, 'console');
});

test('팔레트는 상태 갱신 시 선택을 보존하고 비활성 및 빈 목록의 ARIA 상태를 정리한다', async t => {
  installDom(t);
  const { createCommandPalette } = await import('../src/shared/command-palette.mjs');
  const palette = createCommandPalette();
  let unavailable = false, ran = 0;
  const commands = [{label:'저장',run:()=>{}},{label:'실행',disabled:()=>unavailable,run:()=>ran++},{label:'중지',run:()=>{}}];
  const key = value => palette.input.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:value}));
  palette.setCommands(commands); palette.open(); key('ArrowDown');
  palette.setCommands(commands.map(command => ({...command})));
  assert.equal(palette.list.children[1].getAttribute('aria-selected'),'true');
  unavailable = true; key('Enter');
  assert.equal(ran,0); assert.equal(palette.list.children[1].getAttribute('aria-disabled'),'true');
  assert.equal(palette.input.getAttribute('aria-activedescendant'),'');
  key('ArrowUp'); assert.equal(palette.list.children[2].getAttribute('aria-selected'),'true');
  palette.input.value = '일치하지않는명령'; palette.input.dispatchEvent(new Event('input'));
  assert.equal(palette.input.getAttribute('aria-expanded'),'false');
  assert.equal(palette.input.getAttribute('aria-activedescendant'),'');
  palette.element.find(node => node.getAttribute('aria-label') === '명령 팔레트 닫기').dispatchEvent(new Event('click'));
  await Promise.resolve(); assert.equal(palette.isOpen,false);
});


test('IDE layout changes retain running state and splitters ignore perpendicular and IME keys', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'teacher' });
  t.after(() => ide.dispose());
  ide.setRunActive(true);
  ide.toggleSidebar();
  ide.togglePanel();
  ide.dockSidebar('right');
  assert.equal(ide.element.classList.contains('is-running'), true);
  const splitter = ide.element.find(node => node.classList.contains('ide-splitter-horizontal'));
  const height = ide.settings.outputHeight;
  for (const props of [{ key: 'ArrowLeft' }, { key: 'ArrowUp', keyCode: 229 }]) {
    splitter.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), props));
    assert.equal(ide.settings.outputHeight, height);
  }
  splitter.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowUp' }));
  assert.equal(ide.settings.outputHeight, height + 16);
  assert.equal(splitter.getAttribute('aria-valuenow'), String(height + 16));
});

test('command refresh preserves the keyboard-selected enabled command', async t => {
  installDom(t);
  const { createCommandPalette } = await import('../src/shared/command-palette.mjs');
  const palette = createCommandPalette();
  const commands = [{ label: 'First', run() {} }, { label: 'Second', run() {} }];
  palette.setCommands(commands); palette.open();
  palette.input.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'ArrowDown' }));
  const selected = palette.input.getAttribute('aria-activedescendant');
  palette.setCommands(commands);
  assert.equal(palette.input.getAttribute('aria-activedescendant'), selected);
  assert.equal(palette.list.children[1].getAttribute('aria-selected'), 'true');
  palette.close();
});


test('palette refuses stale queued commands after the workspace command set is replaced', async t => {
  installDom(t);
  const { createCommandPalette } = await import('../src/shared/command-palette.mjs');
  const palette = createCommandPalette(), ran = [];
  palette.setCommands([{ label: 'old', run: () => ran.push('old') }]);
  palette.open();
  palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  palette.setCommands([{ label: 'new', run: () => ran.push('new') }]);
  await Promise.resolve();
  assert.deepEqual(ran, []);
  assert.deepEqual(palette.recent(), []);
  palette.open();
  palette.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }));
  await Promise.resolve();
  assert.deepEqual(ran, ['new']);
});


test('IDE menu clamps to viewport and protects IME and stale actions', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const calls = [];
  const ide = createIdeShell({ role: 'teacher', menus: [{ label: '파일', items: [{ label: '저장', run: () => calls.push('old') }] }] });
  t.after(() => ide.dispose());
  window.innerWidth = 400; window.innerHeight = 240;
  const button = ide.element.find(node => node.classList.contains('ide-menu-button'));
  const list = ide.element.find(node => node.classList.contains('ide-menu-list'));
  list.getBoundingClientRect = () => ({ left: 320, right: 570, top: 35, bottom: 350 });
  const key = (node, name, extra = {}) => node.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: name, ...extra }));
  key(button, 'Enter', { isComposing: true }); assert.equal(list.hidden, true);
  key(button, 'Enter'); assert.equal(list.hidden, false);
  assert.equal(list.style.left, '-174px');
  assert.equal(list.style.maxHeight, '201px');
  key(list, 'Escape', { keyCode: 229 }); assert.equal(list.hidden, false);
  const entry = list.children[0];
  entry.dispatchEvent(new Event('click'));
  ide.setMenus([{ label: '파일', items: [{ label: '저장', run: () => calls.push('new') }] }]);
  await Promise.resolve(); assert.deepEqual(calls, []);
  const newEntry = ide.element.find(node => node.classList.contains('ide-menu-item'));
  newEntry.dispatchEvent(new Event('click')); await Promise.resolve();
  assert.deepEqual(calls, ['new']);
});


test('하단 패널은 교사와 학생 모두 실제 본문 높이에서 포인터 이동량만큼 조절된다', async t => {
  const dom = installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  for (const role of ['teacher', 'student']) {
    const ide = createIdeShell({ role, studentProblemLayout: role === 'student' });
    const find = name => ide.element.find(node => node.classList.contains(name));
    const main = find('ide-main'), panel = find('ide-panel'), body = find('ide-panel-body');
    const splitter = find('ide-splitter-horizontal');
    // Simulate a window that constrains a previously saved larger height.
    ide.settings.outputHeight = 400;
    main.clientHeight = 600; panel.offsetHeight = 186; body.offsetHeight = 150;
    splitter.dispatchEvent(Object.assign(new Event('mousedown'), { clientY: 420 }));
    dom.fire('mousemove', { clientY: 420 });
    assert.equal(ide.settings.outputHeight, 150, '같은 위치에서 높이가 튀지 않는다');
    dom.fire('mousemove', { clientY: 400 });
    assert.equal(ide.settings.outputHeight, 170);
    dom.fire('mousemove', { clientY: 450 });
    assert.equal(ide.settings.outputHeight, 120);
    dom.fire('mousemove', { clientY: 0 });
    assert.equal(ide.settings.outputHeight, 312, '탭과 테두리를 제외한 화면 최대 높이');
    dom.fire('mousemove', { clientY: 1000 });
    assert.equal(ide.settings.outputHeight, 90);
    dom.fire('mouseup', {});
    dom.fire('mousemove', { clientY: 410 });
    assert.equal(ide.settings.outputHeight, 90);
    assert.equal(splitter.classList.contains('is-dragging'), false);
    splitter.dispatchEvent(Object.assign(new Event('keydown'), { key: 'ArrowUp' }));
    assert.equal(ide.settings.outputHeight, 166, '방향키도 실제 본문 높이 기준');
    ide.dispose();
  }
});

test('파일 메뉴 하위 그룹은 호버로 펼치며 클릭·키보드·명령 팔레트를 유지한다', async t => {
  installDom(t);
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  let ran = 0;
  const ide = createIdeShell({ role: 'teacher', menus: [{ label: '파일', items: [
    { label: '저장', run() {} },
    { label: '백업 및 복구', items: [{ label: '백업 만들기', run: () => { ran++; } }] },
    { label: '고급 관리', items: [{ label: '백업 검사', run() {} }] }
  ] }] });
  t.after(() => ide.dispose());
  const button = ide.element.find(node => node.classList.contains('ide-menu-button'));
  const list = ide.element.find(node => node.classList.contains('ide-menu-list'));
  const submenu = () => ide.element.find(node => node.classList.contains('ide-menu-submenu'));
  const entry = (parent, name) => parent.find(node => node.classList.contains('ide-menu-label') && node.textContent === name)?.parentElement;
  assert.ok(ide.palette.commands().some(command => command.label === '백업 만들기'));
  button.dispatchEvent(new Event('click'));
  const backup = entry(list, '백업 및 복구'), advanced = entry(list, '고급 관리');
  assert.equal(submenu(), undefined);
  backup.dispatchEvent(new Event('mouseenter'));
  assert.equal(backup.getAttribute('aria-expanded'), 'true');
  assert.equal(list.hidden, false, '부모 메뉴 유지');
  assert.ok(entry(submenu(), '백업 만들기'));
  advanced.dispatchEvent(new Event('mouseenter'));
  assert.equal(backup.getAttribute('aria-expanded'), 'false');
  assert.ok(entry(submenu(), '백업 검사'));
  submenu().dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
  assert.equal(submenu(), undefined);
  assert.equal(advanced.focused, true);
  backup.dispatchEvent(new Event('click'));
  entry(submenu(), '백업 만들기').dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(ran, 1);
  assert.equal(list.hidden, true);
  assert.equal(submenu(), undefined);
  button.dispatchEvent(new Event('click'));
  assert.ok(entry(list, '백업 및 복구'));
  assert.equal(submenu(), undefined);
});

// 회귀: 1366x768을 125% 배율로 쓰면 하단 패널이 교사 완성 코드 편집기를 한 줄도 안 남기고 덮었다.
test('세로가 짧은 창에서는 하단 패널을 접어 시작하고, 실행하면 펼치며, 저장된 설정은 바꾸지 않는다', async t => {
  installDom(t);
  let onChange = null, removed = false;
  const media = { matches: true, addEventListener: (_type, handler) => { onChange = handler; }, removeEventListener: (_type, handler) => { removed = handler === onChange; } };
  global.window.matchMedia = () => media;
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  for (const role of ['teacher', 'student']) {
    media.matches = true;
    const ide = createIdeShell({ role, studentProblemLayout: role === 'student' });
    const body = ide.element.find(node => node.classList.contains('ide-panel-body'));
    const fold = ide.element.find(node => node.classList.contains('ide-panel-fold'));
    assert.equal(body.hidden, true);
    assert.equal(fold.getAttribute('aria-expanded'), 'false');
    assert.equal(ide.settings.panelCollapsed, false, '사용자 설정은 그대로');
    ide.showPanelTab('console', { restore: true });
    assert.equal(body.hidden, true, '복원은 펼치지 않는다');
    ide.showPanelTab('console');
    assert.equal(body.hidden, false, '실행·탭 선택은 펼친다');
    ide.togglePanel();
    assert.equal(body.hidden, true);
    assert.equal(ide.settings.panelCollapsed, false);
    ide.togglePanel();
    assert.equal(body.hidden, false);
    ide.togglePanel();
    media.matches = false; onChange({ matches: false });
    assert.equal(body.hidden, false, '창이 커지면 원래대로 보인다');
    ide.togglePanel();
    assert.equal(ide.settings.panelCollapsed, true, '큰 창에서 접은 것은 저장한다');
    ide.togglePanel();
    ide.dispose();
    assert.equal(removed, true);
  }
});

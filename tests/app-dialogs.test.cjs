'use strict';
// Message boxes drawn inside the app (electron/app-dialogs.cjs, src/shared/message-box.mjs) instead of Windows task dialogs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createAppDialogs, describe, splitArguments, PAGE } = require('../electron/app-dialogs.cjs');

const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
class Contents extends EventEmitter {
  constructor(load) { super(); this.load = load; this.mainFrame = { url: PAGE }; this.focused = 0; }
  setWindowOpenHandler(handler) { this.openHandler = handler; }
  loadURL(url) { this.url = url; return this.load ? this.load() : Promise.resolve(); }
  isDestroyed() { return !!this.gone; }
  close() { this.gone = true; }
  focus() { this.focused++; }
}
class Window extends EventEmitter {
  constructor(id, { width = 1200, height = 800 } = {}) {
    super(); this.id = id; this.size = { width, height }; this.views = []; this.webContents = new Contents();
    this.contentView = { addChildView: view => this.views.push(view), removeChildView: view => { this.views = this.views.filter(x => x !== view); } };
  }
  isDestroyed() { return !!this.gone; }
  isMinimized() { return false; }
  isFocused() { return true; }
  getContentBounds() { return { x: 0, y: 0, ...this.size }; }
  close() { this.gone = true; this.emit('closed'); }
}
function setup({ windows = [], load, loadTimeoutMs = 200 } = {}) {
  const handlers = new Map(), native = [], standalone = [], logs = [];
  class View { constructor(options) { this.options = options; this.webContents = new Contents(load); } setBackgroundColor() {} setBounds(bounds) { this.bounds = bounds; } }
  class Standalone extends Window {
    constructor(options) { super(99); this.options = options; this.webContents = new Contents(load); standalone.push(this); }
    show() {} destroy() { this.gone = true; }
  }
  const dialogs = createAppDialogs({ WebContentsView: View, BrowserWindow: Standalone, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    native: async (options, owner) => { native.push({ options, owner }); return { response: options.cancelId ?? 0, checkboxChecked: false }; },
    role: 'teacher', title: 'ClassTime Editor', getOwner: () => windows, log: text => logs.push(text), loadTimeoutMs });
  const event = contents => ({ sender: contents, senderFrame: contents.mainFrame });
  const call = (name, contents, value) => handlers.get(name)(event(contents), value);
  const open = async contents => { const payload = call('app-dialog:ready', contents); call('app-dialog:shown', contents); return payload; };
  return { ...dialogs, handlers, native, standalone, logs, call, open };
}
const question = { type: 'warning', message: '삭제할까요?', buttons: ['삭제', '취소'], defaultId: 1, cancelId: 1 };

test('창과 옵션의 순서가 바뀌어도 같은 확인 창을 연다', async () => {
  const win = new Window(1), app = setup({ windows: [win] });
  assert.deepEqual(splitArguments(win, question), { owner: win, options: question });
  assert.deepEqual(splitArguments(question, win), { owner: win, options: question });
  for (const args of [[win, question], [question, win], [question]]) {
    const answer = app.showMessageBox(...args); await tick();
    const { webContents } = win.views[0];
    assert.equal((await app.open(webContents)).message, '삭제할까요?');
    app.call('app-dialog:answer', webContents, { response: 0 });
    assert.deepEqual(await answer, { response: 0, checkboxChecked: false });
    assert.equal(win.views.length, 0, '답하면 덮개를 없앤다');
  }
  assert.equal(app.native.length, 0);
});

test('한 창에는 한 번에 하나만 띄우고 같은 질문은 겹쳐 띄우지 않는다', async () => {
  const win = new Window(1), app = setup({ windows: [win] });
  const first = app.showMessageBox(question), same = app.showMessageBox(question), second = app.showMessageBox({ ...question, message: '다음 질문' });
  assert.equal(first, same);
  await tick(); assert.equal(win.views.length, 1);
  const view = win.views[0]; await app.open(view.webContents); app.call('app-dialog:answer', view.webContents, { response: 1 });
  await first; await tick();
  assert.equal(win.views.length, 1);
  assert.equal((await app.open(win.views[0].webContents)).message, '다음 질문');
  win.close();
  assert.equal((await second).response, 1);
});

test('창을 닫으면 떠 있던 질문과 기다리던 질문 모두 취소로 답한다', async () => {
  const win = new Window(1), app = setup({ windows: [win] });
  const shown = app.showMessageBox(question), waiting = app.showMessageBox({ ...question, message: '기다리는 질문' });
  await tick(); await app.open(win.views[0].webContents); win.close();
  assert.equal((await shown).response, 1); assert.equal((await waiting).response, 1);
  assert.equal(app.standalone.length, 0); assert.equal(app.native.length, 0);
});

test('수업 화면이나 다른 문서는 확인 창을 대신 누를 수 없다', async () => {
  const win = new Window(1), app = setup({ windows: [win] });
  const answer = app.showMessageBox({ ...question, checkboxLabel: '이해했습니다', checkboxRequired: true }); await tick();
  const { webContents } = win.views[0]; await app.open(webContents);
  assert.throws(() => app.call('app-dialog:answer', win.webContents, { response: 0 }), /확인 창에서만/);
  const submit = event => app.handlers.get('app-dialog:answer')(event, { response: 0, checkboxChecked: true });
  assert.throws(() => submit({ sender: webContents, senderFrame: { url: PAGE } }), /확인 창에서만/);
  webContents.mainFrame.url = 'classtime://app/src/teacher.html';
  assert.throws(() => app.call('app-dialog:answer', webContents, { response: 0 }), /확인 창에서만/);
  webContents.mainFrame.url = PAGE;
  assert.throws(() => app.call('app-dialog:answer', webContents, { response: 7 }), /올바르지 않습니다/);
  assert.throws(() => app.call('app-dialog:answer', webContents, { response: 0 }), /확인란을 먼저/);
  assert.equal(webContents.openHandler().action, 'deny');
  app.call('app-dialog:answer', webContents, { response: 0, checkboxChecked: true });
  assert.deepEqual(await answer, { response: 0, checkboxChecked: true });
});

test('화면을 그리지 못하면 Windows 창으로 한 번 묻고 앱을 덮은 채 두지 않는다', async () => {
  for (const load of [() => Promise.reject(new Error('없음')), () => Promise.resolve()]) {
    const win = new Window(1), app = setup({ windows: [win], load, loadTimeoutMs: 20 });
    const answer = app.showMessageBox(question); await tick();
    // The page asked for its contents but never drew them.
    if (win.views[0]) try { app.call('app-dialog:ready', win.views[0].webContents); } catch {}
    assert.equal((await answer).response, 1);
    assert.equal(app.native.length, 1); assert.equal(app.native[0].owner, win);
    assert.equal(win.views.length, 0); assert.equal(app.logs.length, 1);
  }
});

test('쓸 수 있는 창이 없거나 너무 작으면 큰 창 또는 작은 별도 창에 띄운다', async () => {
  const small = new Window(1, { width: 300, height: 200 }), main = new Window(2);
  const app = setup({ windows: [main] }), inMain = app.showMessageBox(question, small); await tick();
  assert.equal(small.views.length, 0); assert.equal(main.views.length, 1);
  await app.open(main.views[0].webContents); app.call('app-dialog:answer', main.views[0].webContents, { response: 0 }); await inMain;
  const alone = setup(), answer = alone.showMessageBox(question); await tick();
  assert.equal((await alone.open(alone.standalone[0].webContents)).standalone, true);
  alone.standalone[0].close();
  assert.equal((await answer).response, 1);
});

test('취소 버튼을 정하지 않아도 안전한 쪽을 기본값으로 고른다', () => {
  const at = options => { const { cancelId, defaultId, buttons } = describe(options, { role: 'student', title: 'ClassTime' }); return { cancelId, defaultId, buttons }; };
  assert.deepEqual(at({ message: 'x' }), { cancelId: 0, defaultId: 0, buttons: ['확인'] });
  assert.deepEqual(at({ message: 'x', buttons: ['삭제', '취소'] }), { cancelId: 1, defaultId: 1, buttons: ['삭제', '취소'] });
  assert.equal(describe({ message: 'x', checkboxRequired: true }, {}).checkboxRequired, false);
});

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.style = {}; const set = new Set(); this.classList = { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c), toggle() {} }; }
  append(...nodes) { this.children.push(...nodes.filter(node => typeof node !== 'string')); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute() {} removeAttribute() {}
  showModal() { this.open = true; }
  focus() { Element.focused = this; }
  all(match) { return [...(match(this) ? [this] : []), ...this.children.flatMap(node => node.all?.(match) || [])]; }
  querySelectorAll(tag) { return this.all(node => node.tag === tag); }
}
test('취소는 왼쪽, 주 작업은 오른쪽이고 Esc는 취소이며 필수 확인란 전에는 진행할 수 없다', async () => {
  const previous = globalThis.document;
  globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag), body: new Element('body') };
  try {
    const { renderMessageBox, buttonOrder } = await import('../src/shared/message-box.mjs');
    assert.deepEqual(buttonOrder({ buttons: ['저장', '저장 안 함', '취소'], cancelId: 2, defaultId: 0 }), [2, 1, 0]);
    assert.deepEqual(buttonOrder({ buttons: ['확인'], cancelId: 0, defaultId: 0 }), [0]);
    const answers = [], host = new Element('main');
    const payload = describe({ ...question, checkboxLabel: '되돌릴 수 없음을 확인했습니다', checkboxRequired: true }, { role: 'teacher', title: 'ClassTime' });
    const dialog = renderMessageBox(host, payload, (...args) => { answers.push(args); });
    const buttons = dialog.querySelectorAll('button');
    assert.deepEqual(buttons.map(button => button.textContent), ['취소', '삭제']);
    assert.match(buttons[1].className, /danger/); assert.equal(Element.focused, buttons[0]);
    assert.equal(buttons[1].disabled, true);
    const box = dialog.querySelectorAll('input')[0]; box.checked = true; box.dispatchEvent(new Event('change'));
    assert.equal(buttons[1].disabled, false);
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    buttons[1].dispatchEvent(new Event('click'));
    assert.deepEqual(answers, [[1, true]], '한 번만 답한다');
  } finally { globalThis.document = previous; }
});

test('화면과 메인 프로세스에 Windows 기본 알림을 직접 띄우는 코드가 없다', () => {
  const root = path.join(__dirname, '..'), found = [];
  const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(file); continue; }
    if (!/\.(cjs|mjs|js)$/.test(entry.name)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (/window\.(?:confirm|alert|prompt)\(|new Notification\(|showErrorBox\(|showMessageBoxSync\(/.test(text)) found.push(path.relative(root, file));
    // Other modules receive the app's dialog object; only main.cjs may take Electron's own one.
    if (/(?:\bdialog\b[^;\n]*=\s*require\('electron'\)|require\('electron'\)\.dialog)/.test(text) && path.relative(root, file) !== path.join('electron', 'main.cjs')) found.push(`${path.relative(root, file)}: electron.dialog`);
  } };
  walk(path.join(root, 'src')); walk(path.join(root, 'electron'));
  assert.deepEqual(found, []);
  const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8');
  assert.deepEqual([...main.matchAll(/electronDialog\.(\w+)/g)].map(match => match[1]).sort(), ['showOpenDialog', 'showSaveDialog'], '파일 선택 창만 Windows 창을 그대로 쓴다');
});

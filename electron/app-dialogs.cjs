'use strict';
// Message boxes drawn inside the ClassTime window instead of the Windows task dialog.
//
// Several of these boxes approve something the page itself must not be able to approve (running a local AI CLI,
// grading with limited isolation, deleting records). So the box is not drawn by the page: it is a separate
// WebContentsView on top of the window with its own preload and its own IPC channels. The page under it cannot
// reach the view, its buttons or its channels. The Windows box remains only as a fallback when the view cannot
// be shown, so a question is never lost.
const path = require('node:path');

const PAGE = 'classtime://app/src/dialog.html';
const MIN_WIDTH = 420, MIN_HEIGHT = 260, LOAD_TIMEOUT_MS = 8000;
const isWindow = value => !!value && typeof value === 'object' && 'webContents' in value;
const clip = (value, max) => String(value ?? '').slice(0, max);

/** Electron accepts (window, options) and (options); older ClassTime calls use (options, window). */
function splitArguments(first, second) {
  if (isWindow(first)) return { owner: first, options: second || {} };
  return { owner: isWindow(second) ? second : null, options: first || {} };
}

/** What the page draws. Plain data only, with the same defaults as Electron's message box. */
function describe(options, { role, title }) {
  const buttons = Array.isArray(options.buttons) && options.buttons.length ? options.buttons.map(label => clip(label, 60)) : ['확인'];
  const inRange = value => Number.isInteger(value) && value >= 0 && value < buttons.length;
  const named = buttons.findIndex(label => /^(취소|닫기|나중에|아니요)$/.test(label));
  const cancelId = inRange(options.cancelId) ? options.cancelId : named >= 0 ? named : 0;
  return { role, title: clip(options.title || title, 100),
    type: ['info', 'question', 'warning', 'error'].includes(options.type) ? options.type : 'info',
    message: clip(options.message, 1000), detail: clip(options.detail, 8000), buttons, cancelId,
    defaultId: inRange(options.defaultId) ? options.defaultId : cancelId,
    checkboxLabel: clip(options.checkboxLabel, 200), checkboxChecked: options.checkboxChecked === true,
    // The action stays disabled until the box is ticked, instead of failing afterwards.
    checkboxRequired: options.checkboxRequired === true && !!options.checkboxLabel };
}

function createAppDialogs({ WebContentsView, BrowserWindow, ipcMain, native, role, title, icon = null, getOwner, devTools = false, log = () => {}, loadTimeoutMs = LOAD_TIMEOUT_MS }) {
  const active = new Map(); // webContents -> { payload, finish, shown }
  const queues = new WeakMap(); // window -> tail promise: one box at a time in each window
  const pending = new Map(); // repeated identical question (for example, pressing X twice) -> same promise
  let standaloneQueue = Promise.resolve();

  const caller = event => {
    const entry = active.get(event?.sender);
    if (!entry || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== PAGE) {
      throw new Error('ClassTime 확인 창에서만 사용할 수 있습니다.');
    }
    return entry;
  };
  ipcMain.handle('app-dialog:ready', event => caller(event).payload);
  // Sent after the box is drawn: until then a broken page falls back to the Windows box instead of covering the app.
  ipcMain.handle('app-dialog:shown', event => { caller(event).shown(); return true; });
  ipcMain.handle('app-dialog:answer', (event, answer) => {
    const entry = caller(event), { buttons, cancelId, checkboxRequired } = entry.payload;
    const response = answer?.response, checkboxChecked = answer?.checkboxChecked === true;
    if (!Number.isInteger(response) || response < 0 || response >= buttons.length) throw new Error('확인 창 응답이 올바르지 않습니다.');
    if (checkboxRequired && response !== cancelId && !checkboxChecked) throw new Error('확인란을 먼저 선택하세요.');
    entry.finish({ response, checkboxChecked });
    return true;
  });

  const webPreferences = { preload: path.join(__dirname, 'dialog-preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools };
  /** Load the page in `contents` and wait for an answer. Rejects only when the box never became visible. */
  function ask(contents, payload, onAbort) {
    return new Promise((resolve, reject) => {
      let settled = false, shown = false;
      const cancel = { response: payload.cancelId, checkboxChecked: false };
      const settle = (done, value) => {
        if (settled) return;
        settled = true; clearTimeout(timer); active.delete(contents); done(value);
      };
      const fail = reason => shown ? settle(resolve, cancel) : settle(reject, new Error(reason));
      const timer = setTimeout(() => fail('확인 창을 여는 시간이 초과되었습니다.'), loadTimeoutMs);
      active.set(contents, { payload, finish: value => settle(resolve, value), shown: () => { shown = true; clearTimeout(timer); } });
      onAbort(() => settle(resolve, cancel));
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', event => event.preventDefault());
      contents.on('render-process-gone', () => fail('확인 창 화면이 종료되었습니다.'));
      contents.loadURL(PAGE).catch(error => fail(error.message));
    });
  }

  async function showInWindow(owner, payload) {
    const view = new WebContentsView({ webPreferences });
    view.setBackgroundColor('#00000000');
    const fit = () => { if (!owner.isDestroyed()) { const { width, height } = owner.getContentBounds(); view.setBounds({ x: 0, y: 0, width, height }); } };
    let abort = () => {};
    const closed = () => abort();
    owner.on('resize', fit); owner.once('closed', closed);
    // Alt+Tab away and back must land on the box, not on the page under it.
    const refocus = () => { if (!view.webContents.isDestroyed()) view.webContents.focus(); };
    owner.on('focus', refocus);
    try {
      owner.contentView.addChildView(view); fit();
      const answer = ask(view.webContents, payload, value => { abort = value; });
      refocus();
      return await answer;
    } finally {
      if (!owner.isDestroyed()) {
        owner.removeListener('resize', fit); owner.removeListener('closed', closed); owner.removeListener('focus', refocus);
        owner.contentView.removeChildView(view);
        if (!owner.webContents.isDestroyed() && owner.isFocused()) owner.webContents.focus();
      }
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
  }

  // No usable window (start-up failure, or after the last window closed): a small ClassTime window of its own.
  async function showStandalone(payload) {
    const win = new BrowserWindow({ width: 520, height: 340, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      frame: false, show: false, center: true, title: payload.title, ...(icon ? { icon } : {}), backgroundColor: '#171b24', webPreferences });
    let abort = () => {};
    win.once('closed', () => abort());
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show(); });
    try { return await ask(win.webContents, { ...payload, standalone: true }, value => { abort = value; }); }
    finally { if (!win.isDestroyed()) win.destroy(); }
  }

  const usable = owner => {
    if (!owner || owner.isDestroyed() || owner.isMinimized?.() || !owner.contentView) return false;
    const { width, height } = owner.getContentBounds();
    return width >= MIN_WIDTH && height >= MIN_HEIGHT;
  };
  /** The asked window, or the main window when that one is closed or too small (a pop-out panel). */
  function pickOwner(requested) {
    const candidates = [requested, ...getOwner()].filter(win => win && !win.isDestroyed());
    const minimized = candidates.find(win => win.isMinimized?.());
    if (minimized && !candidates.some(usable)) minimized.restore();
    return candidates.find(usable) || null;
  }

  function showMessageBox(first, second) {
    const { owner: requested, options } = splitArguments(first, second);
    const payload = describe(options, { role, title }), owner = pickOwner(requested);
    const key = JSON.stringify([owner?.id ?? null, payload]);
    if (pending.has(key)) return pending.get(key);
    const run = async () => {
      // Waiting behind another box when its window closed: nobody is left to answer.
      if (owner?.isDestroyed()) return { response: payload.cancelId, checkboxChecked: false };
      try { return owner ? await showInWindow(owner, payload) : await showStandalone(payload); }
      catch (error) {
        log(`앱 안 확인 창을 열지 못해 Windows 창으로 표시합니다: ${error.message}`);
        return native(options, owner && !owner.isDestroyed() ? owner : undefined);
      }
    };
    const answer = ((owner && queues.get(owner)) || standaloneQueue).then(run, run);
    const tail = answer.catch(() => {});
    if (owner) queues.set(owner, tail); else standaloneQueue = tail;
    pending.set(key, answer);
    const forget = () => { if (pending.get(key) === answer) pending.delete(key); };
    answer.then(forget, forget);
    return answer;
  }
  return { showMessageBox };
}

module.exports = { createAppDialogs, describe, splitArguments, PAGE };

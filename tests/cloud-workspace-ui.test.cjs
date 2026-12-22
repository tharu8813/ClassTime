'use strict';
// Phase 4C: ClassTime Editor online workspace UI/UX, quota, offline, import, and sync conflict tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorkspace } = require('../core/workspace.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.isConnected = true;
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.inert = false;
    this.className = '';
    const classes = new Set();
    this.classList = {
      add: (...names) => { for (const n of names) if (n) classes.add(n); this.className = [...classes].join(' '); },
      remove: (...names) => { for (const n of names) classes.delete(n); this.className = [...classes].join(' '); },
      toggle: (n, on) => { const next = on === undefined ? !classes.has(n) : !!on; if (next) classes.add(n); else classes.delete(n); this.className = [...classes].join(' '); return next; },
      contains: n => classes.has(n)
    };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (!node || typeof node === 'string') continue;
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node);
      node.parentElement = this;
      this.children.push(node);
      if (this.tag === 'select' && !this.value && node.tag === 'option' && node.value) this.value = node.value;
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  get firstChild() { return this.children[0] || null; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  select() {}
  remove() {
    this.isConnected = false;
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this);
  }
  all(pred) { return [...(pred(this) ? [this] : []), ...this.children.flatMap(c => c.all(pred))]; }
  find(pred) { return this.all(pred)[0]; }
  text() { return [this.textContent, ...this.children.map(c => c.text())].join(' '); }
}

function installDom(t, invoke) {
  const original = { window: global.window, document: global.document, confirm: global.confirm };
  const savedTimeout = global.setTimeout;
  t.after(() => { Object.assign(global, original); global.setTimeout = savedTimeout; });
  global.setTimeout = (fn, ms) => { const timer = savedTimeout(fn, ms); timer.unref?.(); return timer; };

  const cloudListeners = [];
  const wsListeners = [];
  const winEvents = new Map();
  const body = new Element('body');
  const doc = {
    body,
    documentElement: new Element('html'),
    activeElement: null,
    createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    getElementById: () => body
  };
  global.document = doc;
  global.confirm = () => true;
  global.window = {
    addEventListener: (name, handler) => winEvents.set(name, handler),
    removeEventListener: (name) => winEvents.delete(name),
    close: () => {},
    classTime: {
      invoke,
      onCloudChange: cb => { cloudListeners.push(cb); return () => { const i = cloudListeners.indexOf(cb); if (i >= 0) cloudListeners.splice(i, 1); }; },
      onCloudWorkspaceChange: cb => { wsListeners.push(cb); return () => { const i = wsListeners.indexOf(cb); if (i >= 0) wsListeners.splice(i, 1); }; }
    }
  };
  return {
    body,
    winEvents,
    emitCloud: payload => cloudListeners.forEach(cb => cb(payload)),
    emitWorkspace: payload => wsListeners.forEach(cb => cb(payload))
  };
}

function createFakeIde() {
  const views = new Map(['explorer', 'project', 'workspace', 'run', 'packs'].map(id => [id, new Element('div')]));
  const statuses = new Map();
  let menus = [];
  let workAreaVisible = true;
  return {
    element: new Element('div'),
    editorArea: new Element('div'),
    tabStrip: new Element('div'),
    breadcrumb: new Element('div'),
    titlebar: new Element('header'),
    titleActions: new Element('div'),
    navigation: new Element('div'),
    settings: { panelSide: 'left' },
    view: id => views.get(id),
    clearView: id => { const v = views.get(id); v?.replaceChildren(); return v; },
    clearPanel: () => new Element('div'),
    sidebarHeading: () => {},
    sidebarTools: new Element('div'),
    setSubtitle: () => {},
    refreshCommandAvailability: () => {},
    setRunActive: () => {},
    registerEditorRightPane: () => () => {},
    refreshAiDock: () => {},
    setWorkAreaVisible: v => { workAreaVisible = !!v; },
    getWorkAreaVisible: () => workAreaVisible,
    setMenus: m => { menus = m; },
    getMenus: () => menus,
    setStatus: (id, text, opts = {}) => { statuses.set(id, { text, ...opts }); },
    getStatus: id => statuses.get(id),
    showView: () => {},
    showPanelTab: () => {},
    openPalette: () => {},
    dockSidebar: () => {},
    toggleSidebar: () => {},
    togglePanel: () => {}
  };
}

test('pure helpers: quota policies (Free 3GB / Pro 10GB / Education 50GB), sync states, filter & sort', async () => {
  const { computeQuotaSummary, describeSyncState, filterAndSortWorkspaces, SYNC_STATES, formatBytes } =
    await import('../src/shared/cloud-workspace-client.mjs');

  const free = computeQuotaSummary({ planCode: 'free', accessState: 'free', canWrite: true }, { usedBytes: 1.5 * 1024 ** 3 });
  assert.equal(free.planLabel, 'Free');
  assert.equal(free.limitBytes, 3 * 1024 ** 3);
  assert.equal(free.percent, 50);
  assert.equal(free.warningLevel, 'normal');
  assert.equal(free.maxWorkspacesUnlimited, true);
  assert.equal(free.upgradeComingSoon, true);

  const pro = computeQuotaSummary({ planCode: 'pro', accessState: 'active' }, { usedBytes: 9 * 1024 ** 3 });
  assert.equal(pro.limitBytes, 10 * 1024 ** 3);
  assert.equal(pro.warningLevel, 'near');

  const edu = computeQuotaSummary({ planCode: 'education', accessState: 'active' }, { usedBytes: 51 * 1024 ** 3 });
  assert.equal(edu.limitBytes, 50 * 1024 ** 3);
  assert.equal(edu.isShared, true);
  assert.equal(edu.warningLevel, 'exceeded');
  assert.equal(edu.remainingBytes, 0);
  assert.match(formatBytes(3 * 1024 ** 3), /3(\.0)? GB/);

  for (const state of SYNC_STATES) {
    const desc = describeSyncState(state, { isCloud: true, pendingCount: 3, lastError: '시간 초과' });
    assert.ok(desc.label.length > 0);
    assert.ok(desc.icon.length > 0);
  }
  assert.equal(describeSyncState('pending', { pendingCount: 2 }).label, '온라인 저장 대기');
  assert.match(describeSyncState('pending', { pendingCount: 2 }).detail, /2건/);

  const items = [
    { id: '1', title: '자바 기초', description: '반복문', updatedAt: '2026-12-01T10:00:00Z', createdAt: '2026-11-01T10:00:00Z', sizeBytes: 100 },
    { id: '2', title: '파이썬', description: '자료구조', updatedAt: '2026-12-05T10:00:00Z', createdAt: '2026-11-10T10:00:00Z', sizeBytes: 500 },
    { id: '3', title: '삭제됨', description: '', deletedAt: '2026-12-06T10:00:00Z', updatedAt: '2026-12-06T10:00:00Z', createdAt: '2026-11-05T10:00:00Z', sizeBytes: 200 }
  ];
  assert.deepEqual(filterAndSortWorkspaces(items, { sortBy: 'updatedDesc' }).map(x => x.id), ['2', '1']);
  assert.deepEqual(filterAndSortWorkspaces(items, { query: '자료구조' }).map(x => x.id), ['2']);
  assert.deepEqual(filterAndSortWorkspaces(items, { sortBy: 'titleAsc' }).map(x => x.id), ['1', '2']);
  assert.deepEqual(filterAndSortWorkspaces(items, { sortBy: 'sizeDesc' }).map(x => x.id), ['2', '1']);
  assert.deepEqual(filterAndSortWorkspaces(items, { includeDeleted: true }).map(x => x.id), ['3']);
});

test('cloud workspace manager: list, search, sort, rename, duplicate, delete, trash restore, export, retry', async t => {
  const calls = [];
  let failListOnce = true;
  let activeItems = [
    { id: 'ws-1', title: '자바 입문', description: '1학기', lessonCount: 3, problemCount: 12, sizeBytes: 2048, updatedAt: '2026-12-07T09:00:00Z', createdAt: '2026-12-01T09:00:00Z', syncState: 'saved' },
    { id: 'ws-2', title: '알고리즘', description: '심화', lessonCount: 5, problemCount: 20, sizeBytes: 4096, updatedAt: '2026-12-08T09:00:00Z', createdAt: '2026-12-02T09:00:00Z', syncState: 'pending', pendingCount: 2 }
  ];
  let trashItems = [
    { id: 'ws-old', title: '지난 수업', lessonCount: 1, problemCount: 2, sizeBytes: 512, updatedAt: '2026-11-01T00:00:00Z', createdAt: '2026-10-01T00:00:00Z', deletedAt: '2026-12-03T00:00:00Z' }
  ];

  installDom(t, async (channel, payload) => {
    calls.push([channel, payload]);
    if (channel === 'window:confirm') return true;
    if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, email: 't@example.test' };
    if (channel === 'cloud:status') return { connectivity: 'online' };
    if (channel === 'cloud:entitlements') return { ok: true, entitlements: { planCode: 'pro', accessState: 'active', canWrite: true } };
    if (channel === 'cloud:workspace-quota') return { ok: true, usage: { usedBytes: 9 * 1024 ** 3 } };
    if (channel === 'cloud:workspace-list') {
      if (failListOnce) { failListOnce = false; return { ok: false, error: { code: 'upstream_unavailable', message: '일시적 오류' } }; }
      return { ok: true, items: activeItems };
    }
    if (channel === 'cloud:workspace-trash') return { ok: true, items: trashItems };
    if (channel === 'cloud:workspace-rename') {
      const target = activeItems.find(x => x.id === payload.workspaceId);
      if (target) target.title = payload.title;
      return { ok: true };
    }
    if (channel === 'cloud:workspace-duplicate') {
      activeItems.push({ id: 'ws-3', title: '알고리즘 사본', lessonCount: 5, problemCount: 20, sizeBytes: 4096, updatedAt: '2026-12-08T10:00:00Z', createdAt: '2026-12-08T10:00:00Z', syncState: 'saved' });
      return { ok: true };
    }
    if (channel === 'cloud:workspace-export-local') return { ok: true, path: 'C:/export/ws.classworkspace' };
    if (channel === 'cloud:workspace-delete') {
      const idx = activeItems.findIndex(x => x.id === payload.workspaceId);
      if (idx >= 0) {
        const [removed] = activeItems.splice(idx, 1);
        trashItems.push({ ...removed, deletedAt: '2026-12-08T11:00:00Z' });
      }
      return { ok: true };
    }
    if (channel === 'cloud:workspace-restore') {
      const idx = trashItems.findIndex(x => x.id === payload.workspaceId);
      if (idx >= 0) {
        const [restored] = trashItems.splice(idx, 1);
        delete restored.deletedAt;
        activeItems.push(restored);
      }
      return { ok: true };
    }
    return { ok: true };
  });

  const { renderCloudWorkspaceManager } = await import('../src/shared/cloud-workspace-ui.mjs');
  const host = new Element('div');
  const mgr = renderCloudWorkspaceManager(host);
  await tick(); await tick();
  assert.ok(host.text().includes('일시적 오류'));
  host.find(n => n.tag === 'button' && n.textContent === '다시 시도').dispatchEvent(new Event('click'));
  await tick(); await tick();

  const text = host.text();
  assert.ok(text.includes('저장 공간'));
  assert.ok(!/플랜|Pro|업그레이드/.test(text), 'no plan wording in private classroom use');
  assert.ok(text.includes('자바 입문'));
  assert.ok(text.includes('알고리즘'));
  assert.ok(text.includes('온라인 저장 대기'));

  // Search filters list
  const search = host.find(n => n.tag === 'input');
  search.value = '자바';
  search.dispatchEvent(new Event('input'));
  assert.ok(host.text().includes('자바 입문'));
  assert.ok(!host.text().includes('알고리즘'));
  search.value = '';
  search.dispatchEvent(new Event('input'));

  // Duplicate and export
  const dupBtns = host.all(n => n.tag === 'button' && n.textContent === '복제');
  dupBtns[0].dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.ok(host.text().includes('알고리즘 사본'));

  const exportBtns = host.all(n => n.tag === 'button' && n.textContent === 'PC 파일로 저장');
  exportBtns[0].dispatchEvent(new Event('click'));
  await tick();
  assert.ok(calls.some(([ch]) => ch === 'cloud:workspace-export-local'));

  // Delete moves to trash, trash tab restores
  const delBtns = host.all(n => n.tag === 'button' && n.textContent === '삭제');
  delBtns[0].dispatchEvent(new Event('click'));
  await flush();
  host.find(n => n.tag === 'button' && n.textContent === '휴지통').dispatchEvent(new Event('click'));
  await flush();
  assert.ok(host.text().includes('지난 수업'));
  const oldRow = host.find(n => n.dataset?.workspaceId === 'ws-old');
  oldRow.find(n => n.tag === 'button' && n.textContent === '되돌리기').dispatchEvent(new Event('click'));
  await flush();
  assert.ok(calls.some(([ch, p]) => ch === 'cloud:workspace-restore' && p.workspaceId === 'ws-old'));
  mgr.dispose();
});

test('several lectures are duplicated, trashed, restored and permanently deleted at once', async t => {
  const id = n => `ws-${n}`;
  let active = [1, 2, 3].map(n => ({ id: id(n), title: `강의 ${n}`, updatedAt: `2026-12-0${n}T00:00:00Z`, languages: n === 1 ? [{ language: 'java', problems: 2 }, { language: 'python', problems: 1 }] : undefined }));
  // As the server answers: trash rows have workspaceId, not id.
  let trash = [4, 5].map(n => ({ workspaceId: id(n), title: `지난 강의 ${n}`, deletedAt: '2026-12-01T00:00:00Z', retainUntil: '2026-12-15T00:00:00Z', canRestore: n === 4 }));
  const calls = [], questions = [];
  let answer = true, failFor = '';
  installDom(t, async (channel, payload) => {
    if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, email: 't@example.test' };
    if (channel === 'cloud:status') return { connectivity: 'online' };
    if (channel === 'window:confirm') { questions.push(payload); return answer; }
    // Two pages, so that the list and "select all" cover more than the first one.
    if (channel === 'cloud:workspace-list') return payload?.cursor ? { ok: true, items: active.slice(2), page: { nextCursor: null } } : { ok: true, items: active.slice(0, 2), page: { nextCursor: active.length > 2 ? 'next' : null } };
    if (channel === 'cloud:workspace-trash') return { ok: true, items: trash, page: { nextCursor: null } };
    if (/duplicate|delete|restore|purge/.test(channel)) {
      calls.push([channel.replace('cloud:workspace-', ''), payload.workspaceId]);
      if (payload.workspaceId === failFor) return { ok: false, error: { code: 'state_conflict', message: '처리할 수 없는 강의입니다.' } };
      if (channel.endsWith('delete')) active = active.filter(item => item.id !== payload.workspaceId);
      if (/restore|purge/.test(channel)) trash = trash.filter(item => item.workspaceId !== payload.workspaceId);
    }
    return { ok: true };
  });
  const { renderCloudWorkspaceManager } = await import('../src/shared/cloud-workspace-ui.mjs');
  const host = new Element('div'), mgr = renderCloudWorkspaceManager(host);
  await flush(12);
  const row = n => host.find(x => x.dataset?.workspaceId === id(n));
  const check = async n => { const box = row(n).find(x => x.type === 'checkbox'); box.checked = !box.checked; box.dispatchEvent(new Event('change')); await flush(); };
  const bar = () => host.find(x => /cloud-selection-bar/.test(x.className));
  const press = async label => { bar().find(x => x.tag === 'button' && x.textContent === label).dispatchEvent(new Event('click')); await flush(20); };
  const has = label => Boolean(bar().find(x => x.tag === 'button' && x.textContent === label));

  assert.ok(row(3), 'the second page is listed');
  assert.ok(row(1).text().includes('66.7%') && row(1).text().includes('33.3%'), 'language shares');
  assert.ok(!row(2).text().includes('%') && !host.text().includes('수업 0개'), 'values the server does not send are not shown as zero');
  assert.ok(!has('복제'), 'no batch action without a selection');

  await check(1); await check(3);
  assert.ok(bar().text().includes('2개 선택'));
  await press('복제');
  assert.deepEqual(calls.splice(0), [['duplicate', id(3)], ['duplicate', id(1)]]);
  assert.equal(questions.length, 0);

  const all = async () => { const box = bar().find(x => x.type === 'checkbox'); box.checked = true; box.dispatchEvent(new Event('change')); await flush(); };
  await all();
  answer = false; await press('휴지통으로 옮기기');
  assert.equal(calls.length, 0, 'a refused question changes nothing');
  assert.ok(bar().text().includes('3개 선택'), 'the selection is kept');
  answer = true; failFor = id(2); await press('휴지통으로 옮기기');
  assert.equal(calls.splice(0).length, 3, 'one lecture that fails does not stop the others');
  assert.ok(bar().text().includes('1개 선택') && row(2) && !row(1), 'only the failed lecture is left, still selected');
  assert.equal(questions.length, 2, 'one question for the batch');

  failFor = '';
  host.find(x => x.tag === 'button' && x.textContent === '휴지통').dispatchEvent(new Event('click')); await flush(12);
  assert.ok(!has('영구 삭제'), 'the selection of the other tab is gone');
  await all();
  assert.equal(bar().find(x => x.tag === 'button' && x.textContent === '되돌리기').disabled, true, 'one selected lecture is past its restore period');
  questions.length = 0; await press('영구 삭제');
  assert.match(questions[0].message, /강의 2개를 영구 삭제할까요/);
  assert.match(questions[0].detail, /제출한 코드와 성적[^]*되돌릴 수 없습니다/);
  assert.deepEqual(calls.splice(0).sort(), [['purge', id(4)], ['purge', id(5)]]);
  assert.ok(host.text().includes('휴지통이 비어 있습니다'));
  mgr.dispose();
});

test('login/logout states in manager and storage quota card in account panel', async t => {
  let signedIn = false;
  installDom(t, async channel => {
    if (channel === 'cloud:auth-state') return { configured: true, signedIn, email: 't@example.test', displayName: '김교사', roles: ['teacher'], profileStatus: 'loaded', verified: true, remembered: true };
    if (channel === 'cloud:status') return { connectivity: 'online' };
    if (channel === 'cloud:entitlements') return { ok: true, entitlements: { planCode: 'education', accessState: 'active', canWrite: true } };
    if (channel === 'cloud:workspace-quota') return { ok: true, usage: { usedBytes: 51 * 1024 ** 3 } };
    return { ok: true, items: [] };
  });

  const { renderCloudWorkspaceManager } = await import('../src/shared/cloud-workspace-ui.mjs');
  const { renderCloudAccount } = await import('../src/shared/cloud-account.mjs');

  const mgrHost = new Element('div');
  let loginClicked = false;
  const mgr = renderCloudWorkspaceManager(mgrHost, { onOpenAccount: () => { loginClicked = true; } });
  await tick(); await tick();
  assert.ok(mgrHost.text().includes('ClassTime 계정에 로그인하면'));
  mgrHost.find(n => n.tag === 'button' && n.textContent === 'ClassTime 계정 로그인').dispatchEvent(new Event('click'));
  await tick();
  assert.equal(loginClicked, true);
  mgr.dispose();

  signedIn = true;
  const accHost = new Element('div');
  const disposeAcc = renderCloudAccount(accHost, { role: 'teacher' });
  await tick(); await tick();
  assert.ok(!/플랜|기관 공유/.test(accHost.text()));
  assert.ok(accHost.text().includes('저장 공간이 가득 차서'));
  disposeAcc();
});

test('create workspace dialog: cloud vs local, login gate, unlimited policy, failure and retry', async t => {
  let signedIn = false;
  let failCreateOnce = true;
  const created = [];
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'cloud:auth-state') return { configured: true, signedIn };
    if (channel === 'cloud:workspace-create') {
      if (failCreateOnce) { failCreateOnce = false; return { ok: false, error: { code: 'upstream_unavailable', message: '서버 연결 실패' } }; }
      created.push(payload);
      return { ok: true, workspace: createWorkspace(payload.title), revision: 1, cloud: { workspaceId: 'ws-new' } };
    }
    return { ok: true };
  });

  const { createWorkspaceDialog } = await import('../src/teacher-workspace.mjs');
  const promise = createWorkspaceDialog(null, { defaultStorage: 'cloud' });
  await tick(); await tick();

  const dialog = dom.body.find(n => n.tag === 'dialog');
  assert.ok(dialog.text().includes('새 온라인 강의'));
  assert.ok(!/Free|Pro|Education/.test(dialog.text()));
  assert.ok(dialog.text().includes('로그인해야 합니다'));
  const submit = dialog.find(n => n.tag === 'button' && n.textContent === '만들기');
  assert.equal(submit.disabled, true);

  // Switch to local re-enables without login, then switch back to cloud when signed in
  dialog.find(n => n.dataset?.storage === 'local').dispatchEvent(new Event('click'));
  assert.equal(submit.disabled, false);

  signedIn = true;
  const promise2 = (dialog.find(n => n.tag === 'button' && n.textContent === '취소').dispatchEvent(new Event('click')), await promise, createWorkspaceDialog(null, { defaultStorage: 'cloud' }));
  await tick(); await tick();
  const d2 = dom.body.find(n => n.tag === 'dialog');
  const titleInput = d2.find(n => n.tag === 'input');
  const descInput = d2.find(n => n.tag === 'textarea');
  titleInput.value = '새 클라우드 수업';
  descInput.value = '2026 2학기';
  d2.find(n => n.tag === 'form').dispatchEvent(new Event('submit'));
  await tick(); await tick();
  assert.ok(d2.text().includes('서버 연결 실패'));

  // Retry succeeds
  d2.find(n => n.tag === 'form').dispatchEvent(new Event('submit'));
  await tick(); await tick();
  const result = await promise2;
  assert.equal(result.cloud.workspaceId, 'ws-new');
  assert.equal(created[0].title, '새 클라우드 수업');
  assert.equal(created[0].description, '2026 2학기');
});

test('import dialog: progress, duplicate handling, and original local file preservation', async t => {
  let attempt = 0;
  const payloads = [];
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'cloud:workspace-import-local') {
      if (payload?.step === 'pick') return { ok: true, path: 'C:/수업/원본.classworkspace', title: '원본 수업' };
      attempt++;
      payloads.push(payload);
      if (attempt === 1) return { ok: false, error: { code: 'duplicate_workspace', message: '같은 이름의 워크스페이스가 이미 있습니다.' } };
      return { ok: true, workspaceId: 'ws-imp' };
    }
    return { ok: true };
  });

  const { openCloudImportDialog } = await import('../src/shared/cloud-workspace-ui.mjs');
  const promise = openCloudImportDialog();
  const dialog = dom.body.find(n => n.tag === 'dialog');
  assert.ok(dialog.text().includes('원본 파일은 이 PC에 그대로 남습니다'));

  dialog.find(n => n.tag === 'button' && n.textContent === '파일 선택').dispatchEvent(new Event('click'));
  await tick(); await tick();
  dialog.find(n => n.tag === 'form').dispatchEvent(new Event('submit'));
  await tick(); await tick();
  assert.ok(dialog.text().includes('같은 이름의 강의가 있습니다'));
  assert.ok(dialog.find(n => n.tag === 'button' && n.textContent === '새 강의로 올리기'));

  dialog.find(n => n.tag === 'form').dispatchEvent(new Event('submit'));
  await tick(); await tick();
  const res = await promise;
  assert.equal(res.workspaceId, 'ws-imp');
  assert.equal(payloads[0].duplicateMode, undefined, 'no duplicate choice before the server reports one');
  assert.equal(payloads[1].duplicateMode, 'create_copy');
  for (const payload of payloads) assert.deepEqual(Object.keys(payload).filter(key => !['path', 'title', 'duplicateMode', 'transferId'].includes(key)), []);
});

test('sync conflict dialog: compares versions and resolves without auto-overwrite', async t => {
  const resolutions = [];
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'window:confirm') return false;
    if (channel === 'cloud:workspace-conflict-resolve') {
      resolutions.push(payload);
      return resolutions.length === 1 ? { ok: true, canceled: true } : { ok: true };
    }
    return { ok: true };
  });

  const { openSyncConflictDialog } = await import('../src/shared/cloud-workspace-ui.mjs');
  const promise = openSyncConflictDialog({
    workspaceId: 'ws-1',
    local: { revision: 4, updatedAt: '2026-12-08T10:00:00Z', lessonCount: 2, problemCount: 6 },
    cloud: { revision: 5, updatedAt: '2026-12-08T10:05:00Z', lessonCount: 2, problemCount: 7 },
    diffs: [{ change: 'added', title: '문제 7', detail: '클라우드에서 추가됨' }]
  });

  const dialog = dom.body.find(n => n.tag === 'dialog');
  const text = dialog.text();
  assert.ok(text.includes('이 PC의 내용'));
  assert.ok(text.includes('온라인에 저장된 내용'));
  assert.ok(text.includes('수업 2개, 문제 7개'));
  assert.ok(text.includes('문제 7'));
  assert.ok(text.includes('이 PC의 내용을 백업한 뒤'));

  // Replacing the online content keeps no copy, so it asks first.
  dialog.find(n => n.tag === 'button' && n.textContent === '이 PC의 내용 사용').dispatchEvent(new Event('click'));
  await tick(); await tick();
  assert.deepEqual(resolutions, []);

  // Cancelling the file dialog of the copy resolves nothing.
  dialog.find(n => n.tag === 'button' && n.textContent === '둘 다 남기기').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(dialog.isConnected, true);
  resolutions.length = 0; resolutions.push(null);
  dialog.find(n => n.tag === 'button' && n.textContent === '둘 다 남기기').dispatchEvent(new Event('click'));
  await tick();
  const resolved = await promise;
  assert.equal(resolved.strategy, 'save_copy');
  assert.deepEqual(resolutions, [null, { workspaceId: 'ws-1', strategy: 'save_copy' }]);
});

test('shared conflict dialog hides copy and drops replies after access changes', async t => {
  const dom = installDom(t);
  const { openSyncConflictDialog } = await import('../src/shared/cloud-workspace-ui.mjs');
  const {promise: response, resolve} = Promise.withResolvers();
  let current = true, resolved = false;
  const result = openSyncConflictDialog({workspaceId: 'shared'}, {
    canSaveCopy: false,
    isCurrent: () => current,
    client: {resolveConflict: () => response},
    onResolved: () => { resolved = true; }
  });
  const dialog = dom.body.find(n => n.tag === 'dialog');
  assert.equal(Boolean(dialog.find(n => n.tag === 'button' && n.textContent === '둘 다 남기기')), false);
  assert.match(dialog.text(), /별도 복사본을 만들 수 없습니다/);
  dialog.find(n => n.tag === 'button' && n.textContent === '온라인 내용 사용').dispatchEvent(new Event('click'));
  current = false;
  resolve({ok: true});
  assert.equal(await result, null);
  assert.equal(resolved, false);
});

test('start screen, offline UX, session expiry preservation, and status bar sync states', async t => {
  let syncCalls = 0;
  let stored = createWorkspace('클라우드 수업');
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'workspace:recent') {
      return [
        { id: 'r1', title: '로컬 수업', path: 'C:/수업/로컬.classworkspace', source: 'local' },
        { id: 'r2', title: '온라인 수업', cloudWorkspaceId: 'ws-cloud-1', source: 'cloud', updatedAt: '2026-12-08T09:00:00Z' }
      ];
    }
    if (channel === 'cloud:workspace-open') {
      return { workspace: structuredClone(stored), revision: 2, cloud: { workspaceId: payload.workspaceId } };
    }
    if (channel === 'cloud:auth-state') return { configured: true, apiConfigured: true, signedIn: true, email: 't@example.test' };
    if (channel === 'cloud:workspace-list') {
      return { ok: true, items: [{ id: 'ws-cloud-1', title: '온라인 수업', lessonCount: 1, problemCount: 1, sizeBytes: 1024, updatedAt: '2026-12-08T09:00:00Z', createdAt: '2026-12-08T09:00:00Z', syncState: 'saved' }] };
    }
    if (channel === 'workspace:save') {
      stored = structuredClone(payload.workspace);
      return { workspace: stored, revision: payload.revision + 1 };
    }
    if (channel === 'cloud:workspace-sync') {
      syncCalls++;
      if (syncCalls === 2) return { ok: true, status: 'conflict', conflict: { local: { revision: 2 }, cloud: { revision: 3 } } };
      return { ok: true, cloud: { workspaceId: payload.workspaceId } };
    }
    return { ok: true };
  });

  const { renderTeacherWorkspace } = await import('../src/teacher-workspace.mjs');
  const ide = createFakeIde();
  renderTeacherWorkspace(ide);
  await tick(); await tick();

  // Tabs under the title: the offline tab has only this PC's files; online menus are in the online tab.
  const tab = mode => ide.editorArea.find(n => n.tag === 'button' && n.dataset?.mode === mode);
  assert.equal(tab('offline').getAttribute('aria-selected'), 'true');
  assert.equal(tab('online').getAttribute('aria-selected'), 'false');
  const startText = ide.editorArea.text();
  assert.ok(startText.includes('새 워크스페이스'));
  assert.ok(startText.includes('워크스페이스 열기'));
  assert.ok(startText.includes('로컬 수업'));
  assert.ok(!startText.includes('온라인 수업'), 'cloud recent items belong to the online tab');
  assert.ok(!startText.includes('기존 워크스페이스 가져오기'));
  assert.ok(!startText.includes('휴지통'));
  assert.equal(ide.getWorkAreaVisible(), false);
  assert.deepEqual(ide.getMenus().map(m => m.label), ['파일', '보기']);

  // Online tab: the lecture manager (with its own import and trash), no back button
  tab('online').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(tab('online').getAttribute('aria-selected'), 'true');
  assert.ok(ide.editorArea.text().includes('휴지통'));
  assert.ok(!ide.editorArea.find(n => n.tag === 'button' && /뒤로|이 PC 파일로 작업/.test(n.textContent || '')));
  const findRow = () => ide.editorArea.find(n => n.tag === 'article' && n.className?.includes?.('cloud-workspace-row') && n.text().includes('온라인 수업'));
  for (let i = 0; i < 20 && !findRow(); i++) await flush(); // the manager loads its list after app:info
  const row = findRow();
  assert.ok(row, 'online tab lists the cloud workspace');
  row.find(n => n.tag === 'button' && n.textContent === '열기').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(ide.getWorkAreaVisible(), true);
  assert.equal(ide.getStatus('sync').text, '온라인에 저장됨');

  // Offline event keeps editing enabled and marks pending/offline
  dom.emitCloud({ status: { connectivity: 'offline' } });
  assert.match(ide.getStatus('sync').text, /오프라인/);

  // Recovery triggers sync
  dom.emitCloud({ status: { connectivity: 'online' } });
  await tick();
  assert.equal(syncCalls, 1);
  assert.equal(ide.getStatus('sync').text, '온라인에 저장됨');

  // Session expiry preserves local work and shows auth_expired status
  dom.emitCloud({ account: { signedIn: false, reason: { code: 'session_expired' } } });
  await tick();
  assert.match(ide.getStatus('sync').text, /로그인 만료/);

  // A real engine event carries cloudWorkspaceId and the event type.
  const conflict = { local: { revision: 2 }, cloud: { revision: 3 } };
  dom.emitWorkspace({ type: 'conflict_detected', cloudWorkspaceId: 'unrelated-course', conflict });
  assert.match(ide.getStatus('sync').text, /로그인 만료/);
  dom.emitWorkspace({ type: 'conflict_detected', cloudWorkspaceId: 'ws-cloud-1', conflict });
  assert.equal(ide.getStatus('sync').text, '온라인 내용과 다름');
  dom.emitCloud({ account: { signedIn: true }, status: { connectivity: 'online' } });
  await ide.getMenus().flatMap(menu => menu.items).find(item => item.label === '지금 온라인에 저장').run();
  assert.equal(syncCalls, 2);
  assert.equal(ide.getStatus('sync').text, '온라인 내용과 다름', 'A direct sync conflict must survive the IPC response');
});

test('teacher: the status bar says 온라인에 저장됨 only after the server has the edit; reopening sends what was left', async t => {
  let syncCalls = 0, unsent = true;
  const stored = createWorkspace('클라우드 수업');
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'cloud:workspace-open') return { workspace: structuredClone(stored), revision: 2, cloud: { workspaceId: payload.workspaceId } };
    if (channel === 'cloud:auth-state') return { configured: true, apiConfigured: true, signedIn: true, email: 't@example.test', loginGeneration: 1 };
    if (channel === 'cloud:workspace-list') return { ok: true, items: [{ id: 'ws-cloud-7', title: '온라인 수업', updatedAt: '2026-12-08T09:00:00Z', createdAt: '2026-12-08T09:00:00Z' }] };
    if (channel === 'workspace:save') { unsent = true; return { workspace: payload.workspace, revision: payload.revision + 1 }; }
    if (channel === 'cloud:workspace-sync-status') return { ok: true, status: { linked: true, hasLocalChanges: unsent, hasConflict: false } };
    if (channel === 'cloud:workspace-sync') { syncCalls++; unsent = false; return { ok: true, status: 'synced', cloud: { workspaceId: payload.workspaceId } }; }
    return { ok: true };
  });
  const { renderTeacherWorkspace, closeWorkspace, flushWorkspace } = await import('../src/teacher-workspace.mjs');
  await closeWorkspace({ force: true });
  const ide = createFakeIde();
  renderTeacherWorkspace(ide);
  await tick(); await tick();
  dom.emitCloud({ account: { configured: true, signedIn: true, email: 't@example.test', loginGeneration: 1 }, status: { connectivity: 'online' } });
  ide.editorArea.find(n => n.tag === 'button' && n.dataset?.mode === 'online').dispatchEvent(new Event('click'));
  const findRow = () => ide.editorArea.find(n => n.tag === 'article' && n.className?.includes?.('cloud-workspace-row') && n.text().includes('온라인 수업'));
  for (let i = 0; i < 20 && !findRow(); i++) await flush();
  findRow().find(n => n.tag === 'button' && n.textContent === '열기').dispatchEvent(new Event('click'));
  await flush(); await flush();
  assert.equal(syncCalls, 1, 'an edit left on this PC is sent when the lecture is opened again');
  assert.equal(ide.getStatus('sync').text, '온라인에 저장됨');

  await flushWorkspace();
  assert.equal(ide.getStatus('sync').text, '온라인 저장 대기', 'saved on this PC is not saved online');
  dom.emitWorkspace({ type: 'sync_error', cloudWorkspaceId: 'ws-cloud-7', code: 'quota_exceeded', message: '저장 용량 한도를 넘었습니다.' });
  dom.emitWorkspace({ type: 'queue_updated' });
  await flush();
  assert.equal(ide.getStatus('sync').text, '온라인에 저장하지 못함', 'a failed automatic save stays visible');
  unsent = false;
  dom.emitWorkspace({ type: 'synced', cloudWorkspaceId: 'ws-cloud-7', draftRevision: 3 });
  await flush();
  assert.equal(ide.getStatus('sync').text, '온라인에 저장됨');
  await closeWorkspace({ force: true });
});

test('teacher: a newer copy from another PC is loaded only after the teacher agrees, and the editor shows it', async t => {
  let agree = false, opens = 0;
  const confirms = [];
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'cloud:workspace-open') { opens++; return { workspace: createWorkspace(opens === 1 ? '처음 내용' : '다른 PC에서 고친 내용'), revision: opens === 1 ? 2 : 9, cloud: { workspaceId: payload.workspaceId } }; }
    if (channel === 'cloud:auth-state') return { configured: true, apiConfigured: true, signedIn: true, email: 't@example.test', loginGeneration: 1 };
    if (channel === 'cloud:workspace-list') return { ok: true, items: [{ id: 'ws-cloud-8', title: '온라인 수업', updatedAt: '2026-12-08T09:00:00Z', createdAt: '2026-12-08T09:00:00Z' }] };
    if (channel === 'workspace:save') return { workspace: payload.workspace, revision: payload.revision + 1 };
    if (channel === 'cloud:workspace-sync-status') return { ok: true, status: { linked: true, hasLocalChanges: false, hasConflict: false } };
    if (channel === 'cloud:workspace-sync') return { ok: true, status: 'remote_newer', draftRevision: 1 };
    if (channel === 'window:confirm') { confirms.push(payload); return agree; }
    return { ok: true };
  });
  const { renderTeacherWorkspace, closeWorkspace, onlineManageContext } = await import('../src/teacher-workspace.mjs');
  await closeWorkspace({ force: true });
  const ide = createFakeIde();
  renderTeacherWorkspace(ide);
  await tick(); await tick();
  dom.emitCloud({ account: { configured: true, signedIn: true, email: 't@example.test', loginGeneration: 1 }, status: { connectivity: 'online' } });
  ide.editorArea.find(n => n.tag === 'button' && n.dataset?.mode === 'online').dispatchEvent(new Event('click'));
  const findRow = () => ide.editorArea.find(n => n.tag === 'article' && n.className?.includes?.('cloud-workspace-row') && n.text().includes('온라인 수업'));
  for (let i = 0; i < 20 && !findRow(); i++) await flush();
  findRow().find(n => n.tag === 'button' && n.textContent === '열기').dispatchEvent(new Event('click'));
  await flush(); await flush();
  const save = async () => { await ide.getMenus().flatMap(menu => menu.items).find(item => item.label === '지금 온라인에 저장').run(); await flush(); await flush(); };
  await save();
  assert.equal(confirms.length, 1);
  assert.equal(onlineManageContext().workspace.title, '처음 내용', 'declined: the open lecture stays');
  agree = true;
  await save();
  assert.equal(opens, 2);
  assert.equal(onlineManageContext().workspace.title, '다른 PC에서 고친 내용');
  await closeWorkspace({ force: true });
});

test('teacher: signing in again after a remote sign-out resumes saving; a lecture deleted elsewhere stops it with one notice', async t => {
  let syncCalls = 0, syncAnswer = { ok: true };
  const confirms = [];
  const stored = createWorkspace('클라우드 수업');
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'cloud:workspace-open') return { workspace: structuredClone(stored), revision: 2, cloud: { workspaceId: payload.workspaceId } };
    if (channel === 'cloud:auth-state') return { configured: true, apiConfigured: true, signedIn: true, email: 't@example.test', loginGeneration: 1 };
    if (channel === 'cloud:workspace-list') return { ok: true, items: [{ id: 'ws-cloud-9', title: '온라인 수업', updatedAt: '2026-12-08T09:00:00Z', createdAt: '2026-12-08T09:00:00Z' }] };
    if (channel === 'workspace:save') return { workspace: payload.workspace, revision: payload.revision + 1 };
    if (channel === 'cloud:workspace-sync') { syncCalls++; return { ...syncAnswer, cloud: { workspaceId: payload.workspaceId } }; }
    if (channel === 'window:confirm') { confirms.push(payload); return false; }
    return { ok: true };
  });
  const { renderTeacherWorkspace, closeWorkspace } = await import('../src/teacher-workspace.mjs');
  await closeWorkspace({ force: true }); // the module keeps the lecture an earlier test opened
  const ide = createFakeIde();
  renderTeacherWorkspace(ide);
  await tick(); await tick();
  ide.editorArea.find(n => n.tag === 'button' && n.dataset?.mode === 'online').dispatchEvent(new Event('click'));
  const findRow = () => ide.editorArea.find(n => n.tag === 'article' && n.className?.includes?.('cloud-workspace-row') && n.text().includes('온라인 수업'));
  for (let i = 0; i < 20 && !findRow(); i++) await flush();
  findRow().find(n => n.tag === 'button' && n.textContent === '열기').dispatchEvent(new Event('click'));
  await flush();

  // Ended on another device: local saving goes on, the status asks to sign in, one notice is shown.
  dom.emitCloud({ account: { configured: true, signedIn: false, loginGeneration: 2, reason: { code: 'session_revoked', message: '로그인이 끝났습니다.' } } });
  await flush();
  assert.match(ide.getStatus('sync').text, /로그인 만료/);
  assert.equal(confirms.filter(c => c.action === '다시 로그인').length, 1);
  // The same account signs in again: saving online resumes without a click.
  dom.emitCloud({ account: { configured: true, signedIn: true, email: 't@example.test', loginGeneration: 3 } });
  await flush();
  assert.equal(syncCalls, 1);
  assert.equal(ide.getStatus('sync').text, '온라인에 저장됨');

  // Deleted on another PC: the server no longer finds it. One notice; no further uploads.
  syncAnswer = { ok: false, error: { code: 'not_found', message: '찾을 수 없습니다.' } };
  const save = () => ide.getMenus().flatMap(menu => menu.items).find(item => item.label === '지금 온라인에 저장').run();
  await save();
  await flush();
  assert.equal(syncCalls, 2);
  assert.match(ide.getStatus('sync').text, /온라인 강의 없음/);
  assert.equal(confirms.filter(c => c.message === '이 온라인 강의를 더 이상 찾을 수 없습니다.').length, 1);
  await save();
  await flush();
  assert.equal(syncCalls, 2, 'a removed lecture is not uploaded again');
  assert.match(ide.getStatus('sync').text, /온라인 강의 없음/);
});

test('review cloud manager separates owner/shared courses and disables owner-only actions', async t => {
  const calls=[];
  installDom(t, async (channel,payload)=>{
    calls.push([channel,payload]);
    if(channel==='cloud:auth-state')return {configured:true,signedIn:true};
    if(channel==='cloud:status')return {connectivity:'online'};
    if(channel==='cloud:workspace-list')return {ok:true,items:[
      {id:'owner',title:'내 자바 강의',permissions:['owner','edit','grade','clone']},
      {id:'shared',title:'공동 파이썬 강의',permissions:['edit','grade']},
      {id:'unknown',title:'권한 미확인 강의'}
    ]};
    return {ok:true};
  });
  const {renderCloudWorkspaceManager}=await import('../src/shared/cloud-workspace-ui.mjs');
  const host=new Element('div');const invites=[];let inbox=0;
  const manager=renderCloudWorkspaceManager(host,{collaborationReview:{enabled:true,onInvite:x=>invites.push(x),onInbox:()=>inbox++}});
  await flush();
  const owner=host.find(n=>n.dataset?.workspaceId==='owner');
  const shared=host.find(n=>n.dataset?.workspaceId==='shared');
  const unknown=host.find(n=>n.dataset?.workspaceId==='unknown');
  const btn=(root,text)=>root.find(n=>n.tag==='button'&&n.textContent===text);
  assert.ok(owner.text().includes('내 강의'));
  assert.ok(shared.text().includes('공동 관리 강의'));
  assert.ok(unknown.text().includes('권한 확인 필요'));
  assert.equal(btn(owner,'교사 초대').disabled,false);
  assert.equal(btn(shared,'교사 초대'),undefined);
  for(const label of ['복제','PC 파일로 저장','삭제'])assert.equal(btn(shared,label).disabled,true);
  assert.equal(btn(shared,'이름 바꾸기').disabled,false);
  assert.equal(btn(unknown,'열기').disabled,true);
  btn(shared,'삭제').dispatchEvent(new Event('click'));await flush();
  assert.ok(!calls.some(([ch])=>ch==='cloud:workspace-delete'));
  const currentOwner=host.find(n=>n.dataset?.workspaceId==='owner');
  btn(currentOwner,'교사 초대').dispatchEvent(new Event('click'));await flush();
  assert.deepEqual(invites,[{workspaceId:'owner',title:'내 자바 강의'}]);
  btn(host,'교사 초대함').dispatchEvent(new Event('click'));
  // action() intentionally dispatches handlers in a Promise microtask.
  await flush();
  assert.equal(inbox,1);
  const select=host.find(n=>n.tag==='select'&&n.getAttribute('aria-label')==='강의 소유 구분');
  select.value='shared';select.dispatchEvent(new Event('change'));
  assert.ok(host.find(n=>n.dataset?.workspaceId==='shared'));
  assert.equal(host.find(n=>n.dataset?.workspaceId==='owner'),undefined);
  manager.dispose();
});

test('review teacher picker searches, selects only returned targets and discards stale account results', async t => {
  const dom=installDom(t,async()=>({ok:true}));
  const {createCollaborationDialogs}=await import('../src/shared/cloud-collaboration-dialogs.mjs');
  const id='d1000000-0000-4000-8000-000000000001';
  const teacher='d1000000-0000-4000-8000-000000000002';
  const calls=[];let current=true;let changed=0;let resolve;
  const dialogs=createCollaborationDialogs({review:true,isCurrent:()=>current,onChanged:()=>changed++,
    invoke:async(channel,payload)=>{calls.push([channel,payload]);return new Promise(r=>{resolve=r;});}});
  assert.equal(createCollaborationDialogs({invoke:async()=>{},isCurrent:()=>true}),null);
  dialogs.onInvite({workspaceId:id,title:'Synthetic course'});
  const btn=label=>dom.body.find(n=>n.tag==='button'&&n.textContent===label);
  const input=dom.body.find(n=>n.tag==='input');
  assert.equal(btn('초대 보내기').disabled,true);
  input.value='x';btn('검색').dispatchEvent(new Event('click'));await flush();
  assert.equal(calls.length,0);
  input.value='가상';btn('검색').dispatchEvent(new Event('click'));await flush();
  assert.deepEqual(calls,[['cloud:workspace-collaboration-search',{workspaceId:id,query:'가상'}]]);
  resolve({ok:true,items:[{id:teacher,displayName:'가상 교사'}]});await flush();
  const old=btn('가상 교사');
  input.value='다른';input.dispatchEvent(new Event('input'));
  old.dispatchEvent(new Event('click'));await flush();
  assert.equal(btn('초대 보내기').disabled,true);
  btn('검색').dispatchEvent(new Event('click'));await flush();
  resolve({ok:true,items:[{id:teacher,displayName:'다른 교사'}]});await flush();
  btn('다른 교사').dispatchEvent(new Event('click'));await flush();
  assert.equal(btn('초대 보내기').disabled,false);
  btn('초대 보내기').dispatchEvent(new Event('click'));await flush();
  assert.deepEqual(calls[2],['cloud:workspace-collaboration-invite',{workspaceId:id,teacherId:teacher}]);
  current=false;resolve({ok:true,invitation:{id:teacher}});await flush();
  assert.equal(changed,0);
  assert.equal(dom.body.find(n=>n.tag==='dialog'),undefined);
  dialogs.dispose();
});

test('review roster dialog pages and confirms membership termination before refreshing',async t=>{
 let confirm=false,confirmed=0,changed=0;
 const dom=installDom(t,async channel=>{if(channel==='window:confirm'){confirmed++;return confirm;}return {ok:true};});
 const {createCollaborationDialogs}=await import('../src/shared/cloud-collaboration-dialogs.mjs');
 const workspaceId='d1000000-0000-4000-8000-000000000001';
 const pendingId='d1000000-0000-4000-8000-000000000002';
 const acceptedId='d1000000-0000-4000-8000-000000000003';
 const calls=[];let ended=false;
 const dialogs=createCollaborationDialogs({review:true,isCurrent:()=>true,onChanged:()=>changed++,
  invoke:async(channel,payload)=>{
   calls.push([channel,payload]);
   if(channel==='cloud:workspace-collaboration-end'){ended=true;return {ok:true,status:'revoked'};}
   if(ended)return {ok:true,items:[],nextCursor:null};
   if(payload.cursor===pendingId)return {ok:true,items:[{id:acceptedId,status:'accepted',eligible:true,displayName:'공동 교사'}],nextCursor:null};
   return {ok:true,items:[{id:pendingId,status:'pending',eligible:true,displayName:'대기 교사',expiresAt:'2026-12-18T00:00:00Z'}],nextCursor:pendingId};
  }});
 dialogs.onRoster({workspaceId,title:'Synthetic course'});await flush();
 const btn=label=>dom.body.find(n=>n.tag==='button'&&n.textContent===label);
 assert.ok(dom.body.text().includes('수락 대기 중'));
 btn('다음 페이지').dispatchEvent(new Event('click'));await flush();
 assert.deepEqual(calls[1],['cloud:workspace-collaboration-roster',{workspaceId,cursor:pendingId}]);
 assert.ok(dom.body.text().includes('공동 관리 중'));
 btn('공동 관리 끝내기').dispatchEvent(new Event('click'));await flush();
 assert.equal(confirmed,1);assert.equal(calls.length,2);
 confirm=true;
 btn('공동 관리 끝내기').dispatchEvent(new Event('click'));await flush();
 assert.deepEqual(calls[2],['cloud:workspace-collaboration-end',{invitationId:acceptedId}]);
 assert.deepEqual(calls[3],['cloud:workspace-collaboration-roster',{workspaceId,cursor:null}]);
 assert.equal(changed,1);
 assert.ok(dom.body.text().includes('공동 관리를 끝냈습니다.'));
 dialogs.dispose();
});


test('manager clears old account rows and rejects delayed list results and detached buttons',async t=>{
 let generation=1,resolveOld,hold=false,calls=[];
 const dom=installDom(t,async(channel,payload)=>{
  calls.push([channel,payload]);
  if(channel==='cloud:auth-state')return {configured:true,signedIn:true,email:'same@example.invalid',loginGeneration:generation};
  if(channel==='cloud:status')return {connectivity:'online'};
  if(channel==='cloud:workspace-list'){
   if(hold)return new Promise(r=>{resolveOld=r;});
   return {ok:true,items:[{id:'course-'+generation,title:'Course '+generation,permissions:['owner','edit','grade','clone']}]};
  }
  return {ok:true};
 });
 const {renderCloudWorkspaceManager}=await import('../src/shared/cloud-workspace-ui.mjs');
 const host=new Element('div');let opened=0,disposed=0;
 const manager=renderCloudWorkspaceManager(host,{onOpenWorkspace:()=>opened++,collaborationReview:{enabled:true,dispose:()=>disposed++}});
 await flush();
 const row=host.find(n=>n.dataset?.workspaceId==='course-1');
 assert.ok(row);
 const stale=row.find(n=>n.tag==='button'&&n.textContent==='열기');
 hold=true;
 const request=manager.refresh();await flush();
 assert.equal(typeof resolveOld,'function');
 generation=2;hold=false;
 dom.emitCloud({account:{configured:true,signedIn:true,email:'same@example.invalid',loginGeneration:generation}});
 await flush();
 assert.ok(host.find(n=>n.dataset?.workspaceId==='course-2'));
 resolveOld({ok:true,items:[{id:'old-response',title:'Private old account'}]});
 await request;await flush();
 assert.equal(host.find(n=>n.dataset?.workspaceId==='old-response'),undefined);
 stale.dispatchEvent(new Event('click'));await flush();
 assert.equal(opened,0);
 assert.equal(calls.filter(([channel])=>channel==='cloud:workspace-open').length,0);
 assert.ok(disposed>0);
 dom.emitCloud({account:{configured:true,signedIn:false,loginGeneration:3}});
 await flush();
 assert.equal(host.find(n=>n.dataset?.workspaceId==='course-2'),undefined);
 manager.dispose();
});

test('review manager rejects cached collaboration lists rather than rendering stale grants',async t=>{
 installDom(t,async(channel)=>{
  if(channel==='cloud:auth-state')return {configured:true,signedIn:true,loginGeneration:1};
  if(channel==='cloud:status')return {connectivity:'offline'};
  if(channel==='cloud:workspace-list')return {ok:true,cached:true,items:[{id:'old',title:'Revoked course',permissions:['edit','grade']}]};
  return {ok:true};
 });
 const {renderCloudWorkspaceManager}=await import('../src/shared/cloud-workspace-ui.mjs');
 const host=new Element('div');
 const manager=renderCloudWorkspaceManager(host,{collaborationReview:{enabled:true}});
 await flush();
 assert.equal(host.find(n=>n.dataset?.workspaceId==='old'),undefined);
 assert.ok(host.text().includes('공동 관리 권한은 온라인에서 다시 확인해야 합니다.'));
 manager.dispose();
});


test('bound manager acquires expected login lease before list, closes old dialogs and refreshes under new login',async t=>{
 const id='d1000000-0000-4000-8000-000000000001';
 const leases=['d1000000-0000-4000-8000-000000000002','d1000000-0000-4000-8000-000000000003'];
 let generation=1,resolveSearch,denyLease=false;
 const calls=[];
 const invoke=async(channel,payload)=>{
  calls.push([channel,payload]);
  if(channel==='cloud:auth-state')return {configured:true,signedIn:true,loginGeneration:generation};
  if(channel==='cloud:status')return {connectivity:'online'};
  if(channel==='cloud:workspace-collaboration-session')return denyLease?{ok:false}:{ok:true,reviewSessionId:leases[generation-1]};
  if(channel==='cloud:workspace-list')return {ok:true,items:[{id,title:'Course '+generation,permissions:['owner','edit','grade','clone']}]};
  if(channel==='cloud:workspace-collaboration-search')return new Promise(r=>{resolveSearch=r;});
  if(channel==='cloud:workspace-collaboration-inbox')return {ok:true,items:[]};
  if(channel==='cloud:workspace-collaboration-roster')return {ok:true,items:[],nextCursor:null};
  return {ok:true};
 };
 const dom=installDom(t,invoke);
 const {renderCloudWorkspaceManager}=await import('../src/shared/cloud-workspace-ui.mjs');
 const host=new Element('div');
 const manager=renderCloudWorkspaceManager(host,{collaborationReview:{enabled:true,invoke}});
 await flush();
 const sessionIndex=calls.findIndex(([ch])=>ch==='cloud:workspace-collaboration-session');
 assert.ok(sessionIndex>=0&&sessionIndex<calls.findIndex(([ch])=>ch==='cloud:workspace-list'));
 assert.deepEqual(calls[sessionIndex][1],{loginGeneration:1});
 const btn=(root,label)=>root.find(n=>n.tag==='button'&&n.textContent===label);
 const stale=btn(host,'교사 초대');
 stale.dispatchEvent(new Event('click'));await flush();
 const dialog=dom.body.find(n=>n.tag==='dialog');
 assert.ok(dialog);
 dialog.find(n=>n.tag==='input').value='교사';
 btn(dialog,'검색').dispatchEvent(new Event('click'));await flush();
 assert.equal(typeof resolveSearch,'function');
 assert.deepEqual(calls.find(([ch])=>ch==='cloud:workspace-collaboration-search')[1],{workspaceId:id,query:'교사',reviewSessionId:leases[0]});
 generation=2;dom.emitCloud({account:{configured:true,signedIn:true,loginGeneration:2}});await flush();
 assert.equal(dom.body.find(n=>n.tag==='dialog'),undefined);
 assert.ok(host.text().includes('Course 2'));
 resolveSearch({ok:true,items:[{id:leases[0],displayName:'Old private result'}]});await flush();
 assert.ok(!dom.body.text().includes('Old private result'));
 stale.dispatchEvent(new Event('click'));await flush();
 assert.equal(dom.body.find(n=>n.tag==='dialog'),undefined);
 btn(host,'교사 초대함').dispatchEvent(new Event('click'));await flush();
 assert.deepEqual(calls.find(([ch])=>ch==='cloud:workspace-collaboration-inbox')[1],{reviewSessionId:leases[1]});
 manager.dispose();
 assert.equal(dom.body.find(n=>n.tag==='dialog'),undefined);
});

test('bound manager fails closed without a lease and does not load account rows',async t=>{
 const calls=[];
 const invoke=async(channel,payload)=>{
  calls.push([channel,payload]);
  if(channel==='cloud:auth-state')return {configured:true,signedIn:true,loginGeneration:1};
  if(channel==='cloud:status')return {connectivity:'online'};
  if(channel==='cloud:workspace-collaboration-session')return {ok:false,error:{code:'unauthorized'}};
  return {ok:true};
 };
 installDom(t,invoke);
 const {renderCloudWorkspaceManager}=await import('../src/shared/cloud-workspace-ui.mjs');
 const host=new Element('div');
 const manager=renderCloudWorkspaceManager(host,{collaborationReview:{enabled:true,invoke}});
 await flush();
 assert.ok(host.text().includes('공동 관리 세션을 확인하지 못했습니다.'));
 assert.equal(host.find(n=>n.tag==='button'&&n.textContent==='교사 초대함').disabled,true);
 assert.ok(!calls.some(([ch])=>ch==='cloud:workspace-list'));
 manager.dispose();
});


test('bound manager removes online-only rows on disconnect and rebinds after reconnect',async t=>{
 const id='d1000000-0000-4000-8000-000000000011';
 const lease='d1000000-0000-4000-8000-000000000012';
 let connectivity='online',bindings=0;
 const invoke=async(channel)=>{
  if(channel==='cloud:auth-state')return {configured:true,signedIn:true,loginGeneration:1};
  if(channel==='cloud:status')return {connectivity};
  if(channel==='cloud:workspace-collaboration-session'){bindings++;return {ok:true,reviewSessionId:lease};}
  if(channel==='cloud:workspace-list')return {ok:true,items:[{id,title:'Online course',permissions:['owner','edit']}]};
  if(channel==='cloud:workspace-collaboration-inbox')return {ok:true,items:[]};
  return {ok:true};
 };
 const dom=installDom(t,invoke);
 const {renderCloudWorkspaceManager}=await import('../src/shared/cloud-workspace-ui.mjs');
 const host=new Element('div');
 const manager=renderCloudWorkspaceManager(host,{collaborationReview:{enabled:true,invoke}});
 await flush();
 assert.ok(host.find(n=>n.dataset?.workspaceId===id));
 host.find(n=>n.tag==='button'&&n.textContent==='교사 초대함').dispatchEvent(new Event('click'));await flush();
 assert.ok(dom.body.find(n=>n.tag==='dialog'));
 connectivity='offline';dom.emitCloud({status:{connectivity}});await flush();
 assert.equal(host.find(n=>n.dataset?.workspaceId===id),undefined);
 assert.equal(dom.body.find(n=>n.tag==='dialog'),undefined);
 assert.equal(host.find(n=>n.tag==='button'&&n.textContent==='교사 초대함').disabled,true);
 connectivity='online';dom.emitCloud({status:{connectivity}});await flush();
 assert.equal(bindings,2);
 assert.ok(host.find(n=>n.dataset?.workspaceId===id));
 manager.dispose();
});


test('review invalidation closes active Editor, skips stale open response, and leaves unrelated local workspace alone',async t=>{
 const calls=[];
 const dom=installDom(t,async(channel,payload)=>{
  calls.push([channel,payload]);
  if(channel==='workspace:recent')return [];
  return {ok:true};
 });
 const {renderTeacherWorkspace,setOpenedWorkspace,hasOpenWorkspace,flushWorkspace}=await import('../src/teacher-workspace.mjs');
 const workspace=createWorkspace('Revocable review course');
 const access={id:'d1000000-0000-4000-8000-000000000051',workspaceId:'d1000000-0000-4000-8000-000000000052',loginGeneration:1};
 const saved={workspace,revision:1,reviewAccess:access};
 setOpenedWorkspace(saved);
 const ide=createFakeIde();
 renderTeacherWorkspace(ide);await flush();
 assert.equal(hasOpenWorkspace(),true);
 assert.equal(ide.getWorkAreaVisible(),true);
 dom.emitWorkspace({reviewAccessInvalidated:{reviewAccessId:access.id,code:'forbidden'}});
 await flush();
 assert.equal(hasOpenWorkspace(),false);
 assert.equal(ide.getWorkAreaVisible(),false);
 assert.equal(setOpenedWorkspace(saved),false);
 assert.equal(hasOpenWorkspace(),false);
 await flushWorkspace();
 assert.equal(calls.filter(([channel])=>channel==='workspace:save').length,0);
 setOpenedWorkspace({workspace:createWorkspace('Local unaffected'),revision:1});
 dom.emitWorkspace({reviewAccessInvalidated:{reviewAccessId:access.id,code:'forbidden'}});
 assert.equal(hasOpenWorkspace(),true);
});

test('lecture list reloads on list changes, not on upload progress or queue events', async t => {
  const counts = {};
  const dom = installDom(t, async channel => {
    counts[channel] = (counts[channel] || 0) + 1;
    if (channel === 'cloud:auth-state') return { configured: true, signedIn: true, email: 't@example.test' };
    if (channel === 'cloud:status') return { connectivity: 'online' };
    if (channel === 'cloud:entitlements') return { ok: true, entitlements: { planCode: 'pro', accessState: 'active', canWrite: true } };
    if (channel === 'cloud:workspace-quota') return { ok: true, usage: { usedBytes: 0 } };
    if (channel === 'cloud:workspace-list') return { ok: true, items: [] };
    return { ok: true };
  });
  const { renderCloudWorkspaceManager } = await import('../src/shared/cloud-workspace-ui.mjs');
  const manager = renderCloudWorkspaceManager(new Element('div'), { onOpen: () => {} });
  t.after(() => manager.dispose?.());
  await flush();
  const listed = counts['cloud:workspace-list'];
  for (let i = 0; i < 20; i++) {
    dom.emitWorkspace({ type: i % 2 ? 'transfer_progress' : 'queue_updated', cloudWorkspaceId: 'ws-1', uploadedBlobs: i });
    await flush(2);
  }
  assert.equal(counts['cloud:workspace-list'], listed, 'upload progress must not reload the list');
  dom.emitWorkspace({ type: 'synced', cloudWorkspaceId: 'ws-1', draftRevision: 2 });
  await flush();
  assert.equal(counts['cloud:workspace-list'], listed + 1);
});

test('import dialog → real main-process handler: the payload the dialog sends is accepted and uploads', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { createCloudAuth } = require('../electron/cloud/auth.cjs');
  const { resolveCloudConfig } = require('../electron/cloud/config.cjs');
  const { createSessionStore } = require('../electron/cloud/session-store.cjs');
  const { createCloudStatus } = require('../electron/cloud/status.cjs');
  const { createApiClient } = require('../electron/cloud/api-client.cjs');
  const { createCloudWorkspaceSyncEngine } = require('../electron/cloud/sync/engine.cjs');
  const { registerCloudWorkspaceHandlers } = require('../electron/cloud/sync/ipc.cjs');
  const { WorkspaceStore } = require('../core/workspace-store.cjs');
  const { startFakeWorkspaceCloud, TEACHER_USER, PUBLISHABLE_KEY } = require('./helpers/cloud-workspace-fake-server.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-import-contract-'));
  const fake = await startFakeWorkspaceCloud();
  t.after(async () => { await fake.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const config = resolveCloudConfig({ packaged: false, env: { CLASSTIME_SUPABASE_URL: fake.base, CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY, CLASSTIME_CLOUD_API_URL: fake.base, CLASSTIME_CLOUD_WEB_URL: fake.base } });
  const status = createCloudStatus({ config, isOnline: () => true });
  const store = createSessionStore({ userData: dir, safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s, 'utf8'), decryptString: b => b.toString('utf8') } });
  const auth = createCloudAuth({ config, fetch: globalThis.fetch, store, status });
  const api = createApiClient({ baseUrl: fake.base, auth, status, fetch: globalThis.fetch, version: '3.0.0', role: 'teacher', sleep: async () => {} });
  auth.setApi(api);
  await auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });
  const engine = createCloudWorkspaceSyncEngine({ auth, api, userData: dir });
  t.after(() => engine.close());
  const source = path.join(dir, 'Java_입문.classworkspace');
  const local = new WorkspaceStore(source, { create: true });
  local.save(createWorkspace('Java 입문: 기초 문법부터 객체지향까지'), 0, 'create'); local.close();
  const before = fs.readFileSync(source);
  const handlers = new Map();
  registerCloudWorkspaceHandlers({ handle: (channel, fn) => handlers.set(channel, fn) }, {
    engine, workspaceApi: { hasOpenWorkspace: () => false, getFilename: () => { throw new Error('none'); } },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [source] }) }
  });
  const dom = installDom(t, (channel, payload) => handlers.has(channel) ? handlers.get(channel)({}, payload) : Promise.resolve({ ok: true }));
  const { openCloudImportDialog } = await import('../src/shared/cloud-workspace-ui.mjs');
  const promise = openCloudImportDialog({ client: (await import('../src/shared/cloud-workspace-client.mjs')).createCloudWorkspaceClient() });
  const dialog = dom.body.find(n => n.tag === 'dialog');
  dialog.find(n => n.tag === 'button' && n.textContent === '파일 선택').dispatchEvent(new Event('click'));
  await flush(10);
  dialog.find(n => n.tag === 'form').dispatchEvent(new Event('submit'));
  for (let i = 0; i < 200 && !dialog.text().includes('요청 형식') && dialog.open !== false; i++) { await new Promise(r => setTimeout(r, 10)); }
  const result = await Promise.race([promise, new Promise(r => setTimeout(() => r({ timeout: true, text: dialog.text() }), 3000))]);
  assert.ok(!result.timeout, `import did not finish: ${result.text}`);
  assert.equal(result.ok, true);
  assert.ok(result.cloudWorkspaceId);
  assert.deepEqual(fs.readFileSync(source), before, 'the original local file is untouched');
  const refused = await handlers.get('cloud:workspace-import-local')({}, { path: source, duplicateMode: 'link_existing' });
  assert.equal(refused.ok, false);
  assert.match(refused.error.message, /지원하지 않는 중복 처리/);
});

// Authoring had no way back to the start screen: no close command, no home button.
test('teacher can close the open workspace and return to the start screen', async t => {
  installDom(t, async (channel, payload) => {
    if (channel === 'workspace:recent') return [{ id: 'r1', title: '로컬 수업', path: 'C:/수업/로컬.classworkspace', source: 'local' }];
    if (channel === 'workspace:open-recent') return { workspace: createWorkspace('로컬 수업'), revision: 1 };
    if (channel === 'workspace:save') return { workspace: payload.workspace, revision: payload.revision + 1 };
    return { ok: true };
  });
  const { renderTeacherWorkspace, closeWorkspace } = await import('../src/teacher-workspace.mjs');
  await closeWorkspace(); // a workspace left open by an earlier test in this file
  const ide = createFakeIde();
  renderTeacherWorkspace(ide);
  await flush();
  ide.editorArea.find(n => n.tag === 'button' && n.textContent === '로컬 수업').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(ide.getWorkAreaVisible(), true);
  // Visible in the sidebar title and in the file menu.
  const home = ide.sidebarTools.find(n => n.tag === 'button' && n.textContent === '메인 화면');
  assert.ok(home, 'sidebar has a button back to the start screen');
  assert.ok(ide.getMenus().flatMap(menu => menu.items).some(item => item.label === '워크스페이스 닫기 (메인 화면)'));
  home.dispatchEvent(new Event('click'));
  await flush(); await flush();
  assert.equal(ide.getWorkAreaVisible(), false);
  assert.ok(ide.editorArea.find(n => n.tag === 'button' && n.dataset?.mode === 'offline'), 'start screen tabs are back');
  assert.equal(ide.sidebarTools.children.length, 0);
});

test('import progress counts confirmed blobs and ignores unrelated transfers', async t => {
  let finishImport, payload;
  const dom = installDom(t, async (channel, value) => {
    if (channel !== 'cloud:workspace-import-local') return { ok: true };
    if (value.step === 'pick') return { ok: true, path: 'C:/source.classworkspace', title: 'Import' };
    payload = value;
    return new Promise(resolve => { finishImport = resolve; });
  });
  const { openCloudImportDialog } = await import('../src/shared/cloud-workspace-ui.mjs');
  const promise = openCloudImportDialog();
  const dialog = dom.body.find(n => n.tag === 'dialog');
  dialog.find(n => n.tag === 'button' && n.textContent === '파일 선택').dispatchEvent(new Event('click'));
  await flush();
  dialog.find(n => n.tag === 'form').dispatchEvent(new Event('submit'));
  await flush();
  assert.match(payload.transferId, /^[0-9a-f-]{36}$/i);
  const event = { type:'transfer_progress', phase:'uploading_blobs', transferId:payload.transferId, blobTotal:3,
    blobsCompleted:1, bytesTotal:300, bytesCompleted:100, bytesUploaded:100 };
  dom.emitWorkspace({...event, transferId:'other'});
  assert.ok(!dialog.text().includes('1 / 3개'));
  dom.emitWorkspace(event);
  assert.ok(dialog.text().includes('1 / 3개'));
  dom.emitWorkspace({...event, blobsCompleted:0, bytesCompleted:0, bytesUploaded:0});
  assert.ok(dialog.text().includes('1 / 3개'), 'late parallel events must not regress progress');
  dom.emitWorkspace({type:'transfer_progress', phase:'uploading', step:3, transferId:payload.transferId});
  assert.ok(dialog.text().includes('수업과 문제 정보를 저장하는 중'));
  finishImport({ok:true, cloudWorkspaceId:'test'});
  assert.equal((await promise).ok,true);
});

// 강의 운영 draws the IDE without the workspace page, so the page redraw that used to report the close never ran:
// the online pages kept working on a lecture another account had just closed.
test('closing a lecture while the workspace page is not drawn still tells the mode switch', async t => {
  installDom(t, async (channel, payload) => {
    if (channel === 'workspace:save') return { workspace: payload.workspace, revision: payload.revision + 1 };
    return { ok: true };
  });
  const { closeWorkspace, setOpenedWorkspace, onWorkspaceStateChange, hasOpenWorkspace } = await import('../src/teacher-workspace.mjs');
  const { leaveManageModeOnClose } = await import('../src/teacher-online-manage.mjs');
  await closeWorkspace({ force: true });
  const reports = [];
  onWorkspaceStateChange(open => reports.push(open));
  t.after(() => onWorkspaceStateChange(null));
  setOpenedWorkspace({ workspace: createWorkspace('온라인 강의'), revision: 1, cloud: { workspaceId: 'ws-cloud-1' } });
  assert.equal(hasOpenWorkspace(), true);
  assert.equal(await closeWorkspace({ force: true }), true);
  // (A workspace page another test left drawn may report it too: once or twice, always closed.)
  assert.ok(reports.length >= 1 && reports.every(open => open === false), JSON.stringify(reports));
  assert.equal(leaveManageModeOnClose('gradebook', false), true, '강의 운영/성적 관리 → back to the workspace');
  assert.equal(leaveManageModeOnClose('gradebook', true), false);
  assert.equal(leaveManageModeOnClose('workspace', false), false, 'the workspace view redraws itself');
});

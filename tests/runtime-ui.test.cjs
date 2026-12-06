'use strict';
// Settings "실행 환경" and the reusable "실행 환경 팩" panel (src/shared/runtime-settings.mjs).
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this.isConnected = true;
    this.value = ''; this.textContent = ''; this.hidden = false; this.disabled = false; this.checked = false; this.id = '';
    const classes = new Set();
    this.classList = {
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle: (name, on) => { const next = on ?? !classes.has(name); if (next) classes.add(name); else classes.delete(name); return next; }
    };
  }
  append(...nodes) { for (const node of nodes) { if (node == null || typeof node === 'string') continue; node.parentElement = this; this.children.push(node); } }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this[`attr:${name}`] = String(value); }
  getAttribute(name) { return this[`attr:${name}`]; }
  remove() { this.isConnected = false; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all ? node.all(predicate) : [])]; }
  find(predicate) { return this.all(predicate)[0]; }
  querySelector(selector) { return selector.startsWith('#') ? this.all(node => node.id === selector.slice(1))[0] : this.querySelectorAll(selector)[0]; }
  querySelectorAll(selector) {
    if (selector === 'input:checked') return this.all(node => node.tag === 'input' && node.checked);
    return [];
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const button = (root, label) => root.find(node => node.tag === 'button' && (node.textContent === label || node.children.some(child => child.textContent === label)));
const calls = [];
const listeners = [];
let handlers = {};
const windowMock = new EventTarget();
windowMock.classTime = {
  invoke: async (channel, payload) => { calls.push({ channel, payload }); return handlers[channel]?.(payload); },
  onToolchainProgress: callback => { listeners.push(callback); return () => {}; }
};

const overview = {
  storeRoot: 'C:\\ClassTime\\toolchains',
  languages: [
    {
      language: 'java', label: 'Java', product: 'Eclipse Temurin',
      active: { id: 'j17', version: '17.0.12', source: 'bundled', root: 'C:\\ClassTime\\toolchains\\java' },
      installed: [
        { id: 'j17', version: '17.0.12', healthy: true, bytes: 180_000_000, source: { kind: 'bundled' }, features: {} },
        { id: 'j21', version: '21.0.4', healthy: true, bytes: 190_000_000, source: { kind: 'download' }, features: {} }
      ],
      detected: [{ root: 'C:\\Program Files\\Java\\jdk-21', version: '21.0.4', complete: true, missing: [], primary: true }],
      recommended: { id: 'java-21', reason: 'same-series', basedOn: '21' },
      catalog: [{ id: 'java-21', version: '21.0.4', size: 180_000_000, license: 'GPL-2.0' }],
      busy: false
    },
    {
      language: 'python', label: 'Python', product: 'CPython',
      active: null, installed: [], detected: [],
      recommended: { id: 'py-312', reason: 'default', basedOn: null },
      catalog: [{ id: 'py-312', version: '3.12.7', size: 25_000_000, license: 'PSF' }],
      busy: false
    },
    {
      language: 'c', label: 'C/C++', product: 'MinGW-w64',
      active: { id: 'gcc', version: '14.2.0', source: 'download', root: 'C:\\ClassTime\\toolchains\\gcc' },
      installed: [{ id: 'gcc', version: '14.2.0', healthy: true, bytes: 4_500_000_000, source: { kind: 'download' }, features: {} }],
      detected: [], recommended: null, catalog: [], busy: false
    }
  ]
};

function install(t) {
  const original = { window: global.window, document: global.document, setTimeout: global.setTimeout, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  calls.length = 0; listeners.length = 0;
  global.setTimeout = fn => { fn(); return 0; };
  global.window = windowMock;
  const host = new Element('section');
  global.document = {
    createElement: tag => new Element(tag),
    createElementNS: (_namespace, tag) => new Element(tag),
    getElementById: () => host,
    body: host,
    documentElement: Object.assign(new Element('html'), { dataset: {} })
  };
  handlers = {
    'toolchain:overview': async () => overview,
    'toolchain:activate': async () => ({ id: 'j21' }),
    'toolchain:verify': async () => ({ ok: true }),
    'toolchain:remove': async () => true,
    'toolchain:install': async () => ({ version: '3.12.7' }),
    'toolchain:pack-create': async () => ({ path: 'C:\\pack.ctpack', size: 1000, notes: [] }),
    'toolchain:pack-open': async () => ({ token: 'tok', name: 'room.ctpack', size: 80_000_000, createdAt: '2026-12-01T00:00:00.000Z', toolchains: [
      { language: 'java', version: '17.0.12', verified: true },
      { language: 'python', version: '3.12.7', verified: false }
    ] }),
    'toolchain:pack-install': async () => ({ results: [
      { language: 'java', version: '17.0.12', status: 'installed' },
      { language: 'python', version: '3.12.7', status: 'failed', error: '손상된 파일' }
    ] })
  };
  return { host };
}

test('실행 환경 설정은 언어 카드 아래에 설치된 버전을 이어 붙인다', async t => {
  const { host } = install(t);
  const { renderRuntimeSettings } = await import('../src/shared/runtime-settings.mjs');
  const dispose = renderRuntimeSettings(host);
  t.after(dispose);
  await tick();
  assert.equal(host.find(node => node.className === 'settings-path').textContent, overview.storeRoot);
  assert.ok(button(host, 'Java 17.0.12'));
  assert.ok(button(host, 'Python 설치 필요'));
  const javaCard = host.find(node => node.id === 'runtime-card-java');
  const installed = javaCard.parentElement.find(node => node.className === 'runtime-installed');
  assert.match(javaCard.parentElement.className, /runtime-java/);
  assert.equal(javaCard.children.includes(installed), false);
  assert.equal(installed.parentElement, javaCard.parentElement);
  assert.equal(host.find(node => node.id === 'runtime-card-python').parentElement.find(node => node.className === 'runtime-installed'), undefined);
  assert.ok(host.find(node => node.textContent === '사용 중 17.0.12'));
  assert.ok(button(host, '21.0.4 내려받기 (180MB)'));
  assert.ok(button(host, '3.12.7 내려받기 (25.0MB)'));
  const use = button(host, '사용');
  use.dispatchEvent(new Event('click'));
  await tick();
  const activate = calls.find(call => call.channel === 'toolchain:activate');
  assert.deepEqual(activate.payload, { language: 'java', id: 'j21' });
  button(host, '검사').dispatchEvent(new Event('click'));
  await tick();
  assert.ok(calls.some(call => call.channel === 'toolchain:verify'));
  listeners.forEach(callback => callback({ language: 'java', phase: 'download', done: 50, total: 100 }));
  assert.ok(host.find(node => node.textContent.includes('내려받는 중 50%')));
});

test('실행 환경 팩은 용량 한계를 보여주고 미리보기 뒤 설치 결과를 그린다', async t => {
  const { host } = install(t);
  let opened = 0;
  const { renderRuntimePack } = await import('../src/shared/runtime-settings.mjs');
  const dispose = renderRuntimePack(host, { compact: true, onOpenSettings: () => { opened += 1; } });
  t.after(dispose);
  await tick();
  assert.ok(host.find(node => node.className === 'runtime-pack compact'));
  const create = button(host, '팩 만들기…');
  const total = host.find(node => node.className?.includes('runtime-pack-total'));
  assert.equal(create.disabled, false);
  assert.match(total.textContent, /3개 선택/);
  assert.match(total.textContent, /4GB를 넘으면/);
  assert.equal(total.classList.contains('over'), true);
  const gcc = host.all(node => node.tag === 'input').find(node => node.value === 'gcc');
  gcc.checked = false; gcc.dispatchEvent(new Event('change'));
  assert.equal(total.classList.contains('over'), false);
  assert.match(total.textContent, /2개 선택/);
  create.dispatchEvent(new Event('click'));
  await tick();
  const created = calls.find(call => call.channel === 'toolchain:pack-create');
  assert.deepEqual(created.payload.ids.sort(), ['j17', 'j21']);
  button(host, '팩 파일 열기…').dispatchEvent(new Event('click'));
  await tick();
  assert.ok(host.find(node => node.textContent === '공식 배포본 확인'));
  assert.ok(host.find(node => node.textContent === '출처 확인 불가'));
  button(host, '이 팩 설치').dispatchEvent(new Event('click'));
  await tick();
  const installed = calls.find(call => call.channel === 'toolchain:pack-install');
  assert.deepEqual(installed.payload, { token: 'tok' });
  assert.ok(host.find(node => node.textContent === '설치함'));
  assert.ok(host.find(node => node.textContent === '실패'));
  assert.ok(host.find(node => node.textContent === '손상된 파일'));
  button(host, '실행 환경 설치·관리 열기').dispatchEvent(new Event('click'));
  await tick();
  assert.equal(opened, 1);
});

test('사이드 뷰 실행 환경 팩은 저장되고 활동 막대에 표시된다', async t => {
  const { normalizeIdeSettings } = await import('../src/shared/ide-settings.mjs');
  assert.equal(normalizeIdeSettings({ activeView: 'packs' }).activeView, 'packs');
  assert.equal(normalizeIdeSettings({ activeView: 'nope' }).activeView, 'explorer');
  const { host } = install(t);
  const store = new Map();
  global.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  global.document.body = host;
  global.document.documentElement = new Element('html');
  global.document.documentElement.dataset = {};
  const { createIdeShell } = await import('../src/shared/ide-shell.mjs');
  const ide = createIdeShell({ role: 'teacher', views: ['explorer', 'packs'], panels: [] });
  t.after(() => ide.dispose());
  const activity = ide.element.find(node => node.tag === 'button' && node.getAttribute('aria-label') === '실행 환경 팩');
  assert.ok(activity);
  assert.ok(ide.view('packs'));
  activity.dispatchEvent(new Event('click'));
  await tick();
  assert.equal(ide.view('packs').hidden, false);
  assert.equal(normalizeIdeSettings(JSON.parse(store.get('classtime.ide.teacher'))).activeView, 'packs');
});

test('오프라인 팩 설치 중 취소는 지원되는 pack IPC로 전달되고 중복 설치를 막는다', async t => {
  const { host } = install(t);
  let finish;
  handlers['toolchain:pack-install'] = () => new Promise(resolve => { finish = resolve; });
  handlers['toolchain:cancel'] = () => true;
  const { renderRuntimePack } = await import('../src/shared/runtime-settings.mjs');
  t.after(renderRuntimePack(host)); await tick();
  button(host, '팩 파일 열기…').dispatchEvent(new Event('click')); await tick();
  const installButton = button(host, '이 팩 설치');
  installButton.dispatchEvent(new Event('click')); await tick();
  installButton.dispatchEvent(new Event('click')); await tick();
  assert.equal(calls.filter(call => call.channel === 'toolchain:pack-install').length, 1);
  const preview = host.find(node => node.className === 'runtime-pack-preview');
  button(preview, '취소').dispatchEvent(new Event('click')); await tick();
  assert.deepEqual(calls.find(call => call.channel === 'toolchain:cancel').payload, { language: 'pack' });
  finish(null); await tick();
  assert.equal(installButton.disabled, false);
});

test('실행 환경 검사 실패와 설치 실패는 재시도 안내를 남긴다', async t => {
  const { host } = install(t);
  handlers['toolchain:overview'] = async () => { throw new Error('검사 실패'); };
  const { renderRuntimeSettings } = await import('../src/shared/runtime-settings.mjs');
  t.after(renderRuntimeSettings(host)); await tick();
  assert.match(host.find(node => node.className === 'small-muted runtime-scan-status').textContent, /검사 실패/);
  handlers['toolchain:overview'] = async () => overview;
  button(host, '이 PC 다시 검색').dispatchEvent(new Event('click')); await tick();
  assert.ok(button(host, 'Python 설치 필요'));
  handlers['toolchain:install'] = async () => { throw new Error('인터넷 연결 실패'); };
  button(host, '3.12.7 내려받기 (25.0MB)').dispatchEvent(new Event('click')); await tick();
  assert.ok(host.find(node => node.textContent.includes('최근 작업 실패: 인터넷 연결 실패')));
});

test('팩 목록을 확인하기 전에는 만들기를 비활성화하고 조회 실패 뒤 재시도할 수 있다', async t => {
  const { host } = install(t);
  let settle;
  handlers['toolchain:overview'] = () => new Promise((_resolve, reject) => { settle = reject; });
  const { renderRuntimePack } = await import('../src/shared/runtime-settings.mjs');
  t.after(renderRuntimePack(host));
  const create = button(host, '팩 만들기…');
  assert.equal(create.disabled, true);
  create.dispatchEvent(new Event('click')); await tick();
  assert.equal(calls.some(call => call.channel === 'toolchain:pack-create'), false);
  settle(new Error('목록 조회 실패')); await tick();
  assert.equal(create.disabled, true);
  handlers['toolchain:overview'] = async () => overview;
  button(host, '실행 환경 목록 다시 불러오기').dispatchEvent(new Event('click')); await tick();
  assert.equal(create.disabled, false);
});

test('팩 작업 중 취소 요청은 작업 종료까지 잠기며 진행률이 유지된다', async t => {
  const { host } = install(t);
  let finish;
  handlers['toolchain:pack-install'] = () => new Promise(resolve => { finish = resolve; });
  handlers['toolchain:cancel'] = () => true;
  const { renderRuntimePack } = await import('../src/shared/runtime-settings.mjs');
  t.after(renderRuntimePack(host)); await tick();
  button(host, '팩 파일 열기…').dispatchEvent(new Event('click')); await tick();
  button(host, '이 팩 설치').dispatchEvent(new Event('click')); await tick();
  const preview = host.find(node => node.className === 'runtime-pack-preview');
  const cancel = button(preview, '취소');
  assert.equal(button(host, '팩 만들기…').disabled, true);
  listeners.forEach(callback => callback({ language: 'pack', phase: 'pack-extract', done: 50, total: 100 }));
  assert.ok(preview.find(node => node.textContent.includes('팩 푸는 중 50%')));
  cancel.dispatchEvent(new Event('click')); await tick();
  cancel.dispatchEvent(new Event('click')); await tick();
  assert.equal(cancel.disabled, true);
  assert.equal(calls.filter(call => call.channel === 'toolchain:cancel').length, 1);
  finish(null); await tick();
  assert.equal(button(host, '팩 만들기…').disabled, false);
});

test('팩 IPC 진행 이벤트는 작업 키를 보존하고 대상 언어를 별도로 전달한다', async () => {
  const { registerToolchainHandlers } = require('../electron/toolchain-ipc.cjs');
  const handlers = new Map(), messages = [];
  registerToolchainHandlers({ handle: (name, callback) => handlers.set(name, callback) }, {
    showSaveDialog: async () => ({ canceled: false, filePath: 'runtime.ctpack' })
  }, { createPack: async (_ids, _path, { onProgress }) => {
    onProgress({ phase: 'pack-archive', language: 'java', done: 0, total: 100 });
    return { path: 'runtime.ctpack' };
  } });
  await handlers.get('toolchain:pack-create')({ sender: { send: (name, data) => messages.push({ name, data }) } }, { ids: ['j17'] });
  assert.equal(messages[0].name, 'toolchain:progress');
  assert.equal(messages[0].data.language, 'pack');
  assert.equal(messages[0].data.itemLanguage, 'java');
});

test('언어별 작업 도중 관리 버튼을 잠그고 목록 갱신 후 선택 상태를 보존한다', async t => {
  const { host } = install(t);
  let finish;
  handlers['toolchain:install'] = () => new Promise(resolve => { finish = resolve; });
  const { renderRuntimeSettings } = await import('../src/shared/runtime-settings.mjs');
  t.after(renderRuntimeSettings(host)); await tick();
  const python = () => host.find(node => node.id === 'runtime-card-python');
  const more = () => python().find(node => node.tag === 'details');
  const version = () => more().find(node => node.tag === 'select');
  more().open = true;
  version().value = 'py-312';
  version().dispatchEvent(new Event('change'));
  const download = button(python(), '3.12.7 내려받기 (25.0MB)');
  download.dispatchEvent(new Event('click')); await tick();
  assert.equal(download.disabled, true);
  assert.equal(version().disabled, true);
  assert.equal(python().parentElement.getAttribute('aria-busy'), 'true');
  assert.equal(button(python(), '취소').disabled, false);
  download.dispatchEvent(new Event('click')); await tick();
  assert.equal(calls.filter(call => call.channel === 'toolchain:install').length, 1);
  button(host, '이 PC 다시 검색').dispatchEvent(new Event('click')); await tick();
  assert.equal(more().open, true);
  assert.equal(version().value, 'py-312');
  assert.equal(version().disabled, true);
  finish({ version: '3.12.7' }); await tick();
  assert.equal(more().open, true);
  assert.equal(version().disabled, false);
});

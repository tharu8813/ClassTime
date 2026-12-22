'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const repo = 'https://github.com/tharu8813/ClassTime';
const installer = Buffer.from('installer fixture');
const digest = `sha256:${createHash('sha256').update(installer).digest('hex')}`;
function release(version, app = 'Student', extra = {}) {
  const name = `ClassTime-${app}-${version}-x64-Setup.exe`;
  return { tag_name: `v${version}`, body: `변경 사항 ${version}`, published_at: '2026-01-01T00:00:00Z',
    assets: [{ name, state: 'uploaded', size: installer.length, digest,
      browser_download_url: `${repo}/releases/download/v${version}/${name}` }], ...extra };
}
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'classtime-update-'));

test('finds the newest verified installer for this role and release channel', () => {
  const { selectUpdate } = require('../electron/app-update.cjs');
  const bad = release('4.0.0');
  bad.assets[0].browser_download_url = 'https://example.com/setup.exe';
  const releases = [release('1.0.0'), release('2.0.0-beta.10', 'Student', { prerelease: true }),
    release('2.0.0-beta.2'), release('3.0.0', 'Teacher'), release('5.0.0', 'Student', { draft: true }), bad];
  assert.equal(selectUpdate(releases, '1.0.0-alpha.1', 'student').version, '2.0.0-beta.10');
  assert.equal(selectUpdate(releases, '1.0.0', 'student'), null);
  assert.equal(selectUpdate(releases, '1.0.0', 'student', 'beta').version, '2.0.0-beta.10');
  assert.equal(selectUpdate(releases, '1.0.0', 'teacher').version, '3.0.0');
  assert.equal(selectUpdate(releases, '1.0.0', 'student', 'beta').notes, '변경 사항 2.0.0-beta.10');
});

test('reports download progress and announces only a fully verified installer', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const states = [];
  let payload = Buffer.alloc(installer.length);
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student', onChange: state => states.push(state),
    fetchImpl: async url => String(url).startsWith('https://api.github.com/')
      ? Response.json([release('1.0.1')]) : new Response(payload) });
  await assert.rejects(updater.check(), /SHA-256/);
  assert.equal(updater.state().status, 'error');
  assert.deepEqual(await fs.readdir(directory).then(files => files.filter(file => file.endsWith('.exe') || file.endsWith('.part'))), []);
  payload = installer;
  await Promise.all([updater.check(), updater.check()]);
  assert.ok(states.some(state => state?.status === 'downloading'));
  assert.equal(updater.state().status, 'ready');
  assert.equal(updater.state().latest, '1.0.1');
  assert.equal(updater.state().percent, 100);
  const { file, verify, version } = await updater.prepareInstaller();
  assert.equal(version, '1.0.1');
  assert.equal(path.extname(file), '.exe');
  assert.deepEqual(await fs.readFile(file), installer);
  await fs.writeFile(file, Buffer.alloc(installer.length));
  await assert.rejects(verify(), /SHA-256/);
  assert.equal(updater.state().status, 'available');
});

test('honours the manual-download setting and clears the cached installer', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student', settings: { autoDownload: false },
    fetchImpl: async url => String(url).startsWith('https://api.github.com/') ? Response.json([release('1.0.1')]) : new Response(installer) });
  await updater.check();
  assert.equal(updater.state().status, 'available');
  assert.deepEqual(await fs.readdir(directory).then(files => files.filter(file => file.endsWith('.exe'))), []);
  await updater.download();
  assert.equal(updater.state().status, 'ready');
  await updater.clearCache();
  assert.equal(updater.state().status, 'idle');
  assert.deepEqual(await fs.readdir(directory).catch(() => []), []);
});

test('persists channel and automation settings for the next run', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student' });
  const next = await updater.setSettings({ channel: 'beta', autoCheck: false, installOnQuit: true, relaunchAfterInstall: false });
  assert.deepEqual(next, { channel: 'beta', autoCheck: false, autoDownload: true, installOnQuit: true, relaunchAfterInstall: false });
  const reloaded = createAppUpdater({ directory, version: '1.0.0', role: 'student' });
  assert.equal(reloaded.settings().channel, 'beta');
  assert.equal(reloaded.settings().installOnQuit, true);
  assert.equal(reloaded.settings().relaunchAfterInstall, false);
});

test('cancels an in-flight download without leaving a partial file', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let controller;
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student', settings: { autoDownload: false },
    fetchImpl: async (url, options) => {
      if (String(url).startsWith('https://api.github.com/')) return Response.json([release('1.0.1')]);
      controller = options.signal;
      const stream = new ReadableStream({
        start(streamController) {
          streamController.enqueue(new Uint8Array(installer.subarray(0, 4)));
          options.signal.addEventListener('abort', () => {
            streamController.error(new DOMException('aborted', 'AbortError'));
          });
        }
      });
      return new Response(stream);
    } });
  await updater.check();
  const download = updater.download();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(updater.cancelDownload(), true);
  await download;
  assert.equal(controller.aborted, true);
  assert.equal(updater.state().status, 'available');
});

test('discards stale partial downloads and refuses non-GitHub redirects', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const partial = path.join(directory, '9d6d1856-232e-4935-a6ea-1d96546ebd51.part');
  const obsolete = path.join(directory, `1.0.0-${'a'.repeat(64)}.exe`);
  await fs.writeFile(partial, installer);
  await fs.writeFile(obsolete, installer);
  const yesterday = new Date(Date.now() - 24 * 60 * 60_000);
  await fs.utimes(partial, yesterday, yesterday);
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student', onChange: () => {},
    fetchImpl: async url => {
      const host = new URL(url).host;
      if (host === 'api.github.com') return Response.json([release('1.0.1')]);
      assert.equal(host, 'github.com');
      return Response.redirect('https://example.com/installer.exe');
    } });
  await assert.rejects(updater.check(), /GitHub/);
  assert.deepEqual(await fs.readdir(directory), []);
});

class FakeElement extends EventTarget {
  constructor(tag = 'div') {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.classList = { toggle() {}, add() {}, remove() {} };
    this.dataset = {};
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this.title = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute() {}
  removeAttribute() {}
}

test('the title bar shows download progress, cancel and the install button', async t => {
  const { mountAppUpdateButton } = await import('../src/shared/app-update.mjs');
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  let onStatus, wrapper;
  const calls = [];
  global.document = { createElement: tag => new FakeElement(tag) };
  global.window = { classTime: {
    onAppUpdate(callback) { onStatus = callback; return () => { onStatus = null; }; },
    async invoke(channel) { calls.push(channel); return null; }
  } };
  const dispose = mountAppUpdateButton({ prepend(node) { wrapper = node; } });
  await new Promise(setImmediate);
  const controls = () => {
    const found = new Map();
    const walk = node => { for (const child of node.children || []) { if (child.className) found.set(child.className, child); walk(child); } };
    walk(wrapper);
    return found;
  };
  assert.equal(controls().get('button primary compact app-update-button').hidden, true);
  // The student workspace integration also accepts legacy status payloads and minimal DOM doubles.
  const legacyButton = controls().get('button primary compact app-update-button');
  legacyButton.removeAttribute = undefined;
  onStatus({ version: '1.0.1', installing: true });
  assert.equal(legacyButton.hidden, false);
  assert.equal(legacyButton.disabled, true);
  assert.equal(legacyButton.textContent, '설치 준비 중…');

  onStatus({ supported: true, status: 'downloading', latest: '1.0.1', percent: 42, received: 420, size: 1000, bytesPerSecond: 210, remainingMs: 3000 });
  let parts = controls();
  assert.equal(parts.get('app-update-progress').hidden, false);
  assert.equal(parts.get('button subtle compact app-update-cancel').hidden, false);
  assert.match(parts.get('app-update-progress-text').textContent, /42%/);
  parts.get('button subtle compact app-update-cancel').dispatchEvent(new Event('click'));
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['app-update:status', 'app-update:cancel-download']);

  onStatus({ supported: true, status: 'ready', latest: '1.0.1' });
  parts = controls();
  const button = parts.get('button primary compact app-update-button');
  assert.equal(button.hidden, false);
  assert.equal(parts.get('app-update-progress').hidden, true, 'the progress meter is removed once the installer is ready');
  assert.match(button.textContent, /지금 업데이트/);
  button.dispatchEvent(new Event('click'));
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['app-update:status', 'app-update:cancel-download', 'app-update:install']);
  dispose();
  assert.equal(onStatus, null);
});

test('update status and preferences remain available before a check and after clearing downloads', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const options = { directory, version: '1.0.0', role: 'teacher' };
  const updater = createAppUpdater(options);
  assert.equal(updater.state().status, 'idle');
  await updater.setSettings({ autoCheck: false, installOnQuit: true });
  await fs.writeFile(path.join(directory, '1.0.1-' + 'a'.repeat(64) + '.exe'), installer);
  await updater.clearCache();
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
  const restarted = createAppUpdater(options);
  assert.equal(restarted.settings().autoCheck, false);
  assert.equal(restarted.settings().installOnQuit, true);
});

test('update settings can retry an initial status failure and locks cancel until download ends', async t => {
  const { renderUpdateSettings } = await import('../src/shared/update-settings.mjs');
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  let listener, fail = true;
  const calls = [], host = new FakeElement('section');
  global.document = { createElement: tag => new FakeElement(tag), createElementNS: (_ns, tag) => new FakeElement(tag) };
  global.window = { classTime: {
    onAppUpdate(callback) { listener = callback; return () => { listener = null; }; },
    async invoke(channel) {
      calls.push(channel);
      if (channel === 'app-update:status') {
        if (fail) throw new Error('상태 조회 실패');
        return { supported: true, status: 'downloading', current: '1.0.0', latest: '1.0.1', percent: 40, settings: {} };
      }
      if (channel === 'app-update:cancel-download') return true;
      return null;
    }
  } };
  t.after(renderUpdateSettings(host, { onError: error => assert.fail(error.message) }));
  const tick = () => new Promise(setImmediate);
  const all = node => [node, ...node.children.flatMap(all)];
  const find = label => all(host).find(node => node.textContent === label);
  await tick();
  const retry = find('업데이트 정보 다시 불러오기');
  assert.equal(retry.hidden, false);
  fail = false; retry.dispatchEvent(new Event('click')); await tick();
  assert.equal(retry.hidden, true);
  const cancel = find('다운로드 취소');
  cancel.dispatchEvent(new Event('click')); await tick();
  assert.equal(cancel.disabled, true);
  cancel.dispatchEvent(new Event('click')); await tick();
  assert.equal(calls.filter(channel => channel === 'app-update:cancel-download').length, 1);
  listener({ supported: true, status: 'available', current: '1.0.0', latest: '1.0.1', settings: {} });
  assert.equal(find('다운로드').disabled, false);
});

test('title bar retains request locks across status events and reports actionable failures', async t => {
  const { mountAppUpdateButton } = await import('../src/shared/app-update.mjs');
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  let listener, wrapper, rejectDownload, failStatus = true;
  const calls = [];
  global.document = { createElement: tag => new FakeElement(tag) };
  global.window = { classTime: {
    onAppUpdate(callback) { listener = callback; return () => { listener = null; }; },
    async invoke(channel) {
      calls.push(channel);
      if (channel === 'app-update:status') {
        if (failStatus) throw new Error('상태 조회 실패');
        return { supported: true, status: 'available', latest: '1.0.1' };
      }
      if (channel === 'app-update:download') return new Promise((_resolve, reject) => { rejectDownload = reject; });
      if (channel === 'app-update:cancel-download') return true;
      return null;
    }
  } };
  const dispose = mountAppUpdateButton({ prepend(node) { wrapper = node; } });
  t.after(dispose);
  const tick = () => new Promise(setImmediate);
  const nodes = node => [node, ...node.children.flatMap(nodes)];
  const part = name => nodes(wrapper).find(node => node.className?.split(' ').includes(name));
  await tick();
  assert.equal(part('app-update-retry').hidden, false);
  assert.match(part('app-update-progress-text').textContent, /정보 확인 실패/);
  failStatus = false; part('app-update-retry').dispatchEvent(new Event('click')); await tick();
  const download = part('app-update-button');
  assert.equal(download.hidden, false);
  download.dispatchEvent(new Event('click')); await tick();
  listener({ supported: true, status: 'available', latest: '1.0.1' });
  assert.equal(download.disabled, true);
  download.dispatchEvent(new Event('click')); await tick();
  assert.equal(calls.filter(channel => channel === 'app-update:download').length, 1);
  rejectDownload(new Error('다운로드 요청 실패')); await tick();
  assert.equal(download.disabled, false);
  assert.match(part('app-update-progress-text').title, /다운로드 요청 실패/);
  listener({ supported: true, status: 'downloading', latest: '1.0.1', percent: 42 });
  const cancel = part('app-update-cancel');
  cancel.dispatchEvent(new Event('click')); await tick();
  assert.equal(cancel.disabled, true);
  listener({ supported: true, status: 'downloading', latest: '1.0.1', percent: 50 });
  assert.equal(cancel.disabled, true);
  cancel.dispatchEvent(new Event('click')); await tick();
  assert.equal(calls.filter(channel => channel === 'app-update:cancel-download').length, 1);
  listener({ supported: true, status: 'available', latest: '1.0.1' });
  assert.equal(download.disabled, false);
});

test('in-app updates run Setup with its visible progress window and keep install location and relaunch choice', () => {
  const { installerArguments, INSTALLER_SPAWN_OPTIONS, INSTALL_STAGES } = require('../electron/app-update.cjs');
  const directory = path.join('C:', 'Programs', 'ClassTime', 'Editor');
  const args = installerArguments({ directory, relaunch: true, logFile: path.join('data', 'app-update-install.log') });
  assert.ok(args.includes('/SILENT'), 'Setup shows its own progress window');
  assert.ok(!args.includes('/VERYSILENT'), 'a hidden install leaves the person without any progress');
  assert.ok(!args.includes('/SUPPRESSMSGBOXES'), 'install errors are shown, not answered silently');
  assert.ok(args.includes('/CLASSTIMEUPDATE') && args.includes('/CLOSEAPPLICATIONS') && args.includes('/NORESTART'));
  assert.ok(args.includes(`/DIR=${directory}`), 'the existing install location is reused');
  assert.ok(args.includes(`/LOG=${path.join('data', 'app-update-install.log')}`));
  assert.ok(args.includes('/MERGETASKS=relaunch'));
  assert.ok(installerArguments({ directory, relaunch: false }).includes('/MERGETASKS=!relaunch'));
  assert.ok(!installerArguments({ directory }).some(arg => arg.startsWith('/LOG')));
  assert.throws(() => installerArguments({}), /설치 위치/);
  assert.deepEqual({ ...INSTALLER_SPAWN_OPTIONS }, { detached: true, stdio: 'ignore', windowsHide: false });
  assert.deepEqual([...INSTALL_STAGES], ['preparing', 'saving', 'verifying', 'closing']);
});

test('the update install path in main uses the shared Setup command, refuses duplicates and reports launch failures', async () => {
  const main = await fs.readFile(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8');
  assert.doesNotMatch(main, /VERYSILENT|windowsHide: true/);
  assert.match(main, /spawn\(installer\.file, args, INSTALLER_SPAWN_OPTIONS\)/);
  assert.match(main, /installerArguments\(\{ directory: path\.dirname\(process\.execPath\), relaunch, logFile: log \}\)/);
  assert.match(main, /if \(updatePreparing \|\| updatePending \|\| updateLaunching\) return false;/);
  // Stage order: save before verifying, verify before closing; a failed save never reaches the installer.
  const flow = main.slice(main.indexOf('async function prepareAppUpdate'), main.indexOf('function sendInstallStage'));
  const order = ["'saving'", '__classtimeFlush', "'verifying'", 'prepareInstaller', "'closing'", 'app.quit()'].map(token => flow.indexOf(token));
  assert.ok(order.every(index => index >= 0), 'every step is present');
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(main, /writeAtomic\(updateRecoveryFile\(\), JSON\.stringify\(\{ \.\.\.marker, failed: error\.message \}\)\)/);
  assert.match(main, /업데이트 설치를 시작하지 못했습니다\./);
  const iss = await fs.readFile(path.join(__dirname, '..', 'config', 'installer.iss'), 'utf8');
  assert.match(iss, /CompareText\(ParamStr\(I\), '\/CLASSTIMEUPDATE'\)/);
  assert.match(iss, /IsClassTimeUpdate and WizardSilent and not WizardIsTaskSelected\('relaunch'\)/);
  // ClassTime has no window left when Setup starts, so Windows denies Setup the foreground and its progress window
  // opened behind other apps. The update's progress window is kept topmost from the installing page on.
  assert.match(iss, /SetWindowPos\(WizardForm\.Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE or SWP_NOSIZE or SWP_SHOWWINDOW\)/);
  assert.match(iss, /if CurPageID = wpInstalling then\s+ShowUpdateProgressOnTop;/);
  assert.match(iss, /if CurStep = ssInstall then\s+ShowUpdateProgressOnTop;/);
  assert.match(iss, /procedure ShowUpdateProgressOnTop;\s+begin\s+if IsClassTimeUpdate and WizardSilent then/);
});

test('a downloaded update installs on quit by default, and the old saved default does not turn that off', async t => {
  const { createAppUpdater, DEFAULT_SETTINGS } = require('../electron/app-update.cjs');
  assert.equal(DEFAULT_SETTINGS.installOnQuit, true);
  const directory = await tempDir();
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const options = { directory, version: '1.0.0', role: 'student' };
  assert.equal(createAppUpdater(options).settings().installOnQuit, true);
  // settings.json from an earlier version: installOnQuit: false was always written, chosen or not.
  await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, autoCheck: false, installOnQuit: false }));
  const migrated = createAppUpdater(options);
  assert.equal(migrated.settings().installOnQuit, true);
  assert.equal(migrated.settings().autoCheck, false, 'other saved choices stay');
  // A choice made after this version is kept.
  await migrated.setSettings({ installOnQuit: false });
  assert.equal(JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8')).version, 2);
  assert.equal(createAppUpdater(options).settings().installOnQuit, false);
});

test('the title bar names each install step with an indeterminate bar and no made-up percentage', async t => {
  const { mountAppUpdateButton, installStageText } = await import('../src/shared/app-update.mjs');
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  let onStatus, wrapper;
  global.document = { createElement: tag => new FakeElement(tag) };
  global.window = { classTime: {
    onAppUpdate(callback) { onStatus = callback; return () => {}; },
    async invoke() { return null; }
  } };
  mountAppUpdateButton({ prepend(node) { wrapper = node; } });
  await new Promise(setImmediate);
  const find = name => { let hit; const walk = node => { for (const child of node.children || []) { if (child.className === name) hit = child; walk(child); } }; walk(wrapper); return hit; };
  const bar = find('app-update-progress'), text = find('app-update-progress-text'), button = find('button primary compact app-update-button');
  const classes = new Set();
  bar.classList = { add: name => classes.add(name), remove: name => classes.delete(name), toggle() {} };
  const attributes = new Map();
  bar.setAttribute = (name, value) => attributes.set(name, value);
  bar.removeAttribute = name => attributes.delete(name);
  for (const [stage, pattern] of [['preparing', /설치 준비/], ['saving', /작업 저장/], ['verifying', /무결성 확인/], ['closing', /설치 진행 창/]]) {
    onStatus({ supported: true, status: 'installing', latest: '1.0.1', percent: 100, installing: true, installStage: stage });
    assert.match(text.textContent, pattern);
    assert.equal(text.textContent, installStageText(stage));
    assert.equal(bar.hidden, false);
    assert.ok(classes.has('is-indeterminate'));
    assert.equal(attributes.has('aria-valuenow'), false, 'no percentage is claimed for the install steps');
    assert.equal(button.disabled, true, 'a second install request cannot be started');
    assert.doesNotMatch(text.textContent, /%|완료/);
  }
  assert.equal(installStageText(undefined), installStageText('preparing'));
  // A failed save returns to the ready state and the install can be requested again.
  onStatus({ supported: true, status: 'ready', latest: '1.0.1' });
  assert.equal(classes.has('is-indeterminate'), false);
  assert.equal(bar.hidden, true);
  assert.equal(button.disabled, false);
  assert.match(button.textContent, /지금 업데이트/);
});

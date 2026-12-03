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
  return { tag_name: `v${version}`, assets: [{ name, state: 'uploaded', size: installer.length, digest,
    browser_download_url: `${repo}/releases/download/v${version}/${name}` }], ...extra };
}

test('finds the newest verified installer for this role and release channel', () => {
  const { selectUpdate } = require('../electron/app-update.cjs');
  const bad = release('4.0.0');
  bad.assets[0].browser_download_url = 'https://example.com/setup.exe';
  const releases = [release('1.0.0'), release('2.0.0-beta.10', 'Student', { prerelease: true }),
    release('2.0.0-beta.2'), release('3.0.0', 'Teacher'), release('5.0.0', 'Student', { draft: true }), bad];
  assert.equal(selectUpdate(releases, '1.0.0-alpha.1', 'student').version, '2.0.0-beta.10');
  assert.equal(selectUpdate(releases, '1.0.0', 'student'), null);
  assert.equal(selectUpdate(releases, '1.0.0', 'teacher').version, '3.0.0');
});

test('announces only a fully verified download and rechecks the file before install', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-update-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const states = [];
  let payload = Buffer.alloc(installer.length);
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student', onChange: state => states.push(state),
    fetchImpl: async url => String(url).startsWith('https://api.github.com/')
      ? Response.json([release('1.0.1')]) : new Response(payload) });
  await assert.rejects(updater.check(), /SHA-256/);
  assert.equal(updater.state(), null);
  assert.deepEqual(await fs.readdir(directory), []);
  payload = installer;
  await Promise.all([updater.check(), updater.check()]);
  assert.deepEqual(states, [{ version: '1.0.1' }]);
  const { file, verify } = await updater.prepareInstaller();
  assert.equal(path.extname(file), '.exe');
  assert.deepEqual(await fs.readFile(file), installer);
  await fs.writeFile(file, Buffer.alloc(installer.length));
  await assert.rejects(verify(), /SHA-256/);
  assert.equal(updater.state(), null);
});

test('discards stale partial downloads and refuses non-GitHub redirects', async t => {
  const { createAppUpdater } = require('../electron/app-update.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'classtime-update-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const partial = path.join(directory, '9d6d1856-232e-4935-a6ea-1d96546ebd51.part');
  const obsolete = path.join(directory, `1.0.0-${'a'.repeat(64)}.exe`);
  await fs.writeFile(partial, installer);
  await fs.writeFile(obsolete, installer);
  const yesterday = new Date(Date.now() - 24 * 60 * 60_000);
  await fs.utimes(partial, yesterday, yesterday);
  const updater = createAppUpdater({ directory, version: '1.0.0', role: 'student', onChange: () => assert.fail('installer must stay hidden'),
    fetchImpl: async url => {
      const host = new URL(url).host;
      if (host === 'api.github.com') return Response.json([release('1.0.1')]);
      assert.equal(host, 'github.com');
      return Response.redirect('https://example.com/installer.exe');
    } });
  await assert.rejects(updater.check(), /GitHub/);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('the title-bar button appears when download completes and installs on click', async t => {
  const { mountAppUpdateButton } = await import('../src/shared/app-update.mjs');
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  let button, onStatus;
  const calls = [];
  global.document = { createElement: () => new EventTarget() };
  global.window = { classTime: {
    onAppUpdate(callback) { onStatus = callback; return () => { onStatus = null; }; },
    async invoke(channel) { calls.push(channel); return null; }
  } };
  const dispose = mountAppUpdateButton({ prepend(node) { button = node; } });
  await new Promise(setImmediate);
  assert.equal(button.hidden, true);
  onStatus({ version: '1.0.1' });
  assert.equal(button.hidden, false);
  assert.match(button.title, /1\.0\.1/);
  assert.deepEqual(calls, ['app-update:status']);
  button.dispatchEvent(new Event('click'));
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['app-update:status', 'app-update:install']);
  dispose();
  assert.equal(onStatus, null);
});

'use strict';
// One real Chromium/Electron smoke check on Windows. Linux requires an explicit
// desktop-capable environment (e.g. xvfb-run); no shared CI configuration changes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const enabled = process.platform === 'win32' || process.env.CLASSTIME_GRADEBOOK_ELECTRON === '1';

test('Phase 7: 실제 Electron IPC 및 성적 화면 DOM 복구 스모크', { skip: !enabled, timeout: 90000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-gradebook-electron-'));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  // Vite's pinned bundler resolves the actual production renderer and Monaco
  // language imports; the app's editor itself is not opened in this smoke.
  const { createRequire } = require('node:module');
  const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild');
  const fixture = path.join(__dirname, 'fixtures', 'gradebook-electron');
  await esbuild.build({ entryPoints: [path.join(fixture, 'renderer.mjs')], absWorkingDir: root, bundle: true,
    platform: 'browser', format: 'iife', outfile: path.join(dir, 'renderer.js'), logLevel: 'silent' });
  const css = pathToFileURL(path.join(root, 'src', 'workspace.css')).href;
  await fs.writeFile(path.join(dir, 'index.html'), '<!doctype html><html lang="ko"><head><meta charset="UTF-8"><link rel="stylesheet" href="' + css + '"></head><body><div id="host"></div><script src="renderer.js"></script></body></html>');
  const env = { ...process.env, CLASSTIME_GRADEBOOK_SMOKE_DIR: dir };
  delete env.ELECTRON_RUN_AS_NODE;
  let executionError;
  try { await promisify(execFile)(require('electron'), [path.join(fixture, 'main.cjs')], { env, timeout: 65000, windowsHide: true, maxBuffer: 1024 * 1024 }); }
  catch (error) { executionError = error; }
  let report;
  try { report = JSON.parse(await fs.readFile(path.join(dir, 'report.json'), 'utf8')); }
  catch { assert.fail('Electron smoke did not produce a report: ' + (executionError?.message || 'missing report')); }
  assert.equal(report.error, undefined, report.error);
  if (executionError) throw executionError;
  assert.equal(report.students, 101);
  assert.equal(report.records, 501);
  assert.equal(report.initialCards, 0);
  assert.equal(report.firstPageCards, 50);
  assert.equal(report.scopedCards, 5);
  assert.equal(report.restoredCards, 5);
  assert.equal(report.restoredSelection, true);
  assert.equal(report.staleHidden, true);
  assert.equal(report.queryCalls, 3);
  assert.ok(report.ipcMs.every(Number.isFinite));
  t.diagnostic(JSON.stringify(report));
});

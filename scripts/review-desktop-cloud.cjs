'use strict';
// After npm run build:ui, run node scripts/review-desktop-cloud.cjs.
// Exercise real Electron pages, their isolated preload and IPC against loopback only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startFakeCloud, USER, PUBLISHABLE_KEY } = require('../tests/helpers/cloud-fake-server.cjs');
const { startFakeEnrollmentCloud } = require('../tests/helpers/cloud-enrollment-fake-server.cjs');
const { appPageUrl } = require('../electron/app-page.cjs');

// A normal early exit (e.g. closing the window) must never be counted as a pass.
const VERIFIED = 42;

async function review(role) {
  const cloud = role === 'teacher' ? await startFakeCloud({ roles: ['teacher'] }) : await startFakeEnrollmentCloud();
  try {
    cloud.seedPublication?.({ code: '123123' });
    cloud.seedPublication?.({ code: '145145', approvalRequired: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLASSTIME_|ELECTRON_|NODE_OPTIONS)/i.test(key)));
    const code = await new Promise((resolve, reject) => {
      const child = spawn(require('electron'), [__filename, '--' + role, cloud.base || cloud.baseUrl],
        { env, stdio: 'inherit', windowsHide: true });
      child.once('error', reject);
      child.once('exit', resolve);
    });
    assert.equal(code, VERIFIED, role + ' Electron review failed');
  } finally {
    await cloud.close();
  }
}

function launch() {
  const { app } = require('electron');
  const [, , flag, endpoint] = process.argv;
  assert.ok(!app.isPackaged && ['--student', '--teacher'].includes(flag));
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  const role = flag.slice(2);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-review-'));
  process.argv.splice(3, 1, '--classtime-data=' + path.join(root, 'profile'), '--classtime-documents=' + path.join(root, 'documents'));
  Object.assign(process.env, {
    CLASSTIME_MULTI_TEACHER_REVIEW: '1', CLASSTIME_API_URL: endpoint, CLASSTIME_SUPABASE_URL: endpoint,
    CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY, CLASSTIME_ACCOUNT_WEB_URL: endpoint,
    CLASSTIME_TOOLCHAINS: path.join(root, 'toolchains')
  });
  let stage = 'load', offline = false;
  app.once('ready', () => {
    const partition = require('electron').session.fromPartition('classtime-cloud-api', { cache: false });
    partition.webRequest.onBeforeRequest(({ url }, callback) => {
      callback({ cancel: offline || new URL(url).origin !== endpoint });
    });
  });
  setTimeout(() => { console.error(role, stage, 'timeout'); app.exit(1); }, 30000);
  app.once('browser-window-created', (_, win) => {
    const page = win.webContents;
    page.once('did-finish-load', async () => {
      try {
        assert.equal(page.getURL(), appPageUrl(role));
        assert.ok(await page.executeJavaScript('document.body.innerText.trim().length > 0'));
        const invoke = async (channel, payload) => {
          stage = channel;
          const response = await page.executeJavaScript('window.classTime.invoke(...' + JSON.stringify([channel, payload]) + ')');
          if (response?.ok === false) throw new Error(response.error?.code || 'IPC error');
          return response;
        };
        assert.equal((await invoke('cloud:auth-state')).signedIn, false);
        const info = await invoke('app:info');
        assert.equal(info.role, role);
        assert.equal(Boolean(info.collaborationReview), role === 'teacher');
        const waitFor = async selector => {
          stage = selector;
          while (!await page.executeJavaScript('!!document.querySelector(' + JSON.stringify(selector) + ')')) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        };
        await waitFor('.startup-wizard-footer > button');
        await page.executeJavaScript("document.querySelector('.startup-wizard-footer > button').click()");
        await waitFor('.cloud-account-chip:not([hidden])');
        await page.executeJavaScript("document.querySelector('.cloud-account-chip:not([hidden])').click()");
        await waitFor('.cloud-sign-in-button:not(:disabled)');
        await page.executeJavaScript(`
          document.querySelector('.cloud-email').value = ${JSON.stringify(USER.email)};
          document.querySelector('.cloud-password').value = ${JSON.stringify(USER.password)};
          document.querySelector('.cloud-sign-in-button').click();
        `);
        await waitFor('.cloud-account-info');
        assert.equal((await invoke('cloud:auth-state')).signedIn, true);
        if (role === 'student') {
          const pending = await invoke('cloud:enrollment-join', { code: '145145' });
          assert.equal(pending.enrollment.status, 'pending');
          await assert.rejects(invoke('cloud:enrollment-open', { enrollmentId: pending.enrollment.id }), /^Error: forbidden$/);
          const joined = await invoke('cloud:enrollment-join', { code: '123123' });
          assert.equal(joined.enrollment.status, 'active');
          const enrollmentId = joined.enrollment.id;
          const opened = await invoke('cloud:enrollment-open', { enrollmentId });
          assert.equal(opened.cloud.enrollmentId, enrollmentId);
          const list = () => invoke('cloud:enrollment-list', {});
          assert.equal((await list()).cached, false);
          offline = true;
          const cached = await list();
          assert.equal(cached.cached, true);
          assert.ok(cached.items.some(item => item.id === enrollmentId && item.offlineCached));
          offline = false;
          assert.equal((await list()).cached, false);
        }
        console.log(role, 'Electron review passed');
        app.exit(VERIFIED);
      } catch (error) {
        console.error(role, stage, error.code || error.name);
        app.exit(1);
      }
    });
  });
  require('../electron/main.cjs');
}

if (process.versions.electron) launch();
else review('teacher').then(() => review('student')).catch(error => { console.error(error.message); process.exitCode = 1; });

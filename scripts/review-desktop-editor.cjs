'use strict';

const { app } = require('electron');
const { mkdirSync, writeSync } = require('node:fs');
const { resolve } = require('node:path');
const readline = require('node:readline');

const role = process.argv.includes('--student') ? 'student' : 'teacher';
const origin = process.env.CLASSTIME_API_URL;
const profile = process.env.CLASSTIME_EDITOR_REVIEW_PROFILE;
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.CLASSTIME_EDITOR_REVIEW !== '1' ||
    !profile || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '') ||
    process.env.CLASSTIME_SUPABASE_URL !== origin || process.env.CLASSTIME_ACCOUNT_WEB_URL !== origin) process.exit(1);

const send = value => writeSync(1, 'DESKTOP_REVIEW ' + JSON.stringify(value) + '\n');
const channelNames = new Set([
  'app:info', 'cloud:auth-state', 'cloud:auth-sign-in', 'cloud:auth-sign-out',
  'cloud:workspace-create', 'cloud:workspace-list', 'cloud:workspace-open', 'cloud:workspace-duplicate',
  'cloud:workspace-collaboration-session', 'cloud:workspace-collaboration-inbox',
  'cloud:workspace-collaboration-search', 'cloud:workspace-collaboration-invite',
  'cloud:workspace-collaboration-respond', 'cloud:workspace-collaboration-roster',
  'cloud:workspace-collaboration-end', 'cloud:workspace-sync', 'cloud:workspace-pull',
  'cloud:grading-get-gradebook', 'workspace:save', 'workspace:history', 'workspace:backup'
]);

mkdirSync(profile, { recursive: true });
const root = resolve(__dirname, '..');
app.setAppPath(root);
app.setPath('temp', profile);
process.argv.push('--classtime-data=' + resolve(profile, 'user-data'));
process.argv.push('--classtime-documents=' + resolve(profile, 'documents'));

async function run(win) {
  const page = 'classtime://app/src/' + role + '.html';
  if (win.webContents.getURL() !== page) throw Error('Unexpected ClassTime page');
  // Fresh profiles open the real first-run wizard before rendering the workbench.
  const selector = role === 'teacher' ? '#app > .ide' : '#app > .app-shell';
  let rendered = false;
  for (let attempt = 0; attempt < 100 && !rendered; attempt++) {
    rendered = await win.webContents.executeJavaScript(`(() => {
      const skip = document.querySelector('.startup-wizard[data-first-run][open] .startup-wizard-footer > button');
      if (skip && !skip.disabled) skip.click();
      // The online-first startup gate is a user-visible choice. Enter the
      // workbench via its normal offline button; the fixture signs in later
      // through the real auth IPC using disposable test accounts.
      const offline = document.querySelector('.login-screen .login-offline > button');
      if (offline && !offline.disabled) offline.click();
      return !document.querySelector('.login-screen') && Boolean(document.querySelector(${JSON.stringify(selector)}));
    })()`);
    if (!rendered) await new Promise(done => setTimeout(done, 100));
  }
  if (!rendered) throw Error('ClassTime workbench did not render');
  const ready = await win.webContents.executeJavaScript(`(async () => {
    const info = await window.classTime.invoke('app:info');
    return { role:info.role, version:info.version, review:info.collaborationReview === true, isolated:typeof require === 'undefined', rendered:true };
  })()`);
  send({ ready });

  const lines = readline.createInterface({ input:process.stdin, crlfDelay:Infinity });
  for await (const line of lines) {
    const { id, channel, payload } = JSON.parse(line);
    if (channel === 'exit') { send({ id, value:true }); return; }
    if (!Number.isSafeInteger(id) || !channelNames.has(channel)) throw Error('Unexpected fixture command');
    if (channel === 'cloud:auth-sign-in' && !payload?.email?.endsWith('@example.invalid')) throw Error('Unexpected account');
    const args = JSON.stringify({ channel, payload });
    const value = await win.webContents.executeJavaScript(`(async () => {
      const { channel, payload } = ${args};
      try { return await window.classTime.invoke(channel, payload); }
      catch { return { ok:false, rejected:true }; }
    })()`);
    send({ id, value });
  }
}

app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () => {
    run(win).then(() => app.exit(0), () => {
      send({ error:'renderer-or-ipc' });
      app.exit(1);
    });
  });
});

// Run the application's real main process and its normal preload, IPC and UI.
require(resolve(root, 'electron/main.cjs'));

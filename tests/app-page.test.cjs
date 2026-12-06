'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { appPageUrl, appPageFile } = require('../electron/app-page.cjs');

test('Vite HTML entry paths match Electron custom scheme URLs', () => {
  const dist = path.join(__dirname, '..', 'dist');
  for (const role of ['student', 'teacher']) {
    const url = new URL(appPageUrl(role));
    assert.equal(url.protocol, 'classtime:');
    assert.equal(url.hostname, 'app');
    assert.equal(url.pathname, `/src/${role}.html`);
    assert.equal(path.resolve(dist, url.pathname.slice(1)), appPageFile(dist, role));
  }
});

test('unsupported roles never produce navigation URLs', () => {
  assert.throws(() => appPageUrl('../user'), /Invalid ClassTime role/);
  assert.throws(() => appPageFile('dist', ''), /Invalid ClassTime role/);
});

test('startup placeholder stays readable before the renderer applies a theme', () => {
  const fs = require('node:fs');
  for (const role of ['student', 'teacher']) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', `${role}.html`), 'utf8');
    // The default app theme is dark, so a white page with light text hid the loading message.
    assert.match(html, /html\{background:#171b24;color:#dbe2ef\}/, `${role}: placeholder background`);
    assert.match(html, /prefers-color-scheme:light/, `${role}: light OS treatment`);
    assert.match(html, /body\{margin:0\}/, `${role}: no default body margin`);
    assert.match(html, /<noscript>/, `${role}: no-JavaScript guidance`);
    assert.doesNotMatch(html, /style="padding:32px;color:#d4e4f7/, `${role}: old low-contrast placeholder`);
  }
});

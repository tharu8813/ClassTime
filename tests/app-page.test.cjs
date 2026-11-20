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

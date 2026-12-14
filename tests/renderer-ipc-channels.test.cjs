'use strict';
// The preload refuses any channel outside its allowlist with '지원하지 않는 동작입니다.'.
// A renderer call to a removed channel therefore fails only at run time, often on a rare path:
// the close-window handlers called 'app-update:cancel' after it was removed, so a save warning
// or failure while closing showed that error and the window could not be closed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function rendererFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) rendererFiles(file, out);
    else if (/\.(m?js)$/.test(entry.name)) out.push(file);
  }
  return out;
}

function preloadAllowlist() {
  const source = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8');
  const start = source.indexOf('const allow = new Set([');
  const end = source.indexOf(']);', start);
  assert.ok(start >= 0 && end > start, 'preload allowlist not found');
  return new Set([...source.slice(start, end).matchAll(/'([a-z0-9-]+:[^']+)'/g)].map(match => match[1]));
}

test('every channel the renderer invokes is allowed by the preload', () => {
  const allow = preloadAllowlist();
  const missing = [];
  let count = 0;
  for (const file of rendererFiles(path.join(root, 'src'))) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\binvoke\(\s*['"]([a-z0-9-]+:[a-z0-9:-]+)['"]/g)) {
      count++;
      if (!allow.has(match[1])) missing.push(`${path.relative(root, file)}: ${match[1]}`);
    }
  }
  assert.ok(count > 100, `expected many renderer invoke calls, found ${count}`);
  assert.deepEqual(missing, []);
});

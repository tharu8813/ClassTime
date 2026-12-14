'use strict';
// The single ClassTime website: homepage at the root, account pages under /account/ (scripts/build-web-site.cjs).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build } = require('../scripts/build-web-site.cjs');

test('builds homepage and account pages into one site with the right headers and redirects', t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-web-site-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  build(out);
  for (const page of ['index.html', 'status/index.html', 'support/index.html', 'account/index.html', 'account/login/index.html',
    'account/profile/index.html', 'account/support/index.html', 'account/assets/js/site-account.mjs', 'assets/account-menu.mjs']) {
    assert.ok(fs.existsSync(path.join(out, page)), page);
  }
  // Tooling of the account site is not published.
  for (const skipped of ['account/tests', 'account/scripts', 'account/package.json', 'account/README.md', 'account/_headers']) {
    assert.ok(!fs.existsSync(path.join(out, skipped)), skipped);
  }

  const headers = fs.readFileSync(path.join(out, '_headers'), 'utf8');
  const [siteRule, accountRule] = headers.split('/account/*');
  // Homepage: the one inline bootstrap script is allowed by its hash, never 'unsafe-inline' scripts.
  const inline = "document.documentElement.classList.add('js')";
  const hash = crypto.createHash('sha256').update(inline, 'utf8').digest('base64');
  assert.match(siteRule, new RegExp(`script-src 'self' 'sha256-${hash.replace(/[+/=]/g, '\\$&')}'`));
  assert.doesNotMatch(siteRule.match(/script-src[^;]*/)[0], /unsafe-inline/);
  assert.match(siteRule, /frame-ancestors 'none'/);
  // Account pages: the original strict policy replaces the homepage one.
  assert.match(accountRule, /! Content-Security-Policy/);
  assert.match(accountRule, /Content-Security-Policy: default-src 'self'; script-src 'self' https:\/\/cdn\.jsdelivr\.net; style-src 'self' https/);
  assert.match(accountRule, /Cache-Control: no-store/);

  const redirects = fs.readFileSync(path.join(out, '_redirects'), 'utf8');
  assert.match(redirects, /^\/signup \/account\/signup\/ 301$/m);
  assert.match(redirects, /^\/auth\/confirm\/\* \/account\/auth\/confirm\/:splat 301$/m);
  // The homepage owns /support/ and /teacher/: never redirected away.
  assert.doesNotMatch(redirects, /^\/(support|teacher)[ /]/m);
});

test('every homepage page has the top-bar account slot and loads the account menu', () => {
  const site = path.join(__dirname, '..', 'site');
  const pages = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && e.name !== 'assets') walk(p);
      else if (e.name === 'index.html') pages.push(p);
    }
  })(site);
  assert.ok(pages.length >= 10);
  for (const file of pages) {
    const html = fs.readFileSync(file, 'utf8');
    assert.match(html, /data-site-account/, file);
    assert.match(html, /assets\/account-menu\.mjs/, file);
  }
});

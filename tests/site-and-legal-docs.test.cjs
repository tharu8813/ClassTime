const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const SITE_DIR = path.join(ROOT, 'site');
const USER_GUIDE_DIR = path.join(ROOT, 'docs', 'user-guide');
const LEGAL_DIR = path.join(ROOT, 'web', 'account', 'legal');

const EXPECTED_SITE_PAGES = [
  'index.html',
  'online/index.html',
  'free-launch/index.html',
  'download/index.html',
  'support/index.html',
  'student/index.html',
  'teacher/index.html',
  'clio/index.html',
  'lens/index.html',
  'integrity/index.html',
  'offline/index.html',
  'account/index.html',
];

const EXPECTED_USER_GUIDES = [
  'README.md',
  'student-guide.md',
  'teacher-guide.md',
  'runtime-setup.md',
  'faq.md',
];

const EXPECTED_LEGAL_PAGES = [
  'index.html',
  'privacy/index.html',
  'terms/index.html',
  'minors/index.html',
];

function walkFiles(dir, extFilter, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, extFilter, out);
    } else if (!extFilter || extFilter.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function resolveLocalRef(fromFile, rawRef) {
  const clean = rawRef.split('#')[0].split('?')[0];
  if (!clean) return null;
  let target = path.resolve(path.dirname(fromFile), clean);
  if (clean.endsWith('/') || (fs.existsSync(target) && fs.statSync(target).isDirectory())) {
    target = path.join(target, 'index.html');
  }
  return target;
}

function collectIds(html) {
  return new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
}

function verifyHtmlLinksAndAnchors(filePath, html) {
  const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
  const ids = collectIds(html);
  for (const match of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    const ref = match[1];
    if (/^(?:https?:|mailto:|data:|javascript:)/i.test(ref)) continue;
    if (ref.startsWith('#')) {
      const frag = ref.slice(1);
      if (frag) {
        assert.ok(ids.has(frag), `${rel}: missing same-page anchor #${frag}`);
      }
      continue;
    }
    const target = resolveLocalRef(filePath, ref);
    assert.ok(target && fs.existsSync(target), `${rel}: broken relative link "${ref}" -> ${target}`);
    const frag = ref.split('#')[1];
    if (frag && target.endsWith('.html')) {
      const targetHtml = fs.readFileSync(target, 'utf8');
      const targetIds = collectIds(targetHtml);
      assert.ok(targetIds.has(frag), `${rel}: broken cross-page anchor "${ref}"`);
    }
  }
}

test('site/ entry points exist and JS assets pass syntax check', () => {
  for (const page of EXPECTED_SITE_PAGES) {
    const full = path.join(SITE_DIR, page);
    assert.ok(fs.existsSync(full), `Missing site/${page}`);
    assert.ok(fs.statSync(full).size > 0, `Empty site/${page}`);
  }
  for (const jsFile of ['assets/ct.js', 'assets/pages.js', 'assets/wiki.js']) {
    const full = path.join(SITE_DIR, jsFile);
    execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
  }
});

test('site/ HTML pages pass accessibility basics, link integrity, and free-launch policy guards', () => {
  const htmlFiles = walkFiles(SITE_DIR, /\.html$/);
  const forbiddenBillingPhrases = [
    '구독 결제',
    '결제하기',
    '카드 등록',
    '유료 요금제 가입',
    'Pro 체험 신청',
  ];

  for (const file of htmlFiles) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const html = fs.readFileSync(file, 'utf8');
    assert.match(html, /<html lang="ko">/, `${rel}: missing <html lang="ko">`);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/, `${rel}: missing viewport meta`);
    assert.match(html, /<a class="skip-link" href="#main">/, `${rel}: missing skip-link`);
    assert.match(html, /<main\b[^>]*\bid="main"/, `${rel}: missing <main id="main">`);
    assert.match(html, /<title>[^<]+<\/title>/, `${rel}: missing <title>`);
    for (const [imgTag] of html.matchAll(/<img\b[^>]*>/g)) {
      assert.match(imgTag, /\balt="/, `${rel}: <img> missing alt attribute: ${imgTag}`);
    }
    for (const phrase of forbiddenBillingPhrases) {
      assert.ok(!html.includes(phrase), `${rel}: forbidden billing phrase "${phrase}" found`);
    }
    verifyHtmlLinksAndAnchors(file, html);
  }

  const freeLaunchHtml = fs.readFileSync(path.join(SITE_DIR, 'free-launch', 'index.html'), 'utf8');
  assert.match(freeLaunchHtml, /확정 예정/, 'site/free-launch/index.html must mark unconfirmed limits');
});

test('web/account/legal/ pages pass web/account check.mjs rules, links, and draft markers', async () => {
  const checkModUrl = pathToFileURL(path.join(ROOT, 'web', 'account', 'scripts', 'check.mjs')).href;
  const { checkHtml, checkSource } = await import(checkModUrl);

  for (const page of EXPECTED_LEGAL_PAGES) {
    const full = path.join(LEGAL_DIR, page);
    assert.ok(fs.existsSync(full), `Missing web/account/legal/${page}`);
    const html = fs.readFileSync(full, 'utf8');
    assert.deepEqual(checkHtml(full, html), [], `checkHtml failed for legal/${page}`);
    assert.match(html, /확정 필요|확정 예정|법률 검토/, `legal/${page} must mark unconfirmed items`);
    verifyHtmlLinksAndAnchors(full, html);
  }

  const legalCss = path.join(LEGAL_DIR, 'legal.css');
  assert.ok(fs.existsSync(legalCss), 'Missing web/account/legal/legal.css');
  assert.deepEqual(checkSource(legalCss, fs.readFileSync(legalCss, 'utf8')), []);
});

test('docs/user-guide/ files exist and all relative markdown links resolve', () => {
  for (const doc of EXPECTED_USER_GUIDES) {
    const full = path.join(USER_GUIDE_DIR, doc);
    assert.ok(fs.existsSync(full), `Missing docs/user-guide/${doc}`);
    const md = fs.readFileSync(full, 'utf8');
    for (const match of md.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const ref = match[1];
      if (/^(?:https?:|mailto:|#)/i.test(ref)) continue;
      const target = resolveLocalRef(full, ref);
      assert.ok(target && fs.existsSync(target), `docs/user-guide/${doc}: broken link "${ref}" -> ${target}`);
    }
  }
});

test('private classroom guidance distinguishes approved education from public availability', () => {
  for (const page of EXPECTED_SITE_PAGES) {
    const html = fs.readFileSync(path.join(SITE_DIR, page), 'utf8');
    assert.match(html, /비공개 운영 정책/, page);
    for (const phrase of ['무료 출시 정책', '무료 온라인 우선 출시', '무료 온라인 서비스를 먼저 공개', '무료 온라인 서비스로 우선 출시']) {
      assert.ok(!html.includes(phrase), page + ': outdated policy ' + phrase);
    }
  }
  const home = fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8');
  assert.match(home, /비공개 무료 환경/);
  assert.match(home, /교사의 승인을 받은 뒤/);
  assert.match(home, /승인된 설치본/);
  assert.match(home, /공개 설치 파일만으로는 참여할 수 없습니다/);
  assert.doesNotMatch(home, /아직 비공개 사용을 개시하지 않았습니다/);
  const policy = fs.readFileSync(path.join(SITE_DIR, 'free-launch', 'index.html'), 'utf8');
  assert.match(policy, /단일 지정 교사/);
  assert.match(policy, /필수 교사 승인/);
  assert.match(policy, /장기 보류/);
  const student = fs.readFileSync(path.join(USER_GUIDE_DIR, 'student-guide.md'), 'utf8');
  assert.match(student, /승인을 기다립니다/);
  assert.match(student, /다시 코드를 등록할 필요가 없습니다/);
  assert.doesNotMatch(student, /자동 승인을 설정한 경우/);
  for (const page of EXPECTED_LEGAL_PAGES) {
    const html = fs.readFileSync(path.join(LEGAL_DIR, page), 'utf8');
    assert.match(html, /초안/);
    assert.match(html, /비공개/);
    assert.match(html, /placeholder-tag/);
  }
});

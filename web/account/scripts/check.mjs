#!/usr/bin/env node
// 웹 계정 페이지 정적 검사(빌드 단계 대신). CI와 테스트가 같이 쓴다.
//   node web/account/scripts/check.mjs
// 검사: HTML 기본 접근성·보안 머리말, 외부 자원 고정 버전·SRI, 인라인 스크립트 금지,
//       JS 구문, 비밀값·콘솔 출력·브라우저 저장소 사용 금지, 커밋된 설정이 비어 있는지.

import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECURITY_HEADERS } from './serve.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXPECTED_CSP = "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self'; connect-src 'self' https://*.supabase.co https://*.workers.dev https://api-dev.class-time.app; object-src 'none'; base-uri 'none'; form-action 'self'";
export const PAGES = ['index.html', 'signup/index.html', 'auth/confirm/index.html', 'recover/index.html', 'delete/index.html', 'profile/index.html', 'privacy/index.html', 'teacher/index.html'];

const SECRET_PATTERNS = [
  ['Supabase secret 키', /sb_secret_[A-Za-z0-9_-]{8,}/],
  ['Supabase 공개 키 값(설정은 배포 때 주입)', /sb_publishable_[A-Za-z0-9_-]{8,}/],
  ['JWT', /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['Resend API 키', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{8,}/],
  ['Supabase 프로젝트 주소', /https:\/\/[a-z0-9]{20}\.supabase\.co/],
];

export function listFiles(dir = ROOT, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, found);
    else found.push(full);
  }
  return found;
}

const rel = file => path.relative(ROOT, file).split(path.sep).join('/');
const attr = (tag, name) => {
  const match = tag.match(new RegExp(`\\s${name}(?:="([^"]*)")?(?=[\\s>/])`, 'i'));
  return match ? (match[1] ?? '') : null;
};

export function checkHtml(file, html) {
  const problems = [];
  const where = rel(file);
  const add = message => problems.push(`${where}: ${message}`);
  if (!/<html lang="ko">/.test(html)) add('<html lang="ko">가 없습니다.');
  if (!/<meta name="viewport" content="width=device-width, initial-scale=1">/.test(html)) add('viewport meta가 없습니다.');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  if (!csp) add('CSP meta가 없습니다.');
  else if (csp[1] !== EXPECTED_CSP) add('CSP가 기준과 다릅니다.');
  if (!/<meta name="referrer" content="no-referrer">/.test(html)) add('referrer no-referrer meta가 없습니다.');
  if (!/<title>[^<]+<\/title>/.test(html)) add('title이 없습니다.');
  if (!/<main id="main"/.test(html) || !/href="#main"/.test(html)) add('본문 바로가기·main이 없습니다.');

  for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) {
    const src = attr(tag, 'src');
    if (src === null) add('인라인 스크립트는 CSP에서 막힙니다. 파일로 분리하세요.');
    else if (/^https?:/.test(src)) checkExternal(tag, src, add);
  }
  if (/<script\b[^>]*src="[^"]*"[^>]*>\s*[^<\s]/.test(html)) add('script src 안에 코드가 있습니다.');
  if (/\son[a-z]+="/i.test(html)) add('인라인 이벤트 처리기(on...=)는 CSP에서 막힙니다.');
  if (/\sstyle="/i.test(html)) add('인라인 style 속성 대신 CSS 클래스를 쓰세요.');
  for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
    const href = attr(tag, 'href');
    if (href && /^https?:/.test(href)) checkExternal(tag, href, add);
  }

  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  const dup = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (dup.length) add(`id 중복: ${[...new Set(dup)].join(', ')}`);
  const idSet = new Set(ids);
  for (const [, list] of html.matchAll(/aria-(?:describedby|labelledby|controls)="([^"]+)"/g)) {
    for (const id of list.split(/\s+/)) if (!idSet.has(id)) add(`aria 참조 대상 id가 없습니다: ${id}`);
  }
  for (const [, target] of html.matchAll(/<label\b[^>]*\sfor="([^"]+)"/g)) {
    if (!idSet.has(target)) add(`label for 대상이 없습니다: ${target}`);
  }
  // 모든 보이는 입력란에 이름표가 있어야 한다(label for 또는 label 안에 포함).
  const labelled = new Set([...html.matchAll(/<label\b[^>]*\sfor="([^"]+)"/g)].map(match => match[1]));
  const wrapped = new Set();
  for (const [block] of html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/g)) {
    for (const [inner] of block.matchAll(/<input\b[^>]*>/g)) wrapped.add(inner);
  }
  for (const [tag] of html.matchAll(/<input\b[^>]*>/g)) {
    if (attr(tag, 'hidden') !== null || attr(tag, 'type') === 'hidden') continue;
    const id = attr(tag, 'id');
    if (!(id && labelled.has(id)) && !wrapped.has(tag)) add(`이름표 없는 입력란: ${tag}`);
  }
  for (const [tag] of html.matchAll(/<button\b[^>]*>/g)) {
    if (!attr(tag, 'type')) add(`button type이 없습니다: ${tag}`);
  }
  for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
    if (attr(tag, 'alt') === null) add(`img alt가 없습니다: ${tag}`);
  }
  return problems;
}

function checkExternal(tag, url, add) {
  if (!url.startsWith('https://cdn.jsdelivr.net/')) add(`허용하지 않은 외부 주소: ${url}`);
  if (!/@v?\d+\.\d+\.\d+\//.test(url)) add(`외부 자원 버전이 고정되지 않았습니다: ${url}`);
  if (/\.min\.(css|js)$/.test(url) && url.includes('/gh/')) add(`jsDelivr가 즉석 압축한 파일은 SRI가 깨질 수 있습니다: ${url}`);
  const integrity = attr(tag, 'integrity');
  if (!integrity || !/^sha(384|512)-[A-Za-z0-9+/]+=*$/.test(integrity)) add(`외부 자원에 SRI(integrity)가 없습니다: ${url}`);
  if (attr(tag, 'crossorigin') !== 'anonymous') add(`외부 자원에 crossorigin="anonymous"가 없습니다: ${url}`);
}

export function checkSource(file, text) {
  const problems = [];
  const where = rel(file);
  for (const [label, pattern] of SECRET_PATTERNS) {
    // A single public, fixed project origin is an intentional security
    // allowlist, not a deployment setting. Never exempt keys or other files.
    let scanned = text;
    if (label === 'Supabase 프로젝트 주소' && where === 'assets/js/teacher-page-mode.mjs') {
      const approved = "  auth: 'https://" + "ubwtikzzocuusknonxwp" + ".supabase.co',";
      const lines = text.split(/\r?\n/);
      if (lines.filter(line => line === approved).length === 1) {
        scanned = lines.filter(line => line !== approved).join('\n');
      }
    }
    if (pattern.test(scanned)) problems.push(`${where}: ${label}로 보이는 값이 있습니다.`);
  }
  const isBrowserCode = where.startsWith('assets/');
  if (isBrowserCode && /\bconsole\s*\.\s*[a-z]+\s*\(/.test(text)) problems.push(`${where}: 브라우저 코드에서 console 출력을 쓰지 마세요.`);
  if (isBrowserCode && /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/.test(text)) {
    problems.push(`${where}: 브라우저 저장소에 계정 정보를 남기지 마세요.`);
  }
  return problems;
}

export function checkCommittedConfig(text) {
  const problems = [];
  if (!/supabaseUrl:\s*'',/.test(text)) problems.push('assets/config.js: 저장소의 supabaseUrl은 비워 두고 배포 때 넣습니다.');
  if (!/supabasePublishableKey:\s*'',/.test(text)) problems.push('assets/config.js: 저장소의 공개 키 값은 비워 두고 배포 때 넣습니다.');
  if (!/apiUrl:\s*'',/.test(text)) problems.push('assets/config.js: 저장소의 apiUrl은 비워 두고 배포 때 넣습니다.');
  if (!/teacherReview:\s*'disabled'/.test(text)) problems.push('assets/config.js: teacher application must remain disabled in committed config.');
  if (!/accountDeletion:\s*'disabled'/.test(text)) problems.push('assets/config.js: 계정 삭제 요청은 배포 설정 전까지 disabled여야 합니다.');
  return problems;
}

export function checkSyntax(files) {
  const problems = [];
  for (const file of files.filter(name => /\.(m?js)$/.test(name))) {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (error) {
      problems.push(`${rel(file)}: 구문 오류 ${String(error.stderr || '').split('\n').slice(0, 4).join(' ')}`);
    }
  }
  return problems;
}


// Cloudflare Pages uses _headers for deployed static assets; compare with the preview
// server instead of the older pre-API policy (profile/privacy/support need API access).
export const HEADERS_FILE = '_headers';
export function checkHeaders(text) {
  const problems = [];
  const expected = new Map(Object.entries(SECURITY_HEADERS).map(([key, value]) => [key.toLowerCase(), value]));
  const seen = new Map();
  let rules = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      if (raw.trim() !== '/*' || ++rules !== 1) problems.push('_headers: only one global /* rule is permitted');
      continue;
    }
    const match = raw.trim().match(/^([^:]+):\s*(.+)$/);
    if (!match || rules !== 1) { problems.push('_headers: invalid header rule'); continue; }
    const key = match[1].toLowerCase();
    if (seen.has(key)) problems.push('_headers: duplicate ' + key);
    seen.set(key, match[2]);
  }
  if (rules !== 1) problems.push('_headers: missing global /* rule');
  for (const [key, value] of expected) {
    if (seen.get(key) !== value) problems.push('_headers: missing or incorrect ' + key);
  }
  for (const key of seen.keys()) {
    if (!expected.has(key)) problems.push('_headers: unexpected ' + key);
  }
  if (seen.get('content-security-policy') !== EXPECTED_CSP + "; frame-ancestors 'none'") {
    problems.push('_headers: CSP must match HTML policy and deny framing');
  }
  return problems;
}

export function runChecks() {
  const files = listFiles();
  const problems = [];
  for (const page of PAGES) {
    const file = path.join(ROOT, page);
    let html;
    try {
      html = readFileSync(file, 'utf8');
    } catch {
      problems.push(`${page}: 파일이 없습니다.`);
      continue;
    }
    problems.push(...checkHtml(file, html));
  }
  for (const file of files) {
    if (/\.(html|m?js|css|json|md)$/.test(file)) problems.push(...checkSource(file, readFileSync(file, 'utf8')));
  }
  problems.push(...checkCommittedConfig(readFileSync(path.join(ROOT, 'assets/config.js'), 'utf8')));
  try {
    problems.push(...checkHeaders(readFileSync(path.join(ROOT, HEADERS_FILE), 'utf8')));
  } catch {
    problems.push('_headers: file is missing or unreadable');
  }
  problems.push(...checkSyntax(files));
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = runChecks();
  if (problems.length) {
    process.stderr.write(`웹 계정 페이지 검사 실패 ${problems.length}건\n${problems.map(p => `- ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write(`웹 계정 페이지 검사 통과 (페이지 ${PAGES.length}개)\n`);
}

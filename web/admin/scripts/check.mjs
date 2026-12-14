#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 운영자 콘솔은 dev API 한 곳에만 연결한다. API 주소를 바꾸면 index.html·_headers와 함께 바꾼다.
export const EXPECTED_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' https://api-dev.class-time.app https://ubwtikzzocuusknonxwp.supabase.co; object-src 'none'; base-uri 'none'; form-action 'self'";

export const EXPECTED_HEADERS = {
  'Content-Security-Policy': `${EXPECTED_CSP}; frame-ancestors 'none'`,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store',
};

export function parseHeadersFile(text) {
  const headers = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s+([A-Za-z-]+):\s*(.+?)\s*$/);
    if (m) headers[m[1]] = m[2];
  }
  return headers;
}

const SECRET_PATTERNS = [
  ['Supabase secret 키', /sb_secret_[A-Za-z0-9_-]{8,}/],
  ['JWT', /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['Resend API 키', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{8,}/],
];

const FORBIDDEN_ADMIN_REFS = [
  'student_code_versions',
  'student_progress',
  'grading_runs',
  'billing_refund_review_queue',
];

function listFiles(dir = ROOT, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, found);
    else found.push(full);
  }
  return found;
}

export function runChecks() {
  const problems = [];
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  if (!/<html lang="ko">/.test(html)) problems.push('index.html: <html lang="ko">가 없습니다.');
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  if (!csp || csp[1] !== EXPECTED_CSP) problems.push('index.html: CSP가 기준과 다릅니다.');
  if (!/<meta name="referrer" content="no-referrer">/.test(html)) problems.push('index.html: referrer meta가 없습니다.');
  if (/\son[a-z]+="/i.test(html) || /\sstyle="/i.test(html)) problems.push('index.html: 인라인 핸들러/스타일 금지.');

  const pagesHeaders = parseHeadersFile(readFileSync(path.join(ROOT, '_headers'), 'utf8'));
  for (const [name, value] of Object.entries(EXPECTED_HEADERS)) {
    if (pagesHeaders[name] !== value) problems.push(`_headers: ${name} 값이 기준과 다릅니다.`);
  }
  if (/(href|src)="[^"]*teacher-(review|local)/.test(html)) problems.push('index.html: 보류(#201) 중인 교사 승인 화면으로 연결하지 않습니다.');

  const preview = readFileSync(path.join(ROOT, 'teacher-review/index.html'), 'utf8');
  const previewCsp = preview.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  const expectedPreviewCsp = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  if (!previewCsp || previewCsp[1] !== expectedPreviewCsp) problems.push('teacher-review: preview must deny all network connections and form submission.');
  if (!/<html lang="ko">/.test(preview) || !/<meta name="referrer" content="no-referrer">/.test(preview) || /\son[a-z]+="/i.test(preview) || /\sstyle="/i.test(preview)) problems.push('teacher-review: invalid static page security markup.');
  if (/<script\b(?![^>]*\ssrc="[^"]+")[^>]*>/i.test(preview)) problems.push('teacher-review: inline script forbidden.');
  const local = readFileSync(path.join(ROOT, 'teacher-local/index.html'), 'utf8');
  const localCsp = local.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  const expectedLocalCsp = expectedPreviewCsp.replace("connect-src 'none'", "connect-src 'self'");
  if (!localCsp || localCsp[1] !== expectedLocalCsp || !local.includes('<meta name="referrer" content="no-referrer">')) problems.push('teacher-local: local-only CSP/referrer policy required.');
  if (/\son[a-z]+="/i.test(local) || /\sstyle="/i.test(local) || /<script\b(?![^>]*\ssrc="[^"]+")[^>]*>/i.test(local)) problems.push('teacher-local: inline code forbidden.');
  for (const id of ['login-email','login-password','login-button','verify-code','verify-button']) {
    const tag = local.match(new RegExp('<(?:input|button)\\b[^>]*id="'+id+'"[^>]*>'))?.[0];
    if (!tag || !/\bdisabled\b/.test(tag)) problems.push('teacher-local: initial disabled state required for '+id);
  }
  const cfg = readFileSync(path.join(ROOT, 'assets/config.js'), 'utf8');
  if (!/apiBaseUrl:\s*''/.test(cfg)) problems.push('assets/config.js: apiBaseUrl은 빈 문자열이어야 합니다.');
  if (!/teacherReview:\s*'disabled'/.test(cfg)||!/authBaseUrl:\s*''/.test(cfg)||!/publishableKey:\s*''/.test(cfg)) problems.push('assets/config.js: local teacher review must be disabled with empty auth settings.');

  for (const file of listFiles()) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (/\.(html|m?js|css|json|md)$/.test(file)) {
      const text = readFileSync(file, 'utf8');
      for (const [label, pat] of SECRET_PATTERNS) {
        if (pat.test(text)) problems.push(`${rel}: ${label} 패턴 발견.`);
      }
      if (rel.startsWith('assets/')) {
        if (/\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/.test(text)) {
          problems.push(`${rel}: 브라우저 저장소 사용 금지.`);
        }
        if (/\bconsole\s*\.\s*[a-z]+\s*\(/.test(text)) {
          problems.push(`${rel}: 브라우저 console 출력 금지.`);
        }
        for (const forbidden of FORBIDDEN_ADMIN_REFS) {
          if (text.includes(forbidden)) problems.push(`${rel}: 금지된 리소스 참조(${forbidden}).`);
        }
      }
    }
    if (/\.(m?js)$/.test(file)) {
      try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
      } catch (err) {
        problems.push(`${rel}: 구문 오류 ${String(err.stderr || '')}`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = runChecks();
  if (problems.length) {
    process.stderr.write(`관리자 콘솔 검사 실패 ${problems.length}건\n${problems.map((p) => `- ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write('관리자 콘솔 정적 검사 통과\n');
}

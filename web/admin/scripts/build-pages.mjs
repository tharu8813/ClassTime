#!/usr/bin/env node
// Cloudflare Pages 업로드용 정적 폴더를 만든다. 원격에는 아무것도 보내지 않는다.
// 사용: node scripts/build-pages.mjs --api-base-url https://api-dev.class-time.app \
//        --auth-base-url https://<project>.supabase.co --publishable-key sb_publishable_... \
//        --password-reset-url https://account-dev.class-time.app/recover/ [--out dist]
// publishable 키는 브라우저 공개용 키다. secret·service_role 키는 거부한다.
// - 운영자 콘솔(index.html, _headers, assets/admin.*, 로고)만 복사한다.
// - 보류(#201) 중인 teacher-review/, teacher-local/과 그 스크립트, 테스트·검사 스크립트는 넣지 않는다.
// - config.js는 저장소 파일을 건드리지 않고 출력 폴더에만 새로 쓴다.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_CSP, ROOT } from './check.mjs';

export const DEPLOY_FILES = ['index.html', '_headers', 'assets/admin.css', 'assets/admin.mjs', 'assets/admin-auth.mjs', 'assets/classtime.svg'];
const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]{8,200}$/;

export function allowedApiOrigins(csp = EXPECTED_CSP) {
  const directive = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('connect-src '));
  return (directive || '').split(/\s+/).slice(1).filter((src) => /^https:\/\/[a-z0-9.-]+$/.test(src));
}

export function validatePublishableKey(value) {
  const key = String(value || '');
  if (!PUBLISHABLE_KEY.test(key)) throw new Error('--publishable-key는 sb_publishable_ 공개 키여야 합니다(secret·service_role 키 금지).');
  return key;
}

export function validatePasswordResetUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error('--password-reset-url이 올바른 URL이 아닙니다.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('비밀번호 재설정 주소는 쿼리·자격 증명 없는 https 주소여야 합니다.');
  }
  return url.href;
}

export function validateApiBaseUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    throw new Error('--api-base-url이 올바른 URL이 아닙니다.');
  }
  if (url.protocol !== 'https:') throw new Error('API 주소는 https여야 합니다.');
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error('API 주소에는 경로·쿼리·자격 증명을 넣지 않습니다(origin만).');
  }
  if (!allowedApiOrigins().includes(url.origin)) {
    throw new Error(`주소 ${url.origin}가 CSP connect-src에 없습니다. index.html·_headers·check.mjs의 CSP를 먼저 함께 바꾸세요.`);
  }
  return url.origin;
}

export function renderConfig(apiBaseUrl, auth = {}) {
  return [
    '// build-pages.mjs가 배포 폴더에만 생성한 파일입니다. 저장소의 assets/config.js는 빈 값을 유지합니다.',
    'globalThis.CLASSTIME_ADMIN_CONFIG = {',
    `  apiBaseUrl: ${JSON.stringify(apiBaseUrl)},`,
    "  teacherReview: 'disabled',",
    `  authBaseUrl: ${JSON.stringify(auth.authBaseUrl || '')},`,
    `  publishableKey: ${JSON.stringify(auth.publishableKey || '')},`,
    `  passwordResetUrl: ${JSON.stringify(auth.passwordResetUrl || '')},`,
    '};',
    '',
  ].join('\n');
}

export function buildPages({ apiBaseUrl, authBaseUrl, publishableKey, passwordResetUrl, outDir }) {
  const origin = validateApiBaseUrl(apiBaseUrl);
  const auth = {
    authBaseUrl: validateApiBaseUrl(authBaseUrl),
    publishableKey: validatePublishableKey(publishableKey),
    passwordResetUrl: validatePasswordResetUrl(passwordResetUrl),
  };
  if (auth.authBaseUrl === origin) throw new Error('인증 주소와 API 주소가 같습니다.');
  const out = path.resolve(outDir);
  if (out === ROOT || ROOT.startsWith(out + path.sep)) throw new Error('출력 폴더가 소스 폴더를 덮어씁니다.');
  rmSync(out, { recursive: true, force: true });
  for (const rel of DEPLOY_FILES) {
    const dest = path.join(out, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(ROOT, rel), dest);
  }
  writeFileSync(path.join(out, 'assets/config.js'), renderConfig(origin, auth));
  const html = readFileSync(path.join(out, 'index.html'), 'utf8');
  if (/(href|src)="[^"]*teacher-(review|local)/.test(html)) {
    throw new Error('배포 index.html이 보류 중인 교사 승인 화면을 가리킵니다.');
  }
  return { out, origin, files: [...DEPLOY_FILES, 'assets/config.js'] };
}

function parseArgs(argv) {
  const args = { outDir: path.join(ROOT, 'dist') };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--api-base-url') args.apiBaseUrl = argv[++i];
    else if (argv[i] === '--auth-base-url') args.authBaseUrl = argv[++i];
    else if (argv[i] === '--publishable-key') args.publishableKey = argv[++i];
    else if (argv[i] === '--password-reset-url') args.passwordResetUrl = argv[++i];
    else if (argv[i] === '--out') args.outDir = argv[++i];
    else throw new Error(`알 수 없는 인자: ${argv[i]}`);
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = buildPages(parseArgs(process.argv.slice(2)));
    process.stdout.write(`배포 폴더 생성: ${result.out}\nAPI: ${result.origin}\n파일 ${result.files.length}개\n`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}

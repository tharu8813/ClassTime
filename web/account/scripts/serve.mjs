#!/usr/bin/env node
// 로컬 미리보기 서버. 127.0.0.1에서만 듣고, 기본은 Mock 모드(실제 계정·메일 없음).
//   node web/account/scripts/serve.mjs [--port 4178] [--live]
// --live는 assets/config.js를 그대로 쓴다(공개 키를 로컬에서 시험할 때만).
// 운영 호스팅에 줄 보안 헤더를 같이 붙여 미리보기에서도 같은 조건으로 확인한다.

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const live = args.includes('--live');
const portIndex = args.indexOf('--port');
const port = Number(portIndex >= 0 ? args[portIndex + 1] : process.env.PORT) || 4178;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self'; connect-src 'self' https://*.supabase.co https://*.workers.dev https://api-dev.class-time.app; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store',
});

const MOCK_CONFIG = `// 미리보기 서버가 만든 Mock 설정(디스크의 assets/config.js 대신 제공)
window.CLASSTIME_ACCOUNT_CONFIG = {
  mode: 'mock',
  supabaseUrl: '',
  supabasePublishableKey: '',
  siteUrl: '',
  minPasswordLength: 10,
  policyReady: false,
  features: { accountDeletion: 'mock' },
};
`;

async function resolveFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const target = path.resolve(ROOT, `.${decoded}`);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) return null;
  // 미리보기 서버 밖 파일(scripts/, tests/)은 내주지 않는다.
  const relative = path.relative(ROOT, target).split(path.sep)[0];
  if (['scripts', 'tests', 'docs', 'node_modules', 'package.json', 'README.md', '_headers'].includes(relative) || relative.startsWith('.')) return null;
  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      if (!decoded.endsWith('/')) return { redirect: `${decoded}/` };
      return { file: path.join(target, 'index.html') };
    }
    return { file: target };
  } catch {
    return null;
  }
}

export function createPreviewServer({ mock = true } = {}) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    // 요청 주소(질의 문자열의 token_hash 포함)는 기록하지 않는다.
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    if (mock && url.pathname === '/assets/config.js') {
      res.writeHead(200, { 'Content-Type': TYPES['.js'] }).end(MOCK_CONFIG);
      return;
    }
    const found = await resolveFile(url.pathname);
    if (found?.redirect) {
      res.writeHead(301, { Location: found.redirect + url.search + url.hash }).end();
      return;
    }
    if (!found) {
      res.writeHead(404, { 'Content-Type': TYPES['.html'] }).end('<!doctype html><html lang="ko"><title>404</title><p>페이지를 찾을 수 없습니다.</p>');
      return;
    }
    try {
      const body = await readFile(found.file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(found.file)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404).end();
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createPreviewServer({ mock: !live }).listen(port, '127.0.0.1', () => {
    process.stdout.write(`ClassTime 계정 페이지 미리보기: http://127.0.0.1:${port}/ (${live ? 'config.js 사용' : 'Mock 모드'})\n`);
  });
}

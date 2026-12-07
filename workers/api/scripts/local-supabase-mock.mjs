#!/usr/bin/env node
// Local stand-in for Supabase Auth JWKS + PostgREST, for checking `wrangler dev` without any remote call.
// Generates a throwaway ES256 key on every start (never a real key) and prints a signed test token.
//
//   node scripts/local-supabase-mock.mjs [port]          (default 54399)
//   then put the printed SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY in .dev.vars and run `npm run dev`.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, decodeJwt } from 'jose';

const port = Number(process.argv[2] ?? 54399);
const baseUrl = `http://127.0.0.1:${port}`;
const publishableKey = 'sb_publishable_local_mock';
const kid = `local-${randomUUID().slice(0, 8)}`;
const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' };
const userId = randomUUID();
const sessionId = randomUUID();

const now = Math.floor(Date.now() / 1000);
const token = await new SignJWT({ role: 'authenticated', session_id: sessionId, aal: 'aal1' })
  .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
  .setIssuer(`${baseUrl}/auth/v1`)
  .setAudience('authenticated')
  .setSubject(userId)
  .setIssuedAt(now)
  .setExpirationTime(now + 3600)
  .sign(privateKey);

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', baseUrl);
  if (url.pathname === '/auth/v1/.well-known/jwks.json') return send(res, 200, { keys: [jwk] });
  if (url.pathname.startsWith('/rest/v1/')) {
    if (req.headers.apikey !== publishableKey) return send(res, 401, { message: 'Invalid API key' });
    const auth = String(req.headers.authorization ?? '');
    let sub;
    try {
      sub = decodeJwt(auth.replace(/^Bearer /, '')).sub;
    } catch {
      return send(res, 401, { message: 'JWT invalid' });
    }
    // Same visibility as RLS: only the caller's own rows.
    if (url.pathname === '/rest/v1/profiles') {
      return send(res, 200, url.searchParams.get('id') === `eq.${sub}`
        ? [{ id: sub, display_name: '로컬 테스트', avatar_url: null, locale: 'ko-KR' }] : []);
    }
    if (url.pathname === '/rest/v1/user_roles') {
      return send(res, 200, url.searchParams.get('user_id') === `eq.${sub}` ? [{ role: 'student' }] : []);
    }
  }
  return send(res, 404, { message: 'not found' });
}).listen(port, '127.0.0.1', () => {
  console.log(`Local Supabase mock on ${baseUrl}`);
  console.log('Put these in workers/api/.dev.vars:');
  console.log(`SUPABASE_URL=${baseUrl}`);
  console.log(`SUPABASE_PUBLISHABLE_KEY=${publishableKey}`);
  console.log('RESEND_API_KEY=local-not-used');
  console.log(`Test access token (local key, expires in 1 h):\n${token}`);
});

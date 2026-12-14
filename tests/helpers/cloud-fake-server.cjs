'use strict';
// Fake Supabase Auth + ClassTime API Worker on 127.0.0.1 for tests/cloud-*.test.cjs.
// It only imitates the documented contract (AUTH_ARCHITECTURE.md 3, API_CONTRACT.md 1); it is not a
// statement that the real server paths are deployed. No real accounts, e-mail addresses or keys.
const http = require('node:http');
const crypto = require('node:crypto');

const PUBLISHABLE_KEY = 'sb_publishable_TESTONLYfakekey0000';
const USER = Object.freeze({ id: '11111111-2222-4333-8444-555555555555', email: 'student@example.test', password: 'correct horse battery' });

function b64(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function fakeJwt(claims) { return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.${crypto.randomBytes(16).toString('base64url')}`; }

async function startFakeCloud(options = {}) {
  const state = {
    expiresIn: 3600, expiresAt: undefined, omitExpiry: false,
    accessTokens: new Map(), // token -> { expired, userId }
    refreshTokens: new Set(), usedRefreshTokens: new Set(),
    calls: [], logouts: [], refreshCalls: 0, signInCalls: 0, meCalls: 0,
    signInResponse: null, refreshResponse: null, meResponse: null, compat: { minimumVersion: '2.0.0', recommendedVersion: '2.0.1', maintenance: false, upgradeRequired: false },
    delayMs: 0, hang: false, roles: ['student'], displayName: '테스트 학생',
    ...options
  };
  function issue(userId = USER.id) {
    const accessToken = fakeJwt({ sub: userId, role: 'authenticated', session_id: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 3600 });
    const refreshToken = `rt_${crypto.randomBytes(18).toString('hex')}`;
    state.accessTokens.set(accessToken, { expired: false, userId });
    state.refreshTokens.add(refreshToken);
    const body = { access_token: accessToken, token_type: 'bearer', refresh_token: refreshToken, user: { id: userId, email: USER.email } };
    if (!state.omitExpiry) {
      if (state.expiresIn !== undefined) body.expires_in = state.expiresIn;
      if (state.expiresAt !== undefined) body.expires_at = state.expiresAt;
    }
    return body;
  }
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
  };
  const apiError = (res, status, code, requestId, headers) => send(res, status, { error: { code, message: '테스트 오류', requestId } }, headers);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const call = { method: req.method, path: url.pathname, query: url.search, headers: { ...req.headers }, body: raw };
    state.calls.push(call);
    if (state.hang) return; // never answers: client timeout
    if (state.delayMs) await new Promise(resolve => setTimeout(resolve, state.delayMs));
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    if (url.pathname.startsWith('/auth/v1/')) {
      if (req.headers.apikey !== PUBLISHABLE_KEY) return send(res, 401, { message: 'Invalid API key' });
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
        state.signInCalls++;
        if (state.signInResponse) return send(res, state.signInResponse.status, state.signInResponse.body);
        if (body.email !== USER.email || body.password !== USER.password) return send(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        return send(res, 200, issue());
      }
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
        state.refreshCalls++;
        if (state.refreshResponse) return send(res, state.refreshResponse.status, state.refreshResponse.body);
        if (state.usedRefreshTokens.has(body.refresh_token)) return send(res, 400, { code: 400, error_code: 'refresh_token_already_used', msg: 'Invalid Refresh Token: Already Used' });
        if (!state.refreshTokens.has(body.refresh_token)) return send(res, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token: Refresh Token Not Found' });
        state.refreshTokens.delete(body.refresh_token); state.usedRefreshTokens.add(body.refresh_token); // rotation
        return send(res, 200, issue());
      }
      if (url.pathname === '/auth/v1/logout') {
        if (!bearer || !state.accessTokens.has(bearer)) return send(res, 401, { error_code: 'bad_jwt' });
        state.logouts.push(url.searchParams.get('scope'));
        if (url.searchParams.get('scope') === 'global') { state.refreshTokens.clear(); for (const value of state.accessTokens.values()) value.expired = true; }
        res.writeHead(204); return res.end();
      }
      return send(res, 404, { message: 'not found' });
    }
    const requestId = req.headers['x-request-id'];
    if (url.pathname === '/v1/client-compat') return send(res, 200, { data: state.compat });
    if (url.pathname === '/v1/me') {
      state.meCalls++;
      if (state.meResponse) return send(res, state.meResponse.status, state.meResponse.body, state.meResponse.headers);
      const token = state.accessTokens.get(bearer);
      if (!token) return apiError(res, 401, 'unauthorized', requestId);
      if (token.expired) return apiError(res, 401, 'token_expired', requestId);
      return send(res, 200, { data: { id: token.userId, displayName: state.displayName, avatarUrl: null, locale: 'ko-KR', roles: state.roles, revision: 1 } }, { 'X-Request-Id': requestId });
    }
    if (url.pathname === '/v1/me/entitlements') {
      const token = state.accessTokens.get(bearer);
      if (!token) return apiError(res, 401, 'unauthorized', requestId);
      if (token.expired) return apiError(res, 401, 'token_expired', requestId);
      return send(res, 200, { data: { billingAccountId: null, planCode: 'free', accessState: 'free', accessEnd: null, canWrite: true, features: [], limits: { storageBytes: 3 * 1024 ** 3, maxWorkspaces: null } } }, { 'X-Request-Id': requestId });
    }
    if (url.pathname === '/v1/me/web-sign-in-link' && req.method === 'POST') {
      const token = state.accessTokens.get(bearer);
      if (!token) return apiError(res, 401, 'unauthorized', requestId);
      state.webLinks = (state.webLinks || 0) + 1;
      if (state.webLinkResponse) return send(res, 200, { data: { url: state.webLinkResponse } });
      const page = /"page":"(profile|support)"/.exec(raw)?.[1] || 'profile';
      return send(res, 200, { data: { url: `${state.webSiteOrigin || 'https://account.example.test'}/account/auth/confirm/?token_hash=fakehash${state.webLinks}abcdef&type=magiclink&next=${page}` } });
    }
    if (url.pathname === '/v1/redirect') { res.writeHead(302, { Location: 'http://127.0.0.2/steal' }); return res.end(); }
    return apiError(res, 404, 'not_found', requestId);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    state, base,
    expireAll() { for (const value of state.accessTokens.values()) value.expired = true; },
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); })
  };
}

// safeStorage stand-in: reversible but never stores plain text.
function fakeSafeStorage({ available = true } = {}) {
  const box = { available, encrypt: 0, decrypt: 0 };
  return Object.assign(box, {
    isEncryptionAvailable: () => box.available,
    encryptString: text => { box.encrypt++; return Buffer.from(`ENC1:${Buffer.from(text, 'utf8').toString('base64').split('').reverse().join('')}`); },
    decryptString: buffer => {
      box.decrypt++;
      const text = buffer.toString('utf8');
      if (!text.startsWith('ENC1:')) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
      return Buffer.from(text.slice(5).split('').reverse().join(''), 'base64').toString('utf8');
    }
  });
}

module.exports = { startFakeCloud, fakeSafeStorage, PUBLISHABLE_KEY, USER, fakeJwt };

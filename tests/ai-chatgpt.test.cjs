'use strict';
// Sign in with ChatGPT (core/ai/chatgpt-auth.cjs, docs/AI_ASSIST.md): no network — fetch, browser and loopback are faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const chatgpt = require('../core/ai/chatgpt-auth.cjs');
const { createAiService } = require('../electron/ai-ipc.cjs');

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function idToken(claims, key = privateKey, kid = 'test-key') {
  const head = `${part({ alg: 'RS256', kid })}.${part(claims)}`;
  return `${head}.${crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`;
}
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

/** A fake auth.openai.com: JWKS plus a token endpoint that records what was posted. */
function fakeOpenAi({ scope = chatgpt.AUTH.scope, nonceFrom = () => null, clientId = 'oaiapp_test', sub = 'user-1', tokenStatus = 200, tokenBody } = {}) {
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (url === chatgpt.AUTH.jwks) return json({ keys: [jwk] });
    if (url === chatgpt.AUTH.token || url === chatgpt.AUTH.revoke) {
      const fields = Object.fromEntries(new URLSearchParams(String(options.body)));
      posts.push({ url, fields });
      if (url === chatgpt.AUTH.revoke) return json({});
      if (tokenStatus !== 200) return json(tokenBody || { error: 'invalid_grant' }, tokenStatus);
      return json({ access_token: `at-${posts.length}`, refresh_token: `rt-${posts.length}`, expires_in: 3600, scope,
        id_token: idToken({ iss: chatgpt.AUTH.issuer, aud: clientId, sub, email: 'teacher@example.com', exp: Math.floor(Date.now() / 1000) + 600, nonce: nonceFrom() }) });
    }
    throw new Error(`unexpected ${url}`);
  };
  return { fetchImpl, posts };
}

/** A fake loopback: the "browser" answers the authorize URL with whatever `reply` returns. */
function fakeBrowser(reply) {
  let deliver;
  const listen = async () => ({ port: 1455, result: new Promise(resolve => { deliver = resolve; }) });
  const openBrowser = async url => { deliver(reply(new URL(url).searchParams)); };
  return { listen, openBrowser };
}

test('ChatGPT 로그인 주소: PKCE S256, 127.0.0.1 루프백, 첫 등록은 dynamic_agent_client + 호스트 ID', () => {
  const { verifier, challenge } = chatgpt.pkce();
  assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'));
  const hostId = chatgpt.newHostId();
  assert.ok(chatgpt.validHostId(hostId));
  const first = new URL(chatgpt.authorizeUrl({ clientId: null, hostId, redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 's', nonce: 'n', challenge }));
  assert.equal(first.origin, 'https://auth.openai.com');
  const q = first.searchParams;
  assert.equal(q.get('client_id'), 'dynamic_agent_client');
  assert.equal(q.get('agent_name_hint'), 'ClassTime');
  assert.equal(q.get('ext_agent_host_id'), hostId);
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('resource'), 'https://api.openai.com/v1');
  assert.ok(q.get('scope').split(' ').includes('chatgpt.tokens.use.direct'));
  assert.ok(q.get('redirect_uri').startsWith('http://127.0.0.1:'), 'localhost가 아니라 127.0.0.1');
  const again = new URL(chatgpt.authorizeUrl({ clientId: 'oaiapp_saved', hostId, redirectUri: 'x', state: 's', nonce: 'n', challenge })).searchParams;
  assert.equal(again.get('client_id'), 'oaiapp_saved');
  assert.equal(again.get('agent_name_hint'), null);
});

test('ID 토큰: OpenAI 서명 키·발급자·대상·만료·nonce를 모두 확인한다', async () => {
  const { fetchImpl } = fakeOpenAi();
  const claims = { iss: chatgpt.AUTH.issuer, aud: 'oaiapp_test', sub: 'u', exp: Math.floor(Date.now() / 1000) + 60, nonce: 'n1' };
  const check = (token, nonce = 'n1') => chatgpt.verifyIdToken(token, { clientId: 'oaiapp_test', nonce, fetchImpl });
  assert.equal((await check(idToken(claims))).sub, 'u');
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(check(idToken(claims, other)), /서명이 올바르지/);
  await assert.rejects(check(idToken({ ...claims, aud: 'oaiapp_other' })), /다른 서비스/);
  await assert.rejects(check(idToken({ ...claims, iss: 'https://evil.example' })), /다른 서비스/);
  await assert.rejects(check(idToken({ ...claims, exp: 1 })), /만료/);
  await assert.rejects(check(idToken(claims), 'other'), /맞지 않습니다/);
  await assert.rejects(check('a.b'), /올바르지 않습니다/);
});

test('ChatGPT 로그인: 코드 교환 후 발급된 앱 ID를 쓰고, 상태값·동의 거부·요금제 권한을 확인한다', async () => {
  let nonce = null;
  const server = fakeOpenAi({ nonceFrom: () => nonce });
  const browser = fakeBrowser(q => { nonce = q.get('nonce'); return { code: 'c1', state: q.get('state'), client_id: 'oaiapp_test' }; });
  const result = await chatgpt.signIn({ hostId: chatgpt.newHostId(), openBrowser: browser.openBrowser, listen: browser.listen, fetchImpl: server.fetchImpl });
  assert.equal(result.clientId, 'oaiapp_test');
  assert.equal(result.planUsage, true);
  assert.equal(result.email, 'teacher@example.com');
  const exchange = server.posts[0].fields;
  assert.equal(exchange.grant_type, 'authorization_code');
  assert.equal(exchange.client_id, 'oaiapp_test');
  assert.equal(exchange.redirect_uri, 'http://127.0.0.1:1455/auth/callback');
  assert.equal(exchange.resource, 'https://api.openai.com/v1');
  assert.ok(exchange.code_verifier.length >= 43);
  const forged = fakeBrowser(() => ({ code: 'c1', state: 'forged', client_id: 'oaiapp_test' }));
  await assert.rejects(chatgpt.signIn({ hostId: chatgpt.newHostId(), openBrowser: forged.openBrowser, listen: forged.listen, fetchImpl: server.fetchImpl }), /맞지 않습니다/);
  const declined = fakeBrowser(() => ({ error: 'access_denied' }));
  await assert.rejects(chatgpt.signIn({ hostId: chatgpt.newHostId(), openBrowser: declined.openBrowser, listen: declined.listen, fetchImpl: server.fetchImpl }), /허용하지 않았습니다/);
  let n2 = null;
  const noPlan = fakeOpenAi({ scope: 'openid profile email offline_access', nonceFrom: () => n2 });
  const b2 = fakeBrowser(q => { n2 = q.get('nonce'); return { code: 'c', state: q.get('state'), client_id: 'oaiapp_test' }; });
  assert.equal((await chatgpt.signIn({ hostId: chatgpt.newHostId(), openBrowser: b2.openBrowser, listen: b2.listen, fetchImpl: noPlan.fetchImpl })).planUsage, false);
});

test('ChatGPT 토큰 갱신: 만료 5분 전부터 갱신하고 새 리프레시 토큰을 함께 저장하며, 거부되면 다시 로그인하게 한다', async () => {
  const record = { clientId: 'oaiapp_test', accessToken: 'old', refreshToken: 'rt-old', scope: chatgpt.AUTH.scope, expiresAt: Date.now() + 60 * 60 * 1000 };
  const server = fakeOpenAi();
  assert.equal(await chatgpt.freshToken(record, { fetchImpl: server.fetchImpl, save: async () => assert.fail('갱신하지 않아야 한다') }), record);
  let saved = null;
  const next = await chatgpt.freshToken({ ...record, expiresAt: Date.now() + 60 * 1000 }, { fetchImpl: server.fetchImpl, save: async value => { saved = value; } });
  assert.equal(next.refreshToken, 'rt-1'); assert.equal(saved.refreshToken, 'rt-1'); assert.equal(next.planUsage, true);
  assert.deepEqual(Object.keys(server.posts[0].fields).sort(), ['client_id', 'grant_type', 'refresh_token', 'resource'], 'scope는 보내지 않는다');
  const rejected = fakeOpenAi({ tokenStatus: 400, tokenBody: { error: 'invalid_grant' } });
  await assert.rejects(chatgpt.freshToken({ ...record, expiresAt: 0 }, { fetchImpl: rejected.fetchImpl, save: async () => {} }), error => error.relogin === true);
});

test('ChatGPT 요금제 요청: Responses API에 store:false·instructions로 보내고, 지원하지 않는 기능이면 빼고 다시 보낸다', async () => {
  const calls = [];
  // Raw stream events, including one the SDK's stream helper does not know (the ChatGPT plan sends such events).
  const client = { responses: { create: async body => { calls.push(body);
    if (calls.length === 1) throw Object.assign(new Error('unsupported'), { status: 400, code: 'subscription_sharing_unsupported_capability' });
    return (async function* () {
      yield { type: 'response.created', response: { model: body.model } };
      yield { type: 'unknown', data: {} };
      yield { type: 'response.output_text.delta', delta: '{"verdict":' };
      yield { type: 'response.output_text.delta', delta: '"ok","reason":"r"}' };
      yield { type: 'response.completed', response: { model: body.model, output: [{ type: 'message', content: [{ type: 'output_text', text: '{"verdict":"ok","reason":"r"}' }] }] } };
    })();
  } } };
  const schema = { type: 'object', properties: { verdict: { type: 'string' }, reason: { type: 'string' } }, required: ['verdict', 'reason'], additionalProperties: false };
  const result = await chatgpt.completeWithPlan({ accessToken: 't', model: 'gpt-5', effort: 'high', system: 'SYS', messages: [{ role: 'user', content: 'q' }], schema, client });
  assert.deepEqual(result.json, { verdict: 'ok', reason: 'r' });
  assert.equal(calls[0].store, false); assert.equal(calls[0].stream, true); assert.equal(calls[0].instructions, 'SYS'); assert.deepEqual(calls[0].reasoning, { effort: 'high' });
  assert.equal(calls[0].text.format.type, 'json_schema');
  assert.equal(calls[0].input.some(item => item.role === 'system'), false, 'system 역할 항목은 보내지 않는다');
  for (const banned of ['temperature', 'top_p', 'max_output_tokens', 'metadata', 'user', 'previous_response_id', 'background', 'truncation']) assert.equal(banned in calls[0], false, banned);
  assert.equal(calls[1].reasoning, undefined); assert.match(calls[1].instructions, /JSON 스키마/);
  assert.match(chatgpt.planError(429, { error: { code: 'subscription_sharing_usage_limit_exceeded' } }).message, /사용 한도/);
  assert.equal(chatgpt.planError(401, {}).relogin, true);
});

test('ChatGPT 연결 서비스: 요금제 권한이 없으면 저장하지 않고 철회하며, 토큰은 평문으로 디스크·화면에 남기지 않는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-chatgpt-'));
  const safeStorage = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text).reverse(), decryptString: buffer => Buffer.from(buffer).reverse().toString() };
  const revoked = [], sent = [];
  let planUsage = false;
  const plan = { ...chatgpt,
    signIn: async () => ({ clientId: 'oaiapp_test', accessToken: 'secret-access-token', refreshToken: 'secret-refresh-token', idToken: '', scope: '', expiresAt: Date.now() + 3600e3, sub: 'u1', email: 'me@example.com', name: '', planUsage }),
    revoke: async record => { revoked.push(record?.refreshToken); },
    listPlanModels: async () => [['gpt-5', 'GPT-5']],
    freshToken: async record => record,
    completeWithPlan: async request => { sent.push(request); return { text: 'hi', json: null, refused: false }; } };
  const service = createAiService({ userData: dir, safeStorage, role: 'teacher', plan });
  await assert.rejects(service.chatgptLogin(), /권한이 허용되지 않았습니다/);
  assert.deepEqual(revoked, ['secret-refresh-token']);
  assert.equal(service.status().providers.find(p => p.id === 'chatgpt').loggedIn, false);
  planUsage = true;
  const status = await service.chatgptLogin();
  const row = status.providers.find(p => p.id === 'chatgpt');
  assert.equal(row.loggedIn, true); assert.equal(row.account.email, 'me@example.com'); assert.equal(row.account.welcomed, false);
  assert.deepEqual(row.models, [['gpt-5', 'GPT-5']]);
  assert.equal(JSON.stringify(status).includes('secret-'), false, '토큰은 화면으로 보내지 않는다');
  assert.equal(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8').includes('secret-'), false, '토큰은 평문으로 저장하지 않는다');
  assert.equal((await service.markWelcomed()).providers.find(p => p.id === 'chatgpt').account.welcomed, true);
  await service.setPreferences({ provider: 'chatgpt' });
  const target = service.resolve();
  assert.deepEqual(target, { provider: 'chatgpt', model: 'gpt-5', effort: 'high', owner: 'teacher' });
  await service.run(target, { system: 's', messages: [] });
  assert.equal(sent[0].accessToken, 'secret-access-token');
  await service.logout({ provider: 'chatgpt' });
  assert.deepEqual(revoked, ['secret-refresh-token', 'secret-refresh-token'], '연결 해제 시 OpenAI에 토큰 철회를 요청한다');
  assert.throws(() => service.resolve(), /ChatGPT에 연결하지 않았습니다/);
});

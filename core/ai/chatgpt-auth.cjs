'use strict';
const { withUsage } = require('./model-contract.cjs');
const { protectRequest, redactCredentials } = require('./request-privacy.cjs');
// "Continue with ChatGPT" (docs/AI_ASSIST.md): OpenAI's official Sign in with ChatGPT with ChatGPT plan usage, as
// documented for open-source and locally hosted apps at https://developers.openai.com/siwc/token-sharing-open-source.
//
//   - Sign-in runs in the user's own system browser (OAuth 2.0 authorization code + PKCE S256) and comes back to a
//     loopback redirect http://127.0.0.1:<port>/auth/callback. ClassTime never sees the ChatGPT password or cookies.
//   - First registration uses client_id=dynamic_agent_client with this installation's ext_agent_host_id and
//     agent_name_hint; OpenAI returns an issued client ID (oaiapp_…) that is saved and reused for this account.
//   - The ID token is checked against OpenAI's JWKS (RS256, issuer, audience = issued client ID, expiry, nonce).
//     Plan usage is allowed only when the granted scopes include chatgpt.tokens.use.direct.
//   - Requests go to the public Responses API (https://api.openai.com/v1/responses) through the official OpenAI SDK,
//     with store:false and stream:true, the system text as `instructions` and the history in `input`.
//   - Access tokens last an hour; refresh is serialized and the rotating refresh token is replaced together.
const crypto = require('node:crypto');
const http = require('node:http');

const AUTH = Object.freeze({
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  revoke: 'https://auth.openai.com/api/accounts/oauth/revoke',
  jwks: 'https://auth.openai.com/.well-known/jwks.json',
  resource: 'https://api.openai.com/v1',
  models: 'https://api.openai.com/v1/models',
  usage: 'https://chatgpt.com/settings/usage',
  scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  planScope: 'chatgpt.tokens.use.direct',
  dynamicClient: 'dynamic_agent_client',
  appName: 'ClassTime',
  port: 1455, callbackPath: '/auth/callback'
});
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const RELOGIN = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

const b64url = buffer => Buffer.from(buffer).toString('base64url');
const fail = (message, extra = {}) => Object.assign(new Error(message), { classtime: true, ...extra });

/** A new opaque host ID for this installation (urn:uuid form, as the docs accept). */
const newHostId = () => `urn:uuid:${crypto.randomUUID()}`;
const validHostId = value => typeof value === 'string' && /^urn:uuid:[0-9a-f-]{36}$/i.test(value);

function pkce() {
  const verifier = b64url(crypto.randomBytes(48));
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) };
}

/** The authorize URL for the system browser. clientId: the saved issued ID, or null for first registration. */
function authorizeUrl({ clientId, hostId, redirectUri, state, nonce, challenge, idTokenHint }) {
  const params = new URLSearchParams({
    response_type: 'code', client_id: clientId || AUTH.dynamicClient, redirect_uri: redirectUri, scope: AUTH.scope,
    resource: AUTH.resource, state, nonce, code_challenge: challenge, code_challenge_method: 'S256', ext_agent_host_id: hostId
  });
  if (!clientId) params.set('agent_name_hint', AUTH.appName);
  if (idTokenHint) params.set('id_token_hint', idTokenHint);
  return `${AUTH.authorize}?${params}`;
}

/** Loopback listener on 127.0.0.1 (the documented port first, then any free port). Resolves with { port, result }. */
function listenForCallback({ signal, timeoutMs = SIGN_IN_TIMEOUT_MS, service = 'ChatGPT', port = AUTH.port } = {}) {
  return new Promise((resolveListen, rejectListen) => {
    let settle;
    const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    result.catch(() => {});
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname !== AUTH.callbackPath) { response.writeHead(404).end(); return; }
      const error = url.searchParams.get('error');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(`<!doctype html><meta charset="utf-8"><title>ClassTime</title><body style="font-family:'Segoe UI','Malgun Gothic',sans-serif;padding:40px">
<h2>${service} ${error ? '연결을 완료하지 못했습니다.' : '연결 요청을 받았습니다.'}</h2><p>이 창을 닫고 ClassTime으로 돌아가세요.</p></body>`);
      done(null, Object.fromEntries(url.searchParams));
    });
    const timer = setTimeout(() => done(fail(`${service} 로그인 시간이 지났습니다. 다시 시도하세요.`)), timeoutMs);
    const abort = () => done(fail(`${service} 로그인을 취소했습니다.`));
    signal?.addEventListener('abort', abort, { once: true });
    function done(error, value) {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      server.close(); server.closeAllConnections?.();
      if (error) settle.reject(error); else settle.resolve(value);
    }
    const listen = port => server.listen(port, '127.0.0.1');
    server.on('listening', () => resolveListen({ port: server.address().port, result }));
    server.on('error', error => {
      if (error.code === 'EADDRINUSE' && server.address() === null && !server.triedAny) { server.triedAny = true; listen(0); return; }
      clearTimeout(timer); rejectListen(error);
    });
    listen(port);
  });
}

async function postForm(fetchImpl, url, fields) {
  const response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(fields) });
  const text = await response.text();
  let body = {}; try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
  return { ok: response.ok, status: response.status, body };
}

const decodePart = part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
/** Checks an ID token's RS256 signature against OpenAI's JWKS and its iss / aud / exp / nonce. Returns the claims. */
async function verifyIdToken(idToken, { clientId, nonce, fetchImpl = fetch, now = Date.now() }) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw fail('ChatGPT 로그인 응답(ID 토큰)이 올바르지 않습니다.');
  let header, claims;
  try { header = decodePart(parts[0]); claims = decodePart(parts[1]); } catch { throw fail('ChatGPT 로그인 응답(ID 토큰)이 올바르지 않습니다.'); }
  if (header.alg !== 'RS256') throw fail('ChatGPT 로그인 응답의 서명 방식이 올바르지 않습니다.');
  const response = await fetchImpl(AUTH.jwks, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw fail('OpenAI 서명 키를 가져오지 못했습니다. 인터넷 연결을 확인하세요.');
  const jwk = (await response.json()).keys?.find(key => key.kid === header.kid && key.kty === 'RSA');
  if (!jwk) throw fail('ChatGPT 로그인 응답의 서명 키를 찾을 수 없습니다.');
  const valid = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
  if (!valid) throw fail('ChatGPT 로그인 응답의 서명이 올바르지 않습니다.');
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== AUTH.issuer || !audience.includes(clientId)) throw fail('다른 서비스에서 발급된 로그인 응답입니다.');
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 < now - 60_000) throw fail('ChatGPT 로그인 응답이 만료되었습니다. 다시 시도하세요.');
  if (claims.nonce !== nonce) throw fail('ChatGPT 로그인 응답이 이 요청과 맞지 않습니다. 다시 시도하세요.');
  if (typeof claims.sub !== 'string' || !claims.sub) throw fail('ChatGPT 계정 정보를 확인할 수 없습니다.');
  return claims;
}

function tokenRecord(body, previous = {}, now = Date.now()) {
  if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') throw fail('ChatGPT 토큰을 받지 못했습니다. 다시 로그인하세요.');
  return { ...previous, accessToken: body.access_token, refreshToken: body.refresh_token, idToken: body.id_token || previous.idToken || '',
    scope: typeof body.scope === 'string' ? body.scope : previous.scope || '', expiresAt: now + (Number(body.expires_in) || 3600) * 1000 };
}
const hasPlanScope = scope => String(scope || '').split(/[\s+]+/).includes(AUTH.planScope);

/**
 * The whole sign-in. `previous` is this person's saved record (its issued client ID is reused). Returns the new record
 * { clientId, accessToken, refreshToken, idToken, scope, expiresAt, sub, email, name, planUsage }.
 */
async function signIn({ hostId, previous = null, openBrowser, fetchImpl = fetch, signal, listen = listenForCallback }) {
  if (!validHostId(hostId)) throw fail('이 PC의 ChatGPT 연결 ID가 올바르지 않습니다.');
  const { port, result } = await listen({ signal });
  const redirectUri = `http://127.0.0.1:${port}${AUTH.callbackPath}`;
  const state = b64url(crypto.randomBytes(24)), nonce = b64url(crypto.randomBytes(24)), { verifier, challenge } = pkce();
  const savedClient = previous?.clientId && previous.clientId !== AUTH.dynamicClient ? previous.clientId : null;
  await openBrowser(authorizeUrl({ clientId: savedClient, hostId, redirectUri, state, nonce, challenge }));
  const callback = await result;
  if (callback.error) throw fail(callback.error === 'access_denied' ? 'ChatGPT 연결을 허용하지 않았습니다.' : `ChatGPT 로그인 오류: ${String(callback.error_description || callback.error).slice(0, 200)}`);
  if (!callback.code || callback.state !== state) throw fail('ChatGPT 로그인 응답이 이 요청과 맞지 않습니다. 다시 시도하세요.');
  // New registration: the issued client ID comes in the callback. Reauthorization may omit it; a different one is rejected.
  const clientId = savedClient ? savedClient : callback.client_id;
  if (!clientId || clientId === AUTH.dynamicClient) throw fail('OpenAI가 이 앱의 연결 ID를 발급하지 않았습니다. 다시 시도하세요.');
  if (savedClient && callback.client_id && callback.client_id !== savedClient) throw fail('ChatGPT 로그인 응답의 앱 ID가 맞지 않습니다.');
  const exchange = await postForm(fetchImpl, AUTH.token, { grant_type: 'authorization_code', client_id: clientId, code: callback.code, code_verifier: verifier, redirect_uri: redirectUri, resource: AUTH.resource });
  if (!exchange.ok) throw fail(`ChatGPT 로그인을 완료하지 못했습니다(${exchange.body.error || exchange.status}). 다시 시도하세요.`);
  const record = tokenRecord(exchange.body);
  const claims = await verifyIdToken(record.idToken, { clientId, nonce, fetchImpl });
  if (previous?.sub && previous.clientId === clientId && previous.sub !== claims.sub && savedClient) {
    // The same issued client ID belongs to one account registration; another account starts its own registration.
    throw fail('이전에 연결한 ChatGPT 계정과 다른 계정입니다. [연결 해제] 후 다시 연결하세요.');
  }
  return { clientId, ...record, sub: claims.sub, email: typeof claims.email === 'string' ? claims.email : '', name: typeof claims.name === 'string' ? claims.name : '',
    planUsage: hasPlanScope(record.scope) };
}

/** A fresh access token, refreshing when it is near expiry. Throws { relogin: true } when the user must sign in again. */
async function freshToken(record, { fetchImpl = fetch, now = Date.now(), save }) {
  if (record.expiresAt - REFRESH_MARGIN_MS > now) return record;
  const result = await postForm(fetchImpl, AUTH.token, { grant_type: 'refresh_token', client_id: record.clientId, refresh_token: record.refreshToken, resource: AUTH.resource });
  if (!result.ok) {
    const code = result.body.error;
    if (RELOGIN.has(code) || result.status === 400 || result.status === 401) throw fail('ChatGPT 로그인이 만료되었습니다. 앱 설정 > 클리오 AI에서 다시 연결하세요.', { relogin: true });
    throw fail(`ChatGPT 토큰을 갱신하지 못했습니다(${code || result.status}). 잠시 후 다시 시도하세요.`);
  }
  const next = tokenRecord(result.body, record, now);
  next.planUsage = hasPlanScope(next.scope);
  await save(next); // the rotating refresh token is replaced together with the access token
  return next;
}

async function revoke(record, { fetchImpl = fetch } = {}) {
  if (!record?.refreshToken || !record.clientId) return;
  await postForm(fetchImpl, AUTH.revoke, { token: record.refreshToken, token_type_hint: 'refresh_token', client_id: record.clientId }).catch(() => {});
}

/** Models the signed-in account may use: { models: [{ slug, display_name, visibility }] } filtered to visibility "list". */
async function listPlanModels(accessToken, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(AUTH.models, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
  if (!response.ok) throw planError(response.status, await response.json().catch(() => ({})));
  const body = await response.json();
  return (Array.isArray(body.models) ? body.models : []).filter(m => m?.visibility === 'list' && typeof m.slug === 'string').map(m => [m.slug, m.display_name || m.slug]);
}

const PLAN_ERRORS = {
  subscription_sharing_user_not_eligible: '이 ChatGPT 계정(요금제)은 다른 앱에서 ChatGPT 요금제를 쓸 수 없습니다.',
  subscription_sharing_usage_limit_exceeded: 'ChatGPT 요금제의 사용 한도에 도달했습니다. chatgpt.com의 사용량 설정을 확인하세요.',
  subscription_sharing_usage_unavailable: 'ChatGPT 요금제 사용이 일시적으로 불가능합니다. 잠시 후 다시 시도하세요.',
  subscription_sharing_unsupported_capability: '이 요청은 ChatGPT 요금제 연결에서 지원하지 않는 기능을 썼습니다.',
  subscription_sharing_route_not_supported: '이 연결 방식은 ChatGPT 요금제에서 지원하지 않습니다.',
  subscription_sharing_invalid_user: 'ChatGPT 로그인이 더 이상 유효하지 않습니다. 다시 연결하세요.',
  subscription_sharing_user_unavailable: 'ChatGPT 계정을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도하세요.',
  chatpass_v2_scope_not_authorized: 'ChatGPT 요금제 사용 권한이 없습니다. 다시 연결하고 [ChatGPT 요금제 사용]을 허용하세요.',
  chatpass_v2_invalid_authorization_context: 'ChatGPT 요금제 사용 권한이 없습니다. 다시 연결하세요.'
};
function planError(status, body = {}) {
  const rawCode = body?.error?.code || body?.code || body?.error;
  const code = typeof rawCode === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(rawCode) && redactCredentials(rawCode) === rawCode ? rawCode : null;
  const message = PLAN_ERRORS[code] || (status === 401 ? 'ChatGPT 로그인이 만료되었습니다. 다시 연결하세요.' : status === 429 ? 'ChatGPT 요금제의 사용 한도에 도달했습니다.' : `ChatGPT 요청 오류 (${code || status})`);
  return fail(message, { planCode: code || null, status, relogin: status === 401 || code === 'subscription_sharing_invalid_user' });
}

/**
 * One request on the ChatGPT plan through the Responses API (official OpenAI SDK, store:false, stream:true).
 * Effort and JSON schema are sent as reasoning.effort / text.format; if the plan route rejects them as an
 * unsupported capability, the request is sent once more without them (JSON then asked for in the instructions).
 */
async function completeWithPlan({ accessToken, model, effort, system, messages, schema, signal, client = null, onText = null, tools = null, maxTokens = 16000 }) {
  if (tools?.length || messages?.some(message => message.role === 'tool' || message.toolCalls?.length)) throw fail('ChatGPT 계정 연결에서는 Clio 네이티브 도구 호출이 지원되지 않습니다.', { code: 'UNSUPPORTED_TOOL_CALLING' });
  ({ system, messages } = protectRequest({ system, messages }));
  // The existing subscription-sharing contract intentionally omits max_output_tokens.
  // Validate the application's requested budget but do not claim a provider-side cap.
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 32000) throw fail('AI 출력 토큰 설정이 올바르지 않습니다.');
  signal?.throwIfAborted();
  let startedResponse = false;
  const sdk = client || new (require('openai').default)({ apiKey: accessToken, maxRetries: 0, timeout: 10 * 60 * 1000 });
  const input = messages.map(message => ({ role: message.role === 'assistant' ? 'assistant' : 'user', content: message.content }));
  // The raw event stream is read here instead of the SDK's responses.stream() helper: the ChatGPT plan route may send
  // event types the helper does not know, and the helper stops on any unknown event. Unknown events are skipped.
  const send = async extras => {
    const stream = await sdk.responses.create({ model, instructions: extras ? system : system + (schema ? `\n\n응답은 다음 JSON 스키마를 따르는 JSON 객체 하나로만 작성하세요(설명·코드 블록 없이):\n${JSON.stringify(schema)}` : ''),
      input, store: false, stream: true, ...(extras ? { reasoning: { effort }, ...(schema ? { text: { format: { type: 'json_schema', name: 'classtime_result', schema, strict: true } } } : {}) } : {}) }, { signal });
    let final = null, streamed = '';
    for await (const event of stream) {
      signal?.throwIfAborted();
      if (event?.type === 'response.output_text.delta') { startedResponse = true; streamed += event.delta || ''; if (typeof onText === 'function') onText(streamed); }
      else if (event?.type === 'response.output_item.added' || event?.type === 'response.reasoning_summary_text.delta') startedResponse = true;
      else if (event?.type === 'response.incomplete') throw fail('ChatGPT 응답이 완료되지 않았습니다. 요청을 나누어 주세요.');
      else if (event?.type === 'response.completed') { startedResponse = true; final = event.response || final; }
      else if (event?.type === 'response.failed') throw planError(400, { error: event.response?.error });
      else if (event?.type === 'error') throw planError(400, { error: { code: event.code || event.error?.code, message: event.message } });
    }
    signal?.throwIfAborted();
    if (!final) throw fail('ChatGPT 응답이 중간에 끊겼습니다. 다시 시도하세요.');
    if (final.status === 'incomplete' || final.incomplete_details) throw fail('ChatGPT 응답이 완료되지 않았습니다. 요청을 나누어 주세요.');
    const refused = (Array.isArray(final.output) ? final.output : []).some(item => item?.type === 'message' && (Array.isArray(item.content) ? item.content : []).some(part => part?.type === 'refusal'));
    return { model: final.model || model, output_text: outputText(final) || streamed, refused, usage: final.usage };
  };
  let response;
  try { response = await send(true); }
  catch (error) {
    const code = error?.code || error?.error?.code || error?.planCode;
    if (!startedResponse && !signal?.aborted && (code === 'subscription_sharing_unsupported_capability' || (error?.status === 400 && /reasoning|text\.format|json_schema|effort/i.test(String(error?.message))))) response = await send(false).catch(next => { throw normalize(next, accessToken); });
    else throw normalize(error, accessToken);
  }
  const text = response.output_text || '';
  if (response.refused) return withUsage({ text: '', json: null, model: response.model || model, refused: true }, response.usage);
  if (!text.trim()) throw fail('ChatGPT 응답 본문이 비어 있습니다.');
  if (!schema) return withUsage({ text, json: null, model: response.model || model, refused: false }, response.usage);
  try { return withUsage({ text, json: JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')), model: response.model || model, refused: false }, response.usage); }
  catch { throw fail('AI 응답을 읽을 수 없습니다. 다시 시도하세요.'); }
}
/** The text of a finished response: its message items' output_text parts (raw stream events have no output_text). */
function outputText(response) {
  if (typeof response?.output_text === 'string' && response.output_text) return response.output_text;
  return (Array.isArray(response?.output) ? response.output : []).filter(item => item?.type === 'message')
    .flatMap(item => Array.isArray(item.content) ? item.content : []).filter(part => part?.type === 'output_text').map(part => part.text || '').join('');
}
function normalize(error, secret) {
  if (error?.classtime) return error;
  if (error?.name === 'AbortError' || /abort/i.test(String(error?.message))) return fail('AI 요청을 취소했습니다.');
  if (Number.isInteger(error?.status)) return planError(error.status, { error: { code: error.code || error.error?.code } });
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(String(error?.message || error?.cause?.message))) return fail('ChatGPT에 연결할 수 없습니다. 인터넷 연결을 확인하세요.');
  const detail = String(error?.message || error);
  return fail(`ChatGPT 오류: ${redactCredentials(secret ? detail.split(secret).join('[인증 정보 숨김]') : detail).slice(0, 300)}`);
}

module.exports = { AUTH, newHostId, validHostId, pkce, authorizeUrl, listenForCallback, verifyIdToken, signIn, freshToken, revoke, listPlanModels, completeWithPlan, planError, hasPlanScope };

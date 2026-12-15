'use strict';
// Main-process client for the ClassTime API Worker (docs/backend/API_CONTRACT.md 1.4–1.6, 1.12).
// Every desktop → Worker call goes through request(): fixed base URL, /v1 paths only, X-Request-Id,
// ClassTime-Client, the access token from auth.cjs, timeouts, retries and contract error codes.
// Tokens never leave this module except in the Authorization header of a request to the base URL.
const { randomUUID } = require('node:crypto');
const { CloudError, STATUS_CODES, safeServerMessage } = require('./errors.cjs');

const DEFAULT_TIMEOUTS = Object.freeze({ connectMs: 10_000, totalMs: 30_000, uploadMs: 120_000 });
const RETRY_STATUS = new Set([429, 502, 503, 504]);
// fetch reports headers only after the whole body is sent, so an upload gets extra time for its size
// (slowest supported line: 50 KB/s). A flat 10 s aborted and restarted large uploads on slow connections.
const MIN_UPLOAD_BYTES_PER_MS = 50;
const MAX_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 65_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PATH = /^\/v1\/[A-Za-z0-9\-._~:/%]*(\?[A-Za-z0-9\-._~%=&]*)?$/;

// Logging: never headers, bodies or query strings. Anything token-shaped is masked anyway.
const TOKEN_TEXT = [
  [/(authorization\s*[:=]\s*)(bearer\s+)?[^\s,;"']+/gi, '$1[REDACTED]'],
  [/\bbearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]'],
  [/("?(?:access_token|refresh_token|accessToken|refreshToken|password|apikey)"?\s*[:=]\s*"?)[^"\s,&}]+/gi, '$1[REDACTED]'],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, '[REDACTED_JWT]'],
  [/\bsb_(publishable|secret)_[A-Za-z0-9_-]+/g, 'sb_$1_[REDACTED]']
];
function redactText(value) {
  let text = String(value ?? '');
  for (const [pattern, replacement] of TOKEN_TEXT) text = text.replace(pattern, replacement);
  return text;
}
function redactHeaders(headers = {}) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) out[key] = /^(authorization|apikey|cookie|set-cookie)$/i.test(key) ? '[REDACTED]' : redactText(value);
  return out;
}
function createCloudLogger(log = () => {}) {
  return message => { try { log(`[cloud] ${redactText(message)}`); } catch { /* logging never breaks a request */ } };
}

function clientHeader(role, version, platform = `${process.platform}-${process.arch}`) {
  const kind = role === 'teacher' ? 'editor' : 'student';
  const safeVersion = /^\d{1,4}\.\d{1,4}\.\d{1,4}/.exec(String(version || ''))?.[0] || '0.0.0';
  const safePlatform = String(platform).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40);
  return `${kind}/${safeVersion}${safePlatform ? ` (${safePlatform})` : ''}`;
}

function isAbort(error) { return error?.name === 'AbortError' || error?.code === 'ABORT_ERR'; }
function parseRetryAfter(value, now) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now()) : null;
}
async function readBody(response, signal) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new CloudError('invalid_response', { status: response.status });
  const text = await response.text();
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) throw new CloudError('invalid_response', { status: response.status });
  if (!text) return null;
  try { return JSON.parse(text); } catch { return undefined; }
}
function errorFromResponse(status, body, headers, now) {
  const error = body && typeof body === 'object' ? body.error : null;
  const code = typeof error?.code === 'string' && /^[a-z_]{1,64}$/.test(error.code) ? error.code : (STATUS_CODES[status] || (status >= 500 ? 'internal' : 'invalid_request'));
  const requestId = typeof error?.requestId === 'string' ? error.requestId.slice(0, 100) : headers?.get?.('x-request-id') || null;
  let details = null;
  if (Array.isArray(error?.details)) {
    details = error.details.slice(0, 20).filter(item => item && typeof item === 'object')
      .map(item => ({ field: String(item.field ?? '').slice(0, 100), issue: String(item.issue ?? '').slice(0, 100) }));
  } else if (error?.details && typeof error.details === 'object') {
    const safe = {};
    if (Number.isSafeInteger(error.details.currentRevision)) safe.currentRevision = error.details.currentRevision;
    if (typeof error.details.etag === 'string') safe.etag = error.details.etag.slice(0, 200);
    if (Object.keys(safe).length) details = safe;
  }
  return new CloudError(code, { status, message: safeServerMessage(error?.message) || undefined, requestId,
    details, retryAfterMs: parseRetryAfter(headers?.get?.('retry-after'), now) });
}

/**
 * auth: { getAccessToken({ minValidityMs }) → token | null, handleUnauthorized(token, code) → token | null }
 * status: { reportOnline(), reportOffline(code) } (optional)
 */
function createApiClient({ baseUrl, fetch: fetchImpl, role = 'student', version = '0.0.0', platform, auth = null, status = null,
  log = () => {}, timeouts = DEFAULT_TIMEOUTS, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  random = Math.random, now = Date.now, uuid = randomUUID } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetch is required');
  const logger = createCloudLogger(log);
  const header = clientHeader(role, version, platform);
  const limits = { ...DEFAULT_TIMEOUTS, ...timeouts };

  // One HTTP attempt with the contract's two timeouts: response headers within connectMs
  // (covers DNS, TCP/TLS, sending the body and the server starting to answer) and the whole exchange within totalMs.
  async function attempt(url, init, { totalMs, connectMs = limits.connectMs }) {
    const external = init.signal;
    if (external?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), connectMs);
    const totalTimer = setTimeout(() => controller.abort(), totalMs);
    const onExternal = () => controller.abort();
    external?.addEventListener?.('abort', onExternal, { once: true });
    try {
      let response;
      try { response = await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' }); }
      finally { clearTimeout(connectTimer); }
      const body = await readBody(response, controller.signal);
      return { response, body };
    } catch (error) {
      if (error instanceof CloudError) throw error;
      if (external?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });
      if (isAbort(error) || controller.signal.aborted) throw new CloudError('network_timeout');
      throw new CloudError('network_unavailable');
    } finally {
      clearTimeout(totalTimer);
      external?.removeEventListener?.('abort', onExternal);
    }
  }

  function captureRequestGuard(useAuth){
    const generation=useAuth?auth?.getLoginGeneration?.():undefined;
    return ()=>{
      if(useAuth&&auth?.getLoginGeneration?.()!==generation){
        // A concurrent request may already have terminated this exact login.
        // Preserve the established expiry/revocation contract, but never
        // retry or return data under a different login.
        const state=auth.publicState?.();
        const code=state?.reason?.code;
        if(auth.getLoginGeneration()===generation+1&&state?.signedIn===false&&
           ['session_expired','session_revoked'].includes(code))throw new CloudError(code,{status:401});
        throw new CloudError('sync_cancelled');
      }
    };
  }

  async function request(method, path, { body, auth: useAuth = true, idempotencyKey, ifMatch, signal, upload = false, retry = true } = {}) {
    if (!baseUrl) throw new CloudError('not_configured');
    const verb = String(method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(verb)) throw new TypeError('지원하지 않는 HTTP 메서드입니다.');
    // Relative /v1 paths only: an absolute URL or a path escape could send the token to another host.
    if (typeof path !== 'string' || !PATH.test(path) || path.includes('..') || path.includes('//')) throw new TypeError('API 경로가 올바르지 않습니다.');
    if (idempotencyKey !== undefined && !/^[0-9a-f-]{36}$/i.test(String(idempotencyKey))) throw new TypeError('Idempotency-Key는 UUID여야 합니다.');
    const url = `${baseUrl}${path}`;
    const requestId = uuid();
    // POST/PATCH change state: retried only when the server can recognise the repeat (API_CONTRACT 1.12).
    const retryable = retry && (['GET', 'PUT', 'DELETE'].includes(verb) || Boolean(idempotencyKey));
    const assertCurrent=captureRequestGuard(useAuth);
    let retries = 0, refreshed = false;
    for (;;) {
      assertCurrent();
      const headers = { Accept: 'application/json', 'X-Request-Id': requestId, 'ClassTime-Client': header };
      if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      if (ifMatch !== undefined) headers['If-Match'] = `"${String(ifMatch).replace(/"/g, '')}"`;
      let token = null;
      if (useAuth) {
        if (!auth) throw new CloudError('unauthorized');
        token = await auth.getAccessToken();
        assertCurrent();
        if (!token) throw new CloudError('unauthorized');
        headers.Authorization = `Bearer ${token}`;
      }
      const started = now();
      let result;
      try {
        result = await attempt(url, { method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body), signal },
          upload ? { totalMs: limits.uploadMs, connectMs: limits.uploadMs } : { totalMs: limits.totalMs });
      } catch (error) {
        assertCurrent();
        if (!(error instanceof CloudError)) throw error;
        logger(`${verb} ${path.split('?')[0]} ${error.code} ${now() - started}ms req=${requestId}`);
        if (['network_unavailable', 'network_timeout'].includes(error.code)) status?.reportOffline?.(error.code);
        if (retryable && retries < MAX_RETRIES && ['network_unavailable', 'network_timeout'].includes(error.code)) {
          await sleep(backoff(retries++)); continue;
        }
        error.requestId = error.requestId || requestId;
        throw error;
      }
      assertCurrent();
      const { response, body: data } = result;
      logger(`${verb} ${path.split('?')[0]} ${response.status} ${now() - started}ms req=${requestId}`);
      status?.reportOnline?.();
      assertCurrent();
      if (response.ok) {
        if (data === undefined) throw new CloudError('invalid_response', { status: response.status, requestId });
        return { status: response.status, requestId: response.headers?.get?.('x-request-id') || requestId,
          data: data && typeof data === 'object' && 'data' in data ? data.data : data,
          page: data && typeof data === 'object' && data.page ? data.page : null,
          etag: response.headers?.get?.('etag') || null };
      }
      const error = errorFromResponse(response.status, data, response.headers, now);
      // An expired or rejected access token: refresh once (shared with concurrent callers), then retry once.
      if (response.status === 401 && useAuth && auth && !refreshed && ['token_expired', 'unauthorized'].includes(error.code)) {
        refreshed = true;
        const next = await auth.handleUnauthorized(token, error.code);
        if (next) { assertCurrent(); continue; }
        throw new CloudError('session_expired', { status: 401, requestId: error.requestId });
      }
      if (response.status === 401 && useAuth && auth && error.code === 'session_revoked') await auth.handleUnauthorized(token, error.code);
      if (retryable && retries < MAX_RETRIES && RETRY_STATUS.has(response.status)) {
        const wait = error.retryAfterMs;
        if (wait !== null && wait > MAX_RETRY_AFTER_MS) throw error;
        await sleep(wait !== null ? wait : backoff(retries)); retries++; continue;
      }
      throw error;
    }
  }
  async function readBinaryBody(response, signal, { maxBytes, onProgress, assertCurrent }) {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) throw new CloudError('payload_too_large', { status: response.status });
    const total = Number.isFinite(declared) && declared >= 0 ? declared : null;
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks = [];
      let loaded = 0;
      try { for (;;) {
        assertCurrent();
        if (signal?.aborted) { try { await reader.cancel(); } catch {} throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }
        const { done, value } = await reader.read();
        assertCurrent();
        if (done) break;
        const chunk = Buffer.from(value);
        loaded += chunk.length;
        if (loaded > maxBytes) { try { await reader.cancel(); } catch {} throw new CloudError('payload_too_large', { status: response.status }); }
        chunks.push(chunk);
        onProgress?.({ loaded, total });
      }
      return Buffer.concat(chunks);
      } catch(error) { void reader.cancel().catch(()=>{}); throw error; } finally { reader.releaseLock(); }
    }
    const buf = Buffer.from(await response.arrayBuffer());
    assertCurrent();
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (buf.length > maxBytes) throw new CloudError('payload_too_large', { status: response.status });
    onProgress?.({ loaded: buf.length, total: total ?? buf.length });
    assertCurrent();
    return buf;
  }

  async function uploadBinary(path, body, { contentType = 'application/octet-stream', auth: useAuth = true, idempotencyKey, signal, onProgress, retry = true } = {}) {
    if (!baseUrl) throw new CloudError('not_configured');
    if (typeof path !== 'string' || !PATH.test(path) || path.includes('..') || path.includes('//')) throw new TypeError('API 경로가 올바르지 않습니다.');
    if (!Buffer.isBuffer(body) && !(body instanceof Uint8Array)) throw new TypeError('업로드 본문은 Buffer여야 합니다.');
    if (idempotencyKey !== undefined && !/^[0-9a-f-]{36}$/i.test(String(idempotencyKey))) throw new TypeError('Idempotency-Key는 UUID여야 합니다.');
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const url = `${baseUrl}${path}`;
    const requestId = uuid();
    const assertCurrent=captureRequestGuard(useAuth);
    let retries = 0, refreshed = false;
    for (;;) {
      assertCurrent();
      const headers = { Accept: 'application/json', 'Content-Type': contentType, 'X-Request-Id': requestId, 'ClassTime-Client': header };
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      let token = null;
      if (useAuth) {
        if (!auth) throw new CloudError('unauthorized');
        token = await auth.getAccessToken();
        assertCurrent();
        if (!token) throw new CloudError('unauthorized');
        headers.Authorization = `Bearer ${token}`;
      }
      const started = now();
      onProgress?.({ loaded: 0, total: payload.length });
      assertCurrent();
      let result;
      try {
        result = await attempt(url, { method: 'PUT', headers, body: payload, signal },
          { totalMs: limits.uploadMs, connectMs: Math.min(limits.uploadMs, limits.connectMs + payload.length / MIN_UPLOAD_BYTES_PER_MS) });
      } catch (error) {
        assertCurrent();
        if (!(error instanceof CloudError)) throw error;
        logger(`PUT ${path.split('?')[0]} ${error.code} ${now() - started}ms req=${requestId}`);
        if (['network_unavailable', 'network_timeout'].includes(error.code)) status?.reportOffline?.(error.code);
        if (retry && retries < MAX_RETRIES && ['network_unavailable', 'network_timeout'].includes(error.code)) {
          await sleep(backoff(retries++)); continue;
        }
        error.requestId = error.requestId || requestId;
        throw error;
      }
      assertCurrent();
      const { response, body: data } = result;
      logger(`PUT ${path.split('?')[0]} ${response.status} ${now() - started}ms req=${requestId}`);
      status?.reportOnline?.();
      assertCurrent();
      if (response.ok) {
        onProgress?.({ loaded: payload.length, total: payload.length });
        assertCurrent();
        if (data === undefined) throw new CloudError('invalid_response', { status: response.status, requestId });
        return { status: response.status, requestId: response.headers?.get?.('x-request-id') || requestId,
          data: data && typeof data === 'object' && 'data' in data ? data.data : data,
          etag: response.headers?.get?.('etag') || null };
      }
      const error = errorFromResponse(response.status, data, response.headers, now);
      if (response.status === 401 && useAuth && auth && !refreshed && ['token_expired', 'unauthorized'].includes(error.code)) {
        refreshed = true;
        const next = await auth.handleUnauthorized(token, error.code);
        if (next) { assertCurrent(); continue; }
        throw new CloudError('session_expired', { status: 401, requestId: error.requestId });
      }
      if (response.status === 401 && useAuth && auth && error.code === 'session_revoked') await auth.handleUnauthorized(token, error.code);
      if (retry && retries < MAX_RETRIES && RETRY_STATUS.has(response.status)) {
        const wait = error.retryAfterMs;
        if (wait !== null && wait > MAX_RETRY_AFTER_MS) throw error;
        await sleep(wait !== null ? wait : backoff(retries)); retries++; continue;
      }
      throw error;
    }
  }

  async function downloadBinary(path, { auth: useAuth = true, signal, onProgress, maxBytes = 25_000_000, retry = true } = {}) {
    if (!baseUrl) throw new CloudError('not_configured');
    if (typeof path !== 'string' || !PATH.test(path) || path.includes('..') || path.includes('//')) throw new TypeError('API 경로가 올바르지 않습니다.');
    const url = `${baseUrl}${path}`;
    const requestId = uuid();
    const assertCurrent=captureRequestGuard(useAuth);
    let retries = 0, refreshed = false;
    for (;;) {
      assertCurrent();
      const headers = { Accept: 'application/octet-stream, application/json', 'X-Request-Id': requestId, 'ClassTime-Client': header };
      let token = null;
      if (useAuth) {
        if (!auth) throw new CloudError('unauthorized');
        token = await auth.getAccessToken();
        assertCurrent();
        if (!token) throw new CloudError('unauthorized');
        headers.Authorization = `Bearer ${token}`;
      }
      const started = now();
      if (signal?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });
      const controller = new AbortController();
      const connectTimer = setTimeout(() => controller.abort(), limits.connectMs);
      const totalTimer = setTimeout(() => controller.abort(), limits.uploadMs);
      const onExternal = () => controller.abort();
      signal?.addEventListener?.('abort', onExternal, { once: true });
      let response;
      try {
        try { response = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal, redirect: 'error' }); }
        finally { clearTimeout(connectTimer); }
        assertCurrent();
        if (response.ok) {
          const buffer = await readBinaryBody(response, controller.signal, { maxBytes, onProgress, assertCurrent });
          assertCurrent();
          logger(`GET ${path.split('?')[0]} ${response.status} ${now() - started}ms req=${requestId}`);
          status?.reportOnline?.();
          assertCurrent();
          return {
            status: response.status,
            requestId: response.headers?.get?.('x-request-id') || requestId,
            buffer,
            etag: response.headers?.get?.('etag') || null,
            contentType: response.headers?.get?.('content-type') || 'application/octet-stream'
          };
        }
        const errBody = await readBody(response, controller.signal);
        assertCurrent();
        logger(`GET ${path.split('?')[0]} ${response.status} ${now() - started}ms req=${requestId}`);
        status?.reportOnline?.();
        assertCurrent();
        const error = errorFromResponse(response.status, errBody, response.headers, now);
        if (response.status === 401 && useAuth && auth && !refreshed && ['token_expired', 'unauthorized'].includes(error.code)) {
          refreshed = true;
          const next = await auth.handleUnauthorized(token, error.code);
          if (next) { assertCurrent(); continue; }
          throw new CloudError('session_expired', { status: 401, requestId: error.requestId });
        }
        if (response.status === 401 && useAuth && auth && error.code === 'session_revoked') await auth.handleUnauthorized(token, error.code);
        if (retry && retries < MAX_RETRIES && RETRY_STATUS.has(response.status)) {
          const wait = error.retryAfterMs;
          if (wait !== null && wait > MAX_RETRY_AFTER_MS) throw error;
          await sleep(wait !== null ? wait : backoff(retries)); retries++; continue;
        }
        throw error;
      } catch (error) {
        assertCurrent();
        if (error instanceof CloudError) {
          if (['network_unavailable', 'network_timeout'].includes(error.code)) status?.reportOffline?.(error.code);
          if (retry && retries < MAX_RETRIES && ['network_unavailable', 'network_timeout'].includes(error.code)) {
            await sleep(backoff(retries++)); continue;
          }
          error.requestId = error.requestId || requestId;
          throw error;
        }
        if (signal?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });
        const netErr = new CloudError(isAbort(error) || controller.signal.aborted ? 'network_timeout' : 'network_unavailable', { requestId });
        logger(`GET ${path.split('?')[0]} ${netErr.code} ${now() - started}ms req=${requestId}`);
        status?.reportOffline?.(netErr.code);
        if (retry && retries < MAX_RETRIES) { await sleep(backoff(retries++)); continue; }
        throw netErr;
      } finally {
        controller.abort(); // release any unconsumed response after invalidation
        clearTimeout(totalTimer);
        signal?.removeEventListener?.('abort', onExternal);
      }
    }
  }

  // 1, 2, 4 s plus up to 30 % jitter.
  function backoff(n) { const base = 1000 * 2 ** n; return Math.round(base + base * 0.3 * random()); }
  return { request, uploadBinary, downloadBinary, clientHeader: header, get: (path, options) => request('GET', path, options) };
}

module.exports = { createApiClient, clientHeader, redactText, redactHeaders, createCloudLogger, DEFAULT_TIMEOUTS, MAX_RETRIES, errorFromResponse, readBody, parseRetryAfter };

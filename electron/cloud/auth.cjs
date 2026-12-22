'use strict';
// ClassTime online account in the main process (docs/backend/AUTH_ARCHITECTURE.md 3, ADR-0004).
// - Sign-in, refresh and sign-out call Supabase Auth REST directly with the publishable key only.
// - The access token stays in memory; its lifetime comes from the server response (expires_in, then
//   expires_at, then the token's own exp claim). No fixed lifetime is assumed.
// - Refresh tokens rotate: every new one is stored (encrypted) before it is used.
// - One refresh at a time. Concurrent callers and concurrent 401 responses share it.
// - Offline keeps the session; a rejected refresh token signs this PC out and asks to sign in again.
// - The renderer only ever receives publicState(): no token, no user id.
// This module is separate from the .classtime file sign-in (name + PIN/password), which is unchanged.
const { CloudError, safeServerMessage } = require('./errors.cjs');
const { createCloudLogger } = require('./api-client.cjs');
const { decodeJwtPayload } = require('./config.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = new Set(['student', 'teacher', 'admin']);
const DEFAULTS = Object.freeze({ timeoutMs: 15_000, refreshMarginMs: 60_000 });
const SESSION_CHECK_INTERVAL_MS = 60_000;

function validateCredentials(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new CloudError('invalid_request', { message: '이메일과 비밀번호를 입력하세요.' });
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!email || !password) throw new CloudError('invalid_request', { message: '이메일과 비밀번호를 입력하세요.' });
  if (email.length > 254 || !/^[^\s@\u0000-\u001f]+@[^\s@\u0000-\u001f]+$/.test(email)) throw new CloudError('invalid_request', { message: '이메일 주소 형식이 올바르지 않습니다.' });
  if (password.length > 1024) throw new CloudError('invalid_request', { message: '비밀번호가 너무 깁니다.' });
  return { email, password };
}

// Supabase Auth answers either { error_code, msg } (current) or { error, error_description } (legacy).
function mapAuthError(status, body, { refreshing = false } = {}) {
  const raw = String(body?.error_code || (typeof body?.code === 'string' ? body.code : '') || body?.error || '').toLowerCase();
  const text = String(body?.msg || body?.error_description || body?.message || '');
  if (status === 429 || /rate_limit/.test(raw)) return new CloudError('rate_limited', { status });
  if (status >= 500) return new CloudError('upstream_unavailable', { status });
  if (refreshing) return new CloudError('session_expired', { status });
  if (raw === 'email_not_confirmed' || /email not confirmed/i.test(text)) return new CloudError('email_not_confirmed', { status });
  if (raw === 'user_banned') return new CloudError('account_unavailable', { status });
  if (['invalid_credentials', 'invalid_grant', 'user_not_found'].includes(raw) || /invalid login credentials/i.test(text)) return new CloudError('invalid_credentials', { status });
  if (status >= 400 && status < 500) return new CloudError('auth_failed', { status, message: undefined });
  return new CloudError('invalid_response', { status });
}

// The server decides the lifetime. expires_in is relative, so a wrong PC clock does not matter.
function tokenExpiry(body, startedAt, now) {
  const expiresIn = Number(body?.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0) return startedAt + expiresIn * 1000;
  const expiresAt = Number(body?.expires_at);
  if (Number.isFinite(expiresAt) && expiresAt * 1000 > now()) return expiresAt * 1000;
  const exp = Number(decodeJwtPayload(body?.access_token)?.exp);
  if (Number.isFinite(exp) && exp * 1000 > now()) return exp * 1000;
  throw new CloudError('invalid_response');
}
function parseTokenResponse(body, startedAt, now) {
  if (!body || typeof body !== 'object' || typeof body.access_token !== 'string' || !body.access_token
      || typeof body.refresh_token !== 'string' || !body.refresh_token || !UUID.test(body.user?.id || '')) throw new CloudError('invalid_response');
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: tokenExpiry(body, startedAt, now),
    userId: body.user.id, email: typeof body.user.email === 'string' ? body.user.email.slice(0, 254) : '' };
}
function parseProfile(data) {
  if (!data || typeof data !== 'object') throw new CloudError('invalid_response');
  const displayName = typeof data.displayName === 'string' ? data.displayName.replace(/[\u0000-\u001f]/g, '').slice(0, 100) : '';
  const roles = Array.isArray(data.roles) ? [...new Set(data.roles.filter(role => ROLES.has(role)))] : [];
  return { displayName, roles, locale: typeof data.locale === 'string' ? data.locale.slice(0, 35) : 'ko-KR' };
}

function createCloudAuth({ config, fetch: fetchImpl, store, status = null, api = null, log = () => {}, now = Date.now,
  timeoutMs = DEFAULTS.timeoutMs, refreshMarginMs = DEFAULTS.refreshMarginMs, onChange = () => {} } = {}) {
  const logger = createCloudLogger(log);
  let session = null;            // { userId, email, accessToken, expiresAt, refreshToken }
  let remembered = false, profile = null, profileStatus = null, reason = null;
  let refreshing = null, signingIn = null, epoch = 0, loginGeneration = 0;
  let apiClient = api;
  const changed = () => { try { onChange(publicState()); } catch { /* a closed window must not break auth */ } };

  async function authPost(path, { body, token } = {}) {
    if (!config?.authConfigured) throw new CloudError('not_configured');
    if (status?.systemOffline?.()) { status.reportOffline?.('network_unavailable'); throw new CloudError('network_unavailable'); }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = now();
    const headers = { apikey: config.publishableKey, 'Content-Type': 'application/json;charset=UTF-8', Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const response = await fetchImpl(`${config.supabaseUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}), signal: controller.signal, redirect: 'error' });
      const text = await response.text();
      let json = null;
      if (text) { try { json = JSON.parse(text); } catch { json = undefined; } }
      status?.reportOnline?.();
      logger(`POST ${path.split('?')[0]} ${response.status} ${now() - started}ms`);
      return { status: response.status, ok: response.ok, body: json, started };
    } catch (error) {
      const code = controller.signal.aborted ? 'network_timeout' : 'network_unavailable';
      logger(`POST ${path.split('?')[0]} ${code} ${now() - started}ms`);
      status?.reportOffline?.(code);
      throw new CloudError(code);
    } finally { clearTimeout(timer); }
  }

  async function remember(next) {
    try { remembered = await store.save({ userId: next.userId, refreshToken: next.refreshToken, email: next.email }); }
    catch (error) { remembered = false; logger(`세션 저장 실패: ${error.code || error.name}`); }
  }
  async function dropSession(code) {
    epoch++;loginGeneration++;
    session = null; profile = null; profileStatus = null; remembered = false;
    reason = code ? { code, message: new CloudError(code).message } : null;
    await store.clear();
    changed();
  }

  async function signIn(payload) {
    const credentials = validateCredentials(payload);
    if (!config?.authConfigured) throw new CloudError('not_configured');
    if (signingIn) throw new CloudError('busy');
    const myEpoch = ++epoch; // an older refresh finishing now must not replace this sign-in
    loginGeneration++;
    signingIn = (async () => {
      const result = await authPost('/auth/v1/token?grant_type=password', { body: credentials });
      if (!result.ok) {
        const error = mapAuthError(result.status, result.body);
        logger(`로그인 실패 ${error.code}`);
        throw error;
      }
      const next = parseTokenResponse(result.body, result.started, now);
      if (myEpoch !== epoch) throw new CloudError('busy');
      const previousUser = session?.userId;
      session = next;loginGeneration++; reason = null; profile = null; profileStatus = null;
      if (previousUser && previousUser !== next.userId) logger('다른 계정으로 로그인');
      await remember(next);
      logger(`로그인 완료 (기억: ${remembered ? '예' : '아니오'})`);
      changed();
      void loadProfile();
      return publicState();
    })();
    try { return await signingIn; } finally { signingIn = null; }
  }

  // Exchanges the stored refresh token. Shared by every concurrent caller.
  function refresh() {
    if (refreshing) return refreshing;
    if (!session) return Promise.reject(new CloudError('unauthorized'));
    const current = session, myEpoch = epoch;
    refreshing = (async () => {
      try {
        const result = await authPost('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: current.refreshToken } });
        if (myEpoch !== epoch || session !== current) {
          // Signed out or signed in again meanwhile: never resurrect the old session.
          if (session && session.expiresAt - now() > refreshMarginMs) return session.accessToken;
          throw new CloudError('session_expired');
        }
        if (!result.ok) {
          const error = mapAuthError(result.status, result.body, { refreshing: true });
          if (error.code === 'session_expired') { logger('저장된 로그인이 더 이상 유효하지 않습니다.'); await dropSession('session_expired'); }
          throw error;
        }
        const next = parseTokenResponse(result.body, result.started, now);
        if (next.userId !== current.userId) { await dropSession('session_expired'); throw new CloudError('session_expired'); }
        session = { ...next, email: next.email || current.email };
        await remember(session); // rotation: the old refresh token is no longer valid
        changed();
        return session.accessToken;
      } finally { refreshing = null; }
    })();
    return refreshing;
  }

  async function getAccessToken() {
    if (!session) return null;
    if (session.accessToken && session.expiresAt - now() > refreshMarginMs) return session.accessToken;
    // Offline: wait. An expired token is never sent and the session is kept.
    if (status?.systemOffline?.()) throw new CloudError('network_unavailable');
    return refresh();
  }

  async function handleUnauthorized(tokenUsed, code) {
    if (!session) return null;
    if (code === 'session_revoked') { await dropSession('session_revoked'); return null; }
    if (refreshing) return refreshing.catch(error => { if (error.code === 'session_expired') return null; throw error; });
    if (session.accessToken && session.accessToken !== tokenUsed && session.expiresAt - now() > refreshMarginMs) return session.accessToken;
    session = { ...session, expiresAt: 0 };
    return refresh().catch(error => { if (error.code === 'session_expired') return null; throw error; });
  }

  async function signOut({ scope = 'local' } = {}) {
    if (!['local', 'global'].includes(scope)) throw new CloudError('invalid_request');
    if (!session) { reason = null; await store.clear(); changed(); return { ok: true, remote: 'skipped' }; }
    let token = session.accessToken && session.expiresAt > now() ? session.accessToken : null;
    if (!token && scope === 'global') { try { token = await getAccessToken(); } catch { token = null; } }
    // Local sign-out always happens first, even if the server cannot be reached.
    await dropSession(null);
    if (!token) return { ok: true, remote: scope === 'global' ? 'failed' : 'skipped' };
    try {
      const result = await authPost(`/auth/v1/logout?scope=${scope}`, { token });
      return { ok: true, remote: result.ok || result.status === 401 || result.status === 404 ? 'done' : 'failed' };
    } catch { return { ok: true, remote: 'failed' }; }
  }

  // quiet: a background re-check keeps the shown profile instead of flashing "불러오는 중…".
  async function loadProfile({ quiet = false } = {}) {
    if (!session) return null;
    if (!apiClient || !config?.apiConfigured) { profileStatus = 'unavailable'; changed(); return null; }
    const owner = session;
    if (!quiet || profileStatus !== 'loaded') { profileStatus = 'loading'; changed(); }
    try {
      const result = await apiClient.request('GET', '/v1/me');
      if (!session || session.userId !== owner.userId) return null;
      profile = parseProfile(result.data); profileStatus = 'loaded';
    } catch (error) {
      if (!session || session.userId !== owner.userId) return null;
      if (quiet && profile) { logger(`프로필 재확인 보류: ${error?.code || error?.name}`); return profile; }
      profileStatus = ['network_unavailable', 'network_timeout'].includes(error?.code) ? 'offline' : 'error';
      logger(`프로필을 불러오지 못했습니다: ${error?.code || error?.name}`);
    }
    changed();
    return profile;
  }

  // Start-up: read the remembered session from disk only. Network work runs later in the background.
  async function restore() {
    if (!config?.authConfigured) return publicState(); // the file stays for a build that has the account configured
    const saved = await store.load();
    if (!saved || session) return publicState();
    session = { userId: saved.userId, email: saved.email, refreshToken: saved.refreshToken, accessToken: null, expiresAt: 0 };
    loginGeneration++;
    remembered = true; reason = null;
    changed();
    return publicState();
  }
  // Asked when a window comes back to the front: has this session been ended elsewhere (sign-out on all devices,
  // password change, suspended account)? GET /v1/me checks the live session, so a dead one answers 401
  // session_revoked and the API client signs this PC out (handleUnauthorized). At most once per minInterval;
  // nothing is sent while offline or signed out. A refresh rejected by Auth also signs out (session_expired).
  let lastSessionCheck = -Infinity;
  async function checkSession({ minIntervalMs = SESSION_CHECK_INTERVAL_MS } = {}) {
    if (!session || !config?.authConfigured || signingIn) return publicState();
    if (status?.systemOffline?.()) return publicState();
    if (now() - lastSessionCheck < minIntervalMs) return publicState();
    lastSessionCheck = now();
    try { await getAccessToken(); if (session) await loadProfile({ quiet: true }); }
    catch (error) { logger(`세션 재확인 보류: ${error?.code || error?.name}`); }
    return publicState();
  }
  async function verifyInBackground() {
    if (!session || !config?.authConfigured) return publicState();
    try { await getAccessToken(); await loadProfile(); }
    catch (error) { logger(`로그인 확인 보류: ${error?.code || error?.name}`); }
    return publicState();
  }

  function publicState() {
    const signedIn = Boolean(session);
    return {
      configured: Boolean(config?.authConfigured),
      apiConfigured: Boolean(config?.apiConfigured),
      webConfigured: Boolean(config?.webConfigured),
      signedIn,
      loginGeneration,
      email: signedIn ? session.email || '' : '',
      displayName: signedIn ? profile?.displayName || '' : '',
      roles: signedIn ? [...(profile?.roles || [])] : [],
      entitlementsSummary: null, // GET /v1/me/entitlements is planned (Phase 3)
      verified: signedIn && Boolean(session.accessToken) && session.expiresAt > now(),
      profileStatus: signedIn ? profileStatus : null,
      remembered: signedIn && remembered,
      rememberAvailable: store.canPersist(),
      reason: reason ? { ...reason } : null
    };
  }

  // Main-process-only review capability: one already verified, unexpired
  // access token, bound to this login generation. Never refresh or retry a
  // rejected token with a different session. Never expose this through IPC.
  function captureReviewSession() {
    if (!session?.accessToken || signingIn || refreshing || session.expiresAt <= now()) return null;
    const captured = session, generation = epoch;
    const isCurrent = () => epoch === generation && session === captured &&
      !signingIn && !refreshing && captured.expiresAt > now();
    return Object.freeze({
      isCurrent,
      async getAccessToken() {
        if (!isCurrent()) throw new CloudError('sync_cancelled');
        return captured.accessToken;
      },
      async handleUnauthorized() { return null; }
    });
  }

  return { signIn, signOut, refresh, getAccessToken, handleUnauthorized, restore, verifyInBackground, checkSession, loadProfile, publicState,
    getAccountId: () => session?.userId || null,
    captureReviewSession,
    getLoginGeneration: () => loginGeneration,
    setApi: client => { apiClient = client; } };
}

module.exports = { createCloudAuth, validateCredentials, mapAuthError, parseTokenResponse, tokenExpiry, parseProfile, safeServerMessage };

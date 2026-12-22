'use strict';
// cloud:* IPC (docs/backend/AUTH_ARCHITECTURE.md 8). Registered on the guarded ipcMain from
// electron/ipc-security.cjs, so only the app's own top-level Student/Editor page may call them:
// the teacher preview window and the AI tutor window are refused there. Responses never contain
// tokens, the user id or raw errors, and sign-in arguments are never logged.
const { createServiceNotices } = require('./service-notices.cjs');
const { createApiClient } = require('./api-client.cjs');
const { createCloudAuth } = require('./auth.cjs');
const { createSessionStore } = require('./session-store.cjs');
const { createCloudStatus } = require('./status.cjs');
const { safeResolveCloudConfig } = require('./config.cjs');
const { CloudError, toPublicError } = require('./errors.cjs');

// Pages of the ClassTime web account site (Phase 2B) the apps may open. Nothing else.
// Relative to the configured web root, so a path prefix in the root is kept.
// Paths in the ClassTime website (scripts/build-web-site.cjs): the homepage at the root and the account pages
// under account/. 계정 관리 opens the profile page. Always with the trailing slash.
const WEB_PAGES = Object.freeze({ signup: 'account/signup/', recover: 'account/recover/', account: 'account/profile/', support: 'account/support/' });
// Pages that open already signed in when the app has a session (one-time link, POST /v1/me/web-sign-in-link).
const SIGNED_IN_WEB_PAGES = Object.freeze({ account: 'profile', support: 'support' });
const WEB_SIGN_IN_PATH = '/account/auth/confirm/';

/**
 * Asks the server for a one-time sign-in link to the configured website. Returns null (open the plain page) when
 * signed out, offline, or the link does not point at the configured site's confirm page: the token never goes
 * to another origin, and it is never logged.
 */
async function webSignInLink(services, page, base) {
  const web = SIGNED_IN_WEB_PAGES[page];
  if (!web || !services.api || !services.auth.publicState().signedIn) return null;
  try {
    const result = await services.api.request('POST', '/v1/me/web-sign-in-link', { body: { page: web }, retry: false });
    const url = new URL(String(result?.data?.data?.url ?? result?.data?.url ?? ''));
    const ok = url.protocol === base.protocol && url.origin === base.origin && url.pathname === WEB_SIGN_IN_PATH
      && url.searchParams.get('type') === 'magiclink' && url.searchParams.get('next') === web && !url.username && !url.password && !url.hash;
    return ok ? url : null;
  } catch {
    return null;
  }
}
const CHANNELS = Object.freeze(['cloud:auth-state', 'cloud:auth-check', 'cloud:auth-sign-in', 'cloud:auth-sign-out', 'cloud:auth-open-web', 'cloud:status', 'cloud:entitlements', 'cloud:service-notices']);
const STATUS_CHECK_INTERVAL_MS = 10_000;

function createCloudServices({ role, version, packaged, userData, safeStorage, fetch, isOnline, env = process.env, log = () => {}, notify = () => {}, onServiceNotice = () => {}, now = Date.now }) {
  const config = safeResolveCloudConfig({ packaged, env }, log);
  const store = createSessionStore({ userData, safeStorage, log });
  let auth = null;
  const emit = () => { if (auth) { try { notify({ account: auth.publicState(), status: status.snapshot() }); } catch { /* ignore */ } } };
  const status = createCloudStatus({ config, isOnline, now, onChange: emit, log });
  auth = createCloudAuth({ config, fetch, store, status, log, now, onChange: emit });
  const api = config.apiConfigured
    ? createApiClient({ baseUrl: config.apiBaseUrl, fetch, role, version, auth, status, log, now })
    : null;
  auth.setApi(api);
  const notices = createServiceNotices({ api, role, userData, notify: onServiceNotice, log, now });
  let lastCheck = 0;
  return {
    config, auth, status, api, store, notices,
    // Disk only; the network check runs in the background after the window has loaded.
    async start() { await auth.restore(); setTimeout(() => { void auth.verifyInBackground(); }, 0); return auth.publicState(); },
    // Snapshot only unless the account panel asks for a check (at most once per 10 s): no start-up traffic.
    async checkStatus({ check = false } = {}) {
      if (check && now() - lastCheck > STATUS_CHECK_INTERVAL_MS) { lastCheck = now(); await status.check(api); }
      return status.snapshot();
    }
  };
}

const plainObject = value => value === undefined || value === null || (typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);
const failure = error => ({ ok: false, error: toPublicError(error) });

function registerCloudHandlers(ipc, { services, shell }) {
  const { auth, config } = services;
  ipc.handle('cloud:auth-state', () => auth.publicState());
  // A window came back to the front: re-check that this session was not ended on another device (throttled in auth).
  ipc.handle('cloud:auth-check', async () => {
    try { return await auth.checkSession(); } catch { return auth.publicState(); }
  });
  ipc.handle('cloud:service-notices', async (_event, payload) => {
    if (!plainObject(payload)) throw new Error('잘못된 요청입니다.');
    return services.notices.list({ force: payload?.force === true });
  });
  ipc.handle('cloud:status', async (_event, payload) => {
    if (!plainObject(payload)) throw new Error('잘못된 요청입니다.');
    return services.checkStatus({ check: payload?.check === true });
  });
  ipc.handle('cloud:auth-sign-in', async (_event, payload) => {
    try {
      if (!plainObject(payload) || !payload || Object.keys(payload).some(key => !['email', 'password'].includes(key))) throw new CloudError('invalid_request');
      return { ok: true, account: await auth.signIn({ email: payload.email, password: payload.password }) };
    } catch (error) { return failure(error); }
  });
  ipc.handle('cloud:auth-sign-out', async (_event, payload) => {
    try {
      if (!plainObject(payload)) throw new CloudError('invalid_request');
      const scope = payload?.scope ?? 'local';
      const result = await auth.signOut({ scope });
      return { ok: true, remote: result.remote, account: auth.publicState() };
    } catch (error) { return failure(error); }
  });
  ipc.handle('cloud:auth-open-web', async (_event, payload) => {
    try {
      const page = plainObject(payload) ? payload?.page : null;
      if (typeof page !== 'string' || !Object.hasOwn(WEB_PAGES, page)) throw new CloudError('invalid_request');
      if (!config.webConfigured) throw new CloudError('not_configured', { message: '계정 웹페이지가 아직 준비되지 않았습니다.' });
      const target = new URL(WEB_PAGES[page], `${config.webAccountUrl}/`);
      const base = new URL(`${config.webAccountUrl}/`);
      if (target.origin !== base.origin) throw new CloudError('invalid_request');
      const signedIn = await webSignInLink(services, page, base);
      await shell.openExternal((signedIn ?? target).href);
      return { ok: true, signedIn: Boolean(signedIn) };
    } catch (error) { return failure(error); }
  });
  ipc.handle('cloud:entitlements', async () => {
    try {
      if (!config.apiConfigured || !services.api) throw new CloudError('not_configured');
      if (!auth.publicState().signedIn) throw new CloudError('unauthorized');
      const result = await services.api.request('GET', '/v1/me/entitlements');
      return { ok: true, entitlements: result?.data ?? null };
    } catch (error) { return failure(error); }
  });
}

module.exports = { createCloudServices, registerCloudHandlers, WEB_PAGES, CHANNELS };

'use strict';
// Cloud endpoints for the desktop apps (docs/backend/AUTH_ARCHITECTURE.md, API_CONTRACT.md 1.1).
// Installed (packaged) apps use only the fixed values below. Development builds may point at a local
// fake server or the dev Worker through environment variables. Nothing here is secret: the Supabase
// publishable key is public by design. A secret key (sb_secret_…, service_role JWT) is refused.
//
// The production API, Auth project and web account page are not decided yet (Phase 10, Phase 2B), so
// the fixed values are empty and an installed app reports "온라인 계정을 아직 사용할 수 없습니다".
const DEFAULT_ENDPOINTS = Object.freeze({ apiBaseUrl: '', supabaseUrl: '', publishableKey: '', webAccountUrl: '' });
// Opt-in dev endpoints: never use these as packaged production defaults.
const DEV_ENDPOINTS = Object.freeze({ apiBaseUrl: 'https://api-dev.class-time.app', webAccountUrl: 'https://account-dev.class-time.app' });
const ENV_NAMES = Object.freeze({
  apiBaseUrl: 'CLASSTIME_API_URL',
  supabaseUrl: 'CLASSTIME_SUPABASE_URL',
  publishableKey: 'CLASSTIME_SUPABASE_PUBLISHABLE_KEY',
  webAccountUrl: 'CLASSTIME_ACCOUNT_WEB_URL'
});
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// https only; plain http only for a loopback fake server in a development build.
function normalizeBaseUrl(value, { allowLoopbackHttp = false } = {}) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { throw new Error('클라우드 주소 형식이 올바르지 않습니다.'); }
  const loopbackHttp = url.protocol === 'http:' && allowLoopbackHttp && LOOPBACK.has(url.hostname);
  if (url.protocol !== 'https:' && !loopbackHttp) throw new Error('클라우드 주소는 https만 사용할 수 있습니다.');
  if (url.username || url.password || url.search || url.hash) throw new Error('클라우드 주소에 계정·쿼리·조각을 넣을 수 없습니다.');
  return url.href.replace(/\/+$/, '');
}

function decodeJwtPayload(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
}

// Accept the new publishable key or a legacy anon JWT. Never a secret / service_role key.
function normalizePublishableKey(value) {
  const key = String(value || '').trim();
  if (!key) return '';
  if (/^sb_secret_/i.test(key)) throw new Error('비밀 키는 앱에 넣을 수 없습니다. 공개(publishable) 키를 사용하세요.');
  if (/^sb_publishable_[A-Za-z0-9_-]{8,200}$/.test(key)) return key;
  const payload = decodeJwtPayload(key);
  if (payload && typeof payload === 'object') {
    if (payload.role !== 'anon') throw new Error('공개(anon) 키만 사용할 수 있습니다.');
    return key;
  }
  throw new Error('Supabase 공개 키 형식이 올바르지 않습니다.');
}

function resolveCloudConfig({ packaged = true, env = process.env, defaults = DEFAULT_ENDPOINTS } = {}) {
  const source = packaged ? 'installed' : 'development';
  const pick = key => (!packaged && env && typeof env[ENV_NAMES[key]] === 'string' && env[ENV_NAMES[key]].trim()) ? env[ENV_NAMES[key]] : defaults[key];
  const allowLoopbackHttp = !packaged;
  const config = {
    source,
    apiBaseUrl: normalizeBaseUrl(pick('apiBaseUrl'), { allowLoopbackHttp }),
    supabaseUrl: normalizeBaseUrl(pick('supabaseUrl'), { allowLoopbackHttp }),
    publishableKey: normalizePublishableKey(pick('publishableKey')),
    webAccountUrl: normalizeBaseUrl(pick('webAccountUrl'), { allowLoopbackHttp })
  };
  config.authConfigured = Boolean(config.supabaseUrl && config.publishableKey);
  config.apiConfigured = Boolean(config.apiBaseUrl);
  config.webConfigured = Boolean(config.webAccountUrl);
  return Object.freeze(config);
}

// A broken development override must not stop the app: fall back to "not configured".
function safeResolveCloudConfig(options = {}, log = () => {}) {
  try { return resolveCloudConfig(options); }
  catch (error) {
    log(`클라우드 설정을 사용할 수 없습니다: ${error.message}`);
    const fallback = resolveCloudConfig({ packaged: true, defaults: DEFAULT_ENDPOINTS });
    return Object.freeze({ ...fallback, source: options.packaged === false ? 'development' : 'installed', invalid: true });
  }
}

module.exports = { DEFAULT_ENDPOINTS, DEV_ENDPOINTS, ENV_NAMES, resolveCloudConfig, safeResolveCloudConfig, normalizeBaseUrl, normalizePublishableKey, decodeJwtPayload };

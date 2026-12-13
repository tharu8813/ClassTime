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

// Packaging writes a fixed profile inside the integrity-checked ASAR. Never
// read runtime environment variables or external configuration for installed apps.
const BUILD_CLOUD_MARKER = require('node:path').join(__dirname, '..', 'build-cloud.json');
const ONLINE_PROFILE = 'private-multi-teacher-v1';
const installedOnline = new WeakSet();
const allowsPackagedCollaboration = config => installedOnline.has(config);
const OFFLINE_PROFILE = Object.freeze({ profile: 'offline', endpoints: DEFAULT_ENDPOINTS });
function validateBuildCloudProfile(value) {
  const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
  if (!exact(value, ['profile', 'endpoints']) || !exact(value.endpoints, Object.keys(DEFAULT_ENDPOINTS))) {
    throw new Error('설치본 클라우드 설정 형식이 올바르지 않습니다.');
  }
  const { profile, endpoints } = value;
  if (profile === 'offline') {
    if (Object.values(endpoints).some(v => v !== '')) throw new Error('오프라인 설치본은 클라우드 주소를 포함할 수 없습니다.');
    return OFFLINE_PROFILE;
  }
  if ((profile !== 'private-classroom' && profile !== ONLINE_PROFILE) || Object.values(endpoints).some(v => typeof v !== 'string' || !v.trim())) {
    throw new Error('비공개 교육용 설치본 설정이 완전하지 않습니다.');
  }
  const normalized = resolveCloudConfig({ packaged: true, defaults: endpoints });
  const clean = {};
  for (const key of ['apiBaseUrl', 'supabaseUrl', 'webAccountUrl']) {
    const url = new URL(normalized[key]);
    if (url.pathname !== '/' || url.port || !url.hostname.includes('.') || require('node:net').isIP(url.hostname)
      || url.hostname.endsWith('.localhost') || url.hostname.endsWith('.local')) {
      throw new Error('비공개 설치본에는 승인된 HTTPS 서비스 origin만 지정하세요.');
    }
    clean[key] = url.origin;
  }
  if (new Set(Object.values(clean)).size !== 3) throw new Error('비공개 설치본의 API·인증·계정 주소를 구분하세요.');
  clean.publishableKey = normalized.publishableKey;
  if (profile === ONLINE_PROFILE) {
    // Separate the non-routable CI fixture from the existing development project.
    const dev = clean.apiBaseUrl === DEV_ENDPOINTS.apiBaseUrl &&
      clean.webAccountUrl === DEV_ENDPOINTS.webAccountUrl &&
      clean.supabaseUrl === 'https://ubwtikzzocuusknonxwp.supabase.co' &&
      /^sb_publishable_[A-Za-z0-9_-]{20,200}$/.test(clean.publishableKey) &&
      clean.publishableKey !== 'sb_publishable_classtime_fixture_only';
    const fixture = clean.apiBaseUrl === 'https://api.classtime.invalid' &&
      clean.webAccountUrl === 'https://account.classtime.invalid' &&
      clean.supabaseUrl === 'https://auth.classtime.invalid' &&
      clean.publishableKey === 'sb_publishable_classtime_fixture_only';
    if (!dev && !fixture) throw new Error('다중 교사 서버와 인증 프로젝트를 확인하세요.');
  }
  return Object.freeze({ profile, endpoints: Object.freeze(clean) });
}

function readPackagedCloudProfile(filename = BUILD_CLOUD_MARKER) {
  let raw;
  try { raw = require('node:fs').readFileSync(filename, 'utf8'); }
  catch (error) {
    // Backward compatibility with already released offline packages.
    if (error.code === 'ENOENT') return OFFLINE_PROFILE;
    throw new Error('설치본 클라우드 설정을 읽을 수 없습니다.');
  }
  try { return validateBuildCloudProfile(JSON.parse(raw)); }
  catch { throw new Error('설치본 클라우드 설정이 올바르지 않습니다.'); }
}

function allowsPublicAppUpdates(filename = BUILD_CLOUD_MARKER) {
  try { return readPackagedCloudProfile(filename).profile === 'offline'; }
  catch { return false; }
}

// A broken development override must not stop the app: fall back to "not configured".
function safeResolveCloudConfig(options = {}, log = () => {}) {
  try {
    const build = options.packaged !== false && options.defaults === undefined
      ? readPackagedCloudProfile() : null;
    const config = resolveCloudConfig({ ...options, defaults: build?.endpoints ?? options.defaults });
    if (build?.profile === ONLINE_PROFILE) installedOnline.add(config);
    return config;
  }
  catch (error) {
    log(`클라우드 설정을 사용할 수 없습니다: ${error.message}`);
    const fallback = resolveCloudConfig({ packaged: true, defaults: DEFAULT_ENDPOINTS });
    return Object.freeze({ ...fallback, source: options.packaged === false ? 'development' : 'installed', invalid: true });
  }
}

module.exports = { ONLINE_PROFILE, allowsPackagedCollaboration, BUILD_CLOUD_MARKER, OFFLINE_PROFILE, validateBuildCloudProfile, readPackagedCloudProfile, allowsPublicAppUpdates, DEFAULT_ENDPOINTS, DEV_ENDPOINTS, ENV_NAMES, resolveCloudConfig, safeResolveCloudConfig, normalizeBaseUrl, normalizePublishableKey, decodeJwtPayload };

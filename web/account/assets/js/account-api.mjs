// Worker API 계정·개인정보 클라이언트.
// 토큰은 auth.authorizedFetch 내부에만 머무르며 페이지 코드로 노출하지 않는다.

import { normalizeError } from './errors.mjs';
import { createMockAccountApi } from './mock-auth.mjs';

async function callJson(auth, url, options = {}) {
  try {
    const response = await auth.authorizedFetch(url, options);
    const text = await response.text();
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    if (!response.ok) {
      const code = body?.error?.code || (response.status === 401 ? 'unauthorized' : 'unknown');
      return { ok: false, error: normalizeError({ code, status: response.status }) };
    }
    return {
      ok: true,
      data: body?.data ?? null,
      replayed: response.headers.get('X-Idempotency-Replayed') === 'true',
    };
  } catch (error) {
    return { ok: false, error: normalizeError(error) };
  }
}

export function createAccountApi({ auth, config }) {
  if (config.mode === 'mock') {
    return createMockAccountApi({ auth });
  }
  const base = config.apiUrl;
  if (!base || typeof auth.authorizedFetch !== 'function') {
    return Object.freeze({
      kind: 'disabled',
      getMe: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
      updateProfile: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
      listSessions: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
      revokeAllSessions: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
      listPrivacyRequests: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
      requestDeletion: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
      exportMyData: async () => ({ ok: false, error: { code: 'feature_disabled', status: 403 } }),
    });
  }

  return Object.freeze({
    kind: 'live',
    getMe: () => callJson(auth, `${base}/v1/me`),
    updateProfile: ({ displayName, locale, revision, ...roleFields }) =>
      callJson(auth, `${base}/v1/me/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'If-Match': `"${revision}"`,
        },
        body: JSON.stringify({ displayName, locale, ...roleFields }),
      }),
    listSessions: () => callJson(auth, `${base}/v1/me/sessions`),
    revokeAllSessions: () =>
      callJson(auth, `${base}/v1/me/sessions:revoke-all`, {
        method: 'POST',
      }),
    listPrivacyRequests: () => callJson(auth, `${base}/v1/me/privacy-requests`),
    requestDeletion: ({ idempotencyKey, acknowledge }) =>
      callJson(auth, `${base}/v1/me/deletion-request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ acknowledge }),
      }),
    exportMyData: () => callJson(auth, `${base}/v1/me/privacy-export`),
  });
}

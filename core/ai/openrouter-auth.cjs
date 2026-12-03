'use strict';

const { randomBytes } = require('node:crypto');
const { AUTH, pkce, listenForCallback } = require('./chatgpt-auth.cjs');

async function signIn({ openBrowser, signal, fetchImpl = fetch }) {
  const state = randomBytes(32).toString('base64url');
  const { verifier, challenge } = pkce();
  const callback = await listenForCallback({ signal, service: 'OpenRouter', port: 0 });
  const url = new URL('https://openrouter.ai/auth');
  url.search = new URLSearchParams({
    callback_url: `http://127.0.0.1:${callback.port}${AUTH.callbackPath}`,
    code_challenge: challenge, code_challenge_method: 'S256', key_label: 'ClassTime', state
  });
  await openBrowser(url.href);
  const result = await callback.result;
  if (result.state !== state || !result.code) throw new Error('OpenRouter 로그인 응답을 확인할 수 없습니다. 다시 연결하세요.');
  const response = await fetchImpl('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: result.code, code_verifier: verifier, code_challenge_method: 'S256' }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  });
  if (!response.ok) throw new Error('OpenRouter API 키 발급에 실패했습니다. 다시 연결하세요.');
  const { key } = await response.json();
  if (typeof key !== 'string' || !/^sk-or-v1-[a-zA-Z0-9]+$/.test(key)) throw new Error('OpenRouter API 키를 확인할 수 없습니다.');
  return key;
}

module.exports = { signIn };

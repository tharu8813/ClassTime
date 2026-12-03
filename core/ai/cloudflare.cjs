'use strict';

const MODEL = 'classroom';

function readConfig(endpoint, key) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/ai' || !/^[a-f0-9]{64}$/.test(key || '')) return null;
    return { endpoint: url.href, key };
  } catch { return null; }
}

async function complete(config, { system, messages, schema, maxTokens = 4096, signal }, fetchImpl = fetch) {
  const timeout = AbortSignal.timeout(120000);
  const response = await fetchImpl(config.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'system', content: system }, ...messages], schema, maxTokens }),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  if (!response.ok) {
    const error = new Error('학교 AI 서버가 요청을 처리하지 못했습니다.');
    error.status = response.status;
    throw error;
  }
  const { text, model } = await response.json();
  if (typeof text !== 'string') throw new Error('학교 AI 서버의 응답 형식이 올바르지 않습니다.');
  let json = null;
  if (schema) {
    try { json = JSON.parse(text); } catch { throw new Error('AI 응답을 읽을 수 없습니다. 요청을 더 작게 나누어 보세요.'); }
  }
  return { text, json, model, refused: false };
}

module.exports = { MODEL, readConfig, complete };

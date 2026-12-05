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

async function complete(config, { system, messages, schema, maxTokens = 4096, signal, onText }, fetchImpl = fetch) {
  const controller = new AbortController();
  const streaming = typeof onText === 'function';
  const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000), ...(signal ? [signal] : [])]);
  const response = await fetchImpl(config.endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'system', content: system }, ...messages], schema, maxTokens,
      ...(streaming ? { stream: true } : {}) }),
    redirect: 'error',
    signal: requestSignal
  });
  if (!response.ok) {
    const error = new Error('학교 AI 서버가 요청을 처리하지 못했습니다.');
    error.status = response.status;
    throw error;
  }
  let text = '', model = MODEL;
  if (streaming && response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    const { Stream } = require('openai/core/streaming');
    for await (const event of Stream.fromSSEResponse(response, controller)) {
      const delta = event.response ?? event.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta) { text += delta; onText(text); }
    }
    requestSignal.throwIfAborted();
  } else {
    // Workers already deployed with the JSON-only contract still answer the same request.
    ({ text, model } = await response.json());
  }
  if (typeof text !== 'string') throw new Error('학교 AI 서버의 응답 형식이 올바르지 않습니다.');
  let json = null;
  if (schema) {
    try { json = JSON.parse(text); } catch { throw new Error('AI 응답을 읽을 수 없습니다. 요청을 더 작게 나누어 보세요.'); }
  }
  return { text, json, model, refused: false };
}

module.exports = { MODEL, readConfig, complete };

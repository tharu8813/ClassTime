'use strict';
const { withUsage } = require('./model-contract.cjs');

const MODEL = '@cf/openai/gpt-oss-20b';
const validAccountId = value => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
const validModel = value => typeof value === 'string' && /^@cf\/[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(value) && value.length <= 150;
function base(accountId) {
  if (!validAccountId(accountId)) throw new Error('Cloudflare Account ID가 올바르지 않습니다.');
  return 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/ai';
}
function headers(apiKey) {
  if (typeof apiKey !== 'string' || !apiKey || /\s/.test(apiKey)) throw new Error('Cloudflare API Token을 확인하세요.');
  return { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' };
}
function fail(status, message, code) {
  const error = new Error(message); error.status = status; error.code = code; throw error;
}
async function responseError(response, message) {
  const body = await response.json().catch(() => null);
  const detail = body?.errors?.[0] || body?.error;
  fail(response.status, typeof detail?.message === 'string' ? detail.message : message, detail?.code);
}
async function listModels({ accountId, apiKey }, fetchImpl = fetch) {
  const ids = new Set();
  for (let page = 1; page <= 10; page++) {
    const url = base(accountId) + '/models/search?task=Text%20Generation&per_page=100&page=' + page;
    const response = await fetchImpl(url, { headers: headers(apiKey), redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) await responseError(response, 'Cloudflare 모델 목록 조회 실패');
    const data = await response.json();
    if (data.success !== true || !Array.isArray(data.result)) fail(400, 'Cloudflare 모델 목록 응답 오류');
    for (const item of data.result) if (validModel(item.name) && !/(guard|embedding|rerank|vision|moderation)/i.test(item.name)) ids.add(item.name);
    if (data.result.length < 100) break;
  }
  if (!ids.size) fail(400, '사용 가능한 텍스트 모델이 없습니다. Workers AI 권한을 확인하세요.');
  return [...ids];
}
async function complete({ accountId, apiKey, model, system, messages, schema, maxTokens = 4096, signal, onText, onStreamStart }, fetchImpl = fetch) {
  if (!validModel(model)) throw new Error('Cloudflare 모델 ID가 올바르지 않습니다.');
  const streaming = typeof onText === 'function';
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000), ...(signal ? [signal] : [])]);
  const instruction = schema ? system + '\n\nReturn exactly one JSON object matching this schema, no Markdown fences:\n' + JSON.stringify(schema) : system;
  const response = await fetchImpl(base(accountId) + '/v1/chat/completions', {
    method: 'POST', headers: headers(apiKey), redirect: 'error', signal: requestSignal,
    body: JSON.stringify({ model, messages: [{ role: 'system', content: instruction }, ...messages], max_tokens: Math.min(Math.max(Number(maxTokens) || 4096, 1), 4096), stream: streaming })
  });
  if (!response.ok) await responseError(response, 'Cloudflare Workers AI 요청 실패');
  let text = '', modelName = model, finish = '', usage;
  if (streaming && response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    const { Stream } = require('openai/core/streaming');
    for await (const event of Stream.fromSSEResponse(response, controller)) {
      requestSignal.throwIfAborted();
      if (event?.error) fail(502, event.error.message || 'Cloudflare 스트림 오류', event.error.code);
      onStreamStart?.(); onStreamStart = null;
      const choice = event.choices?.[0];
      if (typeof choice?.delta?.content === 'string') { text += choice.delta.content; onText(text); }
      if (choice?.finish_reason) finish = choice.finish_reason;
      modelName = event.model || modelName;
      if (event.usage) usage = event.usage;
    }
  } else {
    const data = await response.json();
    text = data.choices?.[0]?.message?.content;
    finish = data.choices?.[0]?.finish_reason;
    modelName = data.model || model;
    usage = data.usage;
    if (streaming && typeof text === 'string') onText(text);
  }
  requestSignal.throwIfAborted();
  if (finish === 'content_filter') return { text: '', json: null, model: modelName, refused: true, toolCalls: [] };
  if (typeof text !== 'string' || !text.trim()) throw Object.assign(new Error('Cloudflare AI 응답이 비어 있습니다.'), { code: 'EMPTY_RESPONSE' });
  if (schema && finish === 'length') throw new Error('AI 응답이 너무 길어 중간에 끊겼습니다.');
  const json = schema ? require('./providers.cjs').parseJson(text) : null;
  return withUsage({ text, json, model: modelName, refused: false, toolCalls: [] }, usage);
}
module.exports = { MODEL, validAccountId, validModel, listModels, complete };

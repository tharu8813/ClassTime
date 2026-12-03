'use strict';
const cloudflare = require('./cloudflare.cjs');
const cli = require('./cli.cjs');
// AI providers for ClassTime's optional AI features (docs/AI_ASSIST.md). Only the main process calls these: pages
// never see credentials and never reach the network (electron/main.cjs configureOffline). Each call is user-started.

const PROVIDERS = Object.freeze({
  'claude-code-cli': Object.freeze({
    label: 'Claude Code CLI', kind: 'cli', defaultModel: 'sonnet',
    models: Object.freeze([
      ['sonnet', 'Sonnet (권장)'], ['opus', 'Opus'], ['haiku', 'Haiku']
    ])
  }),
  'codex-cli': Object.freeze({
    label: 'Codex CLI', kind: 'cli', defaultModel: 'default',
    models: Object.freeze([['default', 'Codex CLI 기본 모델']])
  }),
  // Sign in with ChatGPT: the person's own ChatGPT plan (core/ai/chatgpt-auth.cjs). Models come from the account.
  chatgpt: Object.freeze({
    label: 'ChatGPT 요금제 (ChatGPT로 계속하기)', kind: 'oauth', defaultModel: null, models: Object.freeze([])
  }),
  openrouter: Object.freeze({
    label: 'OpenRouter (무료 모델)', kind: 'oauth-key', defaultModel: 'openrouter/free',
    models: Object.freeze([['openrouter/free', '무료 모델 자동 선택']])
  }),
  cloudflare: Object.freeze({
    label: 'Cloudflare Workers AI', kind: 'managed', defaultModel: cloudflare.MODEL,
    models: Object.freeze([[cloudflare.MODEL, '학교에서 설정한 모델']])
  }),
  gemini: Object.freeze({
    label: 'Google AI Studio (Gemini API 키)', kind: 'key', keyHint: 'AIza',
    consoleUrl: 'https://aistudio.google.com/apikey', defaultModel: 'gemini-4-hydrogen',
    models: Object.freeze([['gemini-4-hydrogen', 'Gemini 4 Hydrogen (기본 · 권장)']])
  })
});
const EFFORTS = Object.freeze([
  ['low', '낮음'], ['medium', '중간'], ['high', '높음']
]);
const EFFORT_IDS = EFFORTS.map(([id]) => id);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/;

const isProvider = value => Object.hasOwn(PROVIDERS, value);
const isFreeRouterModel = model => model === 'openrouter/free' || model.endsWith(':free');
function checkModel(model, provider) {
  if (typeof model !== 'string' || !MODEL_ID.test(model)) throw new Error('모델 이름은 영문·숫자·.-_:/ 100자 이내로 입력하세요.');
  if (provider === 'openrouter' && !isFreeRouterModel(model)) throw new Error('OpenRouter에서는 무료 모델만 사용할 수 있습니다.');
  if (provider === 'cloudflare' && model !== cloudflare.MODEL) throw new Error('Cloudflare Workers AI는 학교에서 설정한 모델을 사용합니다.');
  return model;
}
function checkEffort(effort) {
  if (!EFFORT_IDS.includes(effort)) throw new Error('노력 레벨은 낮음(low)·중간(medium)·높음(high) 중 하나여야 합니다.');
  return effort;
}

// Server-side refusal fallback: a model that declines (stop_reason "refusal") is retried on a fallback model inside
// the same call. Claude Haiku 5.5 has no server-side fallback.
function friendlyError(provider, error) {
  const status = error?.status;
  const name = PROVIDERS[provider]?.label || 'AI';
  if (PROVIDERS[provider]?.kind === 'cli' && error?.code === 'ENOENT') return new Error(`${name}를 찾을 수 없습니다. 설치하고 터미널에서 로그인한 뒤 ClassTime을 다시 여세요.`);
  if (status === 401 || status === 403) return new Error(`${name} 로그인 정보(API 키)가 올바르지 않거나 권한이 없습니다. 설정 > AI 도우미에서 다시 로그인하세요.`);
  if (status === 404) return new Error(`${name}에서 이 모델을 찾을 수 없습니다. 설정 > AI 도우미에서 모델을 다시 고르세요.`);
  if (status === 429) return new Error(`${name} 사용량 한도에 도달했습니다. 잠시 후 다시 시도하세요.`);
  if (status === 400) return new Error(`${name}가 요청을 받지 않았습니다: ${String(error?.message || '').slice(0, 300)}`);
  if (status >= 500) return new Error(`${name} 서버에 일시적인 문제가 있습니다. 잠시 후 다시 시도하세요.`);
  if (error?.name === 'AbortError' || /abort/i.test(error?.message || '')) return new Error('AI 요청을 취소했습니다.');
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|timed? ?out/i.test(String(error?.message || error?.cause?.message || ''))) {
    return new Error(`${name}에 연결할 수 없습니다. 인터넷 연결을 확인하세요.`);
  }
  return new Error(`${name} 오류: ${String(error?.message || error).slice(0, 300)}`);
}

function openaiClient(apiKey, provider) {
  const { default: OpenAI } = require('openai');
  if (provider === 'openrouter') return new OpenAI({ apiKey, baseURL: 'https://openrouter.ai/api/v1', maxRetries: 0, timeout: 120000 });
  if (provider === 'gemini') return new OpenAI({ apiKey, baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/', maxRetries: 2, timeout: 10 * 60 * 1000 });
  return new OpenAI({ apiKey, maxRetries: 2, timeout: 10 * 60 * 1000 });
}

/**
 * One request. messages: [{ role: 'user' | 'assistant', content: string }]. With `schema` (a JSON schema object) the
 * reply is JSON and returned parsed as `json`. Returns { text, json, model, refused }.
 */
async function complete({ provider, apiKey, model, effort = 'high', system, messages, schema = null, maxTokens = 16000, signal, clients = {}, onText = null }) {
  if (!isProvider(provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
  if (PROVIDERS[provider].kind === 'cli') {
    checkModel(model, provider); checkEffort(effort);
    try { return await (clients.cli || cli.complete)({ provider, model, effort, system, messages, schema, signal, onText }); }
    catch (error) { throw friendlyError(provider, error); }
  }
  if (!['key', 'oauth-key'].includes(PROVIDERS[provider].kind)) throw new Error('지원하지 않는 AI 서비스입니다.');
  if (!apiKey) throw new Error(`${PROVIDERS[provider].label}에 로그인하지 않았습니다. 설정 > AI 도우미에서 로그인하세요.`);
  checkModel(model, provider); checkEffort(effort);
  try {
    const router = provider === 'openrouter';
    const client = clients[provider]?.(apiKey) || openaiClient(apiKey, provider);
    const body = {
      model,
      ...(router ? { max_tokens: maxTokens, ...(schema ? { provider: { require_parameters: true } } : {}) }
        : { reasoning_effort: effort, [provider === 'gemini' ? 'max_tokens' : 'max_completion_tokens']: maxTokens }),
      messages: [{ role: 'system', content: system }, ...messages],
      ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'classtime_result', strict: true, schema } } } : {})
    };
    if (typeof onText === 'function') {
      const stream = await client.chat.completions.create({ ...body, stream: true }, { signal });
      let buffer = '', finish = '', modelName = model, refused = false;
      for await (const chunk of stream) {
        modelName = chunk.model || modelName;
        const choice = chunk.choices?.[0];
        if (choice?.delta?.refusal) refused = true;
        if (choice?.delta?.content) { buffer += choice.delta.content; onText(buffer); }
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
      if (refused) return { text: '', json: null, model: modelName, refused: true };
      if (finish === 'length' && schema) throw new Error('AI 응답이 너무 길어 중간에 끊겼습니다. 요청을 더 작게 나누어 보세요.');
      return { text: buffer, json: schema ? parseJson(buffer) : null, model: modelName, refused: false };
    }
    const response = await client.chat.completions.create(body, { signal });
    const choice = response.choices?.[0];
    if (choice?.message?.refusal) return { text: '', json: null, model: response.model, refused: true };
    const text = choice?.message?.content || '';
    if (choice?.finish_reason === 'length' && schema) throw new Error('AI 응답이 너무 길어 중간에 끊겼습니다. 요청을 더 작게 나누어 보세요.');
    return { text, json: schema ? parseJson(text) : null, model: response.model, refused: false };
  } catch (error) {
    if (error?.classtime) throw error;
    throw friendlyError(provider, error);
  }
}
function parseJson(text) {
  try { return JSON.parse(text); } catch {
    const error = new Error('AI 응답을 읽을 수 없습니다. 다시 시도하세요.'); error.classtime = true; throw error;
  }
}

/** Checks a key by listing the account's models. Returns model IDs (newest first as the service lists them). */
async function listModels({ provider, apiKey, clients = {} }) {
  if (!isProvider(provider) || !['key', 'oauth-key'].includes(PROVIDERS[provider].kind)) throw new Error('지원하지 않는 AI 서비스입니다.');
  try {
    const ids = [];
    const client = clients[provider]?.(apiKey) || openaiClient(apiKey, provider);
    for await (const model of client.models.list()) {
      if (provider === 'openrouter') {
        if (MODEL_ID.test(model.id) && isFreeRouterModel(model.id)) ids.push(model.id);
        continue;
      }
      if (/^gemini-/i.test(model.id) && !/(embedding|aqa|tts|image|live)/i.test(model.id)) ids.push(model.id);
      if (ids.length >= 200) break;
    }
    return ids.filter(id => MODEL_ID.test(id));
  } catch (error) { throw friendlyError(provider, error); }
}

module.exports = { PROVIDERS, EFFORTS, EFFORT_IDS, isProvider, checkModel, checkEffort, complete, listModels, friendlyError };

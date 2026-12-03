'use strict';
const cloudflare = require('./cloudflare.cjs');
// AI providers for ClassTime's optional AI features (docs/AI_ASSIST.md): Claude through the official Anthropic SDK and
// ChatGPT through the official OpenAI SDK. Only the main process calls these: pages never see an API key and never
// reach the network (electron/main.cjs configureOffline). Each call is started by a person in the app.

const PROVIDERS = Object.freeze({
  claude: Object.freeze({
    label: 'Claude API (API 키)', kind: 'key', keyHint: 'sk-ant-', consoleUrl: 'https://platform.claude.com/settings/keys',
    defaultModel: 'claude-opus-5-5',
    // The current models; [모델 목록 불러오기] in the settings adds every model the account can use.
    models: Object.freeze([
      ['claude-opus-5-5', 'Claude Opus 5.5 (기본 · 권장)'],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (빠름)'],
      ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 빠르고 저렴)'],
      ['claude-fable-5-2', 'Claude Fable 5.2 (가장 강력함 · 비쌈)']
    ])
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
  openai: Object.freeze({
    label: 'OpenAI API (API 키)', kind: 'key', keyHint: 'sk-', consoleUrl: 'https://platform.openai.com/api-keys',
    defaultModel: 'gpt-5',
    models: Object.freeze([
      ['gpt-5', 'GPT-5 (기본)'],
      ['gpt-5-mini', 'GPT-5 mini (빠름)']
    ])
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
const FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|fable-5|sonnet-5-5)/;

function friendlyError(provider, error) {
  const status = error?.status;
  const name = PROVIDERS[provider]?.label || 'AI';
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

function anthropicClient(apiKey) {
  const { default: Anthropic } = require('@anthropic-ai/sdk');
  return new Anthropic({ apiKey, maxRetries: 2, timeout: 10 * 60 * 1000 });
}
function openaiClient(apiKey, provider) {
  const { default: OpenAI } = require('openai');
  if (provider === 'openrouter') return new OpenAI({ apiKey, baseURL: 'https://openrouter.ai/api/v1', maxRetries: 0, timeout: 120000 });
  return new OpenAI({ apiKey, maxRetries: 2, timeout: 10 * 60 * 1000 });
}

/**
 * One request. messages: [{ role: 'user' | 'assistant', content: string }]. With `schema` (a JSON schema object) the
 * reply is JSON and returned parsed as `json`. Returns { text, json, model, refused }.
 */
async function complete({ provider, apiKey, model, effort = 'high', system, messages, schema = null, maxTokens = 16000, signal, clients = {}, onText = null }) {
  if (!isProvider(provider) || !['key', 'oauth-key'].includes(PROVIDERS[provider].kind)) throw new Error('지원하지 않는 AI 서비스입니다.');
  if (!apiKey) throw new Error(`${PROVIDERS[provider].label}에 로그인하지 않았습니다. 설정 > AI 도우미에서 로그인하세요.`);
  checkModel(model, provider); checkEffort(effort);
  try {
    if (provider === 'claude') {
      const client = clients.claude?.(apiKey) || anthropicClient(apiKey);
      const fallback = FALLBACK_MODELS.test(model);
      const params = {
        model, max_tokens: maxTokens, system, messages,
        // Thinking stays adaptive (the default on current models); effort sets how much it thinks.
        output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
        ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {})
      };
      // Streaming keeps long answers (high effort, large max_tokens) clear of HTTP timeouts.
      const stream = fallback ? client.beta.messages.stream(params, { signal }) : client.messages.stream(params, { signal });
      if (typeof onText === 'function' && typeof stream.on === 'function') stream.on('text', (_delta, snapshot) => { if (snapshot) onText(snapshot); });
      const response = await stream.finalMessage();
      if (response.stop_reason === 'refusal') return { text: '', json: null, model: response.model, refused: true };
      const text = response.content.filter(block => block.type === 'text').map(block => block.text).join('');
      if (response.stop_reason === 'max_tokens' && schema) throw new Error('AI 응답이 너무 길어 중간에 끊겼습니다. 요청을 더 작게 나누어 보세요.');
      return { text, json: schema ? parseJson(text) : null, model: response.model, refused: false };
    }
    const router = provider === 'openrouter';
    const client = clients[provider]?.(apiKey) || openaiClient(apiKey, provider);
    const body = {
      model,
      ...(router ? { max_tokens: maxTokens, ...(schema ? { provider: { require_parameters: true } } : {}) }
        : { reasoning_effort: effort, max_completion_tokens: maxTokens }),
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
    if (provider === 'claude') {
      const client = clients.claude?.(apiKey) || anthropicClient(apiKey);
      for await (const model of client.models.list({ limit: 100 })) { ids.push(model.id); if (ids.length >= 200) break; }
    } else {
      const client = clients[provider]?.(apiKey) || openaiClient(apiKey, provider);
      for await (const model of client.models.list()) {
        if (provider === 'openrouter') {
          if (MODEL_ID.test(model.id) && isFreeRouterModel(model.id)) ids.push(model.id);
          continue;
        }
        // Chat models only: no embeddings, audio, image or moderation models in the list.
        if (/^(gpt|o\d|chatgpt)/i.test(model.id) && !/(audio|realtime|transcribe|tts|image|search|embedding|moderation)/i.test(model.id)) ids.push(model.id);
        if (ids.length >= 200) break;
      }
    }
    return ids.filter(id => MODEL_ID.test(id));
  } catch (error) { throw friendlyError(provider, error); }
}

module.exports = { PROVIDERS, EFFORTS, EFFORT_IDS, isProvider, checkModel, checkEffort, complete, listModels, friendlyError };

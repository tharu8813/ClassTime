'use strict';
const cloudflare = require('./cloudflare.cjs');
const cli = require('./cli.cjs');
const { protectRequest, redactCredentials } = require('./request-privacy.cjs');
const { modelCapabilities, withUsage } = require('./model-contract.cjs');
const { validateToolCalls } = require('./tool-call-contract.cjs');
const { encodeToolTranscript } = require('./tool-transcript.cjs');
// AI providers for ClassTime's optional AI features (docs/AI_ASSIST.md). Only the main process calls these: pages
// never see credentials and never reach the network (electron/main.cjs configureOffline). Each call is user-started.
//
// `category` groups the service in 앱 설정 > 클리오 AI:
//   cli     — an officially supported command line tool installed and signed in on this PC
//   account — an official account link (OAuth / device sign-in) or a school-managed server
//   key     — a service API key issued by the provider
//   local   — a local runtime managed by ClassTime (Ollama)
// `free` is shown in the UI so nobody is moved to a paid model without choosing it:
//   free | free-tier | subscription | paid | school | local
const PROVIDERS = Object.freeze({
  'claude-code-cli': Object.freeze({
    label: 'Claude Code CLI', kind: 'cli', category: 'cli', free: 'subscription', defaultModel: 'sonnet',
    toolCalling: true,
    models: Object.freeze([
      ['sonnet', 'Sonnet (권장)'], ['opus', 'Opus'], ['haiku', 'Haiku']
    ])
  }),
  'codex-cli': Object.freeze({
    label: 'Codex CLI', kind: 'cli', category: 'cli', free: 'subscription', defaultModel: 'default',
    toolCalling: true, models: Object.freeze([['default', 'Codex CLI 기본 모델']])
  }),
  'gemini-cli': Object.freeze({
    label: 'Gemini CLI', kind: 'cli', category: 'cli', free: 'subscription', defaultModel: 'default',
    toolCalling: true, models: Object.freeze([['default', 'Gemini CLI 기본 모델']])
  }),
  'github-copilot-cli': Object.freeze({
    label: 'GitHub Copilot CLI', kind: 'cli', category: 'cli', free: 'subscription', defaultModel: 'default',
    toolCalling: true, models: Object.freeze([['default', 'GitHub Copilot CLI 기본 모델']])
  }),
  // Sign in with ChatGPT: the person's own ChatGPT plan (core/ai/chatgpt-auth.cjs). Models come from the account.
  chatgpt: Object.freeze({
    label: 'ChatGPT 요금제 (ChatGPT로 계속하기)', kind: 'oauth', category: 'account', free: 'subscription',
    defaultModel: null, toolCalling: true, models: Object.freeze([])
  }),
  openrouter: Object.freeze({
    label: 'OpenRouter (무료 모델)', kind: 'oauth-key', category: 'account', free: 'free',
    defaultModel: 'openrouter/free', toolCalling: true,
    models: Object.freeze([['openrouter/free', '무료 모델 자동 선택']])
  }),
  cloudflare: Object.freeze({
    label: 'Cloudflare Workers AI', kind: 'key', category: 'key', free: 'free-tier', consoleUrl: 'https://dash.cloudflare.com/profile/api-tokens', keyHint: '',
    defaultModel: cloudflare.MODEL, toolCalling: false,
    models: Object.freeze([[cloudflare.MODEL, 'GPT-OSS 20B (빠름)'], ['@cf/openai/gpt-oss-120b', 'GPT-OSS 120B']])
  }),
  openai: Object.freeze({
    label: 'OpenAI API', kind: 'key', category: 'key', free: 'paid', keyHint: 'sk-',
    consoleUrl: 'https://platform.openai.com/api-keys', defaultModel: 'gpt-4.1', toolCalling: true,
    models: Object.freeze([
      ['gpt-4.1', 'GPT-4.1 (권장)'], ['gpt-4.1-mini', 'GPT-4.1 mini (빠름)'],
      ['gpt-4o', 'GPT-4o'], ['o4-mini', 'o4-mini (추론)']
    ])
  }),
  anthropic: Object.freeze({
    label: 'Claude API (Anthropic)', kind: 'key', category: 'key', free: 'paid', keyHint: 'sk-ant-',
    consoleUrl: 'https://console.anthropic.com/settings/keys', defaultModel: 'claude-sonnet-4-5', toolCalling: true,
    models: Object.freeze([
      ['claude-sonnet-4-5', 'Claude Sonnet 4.5 (권장)'], ['claude-opus-4-1', 'Claude Opus 4.1'],
      ['claude-haiku-4-5', 'Claude Haiku 4.5 (빠름)']
    ])
  }),
  gemini: Object.freeze({
    label: 'Google AI Studio (Gemini API 키)', kind: 'key', category: 'key', free: 'free-tier', keyHint: 'AIza',
    consoleUrl: 'https://aistudio.google.com/apikey', defaultModel: 'gemini-4-hydrogen', toolCalling: true,
    models: Object.freeze([
      ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
      ['gemini-3.8-flash', 'Gemini 3.8 Flash'],
      ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'],
      ['gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite'],
      ['gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite']
    ])
  }),
  groq: Object.freeze({
    label: 'Groq', kind: 'key', category: 'key', free: 'free-tier', keyHint: 'gsk_',
    consoleUrl: 'https://console.groq.com/keys', defaultModel: 'openai/gpt-oss-20b', toolCalling: true,
    models: Object.freeze([
      ['openai/gpt-oss-20b', 'GPT-OSS 20B (빠름 · 권장)'],
      ['openai/gpt-oss-120b', 'GPT-OSS 120B']
    ])
  }),
  deepseek: Object.freeze({
    label: 'DeepSeek', kind: 'key', category: 'key', free: 'paid', keyHint: 'sk-',
    consoleUrl: 'https://platform.deepseek.com/api_keys', defaultModel: 'deepseek-chat', toolCalling: true,
    models: Object.freeze([['deepseek-chat', 'DeepSeek Chat (권장)'], ['deepseek-reasoner', 'DeepSeek Reasoner']])
  }),
  grok: Object.freeze({
    label: 'Grok (xAI)', kind: 'key', category: 'key', free: 'paid', keyHint: 'xai-',
    consoleUrl: 'https://console.x.ai/', defaultModel: 'grok-4', toolCalling: true,
    models: Object.freeze([['grok-4', 'Grok 4 (권장)'], ['grok-3-mini', 'Grok 3 mini (빠름)']])
  }),
  mistral: Object.freeze({
    label: 'Mistral AI', kind: 'key', category: 'key', free: 'paid', keyHint: '',
    consoleUrl: 'https://console.mistral.ai/api-keys/', defaultModel: 'mistral-small-latest', toolCalling: true,
    models: Object.freeze([
      ['mistral-large-latest', 'Mistral Large (권장)'], ['mistral-small-latest', 'Mistral Small (빠름)'],
      ['codestral-latest', 'Codestral (코드)']
    ])
  }),
  // ClassTime manages the runtime and model store (core/ai/ollama.cjs). The person never needs a separate install.
  ollama: Object.freeze({
    label: 'Ollama (로컬 AI)', kind: 'local', category: 'local', free: 'local', defaultModel: 'qwen3.5:4b',
    toolCalling: true, models: Object.freeze([
      ['qwen3.5:2b', 'Qwen3.5 2B · 초경량'], ['qwen3.5:4b', 'Qwen3.5 4B · 경량'],
      ['qwen3.5:9b', 'Qwen3.5 9B · 표준'], ['qwen3.5:27b', 'Qwen3.5 27B · 고성능'],
      ['qwen3.5:35b', 'Qwen3.5 35B · 최고 성능']
    ])
  })
});
const CATEGORIES = Object.freeze([
  ['all', '전체'], ['cli', 'CLI'], ['account', '계정 연동'], ['key', 'API 키'], ['local', '로컬']
]);
const FREE_LABELS = Object.freeze({
  free: '무료', 'free-tier': '무료 할당량', subscription: '내 구독', paid: '유료 API', school: '학교 서버', local: '로컬 · 무료'
});
const EFFORTS = Object.freeze([
  ['low', '낮음'], ['medium', '중간'], ['high', '높음']
]);
const EFFORT_IDS = EFFORTS.map(([id]) => id);
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/;
const validModelId = (id, provider) => provider === 'cloudflare' ? cloudflare.validModel(id) : typeof id === 'string' && MODEL_ID.test(id);
// Providers whose API accepts the OpenAI `json_schema` response format. The others get JSON mode plus the schema in
// the system message: their servers reject strict schemas, and a rejected request would lose the whole answer.
const STRICT_JSON = new Set(['openai', 'gemini', 'openrouter']);
const JSON_MODE = new Set(['groq', 'deepseek', 'grok', 'mistral', 'ollama']);
// Some providers return message content as typed parts rather than one string. Never include reasoning parts.
function visibleText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(part => part?.type === 'text' || part?.type === 'output_text').map(part => typeof part.text === 'string' ? part.text : '').join('');
}
const OPENAI_BASE = Object.freeze({
  openrouter: 'https://openrouter.ai/api/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  groq: 'https://api.groq.com/openai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  grok: 'https://api.x.ai/v1',
  mistral: 'https://api.mistral.ai/v1'
});
// ClassTime runs its own Ollama on a private port so a separately installed Ollama keeps its own models and port.
const OLLAMA_DEFAULT_BASE = 'http://127.0.0.1:11535/v1';

/** Default model per provider, including the providers added after the saved format was written. */
const defaultModels = () => Object.fromEntries(Object.entries(PROVIDERS)
  .filter(([, info]) => info.defaultModel).map(([id, info]) => [id, info.defaultModel]));

const isProvider = value => Object.hasOwn(PROVIDERS, value);
const isFreeRouterModel = model => model === 'openrouter/free' || model.endsWith(':free');
const categoryOf = id => PROVIDERS[id]?.category || 'key';

function checkModel(model, provider) {
  if (!validModelId(model, provider)) throw new Error('모델 이름은 영문·숫자·.-_:/ 100자 이내로 입력하세요.');
  if (provider === 'openrouter' && !isFreeRouterModel(model)) throw new Error('OpenRouter에서는 무료 모델만 사용할 수 있습니다. 무료 사용량이 끝나도 유료 모델로 자동 전환하지 않습니다.');
  return model;
}
function checkEffort(effort) {
  if (!EFFORT_IDS.includes(effort)) throw new Error('노력 레벨은 낮음(low)·중간(medium)·높음(high) 중 하나여야 합니다.');
  return effort;
}

// Server-side refusal fallback: a model that declines (stop_reason "refusal") is retried on a fallback model inside
// the same call. Claude Haiku 5.5 has no server-side fallback.
function describeProviderError(provider, error) {
  const status = error?.status;
  const name = PROVIDERS[provider]?.label || 'AI';
  if (PROVIDERS[provider]?.kind === 'local' && /ECONNREFUSED|fetch failed|ECONNRESET/i.test(String(error?.message || error?.cause?.message || ''))) {
    return new Error('로컬 AI(Ollama)가 실행 중이 아닙니다. 앱 설정 > 클리오 AI에서 로컬 AI를 시작하거나 서버 주소를 확인하세요.');
  }
  if (PROVIDERS[provider]?.kind === 'cli' && error?.code === 'ENOENT') return new Error(`${name}를 찾을 수 없습니다. 설치하고 터미널에서 로그인한 뒤 ClassTime을 다시 여세요.`);
  if (status === 401 || status === 403) return new Error(`${name} 로그인 정보(API 키)가 올바르지 않거나 권한이 없습니다. 설정 > 클리오 AI에서 다시 로그인하세요.`);
  if (status === 402) return new Error(`${name}: API 사용이 포함되지 않은 요금제이거나 결제 잔액이 부족합니다. 공급자 콘솔에서 확인하세요.${provider === 'mistral' ? ' Mistral Free는 일반 Chat API 사용량을 제공하지 않습니다.' : ''}`);
  if (status === 404) return new Error(`${name}에서 이 모델을 찾을 수 없습니다. 설정 > 클리오 AI에서 모델을 다시 고르세요.`);
  if (status === 429) return new Error(`${name} 사용량 한도에 도달했습니다. 공급자 콘솔에서 무료 한도·요청 제한을 확인하세요.`);
  if (status === 400) return new Error(`${name}가 요청을 거부했습니다. 모델 또는 요청 형식을 확인하세요.`);
  if (status === 408 || status === 504) return new Error(`${name}의 응답 시간이 초과되었습니다. 작은 요청이나 빠른 모델로 다시 시도하세요.`);
  if (status >= 500) return new Error(`${name} 서버에 일시적인 문제가 있습니다. 잠시 후 다시 시도하세요.`);
  if (error?.name === 'TimeoutError' || error?.name === 'APIConnectionTimeoutError') return new Error(`${name} 응답 시간이 초과되었습니다. 인터넷 연결 및 공급자 상태를 확인하세요.`);
  if (error?.name === 'AbortError' || /abort/i.test(error?.message || '')) return new Error('AI 요청을 취소했습니다.');
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|timed? ?out/i.test(String(error?.message || error?.cause?.message || ''))) {
    return new Error(`${name}에 연결할 수 없습니다. 인터넷 연결과 서버 주소를 확인하세요.`);
  }
  return new Error(`${name} 요청 실패`);
}

// Bound and redact diagnostic text before it crosses IPC or enters chat history.
function safeDiagnostic(value, secret) {
  let text = String(value || '');
  if (secret) text = text.split(String(secret)).join('[인증 정보 숨김]');
  return redactCredentials(text).replace(/Bearer\s+[^\s,;"']+/gi, 'Bearer [숨김]')
    .replace(/(?:AIza[\w-]{20,}|(?:sk-|gsk_|xai-)[\w-]{12,})/g, '[인증 정보 숨김]')
    .replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1[숨김]')
    .replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 240);
}
function friendlyError(provider, error, secret) {
  const friendly = describeProviderError(provider, error);
  if (friendly.message === 'AI 요청을 취소했습니다.') return friendly;
  const status = Number.isInteger(error?.status) ? `HTTP ${error.status}` : '';
  const code = safeDiagnostic(error?.error?.status || error?.error?.code || error?.code, secret);
  const detail = safeDiagnostic(error?.error?.message || error?.message, secret);
  const tags = [status, code && code !== String(error?.status) ? code : ''].filter(Boolean).join(' · ');
  const message = `${friendly.message}${tags ? ` [${tags}]` : ''}${detail && !friendly.message.includes(detail) ? `\n원인: ${detail}` : ''}`;
  const result = new Error(message);
  if (typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code) && safeDiagnostic(error.code, secret) === error.code) result.code = error.code;
  return result;
}

function openaiClient(apiKey, provider, baseURL) {
  const { default: OpenAI } = require('openai');
  const url = baseURL || OPENAI_BASE[provider];
  return new OpenAI({ apiKey, ...(url ? { baseURL: url } : {}), maxRetries: 0, timeout: provider === 'ollama' ? 180_000 : 90_000 });
}

const schemaInstruction = schema =>
  `Return exactly one JSON object and nothing else. No Markdown fences. It must match this JSON Schema:\n${JSON.stringify(schema)}`;

function withoutFence(text) {
  const source = String(text ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(source);
  return fenced ? fenced[1].trim() : source;
}
/** Tolerant JSON parsing: fenced answers, a leading sentence, or a trailing note are repaired instead of lost. */
function parseJson(text) {
  const source = withoutFence(text);
  try { return JSON.parse(source); } catch { /* try the first value */ }
  const start = source.search(/[[{]/);
  if (start >= 0) {
    const open = source[start], close = open === '{' ? '}' : ']';
    for (let end = source.length; end > start; end--) {
      if (source[end - 1] !== close) continue;
      try { return JSON.parse(source.slice(start, end)); } catch { /* keep looking */ }
    }
  }
  const error = new Error('AI 응답을 읽을 수 없습니다. 다시 시도하세요.'); error.classtime = true; throw error;
}

/** Anthropic's Messages API is not OpenAI-compatible; this official endpoint is used directly. */
function anthropicTools(tools, choice) {
  if (!tools?.length) return {};
  const entries = tools.map(tool => {
    const fn = tool?.function;
    if (tool.type !== 'function' || !/^[A-Za-z0-9_-]{1,64}$/.test(fn?.name || '') || fn?.parameters?.type !== 'object') {
      throw Object.assign(new Error('지원하지 않는 도구 정의입니다.'), { classtime: true });
    }
    return { name: fn.name, description: fn.description || '', input_schema: fn.parameters };
  });
  const type = choice === 'required' ? 'any' : choice || 'auto';
  const toolChoice = typeof type === 'object' && type.type === 'function' && entries.some(entry => entry.name === type.function?.name)
    ? { type: 'tool', name: type.function.name }
    : ['auto', 'any', 'none'].includes(type) ? { type } : null;
  if (!toolChoice) throw Object.assign(new Error('지원하지 않는 도구 선택입니다.'), { classtime: true });
  return { tools: entries, tool_choice: toolChoice };
}

async function anthropicComplete({ apiKey, model, system, messages, schema = null, tools = null, toolChoice = 'auto', maxTokens = 16000, signal, onText = null, fetchImpl = fetch }) {
  const streaming = typeof onText === 'function';
  const body = {
    model, max_tokens: Math.min(Math.max(Number(maxTokens) || 16000, 256), 32000),
    ...(streaming ? { stream: true } : {}),
    ...anthropicTools(tools, toolChoice),
    system: schema ? `${system}\n\n${schemaInstruction(schema)}` : system,
    messages: tools?.length ? encodeToolTranscript(messages, tools, 'anthropic') : messages.map(message => ({ role: message.role === 'assistant' ? 'assistant' : 'user', content: String(message.content ?? '') }))
  };
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60 * 1000), ...(signal ? [signal] : [])]);
  const response = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: requestSignal
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const error = new Error(detail.slice(0, 300) || `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  let text = '', finish, modelName = model, usage;
  const toolBlocks = new Map();
  let toolCalls = [];
  if (streaming) {
    const { Stream } = require('openai/core/streaming');
    let stopped = false;
    for await (const event of Stream.fromSSEResponse(response, controller)) {
      if (event.type === 'message_start') { modelName = event.message?.model || modelName; usage = { ...event.message?.usage }; }
      if (event.type === 'message_delta') { finish = event.delta?.stop_reason || finish; usage = { ...usage, ...event.usage }; }
      if (event.type === 'message_stop') stopped = true;
      if (event.type === 'error') throw new Error('Claude 스트림 오류');
      if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
        if (toolBlocks.size >= 128 || !Number.isSafeInteger(event.index) || toolBlocks.has(event.index)) throw new Error('Claude 도구 응답 형식 오류');
        const block = event.content_block;
        toolBlocks.set(event.index, { id: block.id, name: block.name, initial: block.input || {}, arguments: '', closed: false });
      }
      if (event.type === 'content_block_delta' && event.delta?.type === 'input_json_delta') {
        const call = toolBlocks.get(event.index);
        if (!call || call.closed || typeof event.delta.partial_json !== 'string') throw new Error('Claude 도구 입력 형식 오류');
        call.arguments += event.delta.partial_json;
        if (call.arguments.length > 1000000) throw new Error('Claude 도구 입력이 너무 큽니다.');
      }
      if (event.type === 'content_block_stop' && toolBlocks.has(event.index)) toolBlocks.get(event.index).closed = true;
      const block = event.type === 'content_block_start' && event.content_block?.type === 'text' ? event.content_block
        : event.type === 'content_block_delta' && event.delta?.type === 'text_delta' ? event.delta : null;
      if (block?.text) { text += block.text; onText(text); }
    }
    requestSignal.throwIfAborted();
    if (!stopped || [...toolBlocks.values()].some(call => !call.closed)) throw new Error('AI 응답이 중간에 끊겼습니다. 다시 시도하세요.');
    toolCalls = [...toolBlocks.values()].map(call => ({ id: call.id, name: call.name, arguments: call.arguments || JSON.stringify(call.initial) }));
  } else {
    const data = await response.json();
    finish = data.stop_reason;
    usage = data.usage;
    modelName = data.model || model;
    text = (data.content || []).filter(block => block.type === 'text').map(block => block.text).join('');
    toolCalls = (data.content || []).filter(block => block.type === 'tool_use').map(block => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) }));
  }
  if (finish === 'refusal') return { text: '', json: null, model: modelName, refused: true, toolCalls: [] };
  if (!text.trim() && !toolCalls.length) throw Object.assign(new Error('Claude 응답 본문이 비어 있습니다.'), { code: 'EMPTY_RESPONSE' });
  if (finish === 'max_tokens' && (schema || toolCalls.length)) throw Object.assign(new Error('출력 토큰 한도에 도달했습니다. 요청을 나누어 주세요.'), { code: 'OUTPUT_LIMIT' });
  if (toolCalls.length) toolCalls = validateToolCalls(toolCalls, tools);
  return withUsage({ text, json: schema && !toolCalls.length ? parseJson(text) : null, model: modelName, refused: false, toolCalls }, usage);
}

/**
 * One request. messages: [{ role: 'user' | 'assistant', content: string }]. With `schema` (a JSON schema object) the
 * reply is JSON and returned parsed as `json`. `tools` is passed to providers that support tool calling; any
 * `tool_calls` in the answer are returned as `toolCalls`. Returns { text, json, model, refused, toolCalls }.
 */
async function complete({ provider, apiKey, accountId, model, effort = 'high', system, messages, schema = null, tools = null, toolChoice = 'auto', maxTokens = 16000, signal, clients = {}, onText = null, onStreamStart = null, baseURL = null }) {
  if (!isProvider(provider)) throw new Error('지원하지 않는 AI 서비스입니다.');
  const info = PROVIDERS[provider];
  ({ system, messages } = protectRequest({ system, messages }));
  if ((tools?.length || messages?.some(message => message.role === 'tool' || message.toolCalls?.length)) && modelCapabilities(provider, model).nativeToolCalling === 'unsupported-by-adapter') {
    throw Object.assign(new Error('이 연결 방식에서는 네이티브 도구 호출이 지원되지 않습니다. Clio 구조화 응답을 사용하세요.'), { code: 'UNSUPPORTED_TOOL_CALLING' });
  }
  if (!tools?.length && messages?.some(message => message.role === 'tool' || message.toolCalls?.length)) throw Object.assign(new Error('도구 결과에는 등록된 도구 목록이 필요합니다.'), { code: 'INVALID_TOOL_TRANSCRIPT' });
  if (info.kind === 'cli') {
    checkModel(model, provider); checkEffort(effort);
    try { return await (clients.cli || cli.complete)({ provider, model, effort, system, messages, schema, signal, onText }); }
    catch (error) { throw friendlyError(provider, error); }
  }
  if (provider === 'ollama' && !apiKey) apiKey = 'ollama';
  if (!apiKey && info.kind !== 'local') throw new Error(`${info.label}에 로그인하지 않았습니다. 설정 > 클리오 AI에서 로그인하세요.`);
  if (!['key', 'oauth-key', 'local'].includes(info.kind)) throw new Error('지원하지 않는 AI 서비스입니다.');
  checkModel(model, provider); checkEffort(effort);
  try {
    if (provider === 'cloudflare') return await cloudflare.complete({ accountId, apiKey, model, system, messages, schema, maxTokens, signal, onText, onStreamStart }, clients.fetch);
    if (provider === 'anthropic') {
      return await anthropicComplete({ apiKey, model, system, messages, schema, tools, toolChoice, maxTokens, signal, onText, fetchImpl: clients.fetch });
    }
    if (tools?.length) messages = encodeToolTranscript(messages, tools, provider);
    const router = provider === 'openrouter';
    const localBase = provider === 'ollama' ? (baseURL || OLLAMA_DEFAULT_BASE) : baseURL;
    const client = clients[provider]?.(apiKey) || openaiClient(apiKey, provider, localBase);
    const jsonFormat = !schema ? null
      : STRICT_JSON.has(provider) ? { type: 'json_schema', json_schema: { name: 'classtime_result', strict: true, schema } }
        : JSON_MODE.has(provider) ? { type: 'json_object' }
          : null;
    const tokenKey = ['openai', 'groq'].includes(provider) ? 'max_completion_tokens' : 'max_tokens';
    const outputLimit = provider === 'groq' ? Math.min(maxTokens, 8192) : maxTokens;
    // `reasoning_effort` is a reasoning-model parameter; sending it to a plain OpenAI chat model is rejected.
    const reasoning = (provider === 'gemini' && /^gemini-(?:2\.5|[3-9])/.test(model)) || (provider === 'openai' && /^(o\d|gpt-5)/i.test(model));
    const body = {
      model,
      ...(router ? { max_tokens: maxTokens, ...(schema ? { provider: { require_parameters: true } } : {}) }
        : { [tokenKey]: outputLimit }),
      ...(reasoning ? { reasoning_effort: effort } : {}),
      messages: [{ role: 'system', content: schema && jsonFormat?.type !== 'json_schema' ? `${system}\n\n${schemaInstruction(schema)}` : system }, ...messages],
      ...(jsonFormat ? { response_format: jsonFormat } : {}),
      ...(tools ? { tools, ...(toolChoice ? { tool_choice: toolChoice } : {}) } : {})
    };
    async function request(stream) {
      const send = payload => client.chat.completions.create(stream ? { ...payload, stream: true } : payload, { signal });
      let payload = body;
      // Retry only explicit parameter rejection, never timeouts, quota errors, or partial answers.
      for (let attempt = 0; ; attempt++) {
        try { return await send(payload); }
        catch (error) {
          const detail = String(error?.error?.message || error.message || '');
          const rejected = /unsupported|not supported|unknown parameter|not allowed|invalid|not valid|not available|cannot/i.test(detail);
          if (attempt >= 2 || error.status !== 400 || !rejected) throw error;
          signal?.throwIfAborted();
          if (payload.response_format && /response[_ ]format|json[_ ]schema|json[_ ]object|schema/i.test(detail)) {
            const { response_format: _format, ...fallback } = payload;
            fallback.messages = [{ role: 'system', content: `${system}\n\n${schemaInstruction(schema)}` }, ...messages];
            payload = fallback;
          } else if (provider === 'gemini' && payload.reasoning_effort && /reasoning[_ ]effort|thinking[_ ]level|thinking[_ ]budget|thinking config/i.test(detail)) {
            const { reasoning_effort: _effort, ...fallback } = payload;
            payload = fallback;
          } else throw error;
        }
      }
    }
    if (typeof onText === 'function') {
      const stream = await request(true);
      let buffer = '', finish = '', modelName = model, refused = false, toolCalls = [], usage;
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        if (chunk?.error) { const error = new Error(chunk.error.message || '스트림 오류'); error.code = chunk.error.code || chunk.error.status; throw error; }
        onStreamStart?.();
        onStreamStart = null;
        modelName = chunk.model || modelName;
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (choice?.delta?.refusal) refused = true;
        const delta = visibleText(choice?.delta?.content);
        if (delta) { buffer += delta; onText(buffer); }
        if (choice?.delta?.tool_calls) toolCalls = mergeToolCalls(toolCalls, choice.delta.tool_calls, !!tools?.length);
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
      signal?.throwIfAborted();
      if (refused || finish === 'content_filter') return withUsage({ text: '', json: null, model: modelName, refused: true, toolCalls: [] }, usage);
      if (!finish) throw Object.assign(new Error('AI 응답이 중간에 끊겼습니다. 다시 시도하세요.'), { code: 'INCOMPLETE_RESPONSE' });
      if (finish === 'length' && (schema || toolCalls.length)) throw new Error('AI 응답이 너무 길어 중간에 끊겼습니다. 요청을 더 작게 나누어 보세요.');
      toolCalls = toolCalls.filter(Boolean);
      if (tools?.length && toolCalls.length) toolCalls = validateToolCalls(toolCalls, tools);
      else toolCalls = toolCalls.filter(call => call.name);
      if (finish === 'tool_calls' && !toolCalls.length) throw Object.assign(new Error('AI 도구 호출 결과가 비어 있습니다.'), { code: 'INVALID_TOOL_CALL' });
      if (!buffer.trim() && !toolCalls.length) throw Object.assign(new Error(`답변 본문 없이 스트림이 종료되었습니다 (종료 사유: ${finish || '없음'}).`), { code: 'EMPTY_RESPONSE' });
      return withUsage({ text: buffer, json: schema && !toolCalls.length ? parseJson(buffer) : null, model: modelName, refused: false, toolCalls }, usage);
    }
    const response = await request(false);
    signal?.throwIfAborted();
    const choice = response.choices?.[0];
    if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') return withUsage({ text: '', json: null, model: response.model, refused: true, toolCalls: [] }, response.usage);
    const text = visibleText(choice?.message?.content);
    if (choice?.finish_reason === 'length' && (schema || choice?.message?.tool_calls?.length)) throw new Error('AI 응답이 너무 길어 중간에 끊겼습니다. 요청을 더 작게 나누어 보세요.');
    let toolCalls = normalizeToolCalls(choice?.message?.tool_calls, !!tools?.length);
    if (tools?.length && toolCalls.length) toolCalls = validateToolCalls(toolCalls, tools);
    if (choice?.finish_reason === 'tool_calls' && !toolCalls.length) throw Object.assign(new Error('AI 도구 호출 결과가 비어 있습니다.'), { code: 'INVALID_TOOL_CALL' });
    if (!text.trim() && !toolCalls.length) throw Object.assign(new Error(`답변 본문 없이 종료되었습니다 (종료 사유: ${choice?.finish_reason || '없음'}).`), { code: 'EMPTY_RESPONSE' });
    return withUsage({ text, json: schema && !toolCalls.length ? parseJson(text) : null, model: response.model || model, refused: false, toolCalls }, response.usage);
  } catch (error) {
    if (error?.classtime) throw error;
    throw friendlyError(provider, error, apiKey);
  }
}

const invalidTool = () => Object.assign(new Error('AI 도구 호출 형식이 올바르지 않습니다.'), { classtime: true, code: 'INVALID_TOOL_CALL' });
function normalizeToolCalls(calls, strict = false) {
  if (calls == null) return [];
  if (!Array.isArray(calls) || calls.length > 128) throw invalidTool();
  if (strict && calls.some(call => !call || typeof call.function?.name !== 'string' || !call.function.name)) throw invalidTool();
  return calls.filter(call => typeof call?.function?.name === 'string' && call.function.name).map(call => ({
    id: call.id || '', name: call.function.name,
    arguments: typeof call.function.arguments === 'string' ? call.function.arguments : JSON.stringify(call.function.arguments ?? {})
  }));
}
function mergeToolCalls(current, deltas, strict = false) {
  if (!Array.isArray(deltas) || deltas.length > 128) throw invalidTool();
  const next = current.map(item => item && ({ ...item }));
  for (const delta of deltas) {
    if (!delta || typeof delta !== 'object') throw invalidTool();
    if (strict && (!Number.isInteger(delta.index) || delta.index < 0 || delta.index >= 128)) throw invalidTool();
    const index = Number.isInteger(delta.index) && delta.index >= 0 && delta.index < 128 ? delta.index : next.length;
    if (index >= 128) throw invalidTool();
    next[index] ||= { id: '', name: '', arguments: '' };
    const item = next[index];
    if (delta.id) {
      if (strict && item.id && item.id !== delta.id) throw invalidTool();
      item.id = delta.id;
    }
    if (delta.function?.name) item.name += delta.function.name;
    if (typeof delta.function?.arguments === 'string') item.arguments += delta.function.arguments;
    else if (delta.function?.arguments && !item.arguments) item.arguments = JSON.stringify(delta.function.arguments);
    if (item.arguments.length > 1000000 || item.name.length > 64 || String(item.id).length > 256) throw invalidTool();
  }
  return next;
}

// Known free input/output tiers in Google's pricing documentation (2026-12-06).
// Listing a model does NOT reveal the project's billing tier or remaining quota.
const GEMINI_FREE = new Set(['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite']);
const GEMINI_PAID = new Set(['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-neon', 'gemini-3.1-pro-preview']);
const geminiFree = id => GEMINI_FREE.has(id);
function geminiLabel(id) {
  const label = PROVIDERS.gemini.models.find(([model]) => model === id)?.[1] || id;
  return label + (geminiFree(id) ? ' · 무료 할당량' : GEMINI_PAID.has(id) ? ' · 유료 모델' : ' · 요금 확인 필요');
}
function sortGeminiModels(ids) {
  return [...new Set(ids)].sort((a, b) => Number(geminiFree(b)) - Number(geminiFree(a)));
}
function geminiChatModel(id) {
  return typeof id === 'string' && MODEL_ID.test(id) && /^gemini-/i.test(id) &&
    !/(embedding|aqa|tts|image|live|transcri|audio|robotics|computer.use|deep.research|imagen|veo|lyria)/i.test(id);
}

async function listGeminiModels(apiKey, fetchImpl = fetch) {
  const ids = [], seen = new Set();
  let token = '';
  for (let page = 0; page < 30; page++) {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
    url.searchParams.set('pageSize', '100');
    if (token) url.searchParams.set('pageToken', token);
    const response = await fetchImpl(url.toString(), {
      headers: { 'x-goog-api-key': apiKey }, redirect: 'error', signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      const error = new Error('HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    const data = await response.json();
    for (const model of data.models || []) {
      const id = String(model.name || '').replace(/^models\//, '');
      if (geminiChatModel(id) && model.supportedGenerationMethods?.includes('generateContent')) ids.push(id);
    }
    token = data.nextPageToken;
    if (!token) return sortGeminiModels(ids);
    if (seen.has(token)) throw new Error('Google AI Studio 모델 목록의 페이지 토큰이 반복되었습니다.');
    seen.add(token);
  }
  throw new Error('Google AI Studio 모델 목록이 너무 많습니다.');
}

/** Checks a key by listing the account's models. Returns model IDs. */
async function listModels({ provider, apiKey, accountId, clients = {}, baseURL = null }) {
  if (!isProvider(provider) || !['key', 'oauth-key', 'local'].includes(PROVIDERS[provider].kind)) throw new Error('지원하지 않는 AI 서비스입니다.');
  if (provider === 'ollama' && !apiKey) apiKey = 'ollama';
  try {
    if (provider === 'cloudflare') return await cloudflare.listModels({ accountId, apiKey }, clients.fetch);
    if (provider === 'anthropic') return await listAnthropicModels(apiKey, clients.fetch);
    if (provider === 'gemini' && !clients.gemini) return await listGeminiModels(apiKey, clients.fetch);
    const ids = [];
    const localBase = provider === 'ollama' ? (baseURL || OLLAMA_DEFAULT_BASE) : baseURL;
    const client = clients[provider]?.(apiKey) || openaiClient(apiKey, provider, localBase);
    for await (const model of client.models.list({},{ timeout: 20_000, maxRetries: 0 })) {
      if (provider === 'openrouter') {
        if (MODEL_ID.test(model.id) && isFreeRouterModel(model.id)) ids.push(model.id);
        continue;
      }
      if (provider === 'gemini') { if (geminiChatModel(model.id)) ids.push(model.id); continue; }
      if (model.active === false || model.capabilities?.completion_chat === false) continue;
      if (MODEL_ID.test(model.id) && !/(embedding|whisper|tts|dall-e|similarity|rerank|prompt.guard|safeguard|orpheus|moderation|ocr|transcri|classifier)/i.test(model.id)) ids.push(model.id);
      if (ids.length >= 200) break;
    }
    return provider === 'gemini' ? sortGeminiModels(ids) : [...new Set(ids.filter(id => MODEL_ID.test(id)))];
  } catch (error) { throw friendlyError(provider, error, apiKey); }
}

async function listAnthropicModels(apiKey, fetchImpl = fetch) {
  const response = await fetchImpl('https://api.anthropic.com/v1/models?limit=100', {
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    redirect: 'error', signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) { const error = new Error(`HTTP ${response.status}`); error.status = response.status; throw error; }
  const data = await response.json();
  return (data.data || []).map(item => item.id).filter(id => MODEL_ID.test(id));
}

module.exports = { PROVIDERS, CATEGORIES, FREE_LABELS, EFFORTS, EFFORT_IDS, OLLAMA_DEFAULT_BASE, defaultModels,
  isProvider, categoryOf, isFreeRouterModel, geminiFree, geminiLabel, sortGeminiModels, checkModel, checkEffort, complete, listModels, parseJson, friendlyError, safeDiagnostic, mergeToolCalls, modelCapabilities };

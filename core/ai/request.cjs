'use strict';

const { requestUsage, TURN_LIMITS } = require('./context.cjs');
const { protectRequest, redactCredentials } = require('./request-privacy.cjs');
const IDLE_TIMEOUT_MS = 180_000;
const GEMINI_IDLE_MS = 90_000;
const GEMINI_TOTAL_MS = 240_000;
const { PROVIDERS, safeDiagnostic } = require('./providers.cjs');

async function runModel(service, target, request) {
  request = protectRequest(request);
  // All single-call paths, including quick authoring and diagnostics, share this ceiling.
  if (requestUsage(request).used > TURN_LIMITS.maxInputTokens) {
    throw Object.assign(new Error('AI 요청 입력량 한도를 초과했습니다. 요청 범위를 줄여 주세요.'), { code: 'AI_TURN_LIMIT' });
  }
  if (request.maxTokens !== undefined && (!Number.isSafeInteger(request.maxTokens) || request.maxTokens < 1 || request.maxTokens > 32000)) {
    throw Object.assign(new Error('AI 출력 토큰 설정이 올바르지 않습니다.'), { code: 'AI_TURN_LIMIT' });
  }
  const idle = new AbortController();
  const signal = request.signal ? AbortSignal.any([request.signal, idle.signal]) : idle.signal;
  signal.throwIfAborted();
  const { onText, onStreamStart, onWait } = request;
  const gemini = target.provider === 'gemini';
  const online = ['key', 'oauth-key'].includes(PROVIDERS[target.provider]?.kind) || target.provider === 'chatgpt';
  const idleMs = online ? GEMINI_IDLE_MS : IDLE_TIMEOUT_MS;
  let timer, totalTimer, waitTimer, onAbort, active = true, received = false, streamed = false;
  const started = Date.now();
  const label = [PROVIDERS[target.provider]?.label, target.model].filter(Boolean).join(' · ') || 'AI';
  const timeout = (message, code) => idle.abort(Object.assign(new Error(message), { code }));
  const wait = () => {
    if (!active || signal.aborted || received) return;
    onWait?.(`${streamed ? 'AI 응답 수신 중' : 'AI 서버 응답 대기 중'}… (${Math.max(15, Math.round((Date.now() - started) / 1000))}초)`);
    waitTimer = setTimeout(wait, 15000);
  };
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => timeout(online ? `${gemini ? 'Gemini' : 'AI'} 답변 본문을 90초 동안 받지 못했습니다. 빠른 모델이나 연결 상태를 확인하세요.` : 'AI 응답을 3분 동안 받지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.', 'IDLE_TIMEOUT'), idleMs);
  };
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(idle.signal.reason || new DOMException('AI 요청을 취소했습니다.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const receive = onText && (text => {
    if (!active || signal.aborted) return;
    received = true;
    clearTimeout(waitTimer);
    restartTimer();
    onText(text);
  });
  restartTimer();
  const totalMs = online ? GEMINI_TOTAL_MS : 600_000;
  totalTimer = setTimeout(() => timeout('AI 요청이 전체 제한 시간을 초과했습니다.', 'REQUEST_TIMEOUT'), totalMs);
  if (onWait && (online || target.provider === 'ollama')) waitTimer = setTimeout(wait, 15000);
  try {
    // A provider may ignore the signal or fail synchronously while the abort promise is being created.
    const response = (async () => service.run(target, { ...request, signal, onText: receive,
      onStreamStart: (() => {
        if (!active || signal.aborted) return;
        streamed = true;
        if (!online) restartTimer();
        onStreamStart?.();
      }) }))();
    const result = await Promise.race([aborted, response]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (request.signal?.aborted || error?.name === 'AbortError' || error?.message === 'AI 요청을 취소했습니다.') throw new DOMException('AI 요청을 취소했습니다.', 'AbortError');
    if (!target.provider) throw error;
    // Provider-specific errors are already redacted; retain two concise lines at most.
    const detail = redactCredentials(String(error?.message || error)).split('\n').slice(0, 2).map(line => safeDiagnostic(line)).join('\n');
    const wrapped = new Error(`${label} · 답변 생성 실패${idle.signal.aborted ? ` [${error.code || 'TIMEOUT'}]` : ''}\n${detail}`);
    if (typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)) wrapped.code = error.code;
    throw wrapped;
  } finally {
    active = false;
    clearTimeout(timer); clearTimeout(totalTimer); clearTimeout(waitTimer);
    signal.removeEventListener('abort', onAbort);
  }
}

// Read one top-level string from cumulative JSON, even when its closing quote has not arrived.
function jsonStringSoFar(snapshot, field) {
  const source = String(snapshot ?? '').replace(/^\s*(?:```(?:json)?\s*)?/i, '');
  if (!source.startsWith('{')) return null;
  let depth = 0, previous = '';
  for (const match of source.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s"{}\[\],:]+/g)) {
    const token = match[0];
    if (depth === 1 && (previous === '{' || previous === ',') && token === JSON.stringify(field)) {
      const value = /^\s*:\s*"((?:[^"\\]|\\(?:u[\da-fA-F]{4}|["\\/bfnrt]))*)/.exec(source.slice(match.index + token.length));
      if (value) {
        try { return JSON.parse('"' + value[1] + '"').replace(/[\uD800-\uDBFF]$/, ''); }
        catch { return null; }
      }
      return null;
    }
    if (token === '{' || token === '[') depth++;
    if (token === '}' || token === ']') depth--;
    if (!depth) break;
    previous = token;
  }
  return null;
}

module.exports = { runModel, jsonStringSoFar };

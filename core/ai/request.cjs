'use strict';

const IDLE_TIMEOUT_MS = 180_000;

async function runModel(service, target, request) {
  const idle = new AbortController();
  const signal = request.signal ? AbortSignal.any([request.signal, idle.signal]) : idle.signal;
  signal.throwIfAborted();
  const { onText, onStreamStart } = request;
  let timer, onAbort, active = true;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new Error('AI 응답을 3분 동안 받지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.')), IDLE_TIMEOUT_MS);
  };
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(idle.signal.reason || new DOMException('AI 요청을 취소했습니다.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const receive = onText && (text => {
    if (!active || signal.aborted) return;
    restartTimer();
    onText(text);
  });
  restartTimer();
  try {
    // A provider may ignore the signal or fail synchronously while the abort promise is being created.
    const response = (async () => service.run(target, { ...request, signal, onText: receive,
      onStreamStart: onStreamStart && (() => {
        if (!active || signal.aborted) return;
        restartTimer();
        onStreamStart();
      }) }))();
    return await Promise.race([aborted, response]);
  } finally {
    active = false;
    clearTimeout(timer);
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

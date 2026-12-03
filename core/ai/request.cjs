'use strict';

const IDLE_TIMEOUT_MS = 180_000;

async function runModel(service, target, request) {
  const idle = new AbortController();
  const signal = request.signal ? AbortSignal.any([request.signal, idle.signal]) : idle.signal;
  signal.throwIfAborted();
  const { onText } = request;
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
    const response = (async () => service.run(target, { ...request, signal, onText: receive }))();
    return await Promise.race([aborted, response]);
  } finally {
    active = false;
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

module.exports = { runModel };

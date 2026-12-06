'use strict';
const { validateToolCalls } = require('./tool-call-contract.cjs');
const { createUsageTracker } = require('./context.cjs');
const { modelCapabilities } = require('./model-contract.cjs');
const { runModel } = require('./request.cjs');
const { redactCredentials } = require('./request-privacy.cjs');

const MAX_ROUNDS = 4, MAX_CALLS = 8, MAX_RESULT_CHARS = 16000;
const fail = (message, code = 'NATIVE_TOOL_LOOP') => Object.assign(new Error(message), { code });

// Only trusted host code may create a registry. Each entry must explicitly
// validate arguments and authorize the current role/scope before dispatch.
// No shell, file, network or workspace handler is registered by this module.
async function runNativeToolLoop(service, target, { system, messages, registry, signal, maxTokens = 2048, maxRounds = MAX_ROUNDS, requestLimits } = {}) {
  if (modelCapabilities(target.provider, target.model).nativeToolCalling !== 'model-dependent') throw fail('이 연결 방식은 네이티브 도구를 지원하지 않습니다.', 'UNSUPPORTED_TOOL_CALLING');
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS) throw fail('도구 호출 횟수 설정 오류');
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 32000) throw fail('출력 토큰 설정 오류');
  if (!Array.isArray(messages) || messages.some(m => !['user', 'assistant'].includes(m?.role) || typeof m.content !== 'string')) throw fail('초기 대화 형식 오류');
  if (!(registry instanceof Map) || registry.size < 1 || registry.size > MAX_CALLS) throw fail('도구 등록 형식 오류');
  const entries = new Map([...registry].map(([name, entry]) => [name, entry && { ...entry }]));
  const tools = [...entries].map(([name, entry]) => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || entry?.definition?.function?.name !== name || entry.definition.type !== 'function' ||
        entry.definition.function.parameters?.type !== 'object' || typeof entry.validate !== 'function' ||
        typeof entry.authorize !== 'function' || typeof entry.execute !== 'function') throw fail('도구 등록 형식 오류');
    return structuredClone(entry.definition);
  });
  const transcript = messages.map(m => ({ role: m.role, content: m.content }));
  const tracker = createUsageTracker(requestLimits);
  const usedIds = new Set();
  let calls = 0;
  for (let round = 0; round <= maxRounds; round++) {
    signal?.throwIfAborted();
    const request = { system, messages: structuredClone(transcript), tools: structuredClone(tools), toolChoice: round === maxRounds ? 'none' : 'auto', maxTokens, signal };
    tracker.add(request, 'action');
    const response = await runModel(service, target, request);
    tracker.record(response);
    signal?.throwIfAborted();
    if (!response || typeof response !== 'object') throw fail('AI 응답 형식 오류');
    if (response.refused) return { ...response, requestUsage: tracker.summary() };
    if (!response.toolCalls?.length) return { ...response, requestUsage: tracker.summary() };
    if (round === maxRounds) throw fail('도구 호출 반복 한도에 도달했습니다.');
    const proposed = validateToolCalls(response.toolCalls, tools);
    if (calls + proposed.length > MAX_CALLS || proposed.some(call => usedIds.has(call.id))) throw fail('도구 호출 한도 또는 중복 ID 오류');
    // Validate the entire batch before any tool can execute.
    const batch = proposed.map(call => {
      const entry = entries.get(call.name), args = JSON.parse(call.arguments);
      if (entry.validate(structuredClone(args)) !== true) throw fail('도구 입력 검증 실패');
      return { call, entry, args };
    });
    transcript.push({ role: 'assistant', content: typeof response.text === 'string' ? response.text : '', toolCalls: proposed });
    for (const { call, entry, args } of batch) {
      signal?.throwIfAborted();
      usedIds.add(call.id);
      calls++;
      let content, isError = false;
      if (await entry.authorize(structuredClone(args), { signal, callId: call.id }) !== true) {
        content = 'Tool request denied by host policy.'; isError = true;
      } else {
        signal?.throwIfAborted();
        try {
          const value = await entry.execute(structuredClone(args), { signal, callId: call.id });
          content = typeof value === 'string' ? value : JSON.stringify(value ?? null);
          if (typeof content !== 'string') throw fail('도구 결과 형식 오류');
          content = redactCredentials(content);
          if (content.length > MAX_RESULT_CHARS) content = content.slice(0, MAX_RESULT_CHARS) + '\n[Result truncated by ClassTime]';
        } catch {
          signal?.throwIfAborted();
          content = 'Tool execution failed.'; isError = true;
        }
      }
      signal?.throwIfAborted();
      transcript.push({ role: 'tool', toolCallId: call.id, content, isError });
    }
  }
  throw fail('도구 호출 반복 한도에 도달했습니다.');
}
module.exports = { runNativeToolLoop };

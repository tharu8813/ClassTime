'use strict';
// How much remembered conversation is sent with the next AI 도우미 request.
// The bar in the chat is this amount. Past 70% the older turns are folded into one short summary
// so the model keeps the recent exchange and the gist of what came before.
const BUDGET = 12000;
const COMPRESS_AT = 0.7;

function estimateTokens(text) {
  const value = String(text ?? '');
  let tokens = 0;
  for (let index = 0; index < value.length; index++) tokens += value.charCodeAt(index) > 127 ? 1 : 0.25;
  return Math.ceil(tokens);
}

function normalize(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(message => message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string')
    .map(message => ({ role: message.role, content: message.content }));
}

function messageTokens(messages) {
  let total = 0;
  for (const message of messages) total += 4 + estimateTokens(message.content);
  return total;
}

function usage(messages, extra = '') {
  const used = messageTokens(normalize(messages)) + estimateTokens(extra);
  return { used, budget: BUDGET, ratio: Math.max(0, Math.min(1, used / BUDGET)) };
}

function requestUsage({ system = '', messages = [], schema = null } = {}) {
  const systemTokens = estimateTokens(system);
  const messageCount = messageTokens(normalize(messages));
  const schemaTokens = schema ? estimateTokens(JSON.stringify(schema)) : 0;
  const used = systemTokens + messageCount + schemaTokens;
  return { used, budget: BUDGET, ratio: Math.min(1, used / BUDGET), systemTokens, messageTokens: messageCount, schemaTokens, estimated: true };
}

function createUsageTracker() {
  let requests = 0, total = 0, peak = 0, answerTokens = 0, reviewTokens = 0;
  return {
    add(request, phase) {
      const info = requestUsage(request);
      requests++; total += info.used; peak = Math.max(peak, info.used);
      if (phase === 'review') reviewTokens += info.used; else answerTokens += info.used;
      return { ...info, phase, requests, total, peak, answerTokens, reviewTokens };
    },
    summary: () => ({ requests, total, peak, answerTokens, reviewTokens, estimated: true })
  };
}
function clip(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}

// Keep newest messages in order, but bound even a single huge message.
function fitHistory(list) {
  const kept = []; let remaining = BUDGET;
  for (let i = list.length - 1; i >= 0 && remaining > 4; i--) {
    const message = list[i];
    if (4 + estimateTokens(message.content) <= remaining) {
      kept.unshift(message); remaining -= 4 + estimateTokens(message.content); continue;
    }
    if (kept.length) break;
    // Binary search on characters because Korean and ASCII use different estimates.
    let lo = 0, hi = message.content.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (4 + estimateTokens('…' + message.content.slice(-mid)) <= remaining) lo = mid;
      else hi = mid - 1;
    }
    if (lo) kept.unshift({ ...message, content: '…' + message.content.slice(-lo) });
    break;
  }
  return kept;
}

function compressHistory(history) {
  const list = normalize(history);
  const before = messageTokens(list);
  if (before < BUDGET * COMPRESS_AT) return { history: list, compressed: false, ...usage(list) };
  if (list.length <= 2) {
    const clipped = list.map(message => ({ role: message.role, content: clip(message.content, 2000) }));
    const changed = clipped.some((message, index) => message.content !== list[index].content);
    const fitted = fitHistory(clipped);
    return { history: fitted, compressed: changed || fitted.length !== list.length, ...usage(fitted) };
  }
  const recent = list.slice(-2);
  const summary = clip(list.slice(0, -2).map(message => `${message.role === 'user' ? '교사' : 'AI'}: ${clip(message.content, 180)}`).join('\n'), 1600);
  let next = [
    { role: 'user', content: `[이전 대화 요약]\n${summary}` },
    { role: 'assistant', content: '이전 대화를 이 요약으로 압축했습니다. 최근 대화는 그대로 이어집니다.' },
    ...recent
  ];
  if (messageTokens(next) > BUDGET) next[0] = { role: 'user', content: `[이전 대화 요약]\n${clip(summary, 500)}` };
  next = fitHistory(next);
  return { history: next, compressed: true, ...usage(next) };
}

module.exports = { BUDGET, COMPRESS_AT, estimateTokens, usage, requestUsage, createUsageTracker, compressHistory };

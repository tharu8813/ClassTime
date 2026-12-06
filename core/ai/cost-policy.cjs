'use strict';

const { requestUsage } = require('./context.cjs');
// Rates must be supplied by the account owner from the applicable price list.
// USD micro-units (1 USD = 1,000,000 micros) per one million tokens.
// Only token-priced API adapters with an explicit output parameter are eligible.
const ELIGIBLE = new Set(['openai', 'anthropic', 'gemini', 'openrouter', 'groq', 'deepseek', 'grok', 'mistral']);
const MAX_MONEY = 1_000_000_000_000;
const LIMIT = 'AI_COST_LIMIT';
const fail = message => Object.assign(new Error(message), { code: LIMIT });
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_MONEY;

function normalizeCostPolicy(value) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || !money(value.sessionBudgetMicros) || value.sessionBudgetMicros === 0 ||
      !Array.isArray(value.rates) || value.rates.length > 100) throw fail('AI 비용 정책 설정이 올바르지 않습니다.');
  if (value.allowUnpriced !== undefined && typeof value.allowUnpriced !== 'boolean') throw fail('AI 비용 적용 범위 설정이 올바르지 않습니다.');
  const seen = new Set();
  const rates = value.rates.map(rate => {
    if (!ELIGIBLE.has(rate?.provider) || typeof rate.model !== 'string' || !rate.model || rate.model.length > 150 ||
        !money(rate.inputMicrosPerMillion) || !money(rate.outputMicrosPerMillion)) throw fail('AI 모델 단가 설정이 올바르지 않습니다.');
    const key = rate.provider + '\0' + rate.model;
    if (seen.has(key)) throw fail('AI 모델 단가가 중복되었습니다.');
    seen.add(key);
    return { provider: rate.provider, model: rate.model, inputMicrosPerMillion: rate.inputMicrosPerMillion, outputMicrosPerMillion: rate.outputMicrosPerMillion };
  });
  return { sessionBudgetMicros: value.sessionBudgetMicros, rates, ...(value.allowUnpriced === true ? { allowUnpriced: true } : {}) };
}
function quote(input, output, rate) {
  const numerator = BigInt(input) * BigInt(rate.inputMicrosPerMillion) + BigInt(output) * BigInt(rate.outputMicrosPerMillion);
  const micros = (numerator + 999999n) / 1000000n;
  return micros > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(micros);
}

// Per-owner, process-lifetime ledger; reservations are synchronous before dispatch,
// retained on failures and never reduced when usage is missing or smaller.
// This is an estimate guard, not an invoice, spending guarantee or persistent quota.
function createCostLedger() {
  let accounted = 0, requests = 0, unknown = false, unpricedRequests = 0;
  const summary = () => ({ accountedMicros: accounted, requests, unknown, unpricedRequests, scope: 'app-session', estimated: true });
  return {
    summary,
    reserve(policy, target, request) {
      if (!policy) return () => summary();
      if (policy.invalid || (unknown && policy.allowUnpriced !== true)) throw fail('AI 비용을 확인할 수 없습니다. 비용 정책을 확인하세요.');
      const normalized = normalizeCostPolicy(policy);
      const rate = normalized.rates.find(row => row.provider === target.provider && row.model === target.model);
      if (!rate) {
        if (!normalized.allowUnpriced) throw fail('선택한 AI 모델의 비용 단가가 설정되지 않았습니다.');
        // A subscription, local model or unpriced API may have a separate billing model.
        // Do not count its cost as zero or block normal learning when the user selected this scope.
        unpricedRequests++; requests++;
        return () => summary();
      }
      const output = request.maxTokens ?? 16000;
      if (!Number.isSafeInteger(output) || output < 1 || output > 32000) throw fail('AI 출력 예산이 올바르지 않습니다.');
      const reserved = quote(requestUsage(request).used, Math.max(output, target.provider === 'anthropic' ? 256 : 1), rate);
      if (accounted + reserved > normalized.sessionBudgetMicros) throw fail('이번 앱 실행의 AI 추정 비용 한도에 도달했습니다.');
      accounted += reserved; requests++;
      let settled = false;
      return result => {
        if (settled) return summary();
        settled = true;
        const usage = result?.usage;
        const actualRate = result?.model && result.model !== target.model
          ? normalized.rates.find(row => row.provider === target.provider && row.model === result.model) : rate;
        if (!actualRate) { unknown = true; unpricedRequests++; }
        if (actualRate && usage?.source === 'provider-reported') {
          const input = usage.inputTokens, out = usage.outputTokens;
          let actual = null;
          if (Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(out) && out >= 0) {
            actual = quote(input, out, actualRate);
          } else if (Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= 0) {
            const max = Math.max(actualRate.inputMicrosPerMillion, actualRate.outputMicrosPerMillion);
            actual = quote(usage.totalTokens, 0, { inputMicrosPerMillion: max, outputMicrosPerMillion: max });
          }
          if (actual !== null) accounted = Math.min(Number.MAX_SAFE_INTEGER, accounted + Math.max(0, actual - reserved));
        }
        return summary();
      };
    }
  };
}
module.exports = { normalizeCostPolicy, createCostLedger };

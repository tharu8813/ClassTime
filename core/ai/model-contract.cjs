'use strict';

// This describes the adapter, not a verified property of a remote model.
const STRICT = new Set(['openai', 'gemini', 'openrouter']);
const JSON_MODE = new Set(['groq', 'deepseek', 'grok', 'mistral', 'ollama']);
const CLI = new Set(['claude-code-cli', 'codex-cli', 'gemini-cli', 'github-copilot-cli']);
function modelCapabilities(provider, model) {
  const compatible = STRICT.has(provider) || JSON_MODE.has(provider) || provider === 'anthropic';
  const known = compatible || CLI.has(provider) || ['chatgpt', 'anthropic', 'cloudflare'].includes(provider);
  return {
    provider, model,
    knownAdapter: known,
    structuredMode: STRICT.has(provider) || provider === 'chatgpt' ? 'schema'
      : JSON_MODE.has(provider) ? 'json' : known ? 'prompt' : 'unknown',
    nativeToolCalling: compatible ? 'model-dependent' : known ? 'unsupported-by-adapter' : 'unknown',
    modelVerified: false
  };
}

function reportedUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const inputTokens = count(raw.input_tokens ?? raw.prompt_tokens);
  const outputTokens = count(raw.output_tokens ?? raw.completion_tokens);
  const totalTokens = count(raw.total_tokens) ?? (inputTokens !== null && outputTokens !== null &&
    Number.isSafeInteger(inputTokens + outputTokens) ? inputTokens + outputTokens : null);
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  return { inputTokens, outputTokens, totalTokens, source: 'provider-reported' };
}
function withUsage(result, raw) {
  const usage = reportedUsage(raw);
  return usage ? { ...result, usage } : result;
}
module.exports = { modelCapabilities, reportedUsage, withUsage };

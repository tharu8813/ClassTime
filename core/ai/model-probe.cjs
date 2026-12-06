'use strict';
const { modelCapabilities } = require('./model-contract.cjs');
const { runModel } = require('./request.cjs');
const { runNativeToolLoop } = require('./native-tool-loop.cjs');

const SCHEMA = Object.freeze({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false });
const TOOL = Object.freeze({ type: 'function', function: { name: 'clio_probe', description: 'Synthetic diagnostic only; no real action is performed.', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false } } });

// Explicit diagnostics only. No workspace, credentials, history, file or tool execution
// in the prompt. Caller must obtain approval before using a metered service.
async function probeModel(service, target, { nativeTools = false, roundTrip = false, signal } = {}) {
  const capabilities = modelCapabilities(target.provider, target.model);
  const results = [];
  const attempt = async (kind, request, validate) => {
    signal?.throwIfAborted();
    const start = Date.now();
    try {
      const result = await runModel(service, target, { ...request, maxTokens: 512, signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]) });
      const ok = !result.refused && validate(result);
      results.push({ kind, status: ok ? 'passed' : 'invalid-response', elapsedMs: Date.now() - start, usage: result.usage || null });
    } catch (error) {
      signal?.throwIfAborted();
      // Do not persist arbitrary provider text in diagnostics.
      results.push({ kind, status: 'failed', elapsedMs: Date.now() - start, usage: null });
    }
  };
  await attempt('structured', { system: 'Return exactly {"ok":true}.', messages: [{ role: 'user', content: 'Synthetic connection check only.' }], schema: SCHEMA },
    result => result.json?.ok === true && Object.keys(result.json).length === 1);
  if (nativeTools) {
    if (capabilities.nativeToolCalling !== 'model-dependent') results.push({ kind: 'native-tool', status: 'unsupported-by-adapter', elapsedMs: null, usage: null });
    else await attempt('native-tool', { system: 'Call clio_probe exactly once with value "test". Do not answer in prose.', messages: [{ role: 'user', content: 'Run the synthetic diagnostic.' }], tools: [TOOL] }, result => {
      if (result.toolCalls?.length !== 1 || result.toolCalls[0].name !== 'clio_probe') return false;
      try { const args = JSON.parse(result.toolCalls[0].arguments); return args?.value === 'test' && Object.keys(args).length === 1; }
      catch { return false; }
    });
  }
  if (roundTrip) {
    if (capabilities.nativeToolCalling !== 'model-dependent') results.push({ kind: 'native-round-trip', status: 'unsupported-by-adapter', elapsedMs: null, usage: null });
    else {
      const start = Date.now();
      let invoked = 0;
      try {
        const registry = new Map([['clio_probe', { definition: TOOL,
          validate: args => args.value === 'test' && Object.keys(args).length === 1,
          authorize: () => invoked === 0,
          execute: () => { invoked++; return 'CLIO_PROBE_CONFIRMED'; }
        }]]);
        const result = await runNativeToolLoop(service, target, {
          system: 'Call clio_probe once with value "test". After receiving the result, repeat the result exactly without any further tool calls.',
          messages: [{ role: 'user', content: 'Synthetic tool round-trip diagnostic only.' }],
          registry, maxRounds: 1, maxTokens: 512,
          signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])])
        });
        results.push({ kind: 'native-round-trip', status: invoked === 1 && result.text?.trim() === 'CLIO_PROBE_CONFIRMED' ? 'passed' : 'invalid-response', elapsedMs: Date.now() - start, usage: result.requestUsage || null });
      } catch {
        signal?.throwIfAborted();
        results.push({ kind: 'native-round-trip', status: 'failed', elapsedMs: Date.now() - start, usage: null });
      }
    }
  }
  return { ...capabilities, checksPassed: results.every(result => result.status === 'passed'), results };
}
module.exports = { probeModel };

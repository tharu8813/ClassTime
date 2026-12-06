'use strict';
const { validateToolCalls } = require('./tool-call-contract.cjs');

// Canonical transcript is host-owned. Every result must refer to an outstanding
// assistant proposal. All results for a batch must precede the next message.
function encodeToolTranscript(messages, tools, provider) {
  const output = [], pending = new Set(), seen = new Set();
  const fail = () => { throw Object.assign(new Error('AI 도구 결과 대화 형식 오류'), { classtime: true, code: 'INVALID_TOOL_TRANSCRIPT' }); };
  const anthropic = provider === 'anthropic';
  const add = (role, content) => output.push({ role, content });
  let results = [];
  for (const message of messages) {
    if (!message || typeof message.content !== 'string') fail();
    if (message.role === 'tool') {
      if (!pending.delete(message.toolCallId) || message.content.length > 20000) fail();
      if (anthropic) {
        results.push({ type: 'tool_result', tool_use_id: message.toolCallId, content: message.content, ...(message.isError === true ? { is_error: true } : {}) });
        if (!pending.size) { add('user', results); results = []; }
      } else output.push({ role: 'tool', tool_call_id: message.toolCallId, content: message.content });
      continue;
    }
    if (pending.size || !['user', 'assistant'].includes(message.role)) fail();
    if (message.toolCalls?.length) {
      if (message.role !== 'assistant') fail();
      const calls = validateToolCalls(message.toolCalls, tools);
      for (const call of calls) {
        if (seen.has(call.id)) fail();
        seen.add(call.id); pending.add(call.id);
      }
      if (anthropic) {
        const blocks = message.content ? [{ type: 'text', text: message.content }] : [];
        blocks.push(...calls.map(call => ({ type: 'tool_use', id: call.id, name: call.name, input: JSON.parse(call.arguments) })));
        add('assistant', blocks);
      } else output.push({ role: 'assistant', content: message.content || null, tool_calls: calls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } })) });
    } else add(message.role, message.content);
  }
  if (pending.size) fail();
  return output;
}
module.exports = { encodeToolTranscript };

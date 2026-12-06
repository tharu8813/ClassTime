'use strict';

// Validation of an untrusted proposal, not authorization to execute it.
// The existing role/scope/approval checks still govern all actual Clio tools.
function validateToolCalls(calls, tools) {
  const allowed = new Set((tools || []).map(tool => tool?.function?.name).filter(Boolean));
  const ids = new Set();
  const fail = () => { throw Object.assign(new Error('AI 도구 호출의 이름, ID 또는 입력 형식이 올바르지 않습니다.'), { classtime: true, code: 'INVALID_TOOL_CALL' }); };
  if (!Array.isArray(calls) || calls.length > 128) fail();
  return calls.map(call => {
    if (!call || typeof call.id !== 'string' || !call.id || call.id.length > 256 || ids.has(call.id) ||
        typeof call.name !== 'string' || !allowed.has(call.name) || typeof call.arguments !== 'string' || call.arguments.length > 1000000) fail();
    let args;
    try { args = JSON.parse(call.arguments); } catch { fail(); }
    if (!args || typeof args !== 'object' || Array.isArray(args)) fail();
    ids.add(call.id);
    return { id: call.id, name: call.name, arguments: JSON.stringify(args) };
  });
}
module.exports = { validateToolCalls };

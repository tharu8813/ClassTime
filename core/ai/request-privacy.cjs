'use strict';

// Best-effort detection, not a general PII or secret scanner. Preserve line
// breaks and leave the original workspace/history untouched.
const REDACTED = '[ClassTime: credential omitted]';
function redactCredentials(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{35}|gsk_[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})/g, REDACTED)
    .replace(/(\bBearer[ \t]+)[A-Za-z0-9._~+\/=-]{16,}/gi, '$1' + REDACTED)
    .replace(/(-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----)([\s\S]*?)(-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g,
      (_, begin, body, end) => begin + body.replace(/[^\r\n]+/g, REDACTED) + end);
}
function redactToolArguments(value) {
  if (typeof value !== 'string') return value;
  // Redact decoded strings before re-encoding so escaped JSON cannot hide a secret.
  try {
    const parsed = JSON.parse(value);
    return JSON.stringify(parsed, (_, item) => typeof item === 'string' ? redactCredentials(item) : item);
  } catch { return redactCredentials(value); }
}
function protectRequest(request) {
  return {
    ...request,
    system: redactCredentials(request.system),
    messages: Array.isArray(request.messages) ? request.messages.map(message => ({
      ...message,
      content: redactCredentials(message.content),
      ...(Array.isArray(message.toolCalls) ? { toolCalls: message.toolCalls.map(call => ({ ...call, arguments: redactToolArguments(call.arguments) })) } : {})
    })) : request.messages
  };
}
module.exports = { redactCredentials, protectRequest, REDACTED };

import { timingSafeEqual } from 'node:crypto';

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_OUTPUT_TOKENS = 4096;
const encoder = new TextEncoder();

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBody(request) {
  if (!request.body) throw new Error('Missing body');
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    bytes += value.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error('Request too large');
    }
    text += decoder.decode(value, { stream: true });
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/ai') return reply({ error: 'not_found' }, 404);
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405);
    if (!/^[a-f0-9]{64}$/.test(env.CLASSROOM_KEY || '')) return reply({ error: 'unconfigured' }, 503);
    const expected = encoder.encode(`Bearer ${env.CLASSROOM_KEY}`);
    const supplied = encoder.encode(request.headers.get('Authorization') || '');
    if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
      return reply({ error: 'unauthorized' }, 401);
    }
    let body;
    try { body = await readBody(request); } catch { return reply({ error: 'invalid_body' }, 400); }
    const { messages, schema, maxTokens, stream = false } = body || {};
    if (!Array.isArray(messages) || messages.length < 2 || messages.length > 50 ||
      !messages.every((message, index) => message && typeof message.content === 'string' &&
        (index === 0 ? message.role === 'system' : ['user', 'assistant'].includes(message.role))) ||
      (schema != null && (typeof schema !== 'object' || Array.isArray(schema))) ||
      typeof stream !== 'boolean' || !Number.isSafeInteger(maxTokens) || maxTokens < 1) {
      return reply({ error: 'invalid_request' }, 400);
    }
    try {
      const modelMessages = messages.map(({ role, content }) => ({ role, content }));
      if (stream && schema) {
        // Workers AI JSON Mode only works with a buffered response.
        modelMessages[0].content += '\n\nReturn only a single JSON object matching this schema. Do not use Markdown fences.\n' + JSON.stringify(schema);
      }
      const result = await env.AI.run(MODEL, {
        messages: modelMessages,
        max_tokens: Math.min(maxTokens, MAX_OUTPUT_TOKENS),
        ...(stream ? { stream: true } : schema ? { response_format: { type: 'json_schema', json_schema: schema } } : {})
      });
      if (stream && result instanceof ReadableStream) {
        return new Response(result, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
      }
      const text = result?.response;
      if (typeof text !== 'string' && !(schema && text && typeof text === 'object')) return reply({ error: 'invalid_response' }, 502);
      return reply({ text: typeof text === 'string' ? text : JSON.stringify(text), model: MODEL });
    } catch (error) {
      if (error?.status === 429 || /quota|rate limit|neurons/i.test(error?.message || '')) return reply({ error: 'limit' }, 429);
      return reply({ error: 'inference_failed' }, 502);
    }
  }
};


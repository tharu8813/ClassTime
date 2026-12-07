import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { readJsonBody } from '../../src/http/body.ts';
import { makeTestApp } from '../helpers/app.ts';

const Sample = z.strictObject({ title: z.string().max(10) });

async function appWithEcho() {
  const testApp = await makeTestApp();
  testApp.app.post('/v1/test-echo', async (c) => c.json({ data: await readJsonBody(c, Sample, 32) }));
  return testApp;
}

const post = (body: string, type = 'application/json') => ({
  method: 'POST',
  headers: { 'Content-Type': type, 'Content-Length': String(new TextEncoder().encode(body).byteLength) },
  body,
});

describe('readJsonBody', () => {
  it('accepts a valid body', async () => {
    const { request } = await appWithEcho();
    const res = await request('/v1/test-echo', post('{"title":"ok"}'));
    expect(res.status).toBe(200);
  });

  it('rejects unknown fields with details', async () => {
    const { request } = await appWithEcho();
    const res = await request('/v1/test-echo', post('{"title":"ok","role":"admin"}'));
    expect(res.status).toBe(400);
    expect(ErrorResponse.parse(await res.json()).error.details?.[0]?.issue).toBe('unrecognized_keys');
  });

  it('rejects invalid JSON', async () => {
    const { request } = await appWithEcho();
    const res = await request('/v1/test-echo', post('{"title":'));
    expect(ErrorResponse.parse(await res.json()).error.details).toEqual([{ field: 'body', issue: 'invalid_json' }]);
  });

  it('rejects another media type (415)', async () => {
    const { request } = await appWithEcho();
    expect((await request('/v1/test-echo', post('{"title":"ok"}', 'text/plain'))).status).toBe(415);
  });

  it('stops reading past the route limit even when Content-Length is small (413)', async () => {
    const { request } = await appWithEcho();
    const res = await request('/v1/test-echo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '10' },
      body: JSON.stringify({ title: 'x'.repeat(100) }),
    });
    expect(res.status).toBe(413);
  });
});

import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { Enrollment, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const row = {
  id: '55555555-6666-4777-8888-999999999999',
  workspace_id: '22222222-3333-4444-8555-666666666666',
  lesson_title: 'synthetic lesson',
  status: 'active',
  is_live: true,
  approval_required: true,
  snapshot_id: '33333333-4444-4555-8666-777777777777',
  version_number: 1,
  requested_at: '2026-12-09T01:00:00Z',
  approved_at: '2026-12-09T01:00:00Z',
  status_changed_at: '2026-12-09T01:00:00Z',
};

describe('cached enrollment join receipt', () => {
  it('rechecks current actor state without repeating join mutations; preserves key conflicts', async () => {
    let state = { ...row };
    let visible = true;
    let reads = 0;
    let writes = 0;
    let pageMode = false;
    const firstPage = Array.from({ length: 200 }, (_, i) => ({
      ...row, id: '11111111-2222-4333-8444-' + String(i).padStart(12, '0'),
      requested_at: '2026-12-10T01:00:00Z',
    }));
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/join_publication': () => {
        writes++;
        return Response.json({ outcome: 'joined', created: true, enrollment: row });
      },
      'POST /rest/v1/rpc/list_my_enrollments': (call) => {
        reads++;
        const body = call.body as Record<string, unknown>;
        expect(body.p_actor_id).toBe(TEST_USER_ID);
        if (pageMode && body.p_cursor_id === null) return Response.json([...firstPage, state]);
        if (pageMode) expect(body.p_cursor_id).toBe(firstPage[199]!.id);
        return Response.json(visible ? [state] : []);
      },
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const key = crypto.randomUUID();
    const bindings = { ...env, SUPABASE_SECRET_KEY: 'sb_secret_test', JOIN_CODE_HMAC_SECRET: 'synthetic-join-secret' } as Env;
    const join = (code = '123456') => {
      const body = JSON.stringify({ code });
      return request('/v1/enrollments:join', {
        method: 'POST',
        headers: { ...bearer(token), 'Idempotency-Key': key, 'Content-Type': 'application/json', 'Content-Length': String(new TextEncoder().encode(body).byteLength) },
        body,
      }, bindings);
    };
    const first = await join();
    expect(first.status).toBe(201);
    expect(dataEnvelope(Enrollment).parse(await first.json()).data.status).toBe('active');
    expect(writes).toBe(1);
    expect(reads).toBe(0);

    pageMode = true;
    state = { ...state, status: 'pending', is_live: false };
    const pending = await join();
    expect(pending.status).toBe(201);
    expect(dataEnvelope(Enrollment).parse(await pending.json()).data).toMatchObject({ status: 'pending', isLive: false });
    expect(reads).toBe(2);
    pageMode = false;

    for (const status of ['withdrawn', 'rejected']) {
      state = { ...state, status };
      const response = await join();
      expect(response.status).toBe(200);
      expect(dataEnvelope(Enrollment).parse(await response.json()).data.status).toBe(status);
    }
    state = { ...state, status: 'blocked' };
    expect((await join()).status).toBe(403);
    const beforeConflict = reads;
    expect((await join('654321')).status).toBe(409);
    expect(reads).toBe(beforeConflict);
    visible = false;
    expect((await join()).status).toBe(404);
    expect(writes).toBe(1);
  });
});

describe('cached enrollment withdrawal receipt', () => {
  it('never withdraws a later enrollment again or returns stale cancellation success', async () => {
    let state = { ...row };
    let visible = true;
    let reads = 0;
    let writes = 0;
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/rpc/withdraw_enrollment': (call) => {
        writes++;
        expect(call.body).toMatchObject({ p_actor_id: TEST_USER_ID, p_enrollment_id: row.id });
        state = { ...state, status: 'withdrawn' };
        return Response.json([state]);
      },
      'POST /rest/v1/rpc/list_my_enrollments': (call) => {
        reads++;
        expect(call.body).toMatchObject({ p_actor_id: TEST_USER_ID });
        return Response.json(visible ? [state] : []);
      },
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const key = crypto.randomUUID();
    const bindings = { ...env, SUPABASE_SECRET_KEY: 'sb_secret_test', JOIN_CODE_HMAC_SECRET: 'synthetic-join-secret' } as Env;
    const withdraw = (idempotencyKey = key) => request(`/v1/enrollments/${row.id}:withdraw`, {
      method: 'POST',
      headers: { ...bearer(token), 'Idempotency-Key': idempotencyKey },
    }, bindings);
    const first = await withdraw();
    expect(first.status).toBe(200);
    expect(dataEnvelope(Enrollment).parse(await first.json()).data.status).toBe('withdrawn');
    expect(reads).toBe(0);
    expect(writes).toBe(1);

    state = { ...state, is_live: false };
    const replay = await withdraw();
    expect(replay.status).toBe(200);
    expect(dataEnvelope(Enrollment).parse(await replay.json()).data).toMatchObject({ status: 'withdrawn', isLive: false });
    for (const status of ['pending', 'active', 'rejected']) {
      state = { ...state, status };
      expect((await withdraw()).status).toBe(409);
      expect(state.status).toBe(status);
    }
    state = { ...state, status: 'blocked' };
    expect((await withdraw()).status).toBe(403);
    visible = false;
    expect((await withdraw()).status).toBe(404);
    expect(writes).toBe(1);

    // A new intentional withdrawal has its own key and still runs normally.
    visible = true;
    state = { ...state, status: 'active' };
    expect((await withdraw(crypto.randomUUID())).status).toBe(200);
    expect(writes).toBe(2);
    expect(state.status).toBe('withdrawn');
  });
});

import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  ErrorResponse,
  SupportMessage,
  SupportTicketDetail,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, type RecordedCall } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

// Retry behaviour a desktop or web client meets after a lost response, a timeout or an overloaded server.
const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const TICKET_ID = '55555555-5555-4555-8555-555555555555';
const MSG_ID = '66666666-6666-4666-8666-666666666666';
const NOW = '2026-12-09T09:30:00.000Z';

const uniqueViolation = () => Response.json(
  { code: '23505', message: 'duplicate key value violates unique constraint', details: null, hint: null },
  { status: 409 },
);
const ticketRow = (overrides: Record<string, unknown> = {}) => ({
  id: TICKET_ID, requester_id: TEST_USER_ID, category: 'bug', subject: '실행 버튼 오류', status: 'open', priority: 0,
  assigned_admin_id: null, created_at: NOW, updated_at: NOW, resolved_at: null, closed_at: null, ...overrides,
});
const messageRow = (body: string) => ({
  id: MSG_ID, ticket_id: TICKET_ID, sender_kind: 'requester', visibility: 'customer', body, created_at: NOW,
});

function jsonReq(body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method: 'POST',
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

/** A fresh key per test: the Cache API replay must not hide the DB path these tests exercise. */
const freshKey = () => crypto.randomUUID();

describe('Retry-After on retryable errors (API_CONTRACT.md 1.6)', () => {
  it('adds a default Retry-After to a 503 that did not set one', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/support/tickets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      { ...env, WRITE_FREEZE: 'true' } as Env);
    expect(res.status).toBe(503);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('maintenance');
    expect(res.headers.get('Retry-After')).toBe('30');
  });

  it('adds a default Retry-After to a 429 mapped from a DB guard', async () => {
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/support_tickets': () => Response.json(
        { code: 'P0001', message: 'Join code rate limit exceeded', details: null, hint: null }, { status: 400 }),
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const res = await app.request('/v1/support/tickets',
      jsonReq({ category: 'bug', subject: '제목', body: '내용' }, { ...auth, 'Idempotency-Key': freshKey() }), serverEnv());
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
  });

  it('keeps an explicit Retry-After and adds none to non-retryable errors', async () => {
    const { request } = await makeTestApp();
    const missing = await request('/v1/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Retry-After')).toBeNull();
    const unauthorized = await request('/v1/me');
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get('Retry-After')).toBeNull();
  });
});

describe('support writes survive a lost response', () => {
  it('returns the stored ticket when the same request reached the DB before', async () => {
    const calls: RecordedCall[] = [];
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/support_tickets': uniqueViolation,
      'GET /rest/v1/support_tickets': (call) => {
        calls.push(call);
        return Response.json([ticketRow()]);
      },
      'GET /rest/v1/support_messages': (call) => {
        calls.push(call);
        return Response.json([messageRow('오류가 발생합니다.')]);
      },
      'POST /rest/v1/support_messages': () => {
        throw new Error('the stored first message must not be inserted again');
      },
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const key = freshKey();
    const res = await app.request('/v1/support/tickets',
      jsonReq({ category: 'bug', subject: '실행 버튼 오류', body: '오류가 발생합니다.' }, { ...auth, 'Idempotency-Key': key }), serverEnv());
    expect(res.status).toBe(201);
    const body = dataEnvelope(SupportTicketDetail).parse(await res.json());
    expect(body.data.ticket.id).toBe(TICKET_ID);
    expect(body.data.messages.map((m) => m.id)).toEqual([MSG_ID]);
    // Lookups stay scoped to the caller and the request id.
    expect(calls[0]?.url.searchParams.get('requester_id')).toBe(`eq.${TEST_USER_ID}`);
    expect(calls[0]?.url.searchParams.get('request_id')).toBe(`eq.${key}`);
    expect(calls[1]?.url.searchParams.get('sender_user_id')).toBe(`eq.${TEST_USER_ID}`);
  });

  it('finishes a ticket whose first message was never stored', async () => {
    let inserted = 0;
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/support_tickets': uniqueViolation,
      'GET /rest/v1/support_tickets': () => Response.json([ticketRow()]),
      'GET /rest/v1/support_messages': () => Response.json([]),
      'POST /rest/v1/support_messages': (call) => {
        inserted += 1;
        return Response.json([messageRow((call.body as { body: string }).body)]);
      },
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const res = await app.request('/v1/support/tickets',
      jsonReq({ category: 'bug', subject: '실행 버튼 오류', body: '오류가 발생합니다.' }, { ...auth, 'Idempotency-Key': freshKey() }), serverEnv());
    expect(res.status).toBe(201);
    expect(inserted).toBe(1);
  });

  it('rejects a reused key with different ticket content as idempotency_conflict', async () => {
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/support_tickets': uniqueViolation,
      'GET /rest/v1/support_tickets': () => Response.json([ticketRow({ subject: '다른 제목' })]),
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const res = await app.request('/v1/support/tickets',
      jsonReq({ category: 'bug', subject: '실행 버튼 오류', body: '오류가 발생합니다.' }, { ...auth, 'Idempotency-Key': freshKey() }), serverEnv());
    expect(res.status).toBe(409);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('idempotency_conflict');
  });

  it('returns the stored reply on a retried message and rejects a different body', async () => {
    const stored = '추가 정보입니다.';
    const db = fakeDb({ roles: ['student'] }, {
      'GET /rest/v1/support_tickets': () => Response.json([{ id: TICKET_ID, requester_id: TEST_USER_ID }]),
      'POST /rest/v1/support_messages': uniqueViolation,
      'GET /rest/v1/support_messages': () => Response.json([messageRow(stored)]),
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const same = await app.request(`/v1/support/tickets/${TICKET_ID}/messages`,
      jsonReq({ body: stored }, { ...auth, 'Idempotency-Key': freshKey() }), serverEnv());
    expect(same.status).toBe(201);
    expect(dataEnvelope(SupportMessage).parse(await same.json()).data.id).toBe(MSG_ID);

    const different = await app.request(`/v1/support/tickets/${TICKET_ID}/messages`,
      jsonReq({ body: '다른 내용' }, { ...auth, 'Idempotency-Key': freshKey() }), serverEnv());
    expect(different.status).toBe(409);
    expect(ErrorResponse.parse(await different.json()).error.code).toBe('idempotency_conflict');
  });

  it('marks a Cache API replay with Idempotent-Replayed', async () => {
    let tickets = 0;
    const db = fakeDb({ roles: ['student'] }, {
      'POST /rest/v1/support_tickets': () => {
        tickets += 1;
        return Response.json([ticketRow()]);
      },
      'POST /rest/v1/support_messages': (call) => Response.json([messageRow((call.body as { body: string }).body)]),
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const key = freshKey();
    const payload = { category: 'bug', subject: '실행 버튼 오류', body: '오류가 발생합니다.' };
    const first = await app.request('/v1/support/tickets', jsonReq(payload, { ...auth, 'Idempotency-Key': key }), serverEnv());
    expect(first.status).toBe(201);
    expect(first.headers.get('Idempotent-Replayed')).toBeNull();
    const again = await app.request('/v1/support/tickets', jsonReq(payload, { ...auth, 'Idempotency-Key': key }), serverEnv());
    expect(again.status).toBe(201);
    // The Cache API is best effort; when it answered, the client is told so and no second ticket exists.
    if (again.headers.get('Idempotent-Replayed') === 'true') expect(tickets).toBe(1);
  });
});

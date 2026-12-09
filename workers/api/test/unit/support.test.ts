import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  ErrorResponse,
  SupportMessage,
  SupportTicketDetail,
  SupportTicketSummary,
  dataEnvelope,
  pageEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { redactSensitiveText } from '../../src/services/support.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { OTHER_USER_ID, fakeDb } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const TICKET_ID = '55555555-5555-4555-8555-555555555555';
const MSG_ID_1 = '66666666-6666-4666-8666-666666666666';
const MSG_ID_2 = '77777777-7777-4777-8777-777777777777';
const IDEMP_1 = '88888888-8888-4888-8888-888888888888';
const IDEMP_2 = '99999999-9999-4999-8999-999999999999';
const NOW = '2026-12-09T09:30:00.000Z';

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('customer support API (/v1/support/tickets)', () => {
  it('creates a ticket idempotently and enforces owner-only access with customer visibility', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/support_tickets': (call) => {
          const payload = call.body as Record<string, unknown>;
          expect(payload['requester_id']).toBe(TEST_USER_ID);
          return Response.json([
            {
              id: TICKET_ID,
              requester_id: TEST_USER_ID,
              category: payload['category'],
              subject: payload['subject'],
              status: 'open',
              priority: 0,
              assigned_admin_id: null,
              created_at: NOW,
              updated_at: NOW,
              resolved_at: null,
              closed_at: null,
            },
          ]);
        },
        'POST /rest/v1/support_messages': (call) => {
          const payload = call.body as Record<string, unknown>;
          expect(payload['sender_kind']).toBe('requester');
          expect(payload['visibility']).toBe('customer');
          return Response.json([
            {
              id: MSG_ID_1,
              ticket_id: TICKET_ID,
              sender_kind: 'requester',
              visibility: 'customer',
              body: payload['body'],
              created_at: NOW,
            },
          ]);
        },
        'GET /rest/v1/support_tickets': (call) => {
          expect(call.url.searchParams.get('requester_id')).toBe(`eq.${TEST_USER_ID}`);
          return Response.json([
            {
              id: TICKET_ID,
              requester_id: TEST_USER_ID,
              category: 'bug',
              subject: '실행 버튼 오류',
              status: 'open',
              priority: 0,
              assigned_admin_id: null,
              created_at: NOW,
              updated_at: NOW,
              resolved_at: null,
              closed_at: null,
            },
          ]);
        },
        'GET /rest/v1/support_messages': (call) => {
          // Customer endpoint MUST filter visibility=eq.customer so internal notes never leak.
          expect(call.url.searchParams.get('visibility')).toBe('eq.customer');
          return Response.json([
            {
              id: MSG_ID_1,
              ticket_id: TICKET_ID,
              sender_kind: 'requester',
              visibility: 'customer',
              body: '오류가 발생합니다.',
              created_at: NOW,
            },
          ]);
        },
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));

    const createRes = await app.request(
      '/v1/support/tickets',
      jsonReq(
        'POST',
        { category: 'bug', subject: '실행 버튼 오류', body: '오류가 발생합니다.' },
        { ...auth, 'Idempotency-Key': IDEMP_1 },
      ),
      serverEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = dataEnvelope(SupportTicketDetail).parse(await createRes.json());
    expect(created.data.ticket.id).toBe(TICKET_ID);
    expect(created.data.messages).toHaveLength(1);

    // Same Idempotency-Key + different payload → 409 idempotency_conflict
    const conflictRes = await app.request(
      '/v1/support/tickets',
      jsonReq(
        'POST',
        { category: 'question', subject: '다른 제목', body: '다른 내용' },
        { ...auth, 'Idempotency-Key': IDEMP_1 },
      ),
      serverEnv(),
    );
    expect(conflictRes.status).toBe(409);
    expect(ErrorResponse.parse(await conflictRes.json()).error.code).toBe('idempotency_conflict');

    // List caller's tickets
    const listRes = await app.request('/v1/support/tickets', { headers: auth }, serverEnv());
    expect(listRes.status).toBe(200);
    const listBody = pageEnvelope(SupportTicketSummary).parse(await listRes.json());
    expect(listBody.data).toHaveLength(1);

    // Get ticket detail
    const detailRes = await app.request(`/v1/support/tickets/${TICKET_ID}`, { headers: auth }, serverEnv());
    expect(detailRes.status).toBe(200);
    const detail = dataEnvelope(SupportTicketDetail).parse(await detailRes.json());
    expect(detail.data.messages.every((m) => m.visibility === 'customer')).toBe(true);

    // Add reply
    const replyRes = await app.request(
      `/v1/support/tickets/${TICKET_ID}/messages`,
      jsonReq('POST', { body: '추가 정보입니다.' }, { ...auth, 'Idempotency-Key': IDEMP_2 }),
      serverEnv(),
    );
    expect(replyRes.status).toBe(201);
    dataEnvelope(SupportMessage).parse(await replyRes.json());
  });

  it('returns 404 when trying to view or reply to another user ticket', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      {
        'GET /rest/v1/support_tickets': (call) => {
          expect(call.url.searchParams.get('requester_id')).toBe(`eq.${OTHER_USER_ID}`);
          return Response.json([]);
        },
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const otherAuth = bearer(await app.signer.sign(validClaims({ sub: OTHER_USER_ID })));

    const getRes = await app.request(`/v1/support/tickets/${TICKET_ID}`, { headers: otherAuth }, serverEnv());
    expect(getRes.status).toBe(404);

    const postRes = await app.request(
      `/v1/support/tickets/${TICKET_ID}/messages`,
      jsonReq('POST', { body: '침입 시도' }, { ...otherAuth, 'Idempotency-Key': IDEMP_2 }),
      serverEnv(),
    );
    expect(postRes.status).toBe(404);
  });

  it('redacts JWTs, Supabase keys, Resend keys, and emails from log summaries', () => {
    const raw =
      'Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signature12345 failed with sb_secret_abc123456 and re_123456_abcdefgh for user@example.com';
    const redacted = redactSensitiveText(raw);
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).not.toContain('sb_secret_');
    expect(redacted).not.toContain('re_123456_');
    expect(redacted).not.toContain('user@example.com');
    expect(redacted).toContain('[REDACTED_JWT]');
    expect(redacted).toContain('[REDACTED_SUPABASE_KEY]');
    expect(redacted).toContain('[REDACTED_RESEND_KEY]');
    expect(redacted).toContain('[REDACTED_EMAIL]');
  });
});

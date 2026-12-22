import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { CursorTimestamp, encodeCursor } from '../../src/http/headers.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, type RecordedCall } from '../helpers/fake-db.ts';
import { validClaims } from '../helpers/tokens.ts';

// Page cursors are client input: a forged timestamp must be a 400, never a PostgREST filter or an upstream 500.
const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const ID = '55555555-5555-4555-8555-555555555555';

describe('page cursor timestamps', () => {
  it.each([
    '2026-12-09T09:30:00.000Z',
    '2026-12-09T09:30:00.123456+00:00',
    '2026-12-09 09:30:00.123+00',
    '2026-12-09T09:30:00+0900',
  ])('accepts the database and ISO form %s', (value) => {
    expect(CursorTimestamp.safeParse(value).success).toBe(true);
  });

  it.each([
    '2026-12-09T09:30:00Z),requester_id.neq.x',
    '2026-12-09T09:30:00Z,id.gt.0',
    '2026-13-45T99:99:99Z',
    'yesterday',
    '',
  ])('rejects %s', (value) => {
    expect(CursorTimestamp.safeParse(value).success).toBe(false);
  });

  it('answers 400 invalid_cursor for a forged support list cursor without calling the database list', async () => {
    const listCalls: RecordedCall[] = [];
    const db = fakeDb({ roles: ['student'] }, {
      'GET /rest/v1/support_tickets': (call) => {
        listCalls.push(call);
        return Response.json([]);
      },
    });
    const app = await makeTestApp({ fetch: db.fetch });
    const auth = bearer(await app.signer.sign(validClaims()));
    const forged = encodeCursor({ updatedAt: '2026-12-09T09:30:00Z),id.gt.0', id: ID });
    const res = await app.request(`/v1/support/tickets?cursor=${forged}`, { headers: auth }, serverEnv());
    expect(res.status).toBe(400);
    const body = ErrorResponse.parse(await res.json());
    expect(body.error.details).toEqual([{ field: 'cursor', issue: 'invalid_cursor' }]);
    expect(listCalls).toHaveLength(0);

    const valid = encodeCursor({ updatedAt: '2026-12-09T09:30:00.123456+00:00', id: ID });
    const ok = await app.request(`/v1/support/tickets?cursor=${valid}`, { headers: auth }, serverEnv());
    expect(ok.status).toBe(200);
    expect(listCalls).toHaveLength(1);
  });
});

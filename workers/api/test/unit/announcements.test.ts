import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  Announcement,
  AnnouncementPage,
  ErrorResponse,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const WS_ID = '22222222-2222-4222-8222-222222222222';
const PUB_ID = '33333333-3333-4333-8333-333333333333';
const ANN_ID = '44444444-4444-4444-8444-444444444444';
const NOW = '2026-12-09T06:10:00.000Z';

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('classroom announcements API', () => {
  it('allows teacher to create/withdraw and enrolled student to list announcements', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/create_announcement': () =>
          Response.json([{
            id: ANN_ID,
            publication_id: PUB_ID,
            author_id: TEST_USER_ID,
            author_display_name: '선생님',
            title: '마감 연장 안내',
            body: '내일까지 연장합니다.',
            created_at: NOW,
            withdrawn_at: null,
          }]),
        'POST /rest/v1/rpc/list_announcements': () =>
          Response.json([{
            id: ANN_ID,
            publication_id: PUB_ID,
            author_id: TEST_USER_ID,
            author_display_name: '선생님',
            title: '마감 연장 안내',
            body: '내일까지 연장합니다.',
            created_at: NOW,
            withdrawn_at: null,
          }]),
        'POST /rest/v1/rpc/withdraw_announcement': () =>
          Response.json([{
            id: ANN_ID,
            publication_id: PUB_ID,
            author_id: TEST_USER_ID,
            author_display_name: '선생님',
            title: '마감 연장 안내',
            body: '내일까지 연장합니다.',
            created_at: NOW,
            withdrawn_at: NOW,
          }]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const createRes = await request(
      `/v1/workspaces/${WS_ID}/publication/announcements`,
      jsonReq('POST', { title: '마감 연장 안내', body: '내일까지 연장합니다.' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(createRes.status).toBe(201);
    expect(dataEnvelope(Announcement).parse(await createRes.json()).data.id).toBe(ANN_ID);

    const listRes = await request(`/v1/workspaces/${WS_ID}/publication/announcements`, { headers: bearer(token) }, serverEnv());
    expect(listRes.status).toBe(200);
    expect(AnnouncementPage.parse(await listRes.json()).data).toHaveLength(1);

    const delRes = await request(
      `/v1/workspaces/${WS_ID}/publication/announcements/${ANN_ID}`,
      { method: 'DELETE', headers: bearer(token) },
      serverEnv(),
    );
    expect(delRes.status).toBe(200);
    expect(dataEnvelope(Announcement).parse(await delRes.json()).data.withdrawnAt).toBe(NOW);
  });

  it('blocks student from creating announcements with 403', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      { 'POST /rest/v1/rpc/create_announcement': () => pgError(400, 'P0001', 'Authorized workspace editor required') },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const res = await request(
      `/v1/workspaces/${WS_ID}/publication/announcements`,
      jsonReq('POST', { title: '공지', body: '본문' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(res.status).toBe(403);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('forbidden');
  });
});

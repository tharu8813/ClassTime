import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  ErrorResponse,
  PrivacyExportSummary,
  PrivacyRequest,
  PrivacyRequestList,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, OTHER_USER_ID } from '../helpers/fake-db.ts';
import { TEST_SESSION_ID, TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const REQ_1 = '11111111-1111-4111-8111-111111111111';
const REQ_2 = '22222222-2222-4222-8222-222222222222';
const PRIVACY_ID = '33333333-3333-4333-8333-333333333333';

function privacyFakeDb(options: {
  live?: boolean;
  requests?: Array<{
    id: string;
    subject_user_id: string;
    request_id: string;
    kind: string;
    status: string;
    resolution_code: string | null;
    created_at: string;
    updated_at: string;
    resolved_at: string | null;
  }>;
  exportSummary?: {
    owned_workspace_count: number;
    enrollment_count: number;
    submission_count: number;
    storage_object_count: number;
    storage_total_bytes: number;
    open_privacy_request_count: number;
  };
} = {}) {
  const rows = options.requests ? [...options.requests] : [];
  return fakeDb(
    { live: options.live ?? true },
    {
      'POST /rest/v1/rpc/create_deletion_request': (call) => {
        const body = call.body as { p_actor_id: string; p_request_id: string; p_enqueue_email: boolean };
        const existing = rows.find((r) => r.subject_user_id === body.p_actor_id && r.request_id === body.p_request_id);
        if (existing) {
          return Response.json([
            {
              replayed: true,
              id: existing.id,
              kind: existing.kind,
              status: existing.status,
              resolution_code: existing.resolution_code,
              created_at: existing.created_at,
              updated_at: existing.updated_at,
              resolved_at: existing.resolved_at,
            },
          ]);
        }
        const active = rows.find(
          (r) =>
            r.subject_user_id === body.p_actor_id &&
            r.kind === 'deletion' &&
            ['received', 'verified', 'processing'].includes(r.status),
        );
        if (active) {
          return Response.json(
            { code: 'P0001', message: 'Active deletion request already exists', details: null, hint: null },
            { status: 400 },
          );
        }
        const now = '2026-12-09T12:00:00Z';
        const created = {
          id: PRIVACY_ID,
          subject_user_id: body.p_actor_id,
          request_id: body.p_request_id,
          kind: 'deletion',
          status: 'received',
          resolution_code: null,
          created_at: now,
          updated_at: now,
          resolved_at: null,
        };
        rows.unshift(created);
        return Response.json([
          {
            replayed: false,
            id: created.id,
            kind: created.kind,
            status: created.status,
            resolution_code: created.resolution_code,
            created_at: created.created_at,
            updated_at: created.updated_at,
            resolved_at: created.resolved_at,
          },
        ]);
      },
      'GET /rest/v1/privacy_requests': (call) => {
        const filter = call.url.searchParams.get('subject_user_id');
        const actor = filter?.startsWith('eq.') ? filter.slice(3) : '';
        return Response.json(
          rows
            .filter((r) => r.subject_user_id === actor)
            .map(({ id, kind, status, resolution_code, created_at, updated_at, resolved_at }) => ({
              id,
              kind,
              status,
              resolution_code,
              created_at,
              updated_at,
              resolved_at,
            })),
        );
      },
      'POST /rest/v1/rpc/get_my_privacy_export_summary': (call) => {
        const body = call.body as { p_actor_id: string };
        const openCount = rows.filter(
          (r) => r.subject_user_id === body.p_actor_id && ['received', 'verified', 'processing'].includes(r.status),
        ).length;
        return Response.json([
          options.exportSummary ?? {
            owned_workspace_count: 2,
            enrollment_count: 1,
            submission_count: 4,
            storage_object_count: 3,
            storage_total_bytes: 1024,
            open_privacy_request_count: openCount,
          },
        ]);
      },
    },
  );
}

describe('Phase 7B privacy endpoints', () => {
  it('requires authentication and a live session for all privacy routes', async () => {
    const db = privacyFakeDb({ live: false });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    expect((await request('/v1/me/privacy-requests')).status).toBe(401);
    expect((await request('/v1/me/privacy-export')).status).toBe(401);
    expect((await request('/v1/me/deletion-request', { method: 'POST' })).status).toBe(401);

    for (const [method, path] of [
      ['GET', '/v1/me/privacy-requests'],
      ['GET', '/v1/me/privacy-export'],
      ['POST', '/v1/me/deletion-request'],
    ] as const) {
      const body = JSON.stringify({ acknowledge: true });
      const res = await request(path, {
        method,
        headers: {
          ...bearer(token),
          ...(method === 'POST'
            ? {
                'Idempotency-Key': REQ_1,
                'Content-Type': 'application/json',
                'Content-Length': String(new TextEncoder().encode(body).byteLength),
              }
            : {}),
        },
        ...(method === 'POST' ? { body } : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(ErrorResponse.parse(await res.json()).error.code).toBe('session_revoked');
    }
  });

  it('POST /v1/me/deletion-request validates Idempotency-Key and body, scopes to ctx.actorId, and replays idempotently', async () => {
    const db = privacyFakeDb();
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const validBody = JSON.stringify({ acknowledge: true });
    const jsonHeaders = (body: string, extra: Record<string, string> = {}) => ({
      ...bearer(token),
      'Content-Type': 'application/json',
      'Content-Length': String(new TextEncoder().encode(body).byteLength),
      ...extra,
    });

    // Missing Idempotency-Key -> 400
    const missingKey = await request('/v1/me/deletion-request', {
      method: 'POST',
      headers: jsonHeaders(validBody),
      body: validBody,
    });
    expect(missingKey.status).toBe(400);

    // Invalid body (acknowledge: false or extra fields) -> 400
    const badJson = JSON.stringify({ acknowledge: true, userId: OTHER_USER_ID });
    const badBody = await request('/v1/me/deletion-request', {
      method: 'POST',
      headers: jsonHeaders(badJson, { 'Idempotency-Key': REQ_1 }),
      body: badJson,
    });
    expect(badBody.status).toBe(400);

    // Valid request -> 201
    const created = await request('/v1/me/deletion-request', {
      method: 'POST',
      headers: jsonHeaders(validBody, { 'Idempotency-Key': REQ_1 }),
      body: validBody,
    });
    expect(created.status).toBe(201);
    const createdData = dataEnvelope(PrivacyRequest).parse(await created.json()).data;
    expect(createdData).toMatchObject({ id: PRIVACY_ID, kind: 'deletion', status: 'received', resolutionCode: null });

    const [rpcCall] = db.callsTo('POST', '/rest/v1/rpc/create_deletion_request');
    expect(rpcCall?.body).toEqual({ p_actor_id: TEST_USER_ID, p_request_id: REQ_1, p_enqueue_email: false });

    // Replay with same Idempotency-Key -> 200 with X-Idempotency-Replayed
    const replayed = await request('/v1/me/deletion-request', {
      method: 'POST',
      headers: jsonHeaders(validBody, { 'Idempotency-Key': REQ_1 }),
      body: validBody,
    });
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('X-Idempotency-Replayed')).toBe('true');
    expect(dataEnvelope(PrivacyRequest).parse(await replayed.json()).data.id).toBe(PRIVACY_ID);

    // Second request with different Idempotency-Key while active -> 409 conflict
    const duplicate = await request('/v1/me/deletion-request', {
      method: 'POST',
      headers: jsonHeaders(validBody, { 'Idempotency-Key': REQ_2 }),
      body: validBody,
    });
    expect(duplicate.status).toBe(409);
    expect(ErrorResponse.parse(await duplicate.json()).error.code).toBe('conflict');
  });

  it('GET /v1/me/privacy-requests only returns the caller’s own requests', async () => {
    const db = privacyFakeDb({
      requests: [
        {
          id: PRIVACY_ID,
          subject_user_id: TEST_USER_ID,
          request_id: REQ_1,
          kind: 'deletion',
          status: 'received',
          resolution_code: null,
          created_at: '2026-12-09T10:00:00Z',
          updated_at: '2026-12-09T10:00:00Z',
          resolved_at: null,
        },
        {
          id: '44444444-4444-4444-8444-444444444444',
          subject_user_id: OTHER_USER_ID,
          request_id: REQ_2,
          kind: 'deletion',
          status: 'received',
          resolution_code: null,
          created_at: '2026-12-09T11:00:00Z',
          updated_at: '2026-12-09T11:00:00Z',
          resolved_at: null,
        },
      ],
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/me/privacy-requests', {
      headers: bearer(await signer.sign(validClaims())),
    });
    expect(res.status).toBe(200);
    const list = dataEnvelope(PrivacyRequestList).parse(await res.json()).data;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.id).toBe(PRIVACY_ID);
    const [query] = db.callsTo('GET', '/rest/v1/privacy_requests');
    expect(query?.url.searchParams.get('subject_user_id')).toBe(`eq.${TEST_USER_ID}`);
  });

  it('GET /v1/me/privacy-export returns self-service summary with no-store cache header', async () => {
    const db = privacyFakeDb();
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request('/v1/me/privacy-export', {
      headers: bearer(await signer.sign(validClaims())),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const summary = dataEnvelope(PrivacyExportSummary).parse(await res.json()).data;
    expect(summary.account.id).toBe(TEST_USER_ID);
    expect(summary.sessions.some((s) => s.id === TEST_SESSION_ID && s.current)).toBe(true);
    expect(summary.dataSummary).toMatchObject({
      ownedWorkspaceCount: 2,
      enrollmentCount: 1,
      submissionCount: 4,
      storageObjectCount: 3,
      storageTotalBytes: 1024,
    });
    expect(summary.localDataNotice).toContain('.classtime');
  });

  it('fails closed with 503 when SUPABASE_SECRET_KEY is absent', async () => {
    const db = privacyFakeDb();
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const res = await request(
      '/v1/me/privacy-requests',
      {
        headers: bearer(await signer.sign(validClaims())),
      },
      { ...env, SUPABASE_SECRET_KEY: '' },
    );
    expect(res.status).toBe(503);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('upstream_unavailable');
  });
});

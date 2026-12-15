import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  DraftSyncResult,
  ErrorResponse,
  Workspace,
  WorkspaceCloneResult,
  WorkspaceDraft,
  WorkspacePurgeResult,
  WorkspaceTrashEntry,
  WorkspaceVersion,
  dataEnvelope,
  pageEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const WS_ID = '22222222-3333-4444-8555-666666666666';
const WS2_ID = '33333333-4444-4555-8666-777777777777';
const OBJ_REQ_ID = '44444444-5555-4666-8777-888888888888';

const wsRow = (overrides: Record<string, unknown> = {}) => ({
  id: WS_ID,
  title: '알고리즘 기초',
  description: '수업 설명',
  organization_id: null,
  local_workspace_id: 'local_ws_1',
  source_schema_version: 2,
  settings: {},
  draft_revision: 1,
  permissions: ['owner', 'edit', 'grade', 'clone'],
  created_at: '2026-12-08T01:00:00Z',
  updated_at: '2026-12-08T02:00:00Z',
  deleted_at: null,
  ...overrides,
});

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

describe('workspaces API (/v1/workspaces*)', () => {
  it('supports create, paginated list, detail, update with If-Match/409, clone, trash, and restore', async () => {
    let rev = 1;
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/create_workspace': () => Response.json([wsRow({ draft_revision: 1 })]),
        'POST /rest/v1/rpc/list_workspaces': () =>
          Response.json([
            wsRow({ id: WS_ID, updated_at: '2026-12-08T03:00:00Z' }),
            wsRow({ id: WS2_ID, title: '자료구조', updated_at: '2026-12-08T02:00:00Z' }),
          ]),
        'POST /rest/v1/rpc/get_workspace': () => Response.json([wsRow({ draft_revision: rev })]),
        'POST /rest/v1/rpc/update_workspace': (call) => {
          const expected = (call.body as Record<string, unknown>)['p_expected_revision'];
          if (expected !== rev) return pgError(400, 'P0001', 'Stale or missing draft revision');
          rev += 1;
          return Response.json([wsRow({ title: '수정된 제목', draft_revision: rev })]);
        },
        'POST /rest/v1/rpc/clone_workspace': () =>
          Response.json([{ ...wsRow({ id: WS2_ID, title: '복제본' }), skipped_object_count: 2 }]),
        'POST /rest/v1/rpc/trash_workspace': () =>
          Response.json([{
            workspace_id: WS_ID,
            title: '수정된 제목',
            organization_id: null,
            draft_revision: rev,
            deleted_at: '2026-12-08T04:00:00Z',
            retain_until: '2027-01-07T04:00:00Z',
            can_restore: true,
          }]),
        'POST /rest/v1/rpc/list_workspace_trash': () =>
          Response.json([{
            workspace_id: WS_ID,
            title: '수정된 제목',
            organization_id: null,
            draft_revision: rev,
            deleted_at: '2026-12-08T04:00:00Z',
            retain_until: '2027-01-07T04:00:00Z',
            can_restore: true,
          }]),
        'POST /rest/v1/rpc/restore_workspace': () => Response.json([wsRow({ deleted_at: null, draft_revision: rev })]),
        'POST /rest/v1/rpc/purge_workspace': () => Response.json([{ workspace_id: WS_ID, purged_at: '2026-12-09T04:00:00Z' }]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    // Create
    const createRes = await request(
      '/v1/workspaces',
      jsonReq('POST', { title: '알고리즘 기초', localWorkspaceId: 'local_ws_1' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get('ETag')).toBe('"1"');
    const created = dataEnvelope(Workspace).parse(await createRes.json()).data;
    expect(created.id).toBe(WS_ID);

    // List with limit=1 returns nextCursor
    const listRes = await request('/v1/workspaces?limit=1&q=알고리즘', { headers: bearer(token) }, serverEnv());
    expect(listRes.status).toBe(200);
    const listPage = pageEnvelope(Workspace).parse(await listRes.json());
    expect(listPage.data).toHaveLength(1);
    expect(listPage.page.nextCursor).toBeTruthy();

    // Update missing If-Match -> 412
    const noIfMatch = await request(
      `/v1/workspaces/${WS_ID}`,
      jsonReq('PATCH', { title: 'x' }, bearer(token)),
      serverEnv(),
    );
    expect(noIfMatch.status).toBe(412);

    // Update valid If-Match -> 200 & ETag "2"
    const patchRes = await request(
      `/v1/workspaces/${WS_ID}`,
      jsonReq('PATCH', { title: '수정된 제목' }, { ...bearer(token), 'If-Match': '"1"' }),
      serverEnv(),
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get('ETag')).toBe('"2"');

    // Update stale If-Match -> 409 revision_conflict with currentRevision
    const staleRes = await request(
      `/v1/workspaces/${WS_ID}`,
      jsonReq('PATCH', { title: '충돌' }, { ...bearer(token), 'If-Match': '"1"' }),
      serverEnv(),
    );
    expect(staleRes.status).toBe(409);
    const err = ErrorResponse.parse(await staleRes.json()).error;
    expect(err.code).toBe('revision_conflict');
    expect(err.details?.[0]?.currentRevision).toBe(2);

    // Clone
    const cloneRes = await request(
      `/v1/workspaces/${WS_ID}:clone`,
      jsonReq('POST', { title: '복제본' }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(cloneRes.status).toBe(201);
    const cloned = dataEnvelope(WorkspaceCloneResult).parse(await cloneRes.json()).data;
    expect(cloned.skippedObjectCount).toBe(2);

    // Trash + List Trash + Restore
    const trashRes = await request(`/v1/workspaces/${WS_ID}`, { method: 'DELETE', headers: bearer(token) }, serverEnv());
    expect(trashRes.status).toBe(200);
    expect(dataEnvelope(WorkspaceTrashEntry).parse(await trashRes.json()).data.canRestore).toBe(true);

    const trashListRes = await request('/v1/workspaces/trash', { headers: bearer(token) }, serverEnv());
    expect(trashListRes.status).toBe(200);
    expect(pageEnvelope(WorkspaceTrashEntry).parse(await trashListRes.json()).data).toHaveLength(1);

    const restoreRes = await request(
      `/v1/workspaces/${WS_ID}:restore`,
      { method: 'POST', headers: { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() } },
      serverEnv(),
    );
    expect(restoreRes.status).toBe(200);
    expect(dataEnvelope(Workspace).parse(await restoreRes.json()).data.deletedAt).toBeNull();

    // Permanent deletion: a retried request with the same key must not reach the database twice.
    const purge = () => request(`/v1/workspaces/${WS_ID}:purge`, { method: 'POST', headers: { ...bearer(token), 'Idempotency-Key': purgeKey } }, serverEnv());
    const purgeKey = crypto.randomUUID();
    const purgeRes = await purge();
    expect(purgeRes.status).toBe(200);
    expect(dataEnvelope(WorkspacePurgeResult).parse(await purgeRes.json()).data.workspaceId).toBe(WS_ID);
    expect((await purge()).status).toBe(200);
    expect(db.callsTo('POST', '/rest/v1/rpc/purge_workspace')).toHaveLength(1);
    expect((await request(`/v1/workspaces/${WS_ID}:purge`, { method: 'POST', headers: bearer(token) }, serverEnv())).status).toBe(400);
  });

  it('adds language counts to the list and still serves it when they cannot be read', async () => {
    const list = async (languages: () => Response) => {
      const db = fakeDb({ roles: ['teacher'] }, {
        'POST /rest/v1/rpc/list_workspaces': () => Response.json([wsRow({ id: WS_ID }), wsRow({ id: WS2_ID })]),
        'POST /rest/v1/rpc/list_workspace_languages': languages,
      });
      const { request, signer } = await makeTestApp({ fetch: db.fetch });
      const res = await request('/v1/workspaces', { headers: bearer(await signer.sign(validClaims())) }, serverEnv());
      expect(res.status).toBe(200);
      return pageEnvelope(Workspace).parse(await res.json()).data.map((item) => item.languages);
    };
    expect(await list(() => Response.json([
      { workspace_id: WS_ID, language: 'python', problem_count: 1 },
      { workspace_id: WS_ID, language: 'java', problem_count: 3 },
    ]))).toEqual([[{ language: 'java', problems: 3 }, { language: 'python', problems: 1 }], []]);
    expect(await list(() => pgError(404, 'PGRST202', 'function not found'))).toEqual([undefined, undefined]);
  });

  it('handles draft GET (If-None-Match 304 + opaqueId mapping), draft PATCH (1 MiB limit, 413), and versions', async () => {
    const opaqueObj = uuidToOpaqueId(OBJ_REQ_ID);
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/get_workspace_draft': () =>
          Response.json({
            workspace: {
              id: WS_ID,
              title: '초안',
              description: '',
              organizationId: null,
              localWorkspaceId: 'local_1',
              sourceSchemaVersion: 2,
              settings: {},
              draftRevision: 3,
              permissions: ['owner', 'edit', 'grade', 'clone'],
              createdAt: '2026-12-08T01:00:00Z',
              updatedAt: '2026-12-08T03:00:00Z',
              deletedAt: null,
            },
            lessons: [{ id: WS2_ID, title: '1강', position: 0 }],
            problems: [],
            projectNodes: [{ id: WS2_ID, path: 'Main.java', nodeType: 'file', objectRequestId: OBJ_REQ_ID }],
            tests: [],
            libraries: [],
            problemLibraries: [],
            privateMaterials: [{ problemId: WS2_ID, teacherNotes: '비공개', answerObjectRequestId: null }],
          }),
        'POST /rest/v1/rpc/apply_draft_changes': (call) => {
          const body = call.body as Record<string, unknown>;
          const changes = body['p_changes'] as Array<{ fields?: Record<string, unknown> }>;
          expect(changes[0]?.fields?.['objectRequestId']).toBe(OBJ_REQ_ID);
          return Response.json([{
            draft_revision: 4,
            updated_at: '2026-12-08T03:05:00Z',
            id_map: { 'lesson:les-1': WS2_ID },
          }]);
        },
        'POST /rest/v1/rpc/list_workspace_versions': () =>
          Response.json([{
            id: WS2_ID,
            workspace_id: WS_ID,
            draft_revision: 4,
            object_request_id: OBJ_REQ_ID,
            label: '체크포인트',
            created_by: TEST_USER_ID,
            created_at: '2026-12-08T03:06:00Z',
            retain_until: '2027-01-07T03:06:00Z',
            can_restore: true,
          }]),
        'POST /rest/v1/rpc/create_workspace_version': () => pgError(400, 'P0001', 'History not available for plan'),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    // Draft GET converts objectRequestId -> opaque objectId
    const draftRes = await request(`/v1/workspaces/${WS_ID}/draft`, { headers: bearer(token) }, serverEnv());
    expect(draftRes.status).toBe(200);
    expect(draftRes.headers.get('ETag')).toBe('"3"');
    const draft = dataEnvelope(WorkspaceDraft).parse(await draftRes.json()).data;
    expect(draft.projectNodes[0]?.['objectId']).toBe(opaqueObj);
    expect(draft.projectNodes[0]?.['objectRequestId']).toBeUndefined();

    // Draft GET If-None-Match -> 304
    const notModRes = await request(
      `/v1/workspaces/${WS_ID}/draft`,
      { headers: { ...bearer(token), 'If-None-Match': '"3"' } },
      serverEnv(),
    );
    expect(notModRes.status).toBe(304);

    // Draft PATCH > 64 KiB (< 1 MiB) is allowed by route-specific body limit
    const largeNotes = 'x'.repeat(80 * 1024);
    const syncRes = await request(
      `/v1/workspaces/${WS_ID}/draft`,
      jsonReq(
        'PATCH',
        {
          changes: [{
            op: 'upsert',
            entity: 'project_node',
            legacyId: 'node-1',
            fields: { problemLegacyId: 'prob-1', path: 'Main.java', nodeType: 'file', objectId: opaqueObj, note: largeNotes },
          }],
        },
        { ...bearer(token), 'If-Match': '"3"', 'Idempotency-Key': crypto.randomUUID() },
      ),
      serverEnv(),
    );
    expect(syncRes.status).toBe(200);
    expect(syncRes.headers.get('ETag')).toBe('"4"');
    expect(dataEnvelope(DraftSyncResult).parse(await syncRes.json()).data.draftRevision).toBe(4);

    // Draft PATCH > 1 MiB -> 413
    const tooBig = await request(
      `/v1/workspaces/${WS_ID}/draft`,
      {
        method: 'PATCH',
        body: '{}',
        headers: {
          ...bearer(token),
          'If-Match': '"4"',
          'Idempotency-Key': crypto.randomUUID(),
          'Content-Type': 'application/json',
          'Content-Length': String(1024 * 1024 + 1),
        },
      },
      serverEnv(),
    );
    expect(tooBig.status).toBe(413);

    // Versions list
    const verList = await request(`/v1/workspaces/${WS_ID}/versions`, { headers: bearer(token) }, serverEnv());
    expect(verList.status).toBe(200);
    expect(pageEnvelope(WorkspaceVersion).parse(await verList.json()).data[0]?.objectId).toBe(opaqueObj);

    // Version create on Free plan (history disabled) -> 403 plan_required
    const verCreate = await request(
      `/v1/workspaces/${WS_ID}/versions`,
      jsonReq('POST', { objectId: opaqueObj, label: 'v1' }, { ...bearer(token), 'If-Match': '"4"', 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(verCreate.status).toBe(403);
    expect(ErrorResponse.parse(await verCreate.json()).error.code).toBe('plan_required');
  });

  it('rejects client-supplied owner/role fields (400), blocks students (403), and hides unowned workspaces (404)', async () => {
    const db = fakeDb(
      { roles: ['student'] },
      {
        'POST /rest/v1/rpc/list_workspaces': () => pgError(400, 'P0001', 'Teacher role required'),
        'POST /rest/v1/rpc/get_workspace': () => Response.json([]),
      },
    );
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    // Strict Zod rejects client-injected createdBy / billingAccountId
    const injected = await request(
      '/v1/workspaces',
      jsonReq('POST', { title: 'Injected', createdBy: TEST_USER_ID }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      serverEnv(),
    );
    expect(injected.status).toBe(400);

    // Student blocked
    const studentList = await request('/v1/workspaces', { headers: bearer(token) }, serverEnv());
    expect(studentList.status).toBe(403);
    expect(ErrorResponse.parse(await studentList.json()).error.code).toBe('role_required');

    // Cross-teacher 404
    const missing = await request(`/v1/workspaces/${WS_ID}`, { headers: bearer(token) }, serverEnv());
    expect(missing.status).toBe(404);
  });
});

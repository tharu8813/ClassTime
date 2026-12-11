import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  JoinCodeIssued,
  JoinCodeRevoked,
  ProblemDeadline,
  ProblemVisibility,
  PublicationDetail,
  PublicationSnapshot,
  WorkspaceEnrollment,
  dataEnvelope,
  pageEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { fakeDb, pgError } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const WS_ID = '22222222-3333-4444-8555-666666666666';
const SNAP_ID = '33333333-4444-4555-8666-777777777777';
const CODE_ID = '44444444-5555-4666-8777-888888888888';
const EN_ID = '55555555-6666-4777-8888-999999999999';
const LESSON_ONE = '12121212-1212-4121-8121-121212121212';
const LESSON_TWO = '23232323-2323-4232-8232-232323232323';
const EMPTY_LESSON = '34343434-3434-4343-8343-343434343434';
const DRAFT_NODE = '45454545-4545-4454-8454-454545454545';
const DRAFT_LIB = '56565656-5656-4565-8565-565656565656';
const PROB_LEARNING_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const PROB_ASSESS_ID = '77777777-8888-4999-aaaa-bbbbbbbbbbbb';
const NODE_REQ_ID = '88888888-9999-4aaa-bbbb-cccccccccccc';
const LIB_REQ_ID = '99999999-aaaa-4bbb-cccc-dddddddddddd';
const PRIV_REQ_ID = 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee';

const pubEnv = (secret: string | null = 'test-join-hmac-secret-value') =>
  ({
    ...env,
    SUPABASE_SECRET_KEY: 'sb_secret_test',
    ...(secret !== null ? { JOIN_CODE_HMAC_SECRET: secret } : {}),
  }) as Env;

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(text)),
    },
  };
}

const pubDetailRow = (overrides: Record<string, unknown> = {}) => ({
  workspace_id: WS_ID,
  publication_id: '11111111-1111-4111-8111-111111111111',
  snapshot_id: SNAP_ID,
  published_draft_revision: 3,
  current_draft_revision: 3,
  settings_revision: 1,
  status: 'published',
  is_live: true,
  can_join: true,
  approval_required: false,
  join_enabled: true,
  scheduled_start_at: null,
  scheduled_end_at: null,
  published_at: '2026-12-09T01:00:00Z',
  updated_at: '2026-12-09T01:00:00Z',
  active_students: 2,
  pending_students: 1,
  student_limit: 40,
  active_join_code_id: CODE_ID,
  active_join_code_created_at: '2026-12-09T01:05:00Z',
  active_join_code_expires_at: null,
  ...overrides,
});

describe('publications API (/v1/workspaces/:wsId/*)', () => {
  it('restores only the current sealed student lesson IDs with owner scope and integrity checks', async () => {
    const key = `published/${WS_ID}/${SNAP_ID}/student/${crypto.randomUUID()}`;
    const text = JSON.stringify({
      format: 'classtime.manifest', version: 1, kind: 'publication_student',
      meta: { workspaceId: WS_ID, snapshotId: SNAP_ID, sourceDraftRevision: 3 },
      lessons: [{ id: LESSON_TWO, title: 'not returned' }, { id: LESSON_ONE }],
      problems: [{ description: 'not returned' }],
    });
    const bytes = new TextEncoder().encode(text);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    await env.CLASSTIME_STORAGE.put(key, bytes);
    let row = pubDetailRow({ current_draft_revision: 9 });
    let refs = [{ student_manifest_key: key, student_manifest_sha256: hash }];
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/get_publication_detail': (call) => {
        expect(call.body).toEqual({ p_actor_id: TEST_USER_ID, p_workspace_id: WS_ID });
        return Response.json([row]);
      },
      'GET /rest/v1/publication_snapshots': (call) => {
        expect(call.url.searchParams.get('id')).toBe(`eq.${SNAP_ID}`);
        expect(call.url.searchParams.get('workspace_id')).toBe(`eq.${WS_ID}`);
        expect(call.url.searchParams.get('created_by')).toBe(`eq.${TEST_USER_ID}`);
        expect(call.url.searchParams.get('sealed_at')).toBe('not.is.null');
        return Response.json(refs);
      },
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const url = `/v1/workspaces/${WS_ID}/publication/lessons`;
    const get = () => request(url, { headers: bearer(token) }, pubEnv());
    const restored = await get();
    expect(restored.status).toBe(200);
    expect(restored.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await restored.json()).toEqual({ data: {
      workspaceId: WS_ID, snapshotId: SNAP_ID, sourceDraftRevision: 3, settingsRevision: 1, lessonIds: [LESSON_TWO, LESSON_ONE],
    } });
    row = pubDetailRow({ status: 'offline', is_live: false });
    expect((await get()).status).toBe(200);
    refs = [{ student_manifest_key: key, student_manifest_sha256: '0'.repeat(64) }];
    expect((await get()).status).toBe(502);
    refs = [{ student_manifest_key: key.replace('/student/', '/private/'), student_manifest_sha256: hash }];
    expect((await get()).status).toBe(502);
    refs = [];
    expect((await get()).status).toBe(502);
    row = pubDetailRow({ snapshot_id: null, published_draft_revision: null });
    const reads = db.callsTo('GET', '/rest/v1/publication_snapshots').length;
    expect(await (await get()).json()).toEqual({ data: {
      workspaceId: WS_ID, snapshotId: null, sourceDraftRevision: null, settingsRevision: 1, lessonIds: [],
    } });
    expect(db.callsTo('GET', '/rest/v1/publication_snapshots')).toHaveLength(reads);
    const denied = await request(url, { headers: bearer(token) }, { ...pubEnv(), PRIVATE_CLASSROOM_OWNER_ID: crypto.randomUUID() });
    expect(denied.status).toBe(403);
    expect(db.callsTo('GET', '/rest/v1/publication_snapshots')).toHaveLength(reads);
  });

  it('creates sealed snapshot with strict student/private manifest separation', async () => {
    let capturedSnapshotRpc: Record<string, unknown> | undefined;
    const reservedObjects: Record<string, string> = {};

    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/get_workspace_draft': () =>
          Response.json({
            workspace: {
              id: WS_ID,
              title: '알고리즘 수업',
              description: '설명',
              organizationId: null,
              localWorkspaceId: 'local_1',
              sourceSchemaVersion: 2,
              settings: {},
              draftRevision: 3,
              permissions: ['owner', 'edit'],
              createdAt: '2026-12-09T00:00:00Z',
              updatedAt: '2026-12-09T00:10:00Z',
              deletedAt: null,
            },
            lessons: [{ id: LESSON_ONE, title: '1강', position: 1 }, { id: LESSON_TWO, title: '미게시 초안', position: 2 }, { id: EMPTY_LESSON, title: '빈 수업', position: 3 }],
            problems: [
              {
                id: PROB_LEARNING_ID,
                lessonId: LESSON_ONE,
                title: '연습 문제',
                assessmentMode: 'learning',
                gradingVersion: 1,
              },
              {
                id: PROB_ASSESS_ID,
                lessonId: LESSON_TWO,
                title: '시험 문제',
                assessmentMode: 'assessment',
                gradingVersion: 2,
              },
            ],
            projectNodes: [
              {
                id: '13131313-1313-4131-8131-131313131313',
                problemId: PROB_LEARNING_ID,
                path: 'main.py',
                nodeType: 'file',
                objectRequestId: NODE_REQ_ID,
                sha256: 'a'.repeat(64),
                sizeBytes: 42,
              },
              { id: crypto.randomUUID(), problemId: PROB_ASSESS_ID, path: 'draft-secret.py', nodeType: 'file', objectRequestId: DRAFT_NODE, sha256: 'd'.repeat(64), sizeBytes: 1 },
            ],
            tests: [
              {
                id: '14141414-1414-4141-8141-141414141414',
                problemId: PROB_LEARNING_ID,
                testType: 'console',
                visibility: 'public',
                officialOnly: false,
                config: { input: '1', expected: '2' },
              },
              {
                id: '15151515-1515-4151-8151-151515151515',
                problemId: PROB_LEARNING_ID,
                testType: 'console',
                visibility: 'hidden',
                officialOnly: true,
                config: { input: 'secret', expected: 'hidden-out' },
              },
              {
                id: '16161616-1616-4161-8161-161616161616',
                problemId: PROB_ASSESS_ID,
                testType: 'console',
                visibility: 'public',
                officialOnly: false,
                config: { input: 'exam', expected: 'exam-out' },
              },
            ],
            libraries: [
              {
                id: '17171717-1717-4171-8171-171717171717',
                name: 'helper.jar',
                purpose: 'classpath',
                objectRequestId: LIB_REQ_ID,
                sha256: 'b'.repeat(64),
                sizeBytes: 100,
              },
              { id: DRAFT_LIB, name: 'draft-secret.jar', purpose: 'classpath', objectRequestId: DRAFT_LIB, sha256: 'e'.repeat(64), sizeBytes: 1 },
            ],
            problemLibraries: [{ problemId: PROB_LEARNING_ID, libraryId: '17171717-1717-4171-8171-171717171717' }, { problemId: PROB_ASSESS_ID, libraryId: DRAFT_LIB }],
            privateMaterials: [
              {
                problemId: PROB_LEARNING_ID,
                teacherNotes: '교사 전용 채점 메모',
                answerObjectRequestId: PRIV_REQ_ID,
                answerSha256: 'c'.repeat(64),
                gradingSettings: { referenceCode: 'print(2)' },
              },
            ],
          }),
        'POST /rest/v1/rpc/reserve_storage_object': (call) => {
          const body = call.body as Record<string, unknown>;
          reservedObjects[String(body['p_purpose'])] = String(body['p_object_key']);
          return Response.json([
            {
              request_id: body['p_request_id'],
              object_key: body['p_object_key'],
              status: 'reserved',
              expires_at: '2026-12-09T01:30:00Z',
              already_stored: false,
              sha256: null,
              size_bytes: null,
            },
          ]);
        },
        'POST /rest/v1/rpc/complete_storage_object': (call) => {
          const body = call.body as Record<string, unknown>;
          return Response.json([
            {
              request_id: body['p_request_id'],
              object_key: 'published/ok',
              status: 'ready',
              sha256: body['p_sha256'],
              size_bytes: body['p_size_bytes'],
            },
          ]);
        },
        'POST /rest/v1/rpc/create_publication_snapshot': (call) => {
          capturedSnapshotRpc = call.body as Record<string, unknown>;
          return Response.json([
            {
              id: SNAP_ID,
              workspace_id: WS_ID,
              version_number: 1,
              source_draft_revision: 3,
              created_by: TEST_USER_ID,
              created_at: '2026-12-09T01:00:00Z',
              sealed_at: '2026-12-09T01:00:00Z',
            },
          ]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const res = await request(
      `/v1/workspaces/${WS_ID}/snapshots`,
      {
        method: 'POST',
        headers: {
          ...bearer(token),
          'If-Match': '"3"',
          'Idempotency-Key': crypto.randomUUID(),
        },
      },
      pubEnv(),
    );

    expect(res.status).toBe(201);
    const parsed = dataEnvelope(PublicationSnapshot).parse(await res.json());
    expect(parsed.data.versionNumber).toBe(1);
    expect(parsed.data.sourceDraftRevision).toBe(3);
    expect(parsed.data.lessonIds).toBeUndefined();

    // Check R2 keys use `published/` prefix
    expect(reservedObjects['publication_student']).toMatch(new RegExp(`^published/${WS_ID}/[0-9a-f-]+/student/`));
    expect(reservedObjects['publication_private']).toMatch(new RegExp(`^published/${WS_ID}/[0-9a-f-]+/private/`));

    // Check student manifest uploaded to R2 contains ZERO private data, hidden tests, or assessment tests
    const studentR2 = await env.CLASSTIME_STORAGE.get(reservedObjects['publication_student']!);
    expect(studentR2).not.toBeNull();
    const studentText = await studentR2!.text();
    expect(studentText).not.toContain('교사 전용 채점 메모');
    expect(studentText).not.toContain('referenceCode');
    expect(studentText).not.toContain('hidden-out');
    expect(studentText).not.toContain('exam-out');
    expect(studentText).not.toContain(PRIV_REQ_ID);
    const studentJson = JSON.parse(studentText) as { kind: string; tests: { config: { expected: string } }[] };
    expect(studentJson.kind).toBe('publication_student');
    expect(studentJson.tests).toHaveLength(1);
    expect(studentJson.tests[0]!.config.expected).toBe('2');

    // Check private manifest preserves private materials & hidden/assessment tests
    const privateR2 = await env.CLASSTIME_STORAGE.get(reservedObjects['publication_private']!);
    expect(privateR2).not.toBeNull();
    const privateJson = JSON.parse(await privateR2!.text()) as {
      kind: string;
      privateMaterials: unknown[];
      hiddenTests: unknown[];
    };
    expect(privateJson.kind).toBe('publication_private');
    expect(privateJson.privateMaterials).toHaveLength(1);
    expect(privateJson.hiddenTests).toHaveLength(2);

    // Check dependencies passed to RPC exclude private material
    expect(capturedSnapshotRpc?.['p_student_dependency_request_ids']).toEqual([NODE_REQ_ID, DRAFT_NODE, LIB_REQ_ID, DRAFT_LIB]);
    expect(capturedSnapshotRpc).not.toHaveProperty('p_private_dependency_request_ids');
    expect(capturedSnapshotRpc).not.toHaveProperty('p_session_id');

    // Explicit selection must filter before upload, including dependency and private manifest scope.
    const selectedHeaders = { ...bearer(token), 'If-Match': '"3"', 'Idempotency-Key': crypto.randomUUID() };
    const selected = await request(
      `/v1/workspaces/${WS_ID}/snapshots`,
      jsonReq('POST', { lessonIds: [LESSON_ONE] }, selectedHeaders), pubEnv(),
    );
    expect(selected.status).toBe(201);
    const selectedDto = dataEnvelope(PublicationSnapshot).parse(await selected.json());
    expect(selectedDto.data.lessonIds).toEqual([LESSON_ONE]);
    expect(selectedDto.data.sourceDraftRevision).toBe(3);
    const selectedStudent = await (await env.CLASSTIME_STORAGE.get(reservedObjects['publication_student']!))!.text();
    const selectedPrivate = await (await env.CLASSTIME_STORAGE.get(reservedObjects['publication_private']!))!.text();
    const manifest = JSON.parse(selectedStudent);
    expect(manifest.lessons.map((l: { id: string }) => l.id)).toEqual([LESSON_ONE]);
    expect(manifest.problems.map((p: { id: string }) => p.id)).toEqual([PROB_LEARNING_ID]);
    expect(manifest.projectNodes).toHaveLength(1);
    expect(manifest.libraries).toHaveLength(1);
    expect(manifest.problemLibraries).toHaveLength(1);
    for (const forbidden of [LESSON_TWO, PROB_ASSESS_ID, DRAFT_NODE, DRAFT_LIB, '미게시 초안', 'draft-secret', 'exam-out']) {
      expect(selectedStudent).not.toContain(forbidden);
      expect(selectedPrivate).not.toContain(forbidden);
    }
    expect(capturedSnapshotRpc?.['p_problems']).toEqual([{ problemId: PROB_LEARNING_ID, gradingVersion: 1 }]);
    expect(capturedSnapshotRpc?.['p_student_dependency_request_ids']).toEqual([NODE_REQ_ID, LIB_REQ_ID]);

    const reservationCount = db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object').length;
    for (const lessonIds of [[], [LESSON_ONE, LESSON_ONE], [EMPTY_LESSON], [crypto.randomUUID()]]) {
      const denied = await request(
        `/v1/workspaces/${WS_ID}/snapshots`,
        jsonReq('POST', { lessonIds }, { ...selectedHeaders, 'Idempotency-Key': crypto.randomUUID() }), pubEnv(),
      );
      expect(denied.status).toBe(400);
    }
    expect(db.callsTo('POST', '/rest/v1/rpc/reserve_storage_object')).toHaveLength(reservationCount);
  });

  it('rejects empty draft snapshot with 400 invalid_request and stale revision with 409', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/get_workspace_draft': () =>
          Response.json({
            workspace: {
              id: WS_ID,
              title: '빈 수업',
              description: '',
              organizationId: null,
              localWorkspaceId: null,
              sourceSchemaVersion: 2,
              settings: {},
              draftRevision: 2,
              permissions: ['owner', 'edit'],
              createdAt: '2026-12-09T00:00:00Z',
              updatedAt: '2026-12-09T00:00:00Z',
              deletedAt: null,
            },
            lessons: [],
            problems: [],
            projectNodes: [],
            tests: [],
            libraries: [],
            problemLibraries: [],
            privateMaterials: [],
          }),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const staleRes = await request(
      `/v1/workspaces/${WS_ID}/snapshots`,
      {
        method: 'POST',
        headers: { ...bearer(token), 'If-Match': '"1"', 'Idempotency-Key': crypto.randomUUID() },
      },
      pubEnv(),
    );
    expect(staleRes.status).toBe(409);

    const emptyRes = await request(
      `/v1/workspaces/${WS_ID}/snapshots`,
      {
        method: 'POST',
        headers: { ...bearer(token), 'If-Match': '"2"', 'Idempotency-Key': crypto.randomUUID() },
      },
      pubEnv(),
    );
    expect(emptyRes.status).toBe(400);
  });

  it('guards publish pointer changes with the supplied settings revision', async () => {
    let revision = 4;
    let pointer = SNAP_ID;
    const next = crypto.randomUUID();
    const db = fakeDb({ roles: ['teacher'] }, {
      'POST /rest/v1/rpc/set_publication_state': (call) => {
        const body = call.body as Record<string, unknown>;
        if (body['p_expected_revision'] !== revision) return pgError(400, 'P0001', 'Current workspace revision required');
        pointer = String(body['p_snapshot_id']);
        revision += 1;
        return Response.json([pubDetailRow({ snapshot_id: pointer, settings_revision: revision })]);
      },
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());
    const url = `/v1/workspaces/${WS_ID}/publication:publish`;
    const publish = (snapshotId: string, expectedSettingsRevision: unknown) => request(
      url, jsonReq('POST', { snapshotId, expectedSettingsRevision }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }), pubEnv(),
    );
    const result = await publish(next, 4);
    expect(result.status).toBe(200);
    expect(result.headers.get('ETag')).toBe('"5"');
    expect((await publish(SNAP_ID, 4)).status).toBe(409);
    expect(pointer).toBe(next);
    expect(revision).toBe(5);
    for (const value of [0, null, '5', 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect((await publish(SNAP_ID, value)).status).toBe(400);
    }
    expect(db.callsTo('POST', '/rest/v1/rpc/set_publication_state')).toHaveLength(2);
  });

  it('supports snapshot list, publication detail/patch/publish/unpublish, and enforces plan/limit errors', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/list_publication_snapshots': () =>
          Response.json([
            {
              id: SNAP_ID,
              workspace_id: WS_ID,
              version_number: 2,
              source_draft_revision: 4,
              created_by: TEST_USER_ID,
              created_at: '2026-12-09T01:00:00Z',
              sealed_at: '2026-12-09T01:00:00Z',
            },
            {
              id: '18181818-1818-4181-8181-181818181818',
              workspace_id: WS_ID,
              version_number: 1,
              source_draft_revision: 2,
              created_by: TEST_USER_ID,
              created_at: '2026-12-09T00:00:00Z',
              sealed_at: '2026-12-09T00:00:00Z',
            },
          ]),
        'POST /rest/v1/rpc/get_publication_detail': () => Response.json([pubDetailRow()]),
        'POST /rest/v1/rpc/set_publication_state': (call) => {
          const body = call.body as Record<string, unknown>;
          expect(body['p_approval_required']).toBe(true);
          if (body['p_action'] === 'publish' && body['p_scheduled_start_at']) {
            return pgError(400, 'P0001', 'Scheduled publication requires eligible plan');
          }
          if (body['p_action'] === 'publish' && body['p_snapshot_id'] === PROB_ASSESS_ID) {
            return pgError(400, 'P0001', 'Published workspace limit exceeded');
          }
          if (body['p_action'] === 'unpublish') {
            return Response.json([pubDetailRow({ status: 'offline', is_live: false, can_join: false, settings_revision: 3 })]);
          }
          return Response.json([pubDetailRow({ settings_revision: 2, approval_required: true })]);
        },
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const listRes = await request(`/v1/workspaces/${WS_ID}/snapshots?limit=1`, { headers: bearer(token) }, pubEnv());
    expect(listRes.status).toBe(200);
    const listPage = pageEnvelope(PublicationSnapshot).parse(await listRes.json());
    expect(listPage.data).toHaveLength(1);
    expect(listPage.page.nextCursor).toBeTruthy();

    const detailRes = await request(`/v1/workspaces/${WS_ID}/publication`, { headers: bearer(token) }, pubEnv());
    expect(detailRes.status).toBe(200);
    expect(detailRes.headers.get('ETag')).toBe('"1"');
    const detail = dataEnvelope(PublicationDetail).parse(await detailRes.json());
    expect(detail.data.activeJoinCode?.id).toBe(CODE_ID);

    const patchRes = await request(
      `/v1/workspaces/${WS_ID}/publication`,
      jsonReq('PATCH', { approvalRequired: false }, { ...bearer(token), 'If-Match': '"1"' }),
      pubEnv(),
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.headers.get('ETag')).toBe('"2"');
    expect(dataEnvelope(PublicationDetail).parse(await patchRes.json()).data.approvalRequired).toBe(true);

    // An older client may send false explicitly. The server must still send true to the DB.
    const publishRes = await request(
      `/v1/workspaces/${WS_ID}/publication:publish`,
      jsonReq('POST', { snapshotId: SNAP_ID, approvalRequired: false }, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(publishRes.status).toBe(200);
    expect(dataEnvelope(PublicationDetail).parse(await publishRes.json()).data.approvalRequired).toBe(true);

    const schedRes = await request(
      `/v1/workspaces/${WS_ID}/publication:publish`,
      jsonReq(
        'POST',
        { snapshotId: SNAP_ID, scheduledStartAt: '2026-12-10T00:00:00Z' },
        { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() },
      ),
      pubEnv(),
    );
    expect(schedRes.status).toBe(403);

    const limitRes = await request(
      `/v1/workspaces/${WS_ID}/publication:publish`,
      jsonReq(
        'POST',
        { snapshotId: PROB_ASSESS_ID },
        { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() },
      ),
      pubEnv(),
    );
    expect(limitRes.status).toBe(422);

    const unpubRes = await request(
      `/v1/workspaces/${WS_ID}/publication:unpublish`,
      {
        method: 'POST',
        headers: { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() },
      },
      pubEnv(),
    );
    expect(unpubRes.status).toBe(200);
    const unpubJson = dataEnvelope(PublicationDetail).parse(await unpubRes.json());
    expect(unpubJson.data.status).toBe('offline');
  });

  it('issues 6-digit join code with HMAC-SHA256, retries collisions, sets no-store, and revokes', async () => {
    let attempts = 0;
    let storedDigest = '';
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/issue_join_code': (call) => {
          attempts += 1;
          if (attempts < 3) {
            return pgError(409, '23505', 'duplicate key value violates unique constraint');
          }
          storedDigest = String((call.body as Record<string, unknown>)['p_code_digest']);
          return Response.json([
            { id: CODE_ID, created_at: '2026-12-09T01:00:00Z', expires_at: null },
          ]);
        },
        'POST /rest/v1/rpc/revoke_join_code': () =>
          Response.json([{ id: CODE_ID, revoked_at: '2026-12-09T02:00:00Z' }]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const noSecretRes = await request(
      `/v1/workspaces/${WS_ID}/publication/join-codes`,
      jsonReq('POST', {}, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(null),
    );
    expect(noSecretRes.status).toBe(503);

    const issueRes = await request(
      `/v1/workspaces/${WS_ID}/publication/join-codes`,
      jsonReq('POST', {}, { ...bearer(token), 'Idempotency-Key': crypto.randomUUID() }),
      pubEnv(),
    );
    expect(issueRes.status).toBe(201);
    expect(issueRes.headers.get('Cache-Control')).toBe('no-store');
    expect(attempts).toBe(3);

    const issued = dataEnvelope(JoinCodeIssued).parse(await issueRes.json());
    expect(issued.data.code).toMatch(/^[0-9]{6}$/);
    expect(storedDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(storedDigest).not.toContain(issued.data.code);

    const revokeRes = await request(
      `/v1/workspaces/${WS_ID}/publication/join-codes/${CODE_ID}`,
      { method: 'DELETE', headers: bearer(token) },
      pubEnv(),
    );
    expect(revokeRes.status).toBe(200);
    const revoked = dataEnvelope(JoinCodeRevoked).parse(await revokeRes.json());
    expect(revoked.data.id).toBe(CODE_ID);
  });

  it('manages workspace enrollments (no email), visibility, and problem deadlines', async () => {
    const db = fakeDb(
      { roles: ['teacher'] },
      {
        'POST /rest/v1/rpc/list_workspace_enrollments': () =>
          Response.json([
            {
              id: EN_ID,
              display_name: '학생 1',
              status: 'pending',
              requested_at: '2026-12-09T01:00:00Z',
              approved_at: null,
              status_changed_at: '2026-12-09T01:00:00Z',
            },
          ]),
        'POST /rest/v1/rpc/update_enrollment_status': () =>
          Response.json([
            {
              id: EN_ID,
              display_name: '학생 1',
              status: 'active',
              requested_at: '2026-12-09T01:00:00Z',
              approved_at: '2026-12-09T01:05:00Z',
              status_changed_at: '2026-12-09T01:05:00Z',
            },
          ]),
        'POST /rest/v1/rpc/set_enrollment_visibility': () =>
          Response.json([
            {
              enrollment_id: EN_ID,
              problem_id: PROB_LEARNING_ID,
              visible: false,
              updated_at: '2026-12-09T01:10:00Z',
            },
          ]),
        'POST /rest/v1/rpc/set_problem_deadline': () =>
          Response.json([
            {
              workspace_id: WS_ID,
              publication_id: '11111111-1111-4111-8111-111111111111',
              problem_id: PROB_LEARNING_ID,
              due_at: '2026-12-20T23:59:59Z',
              updated_at: '2026-12-09T01:15:00Z',
            },
          ]),
      },
    );

    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const token = await signer.sign(validClaims());

    const listRes = await request(`/v1/workspaces/${WS_ID}/enrollments`, { headers: bearer(token) }, pubEnv());
    expect(listRes.status).toBe(200);
    const listBody = pageEnvelope(WorkspaceEnrollment).parse(await listRes.json());
    expect(listBody.data[0]!.displayName).toBe('학생 1');
    expect('email' in listBody.data[0]!).toBe(false);

    const patchRes = await request(
      `/v1/workspaces/${WS_ID}/enrollments/${EN_ID}`,
      jsonReq('PATCH', { status: 'active' }, bearer(token)),
      pubEnv(),
    );
    expect(patchRes.status).toBe(200);
    expect(dataEnvelope(WorkspaceEnrollment).parse(await patchRes.json()).data.status).toBe('active');

    const visRes = await request(
      `/v1/workspaces/${WS_ID}/enrollments/${EN_ID}/visibility/${PROB_LEARNING_ID}`,
      jsonReq('PUT', { visible: false }, bearer(token)),
      pubEnv(),
    );
    expect(visRes.status).toBe(200);
    expect(dataEnvelope(ProblemVisibility).parse(await visRes.json()).data.visible).toBe(false);

    const dlRes = await request(
      `/v1/workspaces/${WS_ID}/publication/deadlines/${PROB_LEARNING_ID}`,
      jsonReq('PUT', { dueAt: '2026-12-20T23:59:59Z' }, bearer(token)),
      pubEnv(),
    );
    expect(dlRes.status).toBe(200);
    expect(dataEnvelope(ProblemDeadline).parse(await dlRes.json()).data.dueAt).toBe('2026-12-20T23:59:59.000Z');
  });
});

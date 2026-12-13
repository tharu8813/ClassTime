import { beforeAll, describe, expect, it } from 'vitest';
import { dockerArgs, dockerBin } from './docker.ts';
import { execFileSync } from 'node:child_process';
import {
  DraftSyncResult,
  ErrorResponse,
  StorageUsage,
  StoredObject,
  UploadReservation,
  Workspace,
  WorkspaceCloneResult,
  WorkspaceDraft,
  WorkspaceTrashEntry,
  dataEnvelope,
  pageEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { createApp } from '../../src/app.ts';
import { ApiError } from '../../src/errors.ts';

/**
 * Worker ↔ disposable Supabase integration for Phase 4A (workspaces + storage).
 * Runs in CI when `CLASSTIME_INTEGRATION=1` (never against remote dev/prod).
 */

const enabled = process.env['CLASSTIME_INTEGRATION'] === '1';
const SUPABASE_URL = process.env['SUPABASE_URL'] ?? '';
const PUBLISHABLE = process.env['SUPABASE_PUBLISHABLE_KEY'] ?? '';
const SECRET = process.env['SUPABASE_SECRET_KEY'] ?? '';

function memoryR2Bucket() {
  const objects = new Map<string, { bytes: Uint8Array; sha256: string; contentType: string }>();
  return {
    async put(key: string, value: ArrayBuffer | ArrayBufferView | string, opts?: { sha256?: string; httpMetadata?: { contentType?: string } }) {
      const bytes = typeof value === 'string'
        ? new TextEncoder().encode(value)
        : value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      objects.set(key, {
        bytes: copy,
        sha256: opts?.sha256 ?? '',
        contentType: opts?.httpMetadata?.contentType ?? 'application/octet-stream',
      });
      return { key, size: copy.byteLength };
    },
    async get(key: string) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.bytes.byteLength,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(entry.bytes);
            controller.close();
          },
        }),
      };
    },
    async head(key: string) {
      const entry = objects.get(key);
      return entry ? { key, size: entry.bytes.byteLength } : null;
    },
    async delete(key: string) {
      objects.delete(key);
    },
    /** Test-only inventory for the registry/R2 consistency check. */
    keys() {
      return [...objects.keys()].sort();
    },
  };
}

const storage = memoryR2Bucket();
const bindings = {
  CLASSTIME_STORAGE: storage,
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
  SUPABASE_SECRET_KEY: SECRET,
  API_VERSION: '1.0',
  BUILD_COMMIT: 'integration',
  MIN_CLIENT_VERSION: '2.0.0',
  RECOMMENDED_CLIENT_VERSION: '2.0.1',
  MAINTENANCE_MODE: 'false',
} as unknown as Env;

function serverHeaders(): Record<string, string> {
  return SECRET.startsWith('eyJ') ? { apikey: SECRET, Authorization: `Bearer ${SECRET}` } : { apikey: SECRET };
}

function claimsOf(token: string): { sub: string; session_id: string; exp: number } {
  const payload = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

const signatureVerified = new Set<string>();
const app = createApp({
  rateLimit: async () => true,
  async verifyAccessToken(token) {
    if (!signatureVerified.has(token)) {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: PUBLISHABLE, Authorization: `Bearer ${token}` } });
      await res.body?.cancel();
      if (!res.ok) throw new ApiError('unauthorized');
      signatureVerified.add(token);
    }
    const claims = claimsOf(token);
    return { sub: claims.sub, sessionId: claims.session_id, exp: claims.exp };
  },
});

const request = (path: string, init: RequestInit = {}, ownerId = bindings.PRIVATE_CLASSROOM_OWNER_ID) =>
  app.request(path, init, { ...bindings, PRIVATE_CLASSROOM_OWNER_ID: ownerId });

interface TestUser {
  id: string;
  token: string;
}

async function createUser(label: string): Promise<TestUser> {
  const email = `ct-ws-it-${label}-${crypto.randomUUID()}@example.test`;
  const password = `It-${crypto.randomUUID()}`;
  const created = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { ...serverHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  expect(created.status).toBeLessThan(300);
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { access_token: string; user: { id: string } };
  return { id: body.user.id, token: body.access_token };
}

async function grantTeacher(userId: string): Promise<void> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/user_roles`, {
    method: 'POST',
    headers: { ...serverHeaders(), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ user_id: userId, role: 'teacher' }),
  });
  expect(res.status).toBe(201);
}

const auth = (user: TestUser, extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${user.token}`, ...extra });

function jsonInit(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return { method, body: text, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) } };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe.skipIf(!enabled)('Worker ↔ disposable Supabase (Phase 4A)', () => {
  let student: TestUser;
  let teacherA: TestUser;
  let teacherB: TestUser;

  beforeAll(async () => {
    expect(SUPABASE_URL).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
    student = await createUser('student');
    teacherA = await createUser('teacher-a');
    teacherB = await createUser('teacher-b');
    await grantTeacher(teacherA.id);
    await grantTeacher(teacherB.id);
    bindings.PRIVATE_CLASSROOM_OWNER_ID = teacherA.id;
    // Only the single disposable CI container; never a hosted project.
    const containers = execFileSync(dockerBin, dockerArgs(['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}']), { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    expect(containers).toHaveLength(1);
    expect(teacherA.id).toMatch(/^[0-9a-f-]{36}$/);
    execFileSync(dockerBin, dockerArgs(['exec', '-i', containers[0]!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']), {
      input: `insert into private.classroom_owner(owner_id) values ('${teacherA.id}'::uuid);`,
    });
  });

  it('enforces student block, cross-teacher isolation, CRUD, storage upload/download, draft sync, clone, trash & restore', async () => {
    // Student blocked
    const sRes = await request('/v1/workspaces', jsonInit('POST', { title: 'No' }, auth(student, { 'Idempotency-Key': crypto.randomUUID() })));
    expect(sRes.status).toBe(403);
    expect(ErrorResponse.parse(await sRes.json()).error.code).toBe('role_required');

    // Teacher A creates workspace
    const cRes = await request('/v1/workspaces', jsonInit('POST', { title: 'Integration WS', localWorkspaceId: 'it_ws_1' }, auth(teacherA, { 'Idempotency-Key': crypto.randomUUID() })));
    expect(cRes.status).toBe(201);
    const ws = dataEnvelope(Workspace).parse(await cRes.json()).data;

    // Only the configured teacher can access teacher routes, even if B still holds a teacher role.
    expect((await request('/v1/workspaces', { headers: auth(teacherB) })).status).toBe(403);
    expect((await request(`/v1/workspaces/${ws.id}`, { headers: auth(teacherB) })).status).toBe(403);
    // A matching Worker binding alone cannot authorize a different DB owner.
    const mismatch = await request('/v1/workspaces', { headers: auth(teacherB) }, teacherB.id);
    expect(mismatch.status).toBe(403);
    expect(ErrorResponse.parse(await mismatch.json()).error.code).toBe('role_required');
    expect((await request(`/v1/workspaces/${ws.id}`, { headers: auth(teacherB) }, teacherB.id)).status).toBe(403);
    const aList = pageEnvelope(Workspace).parse(await (await request('/v1/workspaces', { headers: auth(teacherA) })).json());
    expect(aList.data.map((w) => w.id)).toContain(ws.id);
    const studentAsOwner = await request('/v1/workspaces', { headers: auth(student) }, student.id);
    expect(studentAsOwner.status).toBe(403);
    expect(ErrorResponse.parse(await studentAsOwner.json()).error.code).toBe('role_required');

    // Storage reserve -> PUT -> GET -> usage
    const payload = new TextEncoder().encode('public class Main {}');
    const sha = await sha256Hex(payload);
    const resv = await request(
      '/v1/storage/uploads',
      jsonInit('POST', { purpose: 'workspace_file', sizeBytes: payload.byteLength, sha256: sha, scope: { workspaceId: ws.id } }, auth(teacherA, { 'Idempotency-Key': crypto.randomUUID() })),
    );
    expect(resv.status).toBe(201);
    const { uploadId } = dataEnvelope(UploadReservation).parse(await resv.json()).data;

    const put = await request(`/v1/storage/uploads/${uploadId}`, {
      method: 'PUT',
      body: payload,
      headers: auth(teacherA, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.byteLength) }),
    });
    expect(put.status).toBe(200);
    const stored = dataEnvelope(StoredObject).parse(await put.json()).data;
    expect(stored.status).toBe('ready');

    const dl = await request(`/v1/storage/objects/${stored.objectId}`, { headers: auth(teacherA) });
    expect(dl.status).toBe(200);
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(payload);
    expect((await request(`/v1/storage/objects/${stored.objectId}`, { headers: auth(teacherB) })).status).toBe(404);

    const usage = dataEnvelope(StorageUsage).parse(await (await request('/v1/storage/usage', { headers: auth(teacherA) })).json()).data;
    expect(usage.usedBytes).toBeGreaterThanOrEqual(payload.byteLength);

    // Draft sync
    const syncRes = await request(
      `/v1/workspaces/${ws.id}/draft`,
      jsonInit(
        'PATCH',
        {
          changes: [
            { op: 'upsert', entity: 'lesson', legacyId: 'l1', fields: { title: 'Lesson 1', position: 0 } },
            { op: 'upsert', entity: 'problem', legacyId: 'p1', fields: { lessonLegacyId: 'l1', title: 'P1', problemType: 'console', language: 'java', position: 0 } },
            { op: 'upsert', entity: 'project_node', legacyId: 'n1', fields: { problemLegacyId: 'p1', path: 'Main.java', nodeType: 'file', objectId: stored.objectId } },
          ],
        },
        auth(teacherA, { 'If-Match': `"${ws.draftRevision}"`, 'Idempotency-Key': crypto.randomUUID() }),
      ),
    );
    expect(syncRes.status).toBe(200);
    const synced = dataEnvelope(DraftSyncResult).parse(await syncRes.json()).data;
    expect(synced.draftRevision).toBeGreaterThan(ws.draftRevision);

    // Stale If-Match -> 409
    const stale = await request(
      `/v1/workspaces/${ws.id}`,
      jsonInit('PATCH', { title: 'Stale' }, auth(teacherA, { 'If-Match': `"${ws.draftRevision}"` })),
    );
    expect(stale.status).toBe(409);

    // Draft GET + 304
    const draft = dataEnvelope(WorkspaceDraft).parse(await (await request(`/v1/workspaces/${ws.id}/draft`, { headers: auth(teacherA) })).json()).data;
    expect(draft.lessons).toHaveLength(1);
    expect(draft.projectNodes).toHaveLength(1);
    expect((await request(`/v1/workspaces/${ws.id}/draft`, { headers: auth(teacherA, { 'If-None-Match': `"${synced.draftRevision}"` }) })).status).toBe(304);

    // Clone, Trash, Restore
    const cloned = dataEnvelope(WorkspaceCloneResult).parse(await (await request(
      `/v1/workspaces/${ws.id}:clone`,
      jsonInit('POST', { title: 'Cloned IT' }, auth(teacherA, { 'Idempotency-Key': crypto.randomUUID() })),
    )).json()).data;
    expect(cloned.skippedObjectCount).toBe(1);

    const trashed = dataEnvelope(WorkspaceTrashEntry).parse(await (await request(`/v1/workspaces/${cloned.workspace.id}`, { method: 'DELETE', headers: auth(teacherA) })).json()).data;
    expect(trashed.canRestore).toBe(true);

    const restored = dataEnvelope(Workspace).parse(await (await request(`/v1/workspaces/${cloned.workspace.id}:restore`, { method: 'POST', headers: auth(teacherA, { 'Idempotency-Key': crypto.randomUUID() }) })).json()).data;
    expect(restored.deletedAt).toBeNull();
  });

  // E2E cleanup once deleted R2 objects directly and left their rows ready (34 rows, 2026-12-08). The registry and
  // the bucket must agree after every flow: each ready row has its object and each object has a registry row.
  it('leaves the storage registry and the R2 bucket consistent', () => {
    const containers = execFileSync(dockerBin, dockerArgs(['ps', '--filter', 'name=supabase_db_', '--format', '{{.Names}}']), { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    expect(containers).toHaveLength(1);
    const sql = (query: string) => execFileSync(dockerBin, dockerArgs(['exec', '-i', containers[0]!, 'psql', '-X', '-At', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']), { input: query, encoding: 'utf8' })
      .trim().split('\n').filter(Boolean).sort();
    const scope = `workspace_id in (select id from public.workspaces where created_by in ('${teacherA.id}'::uuid, '${teacherB.id}'::uuid))`;
    const ready = sql(`select object_key from public.storage_objects where status = 'ready' and ${scope};`);
    const registered = new Set(sql(`select object_key from public.storage_objects where status <> 'deleted' and ${scope};`));
    const bucket = storage.keys();
    expect(ready.length).toBeGreaterThan(0);
    expect(ready.filter((key) => !bucket.includes(key))).toEqual([]);
    expect(bucket.filter((key) => !registered.has(key))).toEqual([]);
  });
});

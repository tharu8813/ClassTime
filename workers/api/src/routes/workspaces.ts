import { Hono } from 'hono';
import { z } from 'zod';
import {
  DraftChangeBatch,
  DraftSyncResult,
  Uuid,
  Workspace,
  WorkspaceCloneRequest,
  WorkspaceCloneResult,
  WorkspaceCreate,
  WorkspaceDraft,
  WorkspacePatch,
  WorkspacePurgeResult,
  WorkspaceTrashEntry,
  WorkspaceVersion,
  WorkspaceVersionCreate,
} from '../../../../packages/api-contract/src/index.ts';
import type { DbContext } from '../db/context.ts';
import { dbContext } from '../db/context.ts';
import { isoTimestamp } from '../db/upstream.ts';
import {
  applyDraftChanges,
  cloneWorkspace,
  createWorkspace,
  createWorkspaceVersion,
  getWorkspace,
  getWorkspaceDraft,
  listWorkspaceTrash,
  listReviewWorkspaceBackups,
  listWorkspaceLanguages,
  listWorkspaceVersions,
  listWorkspaces,
  purgeWorkspace,
  restoreWorkspace,
  trashWorkspace,
  updateWorkspace,
  type WorkspaceRow,
  type WorkspaceTrashRow,
  type WorkspaceVersionRow,
} from '../db/workspaces.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { CursorTimestamp,
  decodeCursor,
  encodeCursor,
  matchesIfNoneMatch,
  parseIfMatch,
  parsePageLimit,
  parseUuidParam,
} from '../http/headers.ts';
import { DRAFT_BODY_LIMIT_BYTES } from '../middleware/body-limit.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requireClassroomOwner, assertClassroomOwnerAgreement } from '../middleware/classroom-owner.ts';
import { requireReviewStaff } from '../middleware/review-staff-access.ts';
import { reviewStaffAccess, type ReviewStaffScope } from '../db/review-staff-access.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import { lectureLanguages } from '../services/lecture-languages.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import { opaqueIdToUuid, uuidToOpaqueId } from '../storage/opaque-id.ts';
import type { AppEnv } from '../context.ts';
import { createReviewWorkspaceVersion } from '../services/workspace-version-source.ts';

/**
 * `/v1/workspaces/*` (WORKSPACE_API_CONTRACT.md).
 * Static route `/v1/workspaces/trash` is registered before `/v1/workspaces/:wsId`.
 */


const WorkspaceListCursor = z.strictObject({ updatedAt: CursorTimestamp, id: Uuid });
const TrashListCursor = z.strictObject({ deletedAt: CursorTimestamp, id: Uuid });
const VersionListCursor = z.strictObject({ revision: z.int().min(1) });
// Preserve the DB timestamp's microseconds in the cursor, not JS Date rounding.
const BackupTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/).refine(value => Number.isFinite(Date.parse(value)));
const BackupListCursor = z.strictObject({ workspaceId: Uuid, createdAt: BackupTimestamp, id: Uuid });
const BackupCatalogRow = z.object({
  id: Uuid, workspace_id: Uuid,
  draft_revision: z.string().regex(/^[1-9][0-9]{0,18}$/),
  kind: z.enum(['automatic','pre_restore','manual']),
  created_at: BackupTimestamp, retain_until: BackupTimestamp,
});

function toWorkspaceDto(row: WorkspaceRow): Workspace {
  return Workspace.parse({
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    organizationId: row.organization_id,
    localWorkspaceId: row.local_workspace_id,
    sourceSchemaVersion: row.source_schema_version,
    settings: row.settings ?? {},
    draftRevision: Number(row.draft_revision),
    permissions: row.permissions ?? [],
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
    deletedAt: row.deleted_at ? isoTimestamp(row.deleted_at) : null,
  });
}

function toTrashDto(row: WorkspaceTrashRow): WorkspaceTrashEntry {
  return WorkspaceTrashEntry.parse({
    workspaceId: row.workspace_id,
    title: row.title,
    organizationId: row.organization_id,
    draftRevision: Number(row.draft_revision),
    deletedAt: isoTimestamp(row.deleted_at),
    retainUntil: isoTimestamp(row.retain_until),
    canRestore: row.can_restore,
  });
}

function toVersionDto(row: WorkspaceVersionRow): WorkspaceVersion {
  return WorkspaceVersion.parse({
    id: row.id,
    workspaceId: row.workspace_id,
    draftRevision: Number(row.draft_revision),
    objectId: uuidToOpaqueId(row.object_request_id),
    label: row.label ?? '',
    createdBy: row.created_by,
    createdAt: isoTimestamp(row.created_at),
    retainUntil: isoTimestamp(row.retain_until),
    canRestore: row.can_restore,
  });
}

async function rethrowWithCurrentRevision<T>(ctx: DbContext, wsId: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError && err.code === 'revision_conflict') {
      const current = await getWorkspace(ctx, wsId).catch(() => null);
      if (current) {
        throw new ApiError('revision_conflict', {
          details: [{ field: 'If-Match', issue: 'stale', currentRevision: Number(current.draft_revision) }],
        });
      }
    }
    throw err;
  }
}

/** Review mode is selected only by the test app factory, never by client input or env.
 * The production export retains the existing singleton authorization.
 */
export function createWorkspaceRoutes(review = false): Hono<AppEnv> {
const workspaceRoutes = new Hono<AppEnv>();
const gate = (action: ReviewStaffScope['action']) =>
  review === true ? requireReviewStaff(true, action) : requireClassroomOwner;
const operation = (name: string) => review === true ? 'review-multi-teacher:' + name : name;
async function checkOwner(ctx: DbContext, workspaceId: string): Promise<void> {
  if (review === true) {
    if (!await reviewStaffAccess(ctx, {action:'owner', workspaceId})) throw new ApiError('not_found');
  } else await assertClassroomOwnerAgreement(ctx);
}
async function currentOwnedWorkspace(ctx: DbContext, workspaceId: string): Promise<Workspace> {
  if (!await reviewStaffAccess(ctx, {action:'owner',workspaceId})) throw new ApiError('not_found');
  const row = await getWorkspace(ctx, workspaceId);
  if (!row || row.id !== workspaceId || !row.permissions.includes('owner')) throw new ApiError('not_found');
  return toWorkspaceDto(row);
}
/** GET /v1/workspaces — list active cloud workspaces accessible to the teacher. */
workspaceRoutes.get('/v1/workspaces', requireAuth({ liveSession: true }), userRateLimit, gate('staff'), async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, WorkspaceListCursor) : undefined;
  const rawOrg = c.req.query('organizationId');
  const organizationId = rawOrg !== undefined ? parseUuidParam(rawOrg, 'organizationId') : undefined;
  if (review === true && organizationId !== undefined) throw new ApiError('forbidden');
  const rawQ = c.req.query('q');
  const query = rawQ !== undefined ? rawQ.trim() : undefined;
  if (query !== undefined && query.length > 100) {
    throw new ApiError('invalid_request', { details: [{ field: 'q', issue: 'too_long' }] });
  }

  const rows = await listWorkspaces(dbContext(c), {
    organizationId,
    query: query && query.length > 0 ? query : undefined,
    cursorUpdatedAt: cursor?.updatedAt,
    cursorId: cursor?.id,
    limit,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const ctx = dbContext(c);
  const languages = await lectureLanguages(pageRows.map((row) => row.id), (ids) => listWorkspaceLanguages(ctx, ids), (row) => row.workspace_id);
  const data = pageRows.map((row) => Workspace.parse({ ...toWorkspaceDto(row), ...languages(row.id) }));
  const last = pageRows.at(-1);
  const nextCursor = hasMore && last ? encodeCursor({ updatedAt: isoTimestamp(last.updated_at), id: last.id }) : null;
  return c.json({ data, page: { nextCursor } });
});

/** POST /v1/workspaces — create a cloud workspace (unlimited drafts). */
workspaceRoutes.post('/v1/workspaces', requireAuth({ liveSession: true }), userRateLimit, gate('staff'), async (c) => {
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const body = await readJsonBody(c, WorkspaceCreate);
  if (review === true && body.organizationId != null) throw new ApiError('forbidden');
  const ctx = dbContext(c);

  const result = await withIdempotency(
    { actorId: ctx.actorId, operation: operation('workspaces.create'), key, body: JSON.stringify(body), waitUntil: waitUntilFor(c) },
    async () => {
      const row = await createWorkspace(ctx, body);
      const data = toWorkspaceDto(row);
      return { status: 201, data };
    },
    review === true ? async stored => ({status:stored.status,data:await currentOwnedWorkspace(ctx,stored.data.id)}) : undefined,
  );
  return c.json({ data: result.data }, 201, {
    ETag: `"${result.data.draftRevision}"`,
    ...(result.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
  });
});

/** GET /v1/workspaces/trash — list trashed workspaces owned by caller/org. */
workspaceRoutes.get('/v1/workspaces/trash', requireAuth({ liveSession: true }), userRateLimit, gate('staff'), async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, TrashListCursor) : undefined;

  const rows = await listWorkspaceTrash(dbContext(c), {
    cursorDeletedAt: cursor?.deletedAt,
    cursorId: cursor?.id,
    limit,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const data = pageRows.map(toTrashDto);
  const last = pageRows.at(-1);
  const nextCursor = hasMore && last ? encodeCursor({ deletedAt: isoTimestamp(last.deleted_at), id: last.workspace_id }) : null;
  return c.json({ data, page: { nextCursor } });
});

/** GET /v1/workspaces/:wsId — workspace metadata and current draftRevision. */
workspaceRoutes.get('/v1/workspaces/:wsId', requireAuth({ liveSession: true }), userRateLimit, gate('read'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const row = await getWorkspace(dbContext(c), wsId);
  if (!row) throw new ApiError('not_found');
  const data = toWorkspaceDto(row);
  return c.json({ data }, 200, { ETag: `"${data.draftRevision}"` });
});

/** PATCH /v1/workspaces/:wsId — update workspace title, description, settings, or local link. */
workspaceRoutes.patch('/v1/workspaces/:wsId', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const expectedRevision = parseIfMatch(c.req.header('If-Match'), true)!;
  const patch = await readJsonBody(c, WorkspacePatch);
  const ctx = dbContext(c);

  const updated = await rethrowWithCurrentRevision(ctx, wsId, () => updateWorkspace(ctx, wsId, expectedRevision, patch));
  const data = toWorkspaceDto(updated);
  return c.json({ data }, 200, { ETag: `"${data.draftRevision}"` });
});

/** DELETE /v1/workspaces/:wsId — soft-delete to trash (unpublishes any live publication). */
workspaceRoutes.delete('/v1/workspaces/:wsId', requireAuth({ liveSession: true }), userRateLimit, gate('owner'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const expectedRevision = parseIfMatch(c.req.header('If-Match'), false);
  const ctx = dbContext(c);
  const trashed = await rethrowWithCurrentRevision(ctx, wsId, () => trashWorkspace(ctx, wsId, expectedRevision));
  const data = toTrashDto(trashed);
  return c.json({ data }, 200);
});

/** POST /v1/workspaces/:wsId:clone — clone workspace metadata/lessons/problems. */
workspaceRoutes.post('/v1/workspaces/:wsId:clone', async (c, next) => {
  if (!c.req.path.endsWith(':clone')) return next();
  return requireAuth({ liveSession: true })(c, async () => {
    await userRateLimit(c, async () => {
      if (review !== true) await assertClassroomOwnerAgreement(dbContext(c));
      const wsId = parseUuidParam(c.req.path.slice('/v1/workspaces/'.length).replace(/:clone$/, ''), 'wsId');
      if (review === true) {
        c.header('Cache-Control','no-store');
        await checkOwner(dbContext(c), wsId);
      }
      const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
      const hasBody = c.req.raw.body !== null && c.req.header('Content-Length') !== '0';
      const body = hasBody ? await readJsonBody(c, WorkspaceCloneRequest) : {};
      if (review === true && body.organizationId != null) throw new ApiError('forbidden');
      const ctx = dbContext(c);

      const result = await withIdempotency(
        { actorId: ctx.actorId, operation: operation(`workspaces.clone:${wsId}`), key, body: JSON.stringify(body), waitUntil: waitUntilFor(c) },
        async () => {
          const cloned = await cloneWorkspace(ctx, wsId, body);
          const data = WorkspaceCloneResult.parse({
            workspace: toWorkspaceDto(cloned),
            skippedObjectCount: Number(cloned.skipped_object_count ?? 0),
          });
          return { status: 201, data };
        },
        review === true ? async stored => {
          await checkOwner(ctx,wsId);
          const workspace=await currentOwnedWorkspace(ctx,stored.data.workspace.id);
          return {status:stored.status,data:{...stored.data,workspace}};
        } : undefined,
      );
      c.res = c.json({ data: result.data }, 201, {
        ETag: `"${result.data.workspace.draftRevision}"`,
        ...(result.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
      });
    });
  });
});

/** POST /v1/workspaces/:wsId:purge — permanently delete a trashed workspace and everything in it. */
workspaceRoutes.post('/v1/workspaces/:wsId:purge', async (c, next) => {
  if (!c.req.path.endsWith(':purge')) return next();
  return requireAuth({ liveSession: true })(c, async () => {
    await userRateLimit(c, async () => {
      if (review !== true) await assertClassroomOwnerAgreement(dbContext(c));
      const wsId = parseUuidParam(c.req.path.slice('/v1/workspaces/'.length).replace(/:purge$/, ''), 'wsId');
      if (review === true) {
        c.header('Cache-Control','no-store');
        await checkOwner(dbContext(c), wsId);
      }
      const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
      const ctx = dbContext(c);

      const result = await withIdempotency(
        { actorId: ctx.actorId, operation: operation(`workspaces.purge:${wsId}`), key, body: wsId, waitUntil: waitUntilFor(c) },
        async () => {
          const purged = await purgeWorkspace(ctx, wsId);
          const data = WorkspacePurgeResult.parse({ workspaceId: purged.workspace_id, purgedAt: isoTimestamp(purged.purged_at) });
          return { status: 200, data };
        },
      );
      c.res = c.json({ data: result.data }, 200, result.replayed ? { 'Idempotent-Replayed': 'true' } : {});
    });
  });
});

/** POST /v1/workspaces/:wsId:restore — restore a trashed workspace within retention window. */
workspaceRoutes.post('/v1/workspaces/:wsId:restore', async (c, next) => {
  if (!c.req.path.endsWith(':restore')) return next();
  return requireAuth({ liveSession: true })(c, async () => {
    await userRateLimit(c, async () => {
      if (review !== true) await assertClassroomOwnerAgreement(dbContext(c));
      const wsId = parseUuidParam(c.req.path.slice('/v1/workspaces/'.length).replace(/:restore$/, ''), 'wsId');
      if (review === true) {
        c.header('Cache-Control','no-store');
        await checkOwner(dbContext(c), wsId);
      }
      const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
      const ctx = dbContext(c);

      const result = await withIdempotency(
        { actorId: ctx.actorId, operation: operation(`workspaces.restore:${wsId}`), key, body: wsId, waitUntil: waitUntilFor(c) },
        async () => {
          const restored = await restoreWorkspace(ctx, wsId);
          const data = toWorkspaceDto(restored);
          return { status: 200, data };
        },
        review === true ? async stored => ({status:stored.status,data:await currentOwnedWorkspace(ctx,wsId)}) : undefined,
      );
      c.res = c.json({ data: result.data }, 200, {
        ETag: `"${result.data.draftRevision}"`,
        ...(result.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
      });
    });
  });
});

function sanitizeDraftForClient(raw: Record<string, unknown>): WorkspaceDraft {
  const ws = raw['workspace'] as Record<string, unknown>;
  const mapObjRef = (item: Record<string, unknown>, reqField: string, outField: string): Record<string, unknown> => {
    const copy = { ...item };
    const reqId = copy[reqField];
    delete copy[reqField];
    if (typeof reqId === 'string') {
      copy[outField] = uuidToOpaqueId(reqId);
    } else if (reqId === null) {
      copy[outField] = null;
    }
    return copy;
  };
  return WorkspaceDraft.parse({
    workspace: {
      ...ws,
      createdAt: isoTimestamp(String(ws['createdAt'])),
      updatedAt: isoTimestamp(String(ws['updatedAt'])),
      deletedAt: ws['deletedAt'] ? isoTimestamp(String(ws['deletedAt'])) : null,
    },
    lessons: (raw['lessons'] as Record<string, unknown>[]) ?? [],
    problems: (raw['problems'] as Record<string, unknown>[]) ?? [],
    projectNodes: ((raw['projectNodes'] as Record<string, unknown>[]) ?? []).map((n) => mapObjRef(n, 'objectRequestId', 'objectId')),
    tests: ((raw['tests'] as Record<string, unknown>[]) ?? []).map((t) => mapObjRef(t, 'objectRequestId', 'objectId')),
    libraries: ((raw['libraries'] as Record<string, unknown>[]) ?? []).map((l) => mapObjRef(l, 'objectRequestId', 'objectId')),
    problemLibraries: (raw['problemLibraries'] as Record<string, unknown>[]) ?? [],
    privateMaterials: ((raw['privateMaterials'] as Record<string, unknown>[]) ?? []).map((m) =>
      mapObjRef(m, 'answerObjectRequestId', 'answerObjectId'),
    ),
  });
}

/** GET /v1/workspaces/:wsId/draft — full draft graph with If-None-Match 304 support. */
workspaceRoutes.get('/v1/workspaces/:wsId/draft', requireAuth({ liveSession: true }), userRateLimit, gate('read'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const raw = await getWorkspaceDraft(dbContext(c), wsId);
  const data = sanitizeDraftForClient(raw);
  const revTag = String(data.workspace.draftRevision);
  if (matchesIfNoneMatch(c.req.header('If-None-Match'), revTag)) {
    return c.body(null, 304, { ETag: `"${revTag}"` });
  }
  return c.json({ data }, 200, { ETag: `"${revTag}"` });
});

/** PATCH /v1/workspaces/:wsId/draft — atomic batch draft sync (up to 1 MiB, 500 changes). */
workspaceRoutes.patch('/v1/workspaces/:wsId/draft', requireAuth({ liveSession: true }), userRateLimit, gate('edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const expectedRevision = parseIfMatch(c.req.header('If-Match'), true)!;
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const batch = await readJsonBody(c, DraftChangeBatch, DRAFT_BODY_LIMIT_BYTES);

  const normalizedChanges = batch.changes.map((change) => {
    if (!change.fields) return change;
    const fields = { ...change.fields };
    if (typeof fields['objectId'] === 'string') {
      fields['objectRequestId'] = opaqueIdToUuid(fields['objectId'], 'fields.objectId');
      delete fields['objectId'];
    }
    if (typeof fields['answerObjectId'] === 'string') {
      fields['answerObjectRequestId'] = opaqueIdToUuid(fields['answerObjectId'], 'fields.answerObjectId');
      delete fields['answerObjectId'];
    }
    return { ...change, fields };
  });

  const ctx = dbContext(c);
  const result = await withIdempotency(
    {
      actorId: ctx.actorId,
      operation: operation(`workspaces.draft:${wsId}:${expectedRevision}`),
      key,
      body: JSON.stringify(batch),
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const synced = await rethrowWithCurrentRevision(ctx, wsId, () =>
        applyDraftChanges(ctx, wsId, expectedRevision, normalizedChanges),
      );
      const data = DraftSyncResult.parse({
        draftRevision: Number(synced.draft_revision),
        updatedAt: isoTimestamp(synced.updated_at),
        idMap: synced.id_map ?? {},
      });
      return { status: 200, data };
    },
  );
  return c.json({ data: result.data }, 200, {
    ETag: `"${result.data.draftRevision}"`,
    ...(result.replayed ? { 'Idempotent-Replayed': 'true' } : {}),
  });
});

/** GET /v1/workspaces/:wsId/versions — list saved draft version snapshots. */
workspaceRoutes.get('/v1/workspaces/:wsId/versions', requireAuth({ liveSession: true }), userRateLimit, gate('read'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const limit = parsePageLimit(c.req.query('limit'));
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, VersionListCursor) : undefined;

  const rows = await listWorkspaceVersions(dbContext(c), wsId, {
    cursorRevision: cursor?.revision,
    limit,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const data = pageRows.map(row => toVersionDto(review === true ? {...row,can_restore:false} : row));
  const last = pageRows.at(-1);
  const nextCursor = hasMore && last ? encodeCursor({ revision: Number(last.draft_revision) }) : null;
  return c.json({ data, page: { nextCursor } });
});

/** POST /v1/workspaces/:wsId/versions — create a draft version snapshot for current revision. */
workspaceRoutes.post('/v1/workspaces/:wsId/versions', requireAuth({ liveSession: true }), userRateLimit, gate(review === true ? 'owner' : 'edit'), async (c) => {
  const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
  const expectedRevision = parseIfMatch(c.req.header('If-Match'), true)!;
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  if (review === true) {
    const body=await readJsonBody(c,z.strictObject({label:z.string().max(150).optional()}));
    const ctx=dbContext(c);
    await currentOwnedWorkspace(ctx,wsId);
    const bucket=c.env.CLASSTIME_STORAGE;
    if(!bucket) throw new ApiError('upstream_unavailable');
    const result=await withIdempotency(
      {actorId:ctx.actorId,operation:operation(`workspaces.versions:${wsId}:${expectedRevision}`),
        key,body:JSON.stringify(body),waitUntil:waitUntilFor(c)},
      async()=>{
        const row=await rethrowWithCurrentRevision(ctx,wsId,()=>createReviewWorkspaceVersion(ctx,bucket,wsId,expectedRevision,body.label??''));
        return {status:201,data:toVersionDto(row)};
      },
    );
    return c.json({data:result.data},201,result.replayed?{'Idempotent-Replayed':'true'}:{});
  }
  const body = await readJsonBody(c, WorkspaceVersionCreate);
  const objectRequestId = opaqueIdToUuid(body.objectId, 'objectId');
  const ctx = dbContext(c);

  const result = await withIdempotency(
    {
      actorId: ctx.actorId,
      operation: operation(`workspaces.versions:${wsId}:${expectedRevision}`),
      key,
      body: JSON.stringify(body),
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const row = await rethrowWithCurrentRevision(ctx, wsId, () =>
        createWorkspaceVersion(ctx, wsId, expectedRevision, { objectRequestId, label: body.label }),
      );
      const data = toVersionDto(row);
      return { status: 201, data };
    },
  );
  return c.json({ data: result.data }, 201, result.replayed ? { 'Idempotent-Replayed': 'true' } : {});
});

// Isolated candidate only. Existing records are metadata, not proof that a
// recoverable archive exists. Do not expose raw object keys or download handles.
if (review === true) {
  workspaceRoutes.get('/v1/workspaces/:wsId/backups', requireAuth({ liveSession: true }), userRateLimit, gate('owner'), async c => {
    const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const limit = parsePageLimit(c.req.query('limit'));
    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor ? decodeCursor(rawCursor, BackupListCursor) : undefined;
    if (cursor && cursor.workspaceId !== wsId) throw new ApiError('invalid_request');
    const raw = await listReviewWorkspaceBackups(dbContext(c), wsId, limit, cursor);
    const parsed = z.array(BackupCatalogRow).safeParse(raw);
    if (!parsed.success || parsed.data.some(row => row.workspace_id !== wsId)) throw new ApiError('upstream_unavailable');
    const rows = parsed.data.slice(0, limit);
    const last = rows.at(-1);
    const nextCursor = parsed.data.length > limit && last
      ? encodeCursor({workspaceId: wsId, createdAt: last.created_at, id: last.id}) : null;
    return c.json({ data: rows.map(row => ({
      id: row.id, workspaceId: row.workspace_id, draftRevision: row.draft_revision,
      kind: row.kind, createdAt: isoTimestamp(row.created_at), retainUntil: isoTimestamp(row.retain_until),
      canRestore: false, archiveStatus: 'unverified',
    })), page: {nextCursor} });
  });
  workspaceRoutes.post('/v1/workspaces/:wsId/backups', requireAuth({ liveSession: true }), userRateLimit, gate('owner'), async c => {
    const wsId = parseUuidParam(c.req.param('wsId'), 'wsId');
    await currentOwnedWorkspace(dbContext(c), wsId);
    throw new ApiError('state_conflict', {message:'복구 가능한 클라우드 백업 생성은 아직 사용할 수 없습니다.'});
  });
}

return workspaceRoutes;
}

export const workspaceRoutes = createWorkspaceRoutes();

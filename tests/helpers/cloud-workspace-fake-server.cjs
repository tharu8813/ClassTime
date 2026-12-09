'use strict';
// Fake Cloud Workspace + R2 Storage Worker server on 127.0.0.1 for Phase 4B tests.
// Implements the documented OpenAPI contract (docs/backend/openapi.yaml, API_CONTRACT.md 2.5 & 2.7).
const http = require('node:http');
const crypto = require('node:crypto');
const { PUBLISHABLE_KEY, USER, fakeJwt } = require('./cloud-fake-server.cjs');

const TEACHER_USER = USER;
const SECOND_USER = Object.freeze({
  id: '99999999-8888-4777-8666-555555555555',
  email: 'other-teacher@example.test',
  password: 'another horse battery'
});

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toOpaqueId(uuid) {
  return Buffer.from(uuid.replace(/-/g, ''), 'hex').toString('base64url');
}

async function startFakeWorkspaceCloud(options = {}) {
  const state = {
    accessTokens: new Map(), // token -> { userId, email, expired }
    refreshTokens: new Map(), // token -> { userId, email }
    workspaces: new Map(), // wsId -> { id, ownerId, title, localWorkspaceId, organizationId, draftRevision, deletedAt, draftState, versions: [], backups: [] }
    reservations: new Map(), // uploadId -> { uploadId, ownerId, purpose, sizeBytes, sha256, scope, expiresAt, expired }
    objects: new Map(), // objectId -> { objectId, ownerId, purpose, sha256, sizeBytes, scope, buffer, status }
    calls: [],
    quotaLimitBytes: 50_000_000,
    faults: {
      nextPatchStatus: null,
      nextUploadStatus: null,
      nextReserveStatus: null,
      corruptNextDownload: false,
      expireNextReservation: false,
      delayUploadMs: 0
    },
    ...options
  };

  function issue(user = TEACHER_USER) {
    const accessToken = fakeJwt({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 });
    const refreshToken = `rt_${crypto.randomBytes(16).toString('hex')}`;
    state.accessTokens.set(accessToken, { userId: user.id, email: user.email, expired: false });
    state.refreshTokens.set(refreshToken, { userId: user.id, email: user.email });
    return {
      access_token: accessToken,
      token_type: 'bearer',
      refresh_token: refreshToken,
      expires_in: 3600,
      user: { id: user.id, email: user.email }
    };
  }

  function usedBytesForOwner(ownerId) {
    let total = 0;
    for (const obj of state.objects.values()) {
      if (obj.ownerId === ownerId && obj.status === 'ready') total += obj.sizeBytes;
    }
    return total;
  }

  function buildDraftResponse(ws) {
    const lessons = [];
    for (const lesson of ws.draftState.lessons.values()) {
      const problems = [];
      for (const problem of ws.draftState.problems.values()) {
        if (problem.lessonLegacyId !== lesson.legacyId) continue;
        const projectNodes = [];
        for (const node of ws.draftState.projectNodes.values()) {
          if (node.problemLegacyId === problem.legacyId) projectNodes.push(node);
        }
        const tests = [];
        for (const test of ws.draftState.tests.values()) {
          if (test.problemLegacyId === problem.legacyId) tests.push(test);
        }
        const libraryIds = [];
        for (const pl of ws.draftState.problemLibraries.values()) {
          if (pl.problemLegacyId === problem.legacyId) libraryIds.push(pl.libraryLegacyId);
        }
        const privateMaterial = ws.draftState.privateMaterials.get(problem.legacyId) || null;
        problems.push({
          ...problem,
          libraryIds,
          projectNodes,
          tests,
          ...(privateMaterial ? { privateMaterial } : {})
        });
      }
      lessons.push({ ...lesson, problems });
    }
    return {
      workspace: {
        id: ws.id,
        title: ws.title,
        legacyId: ws.localWorkspaceId,
        schemaVersion: ws.draftState.schemaVersion || 3,
        settings: ws.draftState.settings || {},
        organizationId: ws.organizationId || null,
        draftRevision: ws.draftRevision,
        permissions: ['owner', 'edit', 'grade', 'clone'],
        deletedAt: ws.deletedAt || null
      },
      libraries: Array.from(ws.draftState.libraries.values()),
      lessons
    };
  }

  function applyChanges(ws, changes) {
    const mapFor = entity => {
      if (entity === 'lesson') return ws.draftState.lessons;
      if (entity === 'problem') return ws.draftState.problems;
      if (entity === 'project_node') return ws.draftState.projectNodes;
      if (entity === 'test') return ws.draftState.tests;
      if (entity === 'library') return ws.draftState.libraries;
      if (entity === 'problem_library') return ws.draftState.problemLibraries;
      if (entity === 'private_material') return ws.draftState.privateMaterials;
      return null;
    };

    for (const ch of changes) {
      if (ch.entity === 'workspace' && ch.op === 'upsert') {
        if (ch.fields?.title) ws.title = ch.fields.title;
        if (ch.fields?.settings) ws.draftState.settings = ch.fields.settings;
        if (ch.fields?.schemaVersion) ws.draftState.schemaVersion = ch.fields.schemaVersion;
        continue;
      }
      const target = mapFor(ch.entity);
      if (!target) continue;
      const key = ch.legacyId || ch.id;
      if (ch.op === 'delete') {
        target.delete(key);
      } else {
        target.set(key, { ...ch.fields, legacyId: key });
      }
    }
    ws.draftRevision += 1;
  }

  const sendJson = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const apiError = (res, status, code, requestId, details = undefined, headers = {}) =>
    sendJson(res, status, { error: { code, message: `테스트 오류 (${code})`, requestId, ...(details ? { details } : {}) } }, headers);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBuf = Buffer.concat(chunks);
    state.calls.push({ method: req.method, path: url.pathname, query: url.search, headers: { ...req.headers }, size: rawBuf.length });

    // Auth endpoints
    if (url.pathname.startsWith('/auth/v1/')) {
      if (req.headers.apikey !== PUBLISHABLE_KEY) return sendJson(res, 401, { message: 'Invalid API key' });
      const body = rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : {};
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
        const user = [TEACHER_USER, SECOND_USER].find(u => u.email === body.email && u.password === body.password);
        if (!user) return sendJson(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        return sendJson(res, 200, issue(user));
      }
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
        const entry = state.refreshTokens.get(body.refresh_token);
        if (!entry) return sendJson(res, 400, { code: 400, error_code: 'refresh_token_not_found' });
        state.refreshTokens.delete(body.refresh_token);
        return sendJson(res, 200, issue({ id: entry.userId, email: entry.email }));
      }
      if (url.pathname === '/auth/v1/logout') {
        res.writeHead(204); return res.end();
      }
      return sendJson(res, 404, { message: 'not found' });
    }

    const requestId = req.headers['x-request-id'] || crypto.randomUUID();
    if (url.pathname === '/v1/client-compat') {
      return sendJson(res, 200, { data: { minimumVersion: '2.0.0', recommendedVersion: '2.0.1', maintenance: false, upgradeRequired: false } });
    }

    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const token = state.accessTokens.get(bearer);
    if (!token) return apiError(res, 401, 'unauthorized', requestId);
    if (token.expired) return apiError(res, 401, 'token_expired', requestId);

    if (url.pathname === '/v1/me') {
      return sendJson(res, 200, { data: { id: token.userId, displayName: '교사', avatarUrl: null, locale: 'ko-KR', roles: ['teacher'], revision: 1 } });
    }

    // Storage routes
    if (url.pathname === '/v1/storage/uploads' && req.method === 'POST') {
      if (state.faults.nextReserveStatus) {
        const st = state.faults.nextReserveStatus;
        state.faults.nextReserveStatus = null;
        return apiError(res, st, st === 422 ? 'quota_exceeded' : 'upstream_unavailable', requestId);
      }
      const body = JSON.parse(rawBuf.toString('utf8'));
      if (body.sizeBytes > 25_000_000) return apiError(res, 413, 'payload_too_large', requestId);
      if (usedBytesForOwner(token.userId) + body.sizeBytes > state.quotaLimitBytes) {
        return apiError(res, 422, 'quota_exceeded', requestId);
      }
      for (const obj of state.objects.values()) {
        if (obj.ownerId === token.userId && obj.status === 'ready' && obj.sha256 === body.sha256 &&
            obj.scope?.workspaceId === body.scope?.workspaceId) {
          return sendJson(res, 201, {
            data: { uploadId: obj.objectId, objectId: obj.objectId, expiresAt: new Date(Date.now() + 1_800_000).toISOString(), alreadyStored: true }
          });
        }
      }
      const uploadId = toOpaqueId(crypto.randomUUID());
      const expired = state.faults.expireNextReservation;
      state.faults.expireNextReservation = false;
      state.reservations.set(uploadId, {
        uploadId,
        ownerId: token.userId,
        purpose: body.purpose,
        sizeBytes: body.sizeBytes,
        sha256: body.sha256,
        scope: body.scope,
        expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
        expired
      });
      return sendJson(res, 201, { data: { uploadId, expiresAt: new Date(Date.now() + 1_800_000).toISOString(), alreadyStored: false } });
    }

    const uploadPutMatch = /^\/v1\/storage\/uploads\/([^/]+)$/.exec(url.pathname);
    if (uploadPutMatch && req.method === 'PUT') {
      if (state.faults.delayUploadMs > 0) {
        await new Promise(resolve => setTimeout(resolve, state.faults.delayUploadMs));
      }
      if (state.faults.nextUploadStatus) {
        const st = state.faults.nextUploadStatus;
        state.faults.nextUploadStatus = null;
        return apiError(res, st, st === 503 ? 'upstream_unavailable' : 'invalid_request', requestId);
      }
      const uploadId = decodeURIComponent(uploadPutMatch[1]);
      const resv = state.reservations.get(uploadId);
      if (!resv || resv.ownerId !== token.userId) return apiError(res, 404, 'not_found', requestId);
      if (resv.expired) return apiError(res, 410, 'gone', requestId);
      if (rawBuf.length !== resv.sizeBytes) return apiError(res, 400, 'invalid_request', requestId);
      const actualSha = sha256(rawBuf);
      if (actualSha !== resv.sha256) return apiError(res, 400, 'invalid_request', requestId);
      state.reservations.delete(uploadId);
      state.objects.set(uploadId, {
        objectId: uploadId,
        ownerId: token.userId,
        purpose: resv.purpose,
        sha256: actualSha,
        sizeBytes: rawBuf.length,
        scope: resv.scope,
        buffer: rawBuf,
        status: 'ready'
      });
      return sendJson(res, 200, { data: { objectId: uploadId, sha256: actualSha, sizeBytes: rawBuf.length, status: 'ready' } });
    }

    const objMatch = /^\/v1\/storage\/objects\/([^/]+)$/.exec(url.pathname);
    if (objMatch) {
      const objectId = decodeURIComponent(objMatch[1]);
      const obj = state.objects.get(objectId);
      if (!obj || obj.ownerId !== token.userId || obj.status === 'deleted') return apiError(res, 404, 'not_found', requestId);
      if (req.method === 'GET') {
        let out = obj.buffer;
        if (state.faults.corruptNextDownload) {
          state.faults.corruptNextDownload = false;
          out = Buffer.from(obj.buffer);
          if (out.length > 0) out[0] ^= 0xff;
          else out = Buffer.from('corrupt');
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(out.length),
          ETag: `"${obj.sha256}"`,
          'X-Request-Id': requestId
        });
        return res.end(out);
      }
      if (req.method === 'DELETE') {
        obj.status = 'delete_pending';
        return sendJson(res, 200, { data: { objectId, status: 'delete_pending' } });
      }
    }

    if (url.pathname === '/v1/storage/usage' && req.method === 'GET') {
      const usedBytes = usedBytesForOwner(token.userId);
      return sendJson(res, 200, {
        data: { limitBytes: state.quotaLimitBytes, usedBytes, reservedBytes: 0, pendingDeleteBytes: 0, overBytes: Math.max(0, usedBytes - state.quotaLimitBytes) }
      });
    }

    // Workspace routes
    if (url.pathname === '/v1/workspaces' && req.method === 'GET') {
      const items = Array.from(state.workspaces.values())
        .filter(w => w.ownerId === token.userId && !w.deletedAt)
        .map(w => ({ id: w.id, title: w.title, organizationId: w.organizationId || null, draftRevision: w.draftRevision, permissions: ['owner', 'edit', 'grade', 'clone'], deletedAt: null }));
      return sendJson(res, 200, { data: items, page: { nextCursor: null } });
    }

    if (url.pathname === '/v1/workspaces' && req.method === 'POST') {
      const body = JSON.parse(rawBuf.toString('utf8'));
      const id = crypto.randomUUID();
      const ws = {
        id,
        ownerId: token.userId,
        title: body.title,
        localWorkspaceId: body.localWorkspaceId,
        organizationId: body.organizationId || null,
        draftRevision: 1,
        deletedAt: null,
        draftState: {
          schemaVersion: 3,
          settings: {},
          lessons: new Map(),
          problems: new Map(),
          projectNodes: new Map(),
          tests: new Map(),
          libraries: new Map(),
          problemLibraries: new Map(),
          privateMaterials: new Map()
        },
        versions: [],
        backups: []
      };
      state.workspaces.set(id, ws);
      return sendJson(res, 201, {
        data: { id, title: ws.title, organizationId: ws.organizationId, draftRevision: ws.draftRevision, permissions: ['owner', 'edit', 'grade', 'clone'], deletedAt: null }
      }, { ETag: `"${ws.draftRevision}"` });
    }

    const wsMatch = /^\/v1\/workspaces\/([0-9a-f-]+)(?:(\/draft|\/versions|\/backups|:restore))?$/i.exec(url.pathname);
    if (wsMatch) {
      const wsId = wsMatch[1];
      const suffix = wsMatch[2] || '';
      const ws = state.workspaces.get(wsId);
      if (!ws || ws.ownerId !== token.userId) return apiError(res, 404, 'not_found', requestId);

      if (suffix === '' && req.method === 'GET') {
        return sendJson(res, 200, {
          data: { id: ws.id, title: ws.title, organizationId: ws.organizationId, draftRevision: ws.draftRevision, permissions: ['owner', 'edit', 'grade', 'clone'], deletedAt: ws.deletedAt }
        }, { ETag: `"${ws.draftRevision}"` });
      }
      if (suffix === '' && req.method === 'DELETE') {
        ws.deletedAt = new Date().toISOString();
        return sendJson(res, 200, { data: { id: ws.id, deletedAt: ws.deletedAt } });
      }
      if (suffix === ':restore' && req.method === 'POST') {
        ws.deletedAt = null;
        return sendJson(res, 200, { data: { id: ws.id, deletedAt: null } });
      }
      if (suffix === '/draft' && req.method === 'GET') {
        return sendJson(res, 200, { data: buildDraftResponse(ws) }, { ETag: `"${ws.draftRevision}"` });
      }
      if (suffix === '/draft' && req.method === 'PATCH') {
        if (state.faults.nextPatchStatus) {
          const st = state.faults.nextPatchStatus;
          state.faults.nextPatchStatus = null;
          return apiError(res, st, st === 503 ? 'upstream_unavailable' : 'invalid_request', requestId);
        }
        const ifMatchRaw = req.headers['if-match'];
        if (!ifMatchRaw) return apiError(res, 412, 'precondition_failed', requestId);
        const expectedRev = Number(String(ifMatchRaw).replace(/"/g, ''));
        if (expectedRev !== ws.draftRevision) {
          return apiError(res, 409, 'revision_conflict', requestId, { currentRevision: ws.draftRevision });
        }
        const body = JSON.parse(rawBuf.toString('utf8'));
        applyChanges(ws, body.changes || []);
        return sendJson(res, 200, { data: { draftRevision: ws.draftRevision } }, { ETag: `"${ws.draftRevision}"` });
      }
      if (suffix === '/versions' && req.method === 'GET') {
        return sendJson(res, 200, { data: ws.versions, page: { nextCursor: null } });
      }
      if (suffix === '/versions' && req.method === 'POST') {
        const body = rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : {};
        const v = { id: crypto.randomUUID(), label: body.label || '', manifestObjectId: body.manifestObjectId || null, draftRevision: ws.draftRevision, createdAt: new Date().toISOString() };
        ws.versions.push(v);
        return sendJson(res, 201, { data: v });
      }
      if (suffix === '/backups' && req.method === 'GET') {
        return sendJson(res, 200, { data: ws.backups, page: { nextCursor: null } });
      }
      if (suffix === '/backups' && req.method === 'POST') {
        const body = rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : {};
        const b = { id: crypto.randomUUID(), manifestObjectId: body.manifestObjectId || null, draftRevision: ws.draftRevision, createdAt: new Date().toISOString() };
        ws.backups.push(b);
        return sendJson(res, 201, { data: b });
      }
    }

    return apiError(res, 404, 'not_found', requestId);
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    state,
    base,
    issue,
    expireAll() { for (const value of state.accessTokens.values()) value.expired = true; },
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); })
  };
}

module.exports = { startFakeWorkspaceCloud, TEACHER_USER, SECOND_USER, PUBLISHABLE_KEY };

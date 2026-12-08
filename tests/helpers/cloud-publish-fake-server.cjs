'use strict';
// Fake Cloud Publication & Enrollment Worker server on 127.0.0.1 for Phase 5B tests.
// Implements the 12 teacher endpoints in docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md.
const http = require('node:http');
const crypto = require('node:crypto');
const { PUBLISHABLE_KEY, USER, fakeJwt } = require('./cloud-fake-server.cjs');

const TEACHER_USER = USER;

async function startFakePublishCloud(options = {}) {
  const state = {
    accessTokens: new Map(),
    refreshTokens: new Map(),
    workspaces: new Map(), // wsId -> { id, ownerId, title, draftRevision, snapshots: [], publication, joinCodes: [], enrollments: [], visibility: Map(), deadlines: Map() }
    calls: [],
    faults: {
      nextError: null // { status, code, issue, message }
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

  function createWorkspaceRecord({
    id = crypto.randomUUID(),
    ownerId = TEACHER_USER.id,
    title = '온라인 게시 테스트 수업',
    draftRevision = 1,
    studentLimit = 30
  } = {}) {
    const record = {
      id,
      ownerId,
      title,
      draftRevision,
      snapshots: [],
      publication: {
        workspaceId: id,
        status: 'offline',
        snapshotId: null,
        versionNumber: null,
        publishedDraftRevision: null,
        currentDraftRevision: draftRevision,
        isLive: false,
        canJoin: false,
        approvalRequired: false,
        joinEnabled: true,
        scheduledStartAt: null,
        scheduledEndAt: null,
        publishedAt: null,
        unpublishedAt: null,
        activeStudents: 0,
        pendingStudents: 0,
        studentLimit,
        activeJoinCode: null,
        revision: 1
      },
      joinCodes: [],
      enrollments: [],
      visibility: new Map(),
      deadlines: new Map()
    };
    state.workspaces.set(id, record);
    return record;
  }

  function send(res, status, data, headers = {}) {
    const body = data === null ? '' : JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json', 'X-Request-Id': crypto.randomUUID(), ...headers });
    res.end(body);
  }

  function apiError(res, status, code, issue = null, message = '') {
    send(res, status, {
      error: {
        code,
        message: message || code,
        requestId: crypto.randomUUID(),
        ...(issue ? { details: [{ field: 'publication', issue }] } : {})
      }
    });
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        if (!chunks.length) { resolve({}); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
      req.on('error', reject);
    });
  }

  function checkAuth(req, res) {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const session = state.accessTokens.get(token);
    if (!session || session.expired) {
      apiError(res, 401, 'unauthorized');
      return null;
    }
    return session;
  }

  function computePublicationView(ws) {
    const activeCode = ws.joinCodes.find(c => !c.revokedAt) || null;
    const activeStudents = ws.enrollments.filter(e => e.status === 'active').length;
    const pendingStudents = ws.enrollments.filter(e => e.status === 'pending').length;
    return {
      ...ws.publication,
      currentDraftRevision: ws.draftRevision,
      activeStudents,
      pendingStudents,
      activeJoinCode: activeCode ? {
        hasActiveCode: true,
        joinCodeId: activeCode.id,
        createdAt: activeCode.createdAt,
        expiresAt: activeCode.expiresAt
      } : null
    };
  }

  function etagOf(ws) {
    return `"pub-r${ws.publication.revision}"`;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const body = req.method === 'GET' || req.method === 'DELETE' ? null : await readJson(req);
    state.calls.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });

    if (req.method === 'POST' && url.pathname === '/auth/v1/token') {
      const rt = body?.refresh_token;
      if (url.searchParams.get('grant_type') === 'refresh_token' && state.refreshTokens.has(rt)) {
        const u = state.refreshTokens.get(rt);
        return send(res, 200, issue({ id: u.userId, email: u.email }));
      }
      return send(res, 200, issue(TEACHER_USER));
    }

    if (url.pathname.startsWith('/v1/')) {
      const session = checkAuth(req, res);
      if (!session) return;

      if (state.faults.nextError) {
        const f = state.faults.nextError;
        state.faults.nextError = null;
        return apiError(res, f.status || 422, f.code || 'limit_exceeded', f.issue || null, f.message || '');
      }

      const snapMatch = /^\/v1\/workspaces\/([^/]+)\/snapshots$/.exec(url.pathname);
      if (snapMatch) {
        const ws = state.workspaces.get(snapMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        if (req.method === 'POST') {
          const ifMatch = req.headers['if-match'];
          if (!ifMatch || Number(String(ifMatch).replace(/"/g, '')) !== ws.draftRevision) {
            return apiError(res, 412, 'precondition_failed', 'stale_revision');
          }
          const snap = {
            id: crypto.randomUUID(),
            workspaceId: ws.id,
            versionNumber: ws.snapshots.length + 1,
            sourceDraftRevision: ws.draftRevision,
            sealedAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
            problemCount: 2
          };
          ws.snapshots.unshift(snap);
          return send(res, 201, { data: snap }, { ETag: etagOf(ws) });
        }
        if (req.method === 'GET') {
          return send(res, 200, { data: ws.snapshots, page: { nextCursor: null } });
        }
      }

      const pubMatch = /^\/v1\/workspaces\/([^/]+)\/publication$/.exec(url.pathname);
      if (pubMatch) {
        const ws = state.workspaces.get(pubMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        if (req.method === 'GET') {
          return send(res, 200, { data: computePublicationView(ws) }, { ETag: etagOf(ws) });
        }
        if (req.method === 'PATCH') {
          const ifMatch = req.headers['if-match'];
          if (!ifMatch || ifMatch !== etagOf(ws)) return apiError(res, 412, 'precondition_failed');
          if (body.approvalRequired !== undefined) ws.publication.approvalRequired = Boolean(body.approvalRequired);
          if (body.joinEnabled !== undefined) ws.publication.joinEnabled = Boolean(body.joinEnabled);
          if (body.scheduledStartAt !== undefined) ws.publication.scheduledStartAt = body.scheduledStartAt;
          if (body.scheduledEndAt !== undefined) ws.publication.scheduledEndAt = body.scheduledEndAt;
          ws.publication.canJoin = ws.publication.isLive && ws.publication.joinEnabled;
          ws.publication.revision += 1;
          return send(res, 200, { data: computePublicationView(ws) }, { ETag: etagOf(ws) });
        }
      }

      const publishAction = /^\/v1\/workspaces\/([^/]+)\/publication:(publish|unpublish)$/.exec(url.pathname);
      if (publishAction && req.method === 'POST') {
        const ws = state.workspaces.get(publishAction[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        if (publishAction[2] === 'publish') {
          const targetSnap = body.snapshotId
            ? ws.snapshots.find(s => s.id === body.snapshotId)
            : ws.snapshots[0];
          if (!targetSnap) return apiError(res, 409, 'state_conflict', 'sealed_snapshot_required');
          if (body.approvalRequired !== undefined) ws.publication.approvalRequired = Boolean(body.approvalRequired);
          if (body.joinEnabled !== undefined) ws.publication.joinEnabled = Boolean(body.joinEnabled);
          if (body.scheduledStartAt !== undefined) ws.publication.scheduledStartAt = body.scheduledStartAt;
          if (body.scheduledEndAt !== undefined) ws.publication.scheduledEndAt = body.scheduledEndAt;
          ws.publication.snapshotId = targetSnap.id;
          ws.publication.versionNumber = targetSnap.versionNumber;
          ws.publication.publishedDraftRevision = targetSnap.sourceDraftRevision;
          ws.publication.status = body.scheduledStartAt ? 'scheduled' : 'published';
          ws.publication.isLive = ws.publication.status === 'published';
          ws.publication.canJoin = ws.publication.isLive && ws.publication.joinEnabled;
          ws.publication.publishedAt = new Date().toISOString();
          ws.publication.revision += 1;
        } else {
          ws.publication.status = 'offline';
          ws.publication.isLive = false;
          ws.publication.canJoin = false;
          ws.publication.unpublishedAt = new Date().toISOString();
          ws.publication.revision += 1;
        }
        return send(res, 200, { data: computePublicationView(ws) }, { ETag: etagOf(ws) });
      }

      const codeCreateMatch = /^\/v1\/workspaces\/([^/]+)\/publication\/join-codes$/.exec(url.pathname);
      if (codeCreateMatch && req.method === 'POST') {
        const ws = state.workspaces.get(codeCreateMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        if (!ws.publication.snapshotId) return apiError(res, 409, 'state_conflict', 'publication_required');
        if (body.revokeExisting !== false) {
          for (const existing of ws.joinCodes) {
            if (!existing.revokedAt) existing.revokedAt = new Date().toISOString();
          }
        }
        const plainCode = String(Math.floor(100000 + Math.random() * 900000));
        const record = {
          id: crypto.randomUUID(),
          code: plainCode,
          createdAt: new Date().toISOString(),
          expiresAt: body.expiresAt ?? null,
          revokedAt: null
        };
        ws.joinCodes.push(record);
        return send(res, 201, {
          data: { id: record.id, code: plainCode, expiresAt: record.expiresAt, createdAt: record.createdAt }
        });
      }

      const codeRevokeMatch = /^\/v1\/workspaces\/([^/]+)\/publication\/join-codes\/([^/]+)$/.exec(url.pathname);
      if (codeRevokeMatch && req.method === 'DELETE') {
        const ws = state.workspaces.get(codeRevokeMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        const code = ws.joinCodes.find(c => c.id === codeRevokeMatch[2]);
        if (!code) return apiError(res, 404, 'not_found');
        code.revokedAt = new Date().toISOString();
        return send(res, 200, { data: { revoked: true } });
      }

      const enrListMatch = /^\/v1\/workspaces\/([^/]+)\/enrollments$/.exec(url.pathname);
      if (enrListMatch && req.method === 'GET') {
        const ws = state.workspaces.get(enrListMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        const statusFilter = url.searchParams.get('status');
        const items = statusFilter ? ws.enrollments.filter(e => e.status === statusFilter) : ws.enrollments;
        return send(res, 200, { data: items, page: { nextCursor: null } });
      }

      const enrUpdateMatch = /^\/v1\/workspaces\/([^/]+)\/enrollments\/([^/]+)$/.exec(url.pathname);
      if (enrUpdateMatch && req.method === 'PATCH') {
        const ws = state.workspaces.get(enrUpdateMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        const enr = ws.enrollments.find(e => e.id === enrUpdateMatch[2]);
        if (!enr) return apiError(res, 404, 'not_found');
        enr.status = body.status;
        if (body.status === 'active') enr.approvedAt = new Date().toISOString();
        enr.updatedAt = new Date().toISOString();
        return send(res, 200, { data: enr });
      }

      const visMatch = /^\/v1\/workspaces\/([^/]+)\/enrollments\/([^/]+)\/visibility\/([^/]+)$/.exec(url.pathname);
      if (visMatch && req.method === 'PUT') {
        const ws = state.workspaces.get(visMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        ws.visibility.set(`${visMatch[2]}:${visMatch[3]}`, Boolean(body.visible));
        return send(res, 200, {
          data: { enrollmentId: visMatch[2], problemId: visMatch[3], visible: Boolean(body.visible) }
        });
      }

      const deadlineMatch = /^\/v1\/workspaces\/([^/]+)\/publication\/deadlines\/([^/]+)$/.exec(url.pathname);
      if (deadlineMatch && req.method === 'PUT') {
        const ws = state.workspaces.get(deadlineMatch[1]);
        if (!ws || ws.ownerId !== session.userId) return apiError(res, 404, 'not_found');
        ws.deadlines.set(deadlineMatch[2], body.dueAt ?? null);
        return send(res, 200, { data: { problemId: deadlineMatch[2], dueAt: body.dueAt ?? null } });
      }
    }

    return apiError(res, 404, 'not_found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    state,
    issue,
    createWorkspaceRecord,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

module.exports = { startFakePublishCloud, TEACHER_USER, PUBLISHABLE_KEY };

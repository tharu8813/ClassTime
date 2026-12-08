'use strict';
// Fake ClassTime Student Enrollment + R2 Storage Worker server on 127.0.0.1 for Phase 5C tests.
// Implements docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md §1.2, §2.3, §3.
const http = require('node:http');
const crypto = require('node:crypto');
const { PUBLISHABLE_KEY, USER, fakeJwt } = require('./cloud-fake-server.cjs');

const STUDENT_ONE = USER;
const STUDENT_TWO = Object.freeze({
  id: '22222222-3333-4444-8555-666666666666',
  email: 'student2@example.test',
  password: 'second student secret'
});

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function startFakeEnrollmentCloud(options = {}) {
  const state = {
    accessTokens: new Map(),
    refreshTokens: new Map(),
    publications: new Map(), // pubId -> { id, workspaceId, lessonTitle, isLive, canJoin, approvalRequired, studentLimit, activeCount, currentSnapshotId, snapshots: Map }
    joinCodes: new Map(), // code -> { pubId, expiresAt, revokedAt }
    enrollments: new Map(), // enrollmentId -> { id, workspaceId, pubId, studentId, lessonTitle, status, approvalRequired, requestedAt, approvedAt, updatedAt, visibility: Map }
    objects: new Map(), // objectId -> { objectId, purpose, sha256, buffer }
    failedAttempts: new Map(), // userId -> { count, lockedUntil }
    calls: [],
    faults: {
      corruptNextObjectId: null,
      forceOffline: false
    },
    ...options
  };

  function issue(user = STUDENT_ONE) {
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

  function registerObject(objectId, purpose, bufferOrText) {
    const buffer = Buffer.isBuffer(bufferOrText) ? bufferOrText : Buffer.from(String(bufferOrText), 'utf8');
    const hash = sha256(buffer);
    state.objects.set(objectId, { objectId, purpose, sha256: hash, buffer });
    return { objectId, purpose, sha256: hash, sizeBytes: buffer.length };
  }

  function seedPublication({
    pubId = crypto.randomUUID(),
    workspaceId = crypto.randomUUID(),
    lessonTitle = '온라인 Java 기초',
    code = '123456',
    isLive = true,
    canJoin = true,
    approvalRequired = false,
    studentLimit = 50,
    versionNumber = 1,
    snapshotId = crypto.randomUUID(),
    manifest = null,
    manifestObjectId = `man_${crypto.randomBytes(6).toString('hex')}`
  } = {}) {
    const defaultManifest = manifest || {
      format: 'classtime.manifest',
      version: 1,
      kind: 'publication_student',
      workspaceId,
      title: lessonTitle,
      versionNumber,
      lessons: [
        {
          id: 'lesson-1',
          title: '1차시',
          problems: [
            {
              id: 'prob-1',
              title: 'Hello World',
              description: 'Hello를 출력하세요.',
              type: 'console',
              points: 100,
              settings: { language: 'java', attemptLimit: 3 },
              tests: [{ id: 't1', type: 'console', input: '', expectedOutput: 'Hello', weight: 1, required: true }],
              files: [{ id: 'file-1', path: 'Main.java', content: 'class Main { public static void main(String[] a) {} }', readOnly: false }]
            }
          ]
        }
      ]
    };
    const manReg = registerObject(manifestObjectId, 'publication_student', JSON.stringify(defaultManifest));
    const pub = {
      id: pubId,
      workspaceId,
      lessonTitle,
      isLive,
      canJoin,
      approvalRequired,
      studentLimit,
      activeCount: 0,
      currentSnapshotId: snapshotId,
      snapshots: new Map([[snapshotId, {
        snapshotId,
        versionNumber,
        manifestObjectId,
        manifestSha256: manReg.sha256,
        problems: Array.isArray(defaultManifest.problems)
          ? defaultManifest.problems.map(p => ({ problemId: p.id, visible: true, dueAt: null }))
          : (defaultManifest.lessons || []).flatMap(l => (l.problems || []).map(p => ({ problemId: p.id, visible: true, dueAt: null })))
      }]])
    };
    state.publications.set(pubId, pub);
    if (code) state.joinCodes.set(code, { pubId, expiresAt: null, revokedAt: null });
    return pub;
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body));
  }

  function err(res, status, code, message, details = null, headers = {}) {
    send(res, status, {
      error: {
        code,
        message,
        requestId: `req_${crypto.randomBytes(6).toString('hex')}`,
        ...(details ? { details } : {})
      }
    }, headers);
  }

  function authUser(req, res) {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const tok = bearer && state.accessTokens.get(bearer);
    if (!tok) { err(res, 401, 'unauthorized', '로그인이 필요합니다.'); return null; }
    if (tok.expired) { err(res, 401, 'token_expired', '로그인이 만료되었습니다.'); return null; }
    return tok;
  }

  function formatEnrollment(enr) {
    const pub = state.publications.get(enr.pubId);
    const snap = pub?.snapshots.get(pub.currentSnapshotId);
    return {
      id: enr.id,
      workspaceId: enr.workspaceId,
      lessonTitle: pub?.lessonTitle || enr.lessonTitle,
      status: enr.status,
      isLive: pub ? pub.isLive : false,
      approvalRequired: enr.approvalRequired,
      snapshotId: snap?.snapshotId || null,
      versionNumber: snap?.versionNumber || null,
      requestedAt: enr.requestedAt,
      approvedAt: enr.approvedAt,
      updatedAt: enr.updatedAt
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyBuf = Buffer.concat(chunks);
    const raw = bodyBuf.toString('utf8');
    state.calls.push({ method: req.method, path: url.pathname, query: url.search, body: raw });

    if (state.faults.forceOffline) {
      res.destroy();
      return;
    }

    if (url.pathname.startsWith('/auth/v1/')) {
      if (req.headers.apikey !== PUBLISHABLE_KEY) return send(res, 401, { message: 'Invalid API key' });
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
        const user = [STUDENT_ONE, STUDENT_TWO].find(u => u.email === body.email && u.password === body.password);
        if (!user) return send(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        return send(res, 200, issue(user));
      }
      if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
        const stored = state.refreshTokens.get(body.refresh_token);
        if (!stored) return send(res, 400, { code: 400, error_code: 'refresh_token_not_found' });
        return send(res, 200, issue({ id: stored.userId, email: stored.email }));
      }
      return send(res, 404, {});
    }

    const user = authUser(req, res);
    if (!user) return;

    if (req.method === 'GET' && url.pathname === '/v1/me') {
      return send(res, 200, { data: { displayName: '테스트 학생', roles: ['student'], locale: 'ko-KR' } });
    }

    if (req.method === 'POST' && url.pathname === '/v1/enrollments:join') {
      const body = raw ? JSON.parse(raw) : {};
      const code = String(body.code || '');
      if (!/^[0-9]{6}$/.test(code)) {
        return err(res, 400, 'invalid_request', '입장 코드 형식이 올바르지 않습니다.');
      }

      const guard = state.failedAttempts.get(user.userId) || { count: 0, lockedUntil: 0 };
      if (guard.lockedUntil > Date.now()) {
        return err(res, 429, 'rate_limited', '입장 코드 입력 시도가 너무 많습니다.', [{ field: 'code', issue: 'join_code_locked' }], { 'Retry-After': '3600' });
      }

      const jc = state.joinCodes.get(code);
      const pub = jc ? state.publications.get(jc.pubId) : null;
      const expired = jc?.expiresAt && Date.parse(jc.expiresAt) <= Date.now();
      if (!jc || jc.revokedAt || expired || !pub || !pub.canJoin || !pub.isLive) {
        guard.count += 1;
        if (guard.count >= 10) guard.lockedUntil = Date.now() + 3600_000;
        state.failedAttempts.set(user.userId, guard);
        return err(res, 404, 'not_found', '입장 코드를 찾을 수 없습니다.', [{ field: 'code', issue: 'join_code_not_found' }]);
      }

      state.failedAttempts.delete(user.userId);
      const existing = [...state.enrollments.values()].find(e => e.pubId === pub.id && e.studentId === user.userId);
      if (existing) {
        if (existing.status === 'blocked') {
          return err(res, 403, 'forbidden', '차단된 수강입니다.', [{ field: 'enrollment', issue: 'enrollment_blocked' }]);
        }
        if (existing.status === 'active' || existing.status === 'pending') {
          return send(res, 200, { data: formatEnrollment(existing) });
        }
        if (pub.activeCount >= pub.studentLimit) {
          return err(res, 422, 'limit_exceeded', '수강 인원 한도 초과', [{ field: 'studentLimit', issue: 'student_limit' }]);
        }
        existing.status = pub.approvalRequired ? 'pending' : 'active';
        existing.updatedAt = new Date().toISOString();
        if (existing.status === 'active') {
          existing.approvedAt = existing.updatedAt;
          pub.activeCount++;
        }
        return send(res, 200, { data: formatEnrollment(existing) });
      }

      if (pub.activeCount >= pub.studentLimit) {
        return err(res, 422, 'limit_exceeded', '수강 인원 한도 초과', [{ field: 'studentLimit', issue: 'student_limit' }]);
      }
      const nowIso = new Date().toISOString();
      const status = pub.approvalRequired ? 'pending' : 'active';
      const enrollment = {
        id: crypto.randomUUID(),
        workspaceId: pub.workspaceId,
        pubId: pub.id,
        studentId: user.userId,
        lessonTitle: pub.lessonTitle,
        status,
        approvalRequired: pub.approvalRequired,
        requestedAt: nowIso,
        approvedAt: status === 'active' ? nowIso : null,
        updatedAt: nowIso,
        visibility: new Map()
      };
      if (status === 'active') pub.activeCount++;
      state.enrollments.set(enrollment.id, enrollment);
      return send(res, 201, { data: formatEnrollment(enrollment) });
    }

    if (req.method === 'GET' && url.pathname === '/v1/enrollments') {
      const mine = [...state.enrollments.values()]
        .filter(e => e.studentId === user.userId)
        .map(formatEnrollment);
      return send(res, 200, { data: mine, page: { nextCursor: null, hasMore: false } });
    }

    const withdrawMatch = /^\/v1\/enrollments\/([^/]+):withdraw$/.exec(url.pathname);
    if (req.method === 'POST' && withdrawMatch) {
      const id = decodeURIComponent(withdrawMatch[1]);
      const enr = state.enrollments.get(id);
      if (!enr || enr.studentId !== user.userId) return err(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      if (enr.status === 'active') {
        const pub = state.publications.get(enr.pubId);
        if (pub && pub.activeCount > 0) pub.activeCount--;
      }
      enr.status = 'withdrawn';
      enr.updatedAt = new Date().toISOString();
      return send(res, 200, { data: formatEnrollment(enr) });
    }

    const lessonMatch = /^\/v1\/enrollments\/([^/]+)\/lesson$/.exec(url.pathname);
    if (req.method === 'GET' && lessonMatch) {
      const id = decodeURIComponent(lessonMatch[1]);
      const enr = state.enrollments.get(id);
      if (!enr || enr.studentId !== user.userId) return err(res, 404, 'not_found', '수강 정보를 찾을 수 없습니다.');
      if (enr.status !== 'active') return err(res, 403, 'forbidden', '활성 수강생만 수업을 열 수 있습니다.');
      const pub = state.publications.get(enr.pubId);
      const snap = pub?.snapshots.get(pub.currentSnapshotId);
      if (!pub || !snap) return err(res, 404, 'not_found', '게시된 수업을 찾을 수 없습니다.');
      const problems = snap.problems.map(p => ({
        ...p,
        visible: enr.visibility.has(p.problemId) ? enr.visibility.get(p.problemId) : p.visible
      }));
      return send(res, 200, {
        data: {
          enrollmentId: enr.id,
          snapshotId: snap.snapshotId,
          versionNumber: snap.versionNumber,
          manifestObjectId: snap.manifestObjectId,
          manifestSha256: snap.manifestSha256,
          problems
        }
      }, { ETag: `"${snap.manifestSha256}"` });
    }

    const objectMatch = /^\/v1\/storage\/objects\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && objectMatch) {
      const objectId = decodeURIComponent(objectMatch[1]);
      const obj = state.objects.get(objectId);
      if (!obj || ['private_material', 'test', 'publication_private'].includes(obj.purpose)) {
        return err(res, 404, 'not_found', '객체를 찾을 수 없습니다.');
      }
      const bytes = state.faults.corruptNextObjectId === objectId
        ? Buffer.from('corrupted-bytes', 'utf8')
        : obj.buffer;
      if (state.faults.corruptNextObjectId === objectId) state.faults.corruptNextObjectId = null;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
        ETag: `"${obj.sha256}"`
      });
      res.end(bytes);
      return;
    }

    err(res, 404, 'not_found', 'Not found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    issue,
    registerObject,
    seedPublication,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

module.exports = { startFakeEnrollmentCloud, STUDENT_ONE, STUDENT_TWO, sha256 };

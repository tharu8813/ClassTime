'use strict';
// Fake ClassTime API Worker on 127.0.0.1 for Phase 6C (teacher submission management and grading).
// Implements the teacher endpoints of docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md 1.2 plus storage download.
const http = require('node:http');
const crypto = require('node:crypto');
const { PUBLISHABLE_KEY, USER, fakeJwt } = require('./cloud-fake-server.cjs');

const TEACHER_USER = USER;
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

async function startFakeGradingCloud() {
  const state = {
    accessTokens: new Map(),
    workspaces: new Map(), // wsId -> { id, ownerId, problems: [{id, legacyId, title, maxPoints}], enrollments: [], submissions: [] }
    objects: new Map(), // objectId -> Buffer
    tamper: new Set(), // objectIds served with altered bytes
    calls: [],
    gradingRuns: [],
    batches: [],
    grades: [],
    feedback: [],
    resubmissions: [],
    announcements: [],
    idempotency: new Map(),
    nextError: null,
    reviewGrades: false
  };

  function issue(user = TEACHER_USER) {
    const accessToken = fakeJwt({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 });
    state.accessTokens.set(accessToken, { userId: user.id });
    return { access_token: accessToken, token_type: 'bearer', refresh_token: `rt_${crypto.randomUUID()}`, expires_in: 3600, user: { id: user.id, email: user.email } };
  }

  function putObject(buffer) {
    const objectId = `obj_${crypto.randomBytes(8).toString('hex')}`;
    state.objects.set(objectId, Buffer.from(buffer));
    return objectId;
  }

  function createWorkspace({ id = crypto.randomUUID(), ownerId = TEACHER_USER.id, problems = [] } = {}) {
    const ws = { id, ownerId, problems, enrollments: [], submissions: [] };
    state.workspaces.set(id, ws);
    return ws;
  }

  function addEnrollment(ws, displayName) {
    const enrollment = { id: crypto.randomUUID(), displayName, email: `${crypto.randomUUID()}@student.test`, userId: crypto.randomUUID() };
    ws.enrollments.push(enrollment);
    return enrollment;
  }

  // files: [{ fileId, path, content, origin, inline? }]
  function addSubmission(ws, { enrollment, problem, files = [], quizAnswer = null, studentProject = null, sourceEdits = {}, submittedAt = new Date().toISOString(), isLate = false, gradingVersion = 1 }) {
    const id = crypto.randomUUID();
    const manifestFiles = files.map(f => {
      const buffer = Buffer.from(f.content, 'utf8');
      return {
        fileId: f.fileId, path: f.path, origin: f.origin || 'starter', sha256: sha256(buffer), sizeBytes: buffer.length, encoding: 'utf-8',
        ...(f.inline ? { objectId: null, content: f.content } : { objectId: putObject(buffer) })
      };
    });
    const manifest = {
      format: 'classtime.manifest', version: 1, kind: 'submission', workspaceId: ws.id, enrollmentId: enrollment.id, problemId: problem.id,
      snapshotId: crypto.randomUUID(), gradingVersion, createdAt: submittedAt, files: manifestFiles, sourceEdits,
      studentProject: studentProject || { files: [], folders: [] }, externalProject: null, quizAnswer
    };
    const manifestBuffer = Buffer.from(JSON.stringify(manifest), 'utf8');
    const manifestObjectId = putObject(manifestBuffer);
    const prior = ws.submissions.filter(s => s.enrollmentId === enrollment.id && s.problemId === problem.id).length;
    const submission = {
      id, enrollmentId: enrollment.id, problemId: problem.id, order: prior + 1, submittedAt, isLate, snapshotId: manifest.snapshotId, gradingVersion,
      manifestObjectId, manifestSha256: sha256(manifestBuffer), manifestSizeBytes: manifestBuffer.length
    };
    ws.submissions.push(submission);
    return submission;
  }

  function send(res, status, data, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'X-Request-Id': crypto.randomUUID(), ...headers });
    res.end(data === null ? '' : JSON.stringify(data));
  }
  function apiError(res, status, code, issueCode = null) {
    send(res, status, { error: { code, message: code, requestId: crypto.randomUUID(), ...(issueCode ? { details: [{ issue: issueCode }] } : {}) } });
  }
  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
      req.on('error', reject);
    });
  }

  function latestGrade(submissionId) {
    return [...state.grades].reverse().find(g => g.submissionId === submissionId) || null;
  }
  function openRequest(submissionId) {
    return state.resubmissions.find(r => r.submissionId === submissionId && !r.closedAt) || null;
  }
  // Shapes follow packages/api-contract/src/learning.ts (WorkspaceSubmissionItem / WorkspaceSubmissionDetail / GradingRun /
  // OfficialGrade / ResubmissionRequest / WorkspaceGradebook) so client drift fails here, not against the deployed Worker.
  function statusOf(sub) {
    const grade = latestGrade(sub.id);
    if (grade) return 'graded';
    if (state.gradingRuns.some(r => r.submissionId === sub.id && r.outcome === 'failed')) return 'pending_grading';
    return 'submitted';
  }
  function gradeSummary(grade) {
    return grade ? { gradeId: grade.id, score: grade.score, maxPoints: grade.maxPoints, passed: grade.passed, source: grade.source, recordedAt: grade.recordedAt } : null;
  }
  function row(ws, sub) {
    const enrollment = ws.enrollments.find(e => e.id === sub.enrollmentId);
    const problem = ws.problems.find(p => p.id === sub.problemId);
    const grade = latestGrade(sub.id);
    // Deliberately includes PII the desktop client must strip (studentId, plus a non-contract email).
    return {
      enrollmentId: sub.enrollmentId, studentId: enrollment.userId, studentDisplayName: enrollment.displayName, studentEmail: enrollment.email,
      problemId: sub.problemId, submissionId: sub.id, snapshotId: sub.snapshotId, order: sub.order, submittedAt: sub.submittedAt, status: statusOf(sub),
      officialScore: grade ? grade.score : null, maxPoints: problem.maxPoints, officialPassed: grade ? grade.passed : null,
      hasOpenResubmissionRequest: Boolean(openRequest(sub.id)),
      isLate: sub.isLate === true, feedbackCount: state.feedback.filter(fb => fb.submissionId === sub.id).length
    };
  }
  // Optional fixture mode mirrors the review transport; real concurrency
  // and transaction semantics are covered separately by Worker DB CI.
  function cellSnapshot(ws, sub) {
    const submissions = ws.submissions.filter(s => s.enrollmentId === sub.enrollmentId && s.problemId === sub.problemId);
    const ids = new Set(submissions.map(s => s.id));
    const grades = state.grades.filter(g => ids.has(g.submissionId));
    const official = [...submissions].sort((a,b) => b.order-a.order).map(s => latestGrade(s.id)).find(Boolean);
    return { gradeRevision: String(Math.max(0, ...grades.map(g => g.id))),
      gradeCellOfficial: official ? { submissionId: official.submissionId, score: official.score, maxPoints: official.maxPoints, passed: official.passed } : null };
  }
  function reviewedRunError(ws, sub, body) {
    if (!state.reviewGrades) return null;
    if (typeof body.expectedRevision !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(body.expectedRevision)) return 'invalid_request';
    if (body.recordAsOfficialGrade && body.outcome === 'completed' && body.expectedRevision !== cellSnapshot(ws, sub).gradeRevision) return 'revision_conflict';
    return null;
  }
  function recordRun(sub, body) {
    const run = { id: crypto.randomUUID(), submissionId: sub.id, source: 'teacher_local', graderUserId: null, outcome: body.outcome, score: body.score, passed: body.passed,
      engineVersion: body.engineVersion, detailsObjectId: null, tests: body.tests || [], gradedAt: new Date().toISOString(), recordAsOfficialGrade: body.recordAsOfficialGrade };
    state.gradingRuns.push(run);
    let officialGrade = null;
    if (body.recordAsOfficialGrade && body.outcome === 'completed') {
      const ws = [...state.workspaces.values()].find(w => w.submissions.includes(sub));
      officialGrade = { id: state.grades.length + 1, submissionId: sub.id, gradingRunId: run.id, source: 'verified_run', recordedBy: run.graderUserId || sub.enrollmentId,
        score: body.score, maxPoints: ws?.problems.find(p => p.id === sub.problemId)?.maxPoints ?? 0, passed: body.passed, reason: '', recordedAt: run.gradedAt };
      state.grades.push(officialGrade);
    }
    const { recordAsOfficialGrade, ...gradingRun } = run;
    return { gradingRun, officialGrade };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const body = req.method === 'GET' || req.method === 'DELETE' ? null : await readJson(req);
    state.calls.push({ method: req.method, path: url.pathname, search: url.search, headers: req.headers, body });

    if (req.method === 'POST' && url.pathname === '/auth/v1/token') return send(res, 200, issue());
    if (!url.pathname.startsWith('/v1/')) return apiError(res, 404, 'not_found');
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const session = state.accessTokens.get(token);
    if (!session) return apiError(res, 401, 'unauthorized');
    if (state.nextError) { const e = state.nextError; state.nextError = null; return apiError(res, e.status, e.code, e.issue); }

    const obj = /^\/v1\/storage\/objects\/([^/]+)$/.exec(url.pathname);
    if (obj && req.method === 'GET') {
      const data = state.objects.get(decodeURIComponent(obj[1]));
      if (!data) return apiError(res, 404, 'not_found');
      const served = state.tamper.has(obj[1]) ? Buffer.concat([data, Buffer.from('\n// tampered')]) : data;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(served.length) });
      return res.end(served);
    }

    const wsMatch = /^\/v1\/workspaces\/([0-9a-f-]{36})(\/.*)?$/.exec(url.pathname);
    if (!wsMatch) return apiError(res, 404, 'not_found');
    const ws = state.workspaces.get(wsMatch[1]);
    if (!ws || ws.ownerId !== session.userId) return apiError(res, 403, 'forbidden', 'workspace_permission_required');
    const rest = wsMatch[2] || '';

    if (req.method === 'GET' && rest === '/draft') {
      return send(res, 200, { data: { problems: ws.problems.map(p => ({ id: p.id, legacyId: p.legacyId, title: p.title })) } });
    }
    if (req.method === 'GET' && rest === '/publication/announcements') {
      const active = state.announcements.filter(a => a.workspaceId === ws.id && !a.withdrawnAt);
      return send(res, 200, { data: active, page: { nextCursor: null } });
    }
    if (req.method === 'POST' && rest === '/publication/announcements') {
      const idemKey = req.headers['idempotency-key'];
      if (!idemKey) return apiError(res, 400, 'invalid_request');
      const cacheKey = `${session.userId}:${ws.id}:announcement:${idemKey}`;
      if (state.idempotency.has(cacheKey)) {
        return send(res, 200, { data: state.idempotency.get(cacheKey) });
      }
      if (!body || typeof body.title !== 'string' || !body.title.trim() || typeof body.body !== 'string' || !body.body.trim()) {
        return apiError(res, 400, 'invalid_request');
      }
      const item = {
        id: crypto.randomUUID(),
        workspaceId: ws.id,
        title: body.title.trim(),
        body: body.body.trim(),
        createdAt: new Date().toISOString(),
        withdrawnAt: null
      };
      state.announcements.unshift(item);
      state.idempotency.set(cacheKey, item);
      return send(res, 201, { data: item });
    }
    const annDeleteMatch = /^\/publication\/announcements\/([0-9a-f-]{36})$/.exec(rest);
    if (req.method === 'DELETE' && annDeleteMatch) {
      const item = state.announcements.find(a => a.id === annDeleteMatch[1] && a.workspaceId === ws.id);
      if (!item) return apiError(res, 404, 'not_found');
      item.withdrawnAt = new Date().toISOString();
      return send(res, 200, { data: item });
    }
    if (req.method === 'GET' && rest === '/submissions') {
      let rows = ws.submissions.map(s => row(ws, s));
      const q = url.searchParams;
      if (q.get('problemId')) rows = rows.filter(r => r.problemId === q.get('problemId'));
      if (q.get('enrollmentId')) rows = rows.filter(r => r.enrollmentId === q.get('enrollmentId'));
      if (q.get('search')) rows = rows.filter(r => r.studentDisplayName.includes(q.get('search')));
      const status = q.get('status');
      if (status && !['unsubmitted', 'submitted', 'pending_grading', 'graded'].includes(status)) return apiError(res, 400, 'invalid_request');
      const sort = q.get('sort') || 'submitted_desc';
      if (!['submitted_desc', 'submitted_asc', 'student', 'problem', 'score_desc', 'score_asc'].includes(sort)) return apiError(res, 400, 'invalid_request');
      if (status === 'unsubmitted') {
        rows = [];
        for (const e of ws.enrollments) for (const p of ws.problems) {
          if (!ws.submissions.some(s => s.enrollmentId === e.id && s.problemId === p.id)) {
            rows.push({ enrollmentId: e.id, studentId: e.userId, studentDisplayName: e.displayName, problemId: p.id, submissionId: null, snapshotId: crypto.randomUUID(),
              submittedAt: null, order: null, status: 'unsubmitted', officialScore: null, maxPoints: p.maxPoints, officialPassed: null, hasOpenResubmissionRequest: false,
              isLate: false, feedbackCount: 0 });
          }
        }
      } else if (status) rows = rows.filter(r => r.status === status);
      // Like api.list_workspace_submissions: the WHOLE filtered list is sorted before paging.
      const problemPos = id => ws.problems.findIndex(p => p.id === id);
      const newest = (a, b) => (b.order ?? 0) - (a.order ?? 0);
      const byName = (a, b) => (a.studentDisplayName < b.studentDisplayName ? -1 : a.studentDisplayName > b.studentDisplayName ? 1 : 0);
      const scoreOf = r => (r.officialScore === null ? null : r.officialScore);
      const cmp = {
        submitted_desc: (a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)),
        submitted_asc: (a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)),
        student: (a, b) => byName(a, b) || problemPos(a.problemId) - problemPos(b.problemId) || newest(a, b),
        problem: (a, b) => problemPos(a.problemId) - problemPos(b.problemId) || byName(a, b) || newest(a, b),
        score_desc: (a, b) => (scoreOf(a) === null) - (scoreOf(b) === null) || (scoreOf(b) ?? 0) - (scoreOf(a) ?? 0) || newest(a, b),
        score_asc: (a, b) => (scoreOf(a) === null) - (scoreOf(b) === null) || (scoreOf(a) ?? 0) - (scoreOf(b) ?? 0) || newest(a, b)
      }[sort];
      rows.sort(cmp);
      state.listedSorts = [...(state.listedSorts || []), sort];
      const limit = Number(q.get('limit')) || 50, start = Number(q.get('cursor') || 0);
      const page = rows.slice(start, start + limit);
      return send(res, 200, { data: page, page: { nextCursor: start + limit < rows.length ? String(start + limit) : null } });
    }
    if (req.method === 'POST' && rest === '/grading-runs:batch') {
      state.batches.push(body);
      if (!Array.isArray(body.items) || body.items.length > 25) return apiError(res, 400, 'invalid_request');
      const results = body.items.map(item => {
        const sub = ws.submissions.find(s => s.id === item.submissionId);
        if (!sub) return { submissionId: item.submissionId, ok: false, error: { code: 'not_found' } };
        const error = reviewedRunError(ws, sub, item);
        if (error) return { submissionId: sub.id, ok: false, error: { code: error } };
        return { submissionId: sub.id, ok: true, ...recordRun(sub, item) };
      });
      return send(res, 200, { data: { results } });
    }
    if (req.method === 'GET' && rest === '/gradebook') {
      const students = ws.enrollments.map(e => {
        const problems = ws.problems.map(p => {
          const subs = ws.submissions.filter(s => s.enrollmentId === e.id && s.problemId === p.id);
          const last = subs[subs.length - 1];
          const grade = last ? latestGrade(last.id) : null;
          return { problemId: p.id, snapshotId: last?.snapshotId || crypto.randomUUID(), learningState: grade ? 'graded' : last ? 'submitted' : 'not_started',
            attempts: 0, countedAttempts: 0, reportedActiveSeconds: 0, officialScore: grade ? grade.score : null, officialMaxPoints: grade ? p.maxPoints : null,
            officialPassed: grade ? grade.passed : null, currentMaxPoints: p.maxPoints, latestSubmissionId: last?.id || null,
            isLate: last?.isLate === true, feedbackCount: last ? state.feedback.filter(fb => fb.submissionId === last.id).length : 0 };
        });
        const graded = problems.filter(p => Number.isFinite(p.officialScore));
        return { enrollmentId: e.id, studentId: e.userId, displayName: e.displayName, email: e.email, visibleProblems: problems.length,
          completedOrGradedProblems: graded.length, gradedProblems: graded.length, officiallyPassedProblems: graded.filter(p => p.officialPassed).length,
          officialScoreTotal: graded.reduce((a, p) => a + p.officialScore, 0), gradedMaxPointsTotal: graded.reduce((a, p) => a + p.officialMaxPoints, 0),
          currentMaxPointsTotal: problems.reduce((a, p) => a + p.currentMaxPoints, 0), reportedActiveSeconds: 0, countedAttempts: 0, problems };
      });
      const problemStats = ws.problems.map(p => ({ problemId: p.id, submittedStudents: new Set(ws.submissions.filter(s => s.problemId === p.id).map(s => s.enrollmentId)).size,
        gradedStudents: 0, passedStudents: 0, averageScore: null, averageActiveSeconds: null }));
      return send(res, 200, { data: { workspaceId: ws.id, students, problemStats } });
    }

    const subMatch = /^\/submissions\/([0-9a-f-]{36})(\/.*)?$/.exec(rest);
    if (!subMatch) return apiError(res, 404, 'not_found');
    const sub = ws.submissions.find(s => s.id === subMatch[1]);
    if (!sub) return apiError(res, 404, 'not_found');
    const tail = subMatch[2] || '';
    if (req.method === 'GET' && tail === '') {
      const problem = ws.problems.find(p => p.id === sub.problemId);
      const enrollment = ws.enrollments.find(e => e.id === sub.enrollmentId);
      return send(res, 200, { data: {
        id: sub.id, workspaceId: ws.id, enrollmentId: sub.enrollmentId, studentId: enrollment.userId, studentDisplayName: enrollment.displayName,
        studentEmail: enrollment.email, problemId: sub.problemId, snapshotId: sub.snapshotId, gradingVersion: sub.gradingVersion, maxPoints: problem.maxPoints,
        submittedAt: sub.submittedAt, order: sub.order, manifestObjectId: sub.manifestObjectId, sha256: sub.manifestSha256, sizeBytes: sub.manifestSizeBytes,
        dueAt: sub.isLate ? '2026-12-08T00:00:00.000Z' : null, isLate: sub.isLate === true,
        officialGrade: gradeSummary(latestGrade(sub.id)),
        ...(state.reviewGrades ? cellSnapshot(ws, sub) : {}),
        gradingRuns: state.gradingRuns.filter(r => r.submissionId === sub.id).reverse().map(({ recordAsOfficialGrade, ...r }) => r),
        grades: state.grades.filter(g => g.submissionId === sub.id).reverse(),
        feedback: state.feedback.filter(f => f.submissionId === sub.id),
        resubmissionRequests: state.resubmissions.filter(r => r.submissionId === sub.id)
      } });
    }
    if (req.method === 'GET' && tail === '/manifest') {
      return send(res, 200, { data: { submissionId: sub.id, manifestObjectId: sub.manifestObjectId, sha256: sub.manifestSha256, sizeBytes: sub.manifestSizeBytes,
        snapshotId: sub.snapshotId, problemId: sub.problemId, enrollmentId: sub.enrollmentId } });
    }
    if (req.method === 'POST' && tail === '/grading-runs') {
      const error = reviewedRunError(ws, sub, body);
      if (error) return apiError(res, error === 'revision_conflict' ? 409 : 400, error);
      const result = recordRun(sub, body);
      return send(res, 201, { data: state.reviewGrades ? { ...result.gradingRun, officialGrade: result.officialGrade } : result });
    }
    if (req.method === 'POST' && tail === '/grades') {
      if (!body.reason) return apiError(res, 400, 'invalid_request');
      const grade = { id: state.grades.length + 1, submissionId: sub.id, gradingRunId: null, source: 'manual', recordedBy: session.userId, score: body.score,
        maxPoints: ws.problems.find(p => p.id === sub.problemId)?.maxPoints ?? 0, passed: body.passed, reason: body.reason, recordedAt: new Date().toISOString() };
      state.grades.push(grade);
      return send(res, 201, { data: grade });
    }
    if (req.method === 'POST' && tail === '/feedback') {
      const fb = { id: crypto.randomUUID(), submissionId: sub.id, authorId: session.userId, body: body.body, filePath: body.filePath ?? null,
        lineStart: body.lineStart ?? null, lineEnd: body.lineEnd ?? null, createdAt: new Date().toISOString() };
      state.feedback.push(fb);
      return send(res, 201, { data: fb });
    }
    if (req.method === 'POST' && tail === '/resubmission-requests') {
      if (openRequest(sub.id)) return apiError(res, 409, 'conflict', 'resubmission_already_open');
      const request = { id: crypto.randomUUID(), submissionId: sub.id, requestedBy: session.userId, message: body.message ?? '', requestedAt: new Date().toISOString(),
        expiresAt: body.expiresAt || null, fulfilledBy: null, closedAt: null };
      state.resubmissions.push(request);
      return send(res, 201, { data: request });
    }
    const close = /^\/resubmission-requests\/([0-9a-f-]{36})$/.exec(tail);
    if (req.method === 'DELETE' && close) {
      const request = state.resubmissions.find(r => r.id === close[1] && r.submissionId === sub.id);
      if (!request) return apiError(res, 404, 'not_found');
      request.closedAt = new Date().toISOString();
      return send(res, 200, { data: request });
    }
    return apiError(res, 404, 'not_found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, state, createWorkspace, addEnrollment, addSubmission, putObject,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

module.exports = { startFakeGradingCloud, TEACHER_USER, PUBLISHABLE_KEY, sha256 };

'use strict';
// ClassTime Editor online submission management and official regrading (Phase 6C).
// Contract: docs/backend/CLOUD_LEARNING_GRADING_IPC.md 3 · API: docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md 1.2.
const { createHash, randomUUID } = require('node:crypto');
const { CloudError } = require('../errors.cjs');
const { mapPool } = require('../pool.cjs');
const { createStorageClient } = require('../sync/storage-client.cjs');
const { createGradingClient, sanitizeGradebook, BATCH_LIMIT } = require('./client.cjs');
const {
  createGradingRunner, buildSubmission, scopeAuthority, findProblem, limitedKind, toGradingRun, summarizeVerification, ENGINE_PREFIX
} = require('./runner.cjs');

const SHA256 = /^[a-f0-9]{64}$/;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_FILES = 500;
const MAX_FILE_BYTES = 10_000_000;
const MAX_TOTAL_BYTES = 50_000_000;
const CODE_CACHE_SIZE = 16;
const MAX_BATCH_SUBMISSIONS = 1000;
const ORIGINS = new Set(['starter', 'student', 'teacher', 'project']);

const sha256Hex = data => createHash('sha256').update(data).digest('hex');

function extractIssue(error) {
  const details = error?.details;
  if (Array.isArray(details)) return details.find(d => d && typeof d.issue === 'string')?.issue || null;
  return details && typeof details.issue === 'string' ? details.issue : null;
}

function safePath(value) {
  if (typeof value !== 'string' || !value || value.length > 260) return null;
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').some(part => !part || part === '.' || part === '..')) return null;
  if (/[\u0000-\u001f]/.test(normalized)) return null;
  return normalized;
}

function createCloudGradingService({
  api,
  auth,
  syncEngine = null,
  workspaceApi = null,
  gradebookApi = null,
  getToolchains = () => ({}),
  dbService = null,
  dialog = null,
  client = null,
  storage = null,
  runner = null,
  readWorkspace = filename => require('../../../core/workspace-store.cjs').openWorkspace(filename).workspace,
  writeFile = (target, data) => require('../../../core/atomic-file.cjs').writeAtomic(target, data),
  confirmNative = null,
  appVersion = '0.0.0',
  onEvent = () => {},
  log = () => {},
  uuid = randomUUID
} = {}) {
  const grading = client || (api ? createGradingClient({ api, uuid }) : null);
  const blobs = storage || (api ? createStorageClient({ api, uuid }) : null);
  const engine = runner || createGradingRunner({ getToolchains, dbService });
  const engineVersion = `${ENGINE_PREFIX}${String(appVersion).slice(0, 40)}`;
  const codeCache = new Map(); // account:workspace:submission -> { manifest, files }  (submissions are immutable)
  const problemMaps = new Map(); // account:cloudWorkspaceId -> Map(cloud problem uuid -> local problem id)
  const jobs = new Map(); // jobId -> AbortController
  const limitedApprovals = new Set(); // native approvals for this app run, scoped to workspace + criteria + engine
  let active = null, singleJob = null;

  function requireClient() {
    if (!grading || !blobs) throw new CloudError('not_configured');
    if (!auth?.getAccountId?.()) throw new CloudError('unauthorized');
    return grading;
  }

  function bindAccount() {
    requireClient();
    const accountId = auth.getAccountId(), generation = auth.getLoginGeneration?.();
    return () => {
      if (auth.getAccountId() !== accountId || auth.getLoginGeneration?.() !== generation) {
        throw new CloudError('sync_cancelled');
      }
    };
  }

  function emit(type, payload = {}) {
    try { onEvent({ type, at: new Date().toISOString(), ...payload }); } catch { /* listeners never break grading */ }
  }

  function beginExclusive(kind) {
    if (active) throw new CloudError('busy', { message: '다른 온라인 채점이 진행 중입니다. 끝난 뒤 다시 시도하세요.' });
    const local = gradebookApi?.busyReason?.();
    if (local) throw new CloudError('busy', { message: String(local).slice(0, 200) });
    active = kind;
    return () => { active = null; };
  }

  // The teacher's workspace that is linked to this cloud workspace is the authority (reference tests, hidden tests).
  function resolveAuthority(cloudWorkspaceId) {
    let filename = null;
    try { filename = workspaceApi?.hasOpenWorkspace?.() ? workspaceApi.getFilename() : null; } catch { filename = null; }
    const link = filename && syncEngine?.getStatus ? syncEngine.getStatus(filename) : null;
    if (!filename || !link?.linked || link.cloudWorkspaceId !== cloudWorkspaceId) {
      throw new CloudError('workspace_not_linked', { message: '공식 채점은 이 온라인 수업에 연결된 워크스페이스를 Editor에서 연 상태에서만 할 수 있습니다.' });
    }
    if (link.accountMismatch) throw new CloudError('account_mismatch');
    workspaceApi.assertOwned?.(filename);
    const workspace = readWorkspace(filename);
    if (!workspace || !Array.isArray(workspace.lessons)) throw new CloudError('invalid_request', { message: '워크스페이스를 읽을 수 없습니다.' });
    return { filename, workspace, hasLocalChanges: Boolean(link.hasLocalChanges) };
  }

  // Caches are scoped to the signed-in account: another teacher on this PC never reuses them.
  const accountKey = id => `${auth?.getAccountId?.() || ''}:${id}`;

  async function problemIndex(cloudWorkspaceId, signal, { refresh = false } = {}) {
    const key = accountKey(cloudWorkspaceId);
    if (!refresh && problemMaps.has(key)) return problemMaps.get(key);
    let index = { legacy: new Map(), titles: new Map() };
    const assertCurrent = bindAccount();
    const c = grading;
    try {
      index = c.getDraftProblemIndex
        ? await c.getDraftProblemIndex({ workspaceId: cloudWorkspaceId, signal })
        : { legacy: await c.getDraftProblemMap({ workspaceId: cloudWorkspaceId, signal }), titles: new Map() };
    } catch (error) { if (error?.code === 'unauthorized' || error?.code === 'network_unavailable') throw error; }
    assertCurrent();
    problemMaps.set(key, index);
    return index;
  }

  async function problemMap(cloudWorkspaceId, signal) {
    return (await problemIndex(cloudWorkspaceId, signal)).legacy;
  }

  // Problem titles are not part of the submission/gradebook API; they come from the teacher's own draft.
  async function titleFor(cloudWorkspaceId, signal) {
    const assertCurrent = bindAccount();
    let index = await problemIndex(cloudWorkspaceId, signal);
    let refreshed = false;
    return async problemId => {
      assertCurrent();
      if (!index.titles.has(problemId) && !refreshed) {
        refreshed = true;
        index = await problemIndex(cloudWorkspaceId, signal, { refresh: true }).catch(() => index);
      }
      assertCurrent();
      return index.titles.get(problemId) || '문제';
    };
  }

  async function locateProblem(cloudWorkspaceId, detail, authority, signal) {
    const map = await problemMap(cloudWorkspaceId, signal);
    const candidates = [detail.problemLegacyId, map.get(detail.submission.problemId), detail.submission.problemId];
    const found = findProblem(authority, candidates);
    if (!found) {
      throw new CloudError('not_found', { message: '이 제출의 문제를 현재 워크스페이스에서 찾을 수 없습니다. 최신 내용으로 동기화했는지 확인하세요.' });
    }
    return found;
  }

  async function downloadText(objectId, sha256, signal) {
    const { buffer } = await blobs.downloadBlob({ objectId, expectedSha256: sha256, signal });
    if (sha256Hex(buffer) !== sha256) throw new CloudError('integrity_mismatch');
    return buffer;
  }

  async function loadCode(cloudWorkspaceId, submissionId, signal) {
    const assertCurrent = bindAccount();
    const c = grading;
    const cacheKey = accountKey(`${cloudWorkspaceId}:${submissionId}`);
    if (codeCache.has(cacheKey)) return codeCache.get(cacheKey);
    const ref = await c.getManifestRef({ workspaceId: cloudWorkspaceId, submissionId, signal });
    assertCurrent();
    return loadManifestFiles({ cloudWorkspaceId, ref, kind: 'submission', cacheKey, assertCurrent, signal });
  }

  // 제출 매니페스트와 학생 초안 매니페스트(실시간 학습 현황)는 같은 형식·검증을 쓴다. 두 객체 모두 불변이라 캐시한다.
  async function loadManifestFiles({ cloudWorkspaceId, ref, kind, cacheKey, assertCurrent, signal }) {
    const manifestBuffer = await downloadText(ref.objectId, ref.sha256, signal);
    assertCurrent();
    let manifest;
    try { manifest = JSON.parse(manifestBuffer.toString('utf8')); } catch { throw new CloudError('invalid_response', { message: '제출 매니페스트 형식이 올바르지 않습니다.' }); }
    if (manifest?.format !== 'classtime.manifest' || manifest.version !== 1 || manifest.kind !== kind || !Array.isArray(manifest.files)) {
      throw new CloudError('invalid_response', { message: '지원하지 않는 제출 매니페스트입니다.' });
    }
    if (manifest.workspaceId && manifest.workspaceId !== cloudWorkspaceId) throw new CloudError('integrity_mismatch');
    if (manifest.files.length > MAX_FILES) throw new CloudError('file_too_large');
    let total = 0;
    const files = await mapPool(manifest.files, async entry => {
      const path = safePath(entry?.path);
      if (!path || !SHA256.test(entry?.sha256 || '')) throw new CloudError('integrity_mismatch');
      let buffer;
      if (entry.objectId) {
        if (!OPAQUE_ID.test(entry.objectId)) throw new CloudError('integrity_mismatch');
        buffer = await downloadText(entry.objectId, entry.sha256, signal);
        assertCurrent();
      } else if (typeof entry.content === 'string') {
        buffer = Buffer.from(entry.content, 'utf8');
        if (sha256Hex(buffer) !== entry.sha256) throw new CloudError('integrity_mismatch');
      } else throw new CloudError('integrity_mismatch');
      if (buffer.length > MAX_FILE_BYTES) throw new CloudError('file_too_large');
      total += buffer.length;
      if (total > MAX_TOTAL_BYTES) throw new CloudError('file_too_large');
      return {
        fileId: typeof entry.fileId === 'string' ? entry.fileId.slice(0, 200) : null,
        path,
        content: buffer.toString('utf8'),
        sha256: entry.sha256,
        origin: ORIGINS.has(entry.origin) ? entry.origin : 'student'
      };
    });
    const result = {
      manifest: {
        problemId: typeof manifest.problemId === 'string' ? manifest.problemId : null,
        snapshotId: typeof manifest.snapshotId === 'string' ? manifest.snapshotId : null,
        gradingVersion: Number.isFinite(manifest.gradingVersion) ? manifest.gradingVersion : null,
        createdAt: typeof manifest.createdAt === 'string' ? manifest.createdAt : null,
        sha256: ref.sha256,
        fileCount: files.length,
        quizAnswer: manifest.quizAnswer && Array.isArray(manifest.quizAnswer.values) ? { values: manifest.quizAnswer.values.slice(0, 50).map(v => String(v ?? '').slice(0, 2000)) } : null
      },
      raw: manifest,
      files
    };
    codeCache.set(cacheKey, result);
    while (codeCache.size > CODE_CACHE_SIZE) codeCache.delete(codeCache.keys().next().value);
    return result;
  }

  async function nativeApprove(key, options, assertCurrent) {
    if (limitedApprovals.has(key)) return true;
    const ask = confirmNative || (async opts => {
      if (!dialog?.showMessageBox) return false;
      const decision = await dialog.showMessageBox({
        type: 'warning', title: '제한 격리 공식 채점',
        message: opts.engine ? `전용 ${opts.engine === 'mysql' ? 'MySQL' : 'SQL Server'} 실습 PC에서 임시 DB로 온라인 제출을 채점할까요?` : '화면 앱·C# 외부 프로젝트 온라인 제출을 제한 격리로 채점할까요?',
        detail: '인터넷으로 받은 학생 코드를 Low Integrity + Job Object로 실행합니다. 쓰기와 실행 시간·메모리는 제한하지만 파일 읽기와 네트워크까지 막지는 못합니다. 개인 자료가 없는 신뢰할 수 있는 실습 PC에서만 허용하세요. 승인은 앱을 다시 시작할 때까지 이 수업의 같은 채점 기준에만 적용됩니다.',
        buttons: ['채점 대기로 두기', '제한 격리로 채점'], defaultId: 0, cancelId: 0, noLink: true
      });
      return decision?.response === 1;
    });
    const approved = (await ask(options)) === true;
    assertCurrent();
    if (approved) limitedApprovals.add(key);
    return approved;
  }

  function limitedConfirmer(cloudWorkspaceId, authority, allowed, assertCurrent) {
    const criteria = sha256Hex(JSON.stringify(authority));
    // Both the renderer's explicit request (confirmLimitedExternal) and a native dialog are required.
    return async (options = {}) => {
      assertCurrent();
      return allowed === true && nativeApprove(accountKey(`${cloudWorkspaceId}:${criteria}:${options.engine || 'no-db'}`), options, assertCurrent);
    };
  }

  // Shared by single and batch grading: downloads, verifies and grades one submission.
  async function gradeOne({ cloudWorkspaceId, submissionId, authorityInfo, confirmLimitedExternal, signal, recordAsOfficialGrade, assertCurrent, expectedRevision }) {
    const c = requireClient();
    const detail = await c.getSubmissionDetail({ workspaceId: cloudWorkspaceId, submissionId, signal });
    assertCurrent();
    // Capture before downloading or executing. A displayed single-grade
    // revision must still match; never replace it with a fresher token.
    const revision = detail.gradeRevision;
    if (expectedRevision !== undefined && revision !== expectedRevision) throw new CloudError('revision_conflict');
    const { lesson, problem } = await locateProblem(cloudWorkspaceId, detail, authorityInfo.workspace, signal);
    assertCurrent();
    const limited = limitedKind(authorityInfo.workspace, lesson, problem);
    if (limited && confirmLimitedExternal !== true) {
      return { limited, detail, problem, skipped: true };
    }
    const code = await loadCode(cloudWorkspaceId, submissionId, signal);
    assertCurrent();
    const submission = buildSubmission({ submissionId, snapshotId: detail.snapshotId || code.manifest.snapshotId, manifest: code.raw, files: code.files, problem });
    const authority = scopeAuthority(authorityInfo.workspace, lesson, problem);
    const verification = await engine.grade({
      submission, authority, signal,
      confirmLimitedExternal: limitedConfirmer(cloudWorkspaceId, authority, confirmLimitedExternal, assertCurrent)
    });
    assertCurrent();
    if (signal?.aborted) throw new CloudError('sync_cancelled', { message: '일괄 채점을 취소했습니다.' });
    const run = { ...toGradingRun(verification, problem, { recordAsOfficialGrade, engineVersion }),
      ...(revision === undefined ? {} : { expectedRevision: revision }) };
    const criteriaChanged = Number.isFinite(detail.gradingVersion) && Number.isFinite(problem.gradingVersion) && detail.gradingVersion !== problem.gradingVersion;
    return { detail, problem, run, verification: summarizeVerification(verification), criteriaChanged, limited };
  }

  async function listSubmissions(params) {
    const res = await requireClient().listSubmissions({ ...params, workspaceId: params.cloudWorkspaceId });
    const title = await titleFor(params.cloudWorkspaceId);
    for (const row of res.items) row.problemTitle = await title(row.problemId);
    return res;
  }

  async function getSubmissionDetail({ cloudWorkspaceId, submissionId }) {
    const detail = await requireClient().getSubmissionDetail({ workspaceId: cloudWorkspaceId, submissionId });
    const { problemLegacyId, manifest, ...rest } = detail;
    rest.submission.problemTitle = await (await titleFor(cloudWorkspaceId))(rest.submission.problemId);
    return { ...rest, manifest: { sha256: manifest.sha256, sizeBytes: manifest.sizeBytes } };
  }

  async function loadSubmissionCode({ cloudWorkspaceId, submissionId }) {
    try {
      const code = await loadCode(cloudWorkspaceId, submissionId);
      return { manifest: code.manifest, files: code.files.map(({ path, content, sha256, origin }) => ({ path, content, sha256, origin })) };
    } catch (error) {
      if (error?.code === 'integrity_mismatch') log(`[cloud-grading] integrity mismatch for submission ${submissionId}`);
      throw error;
    }
  }

  async function gradeSubmission({ cloudWorkspaceId, submissionId, recordAsOfficialGrade = true, confirmLimitedExternal = false, expectedRevision }) {
    const assertCurrent = bindAccount();
    const done = beginExclusive('single');
    const controller = new AbortController();
    singleJob = controller;
    try {
      const authorityInfo = resolveAuthority(cloudWorkspaceId);
      const result = await gradeOne({ cloudWorkspaceId, submissionId, authorityInfo, confirmLimitedExternal, recordAsOfficialGrade, signal: controller.signal, assertCurrent, expectedRevision });
      assertCurrent();
      if (result.skipped) {
        emit('limited_external_confirm', {
          cloudWorkspaceId, submissionIds: [submissionId],
          problems: [{ problemId: result.detail.submission.problemId, title: String(result.problem.title || '문제').slice(0, 200), kind: result.limited.kind, gui: result.limited.gui, engine: result.limited.engine }]
        });
        return { gradingRun: null, officialGrade: null, requiresLimitedConfirm: true,
          ...(result.detail.gradeRevision === undefined ? {} : { gradeRevision: result.detail.gradeRevision }) };
      }
      const recorded = await grading.recordGradingRun({ workspaceId: cloudWorkspaceId, submissionId, run: result.run, idempotencyKey: uuid() });
      assertCurrent();
      let officialGrade = recorded.officialGrade;
      if (result.run.expectedRevision !== undefined && result.run.recordAsOfficialGrade &&
          (!officialGrade || officialGrade.gradingRunId !== recorded.gradingRun?.id)) throw new CloudError('invalid_response');
      if (result.run.expectedRevision === undefined && result.run.recordAsOfficialGrade && !officialGrade) {
        try {
          const refreshed = await grading.getSubmissionDetail({ workspaceId: cloudWorkspaceId, submissionId });
          officialGrade = refreshed.grades?.find(g => g.gradingRunId === recorded.gradingRun?.id) || null;
        } catch { /* best effort refresh */ }
      }
      assertCurrent();
      return {
        gradingRun: recorded.gradingRun,
        officialGrade,
        requiresLimitedConfirm: false,
        verification: result.verification,
        criteriaChanged: result.criteriaChanged,
        hasLocalChanges: authorityInfo.hasLocalChanges
      };
    } finally { singleJob = null; done(); }
  }

  async function flush(cloudWorkspaceId, buffer, counters, assertCurrent) {
    while (buffer.length) {
      assertCurrent();
      const chunk = buffer.splice(0, BATCH_LIMIT);
      try {
        const { results } = await grading.recordGradingRunsBatch({ workspaceId: cloudWorkspaceId, items: chunk.map(item => item.payload), idempotencyKey: uuid() });
        for (const item of chunk) {
          const r = results.find(x => x.submissionId === item.payload.submissionId);
          if (r?.ok) counters.uploaded++;
          else counters.fail(item.payload.submissionId, r?.error?.code || 'internal');
        }
      } catch (error) {
        for (const item of chunk) counters.fail(item.payload.submissionId, error?.code || 'internal');
      }
    }
  }

  async function gradeBatch({ cloudWorkspaceId, submissionIds, recordAsOfficialGrade = true, confirmLimitedExternal = false }) {
    const assertCurrent = bindAccount();
    const ids = [...new Set(submissionIds)];
    if (!ids.length || ids.length > MAX_BATCH_SUBMISSIONS) throw new CloudError('invalid_request');
    const done = beginExclusive('batch');
    const jobId = uuid();
    const controller = new AbortController();
    jobs.set(jobId, controller);
    const failedIds = new Set(), conflictIds = new Set();
    const counters = {
      completed: 0, uploaded: 0, errors: [],
      get failed() { return failedIds.size; },
      fail(submissionId, code) {
        if (code === 'revision_conflict') conflictIds.add(submissionId);
        if (!failedIds.has(submissionId)) { failedIds.add(submissionId); this.errors.push({ submissionId, code }); }
      }
    };
    const skippedLimited = [], limitedProblems = new Map(), buffer = [];
    const progress = (phase, extra = {}) => emit('batch_progress', {
      cloudWorkspaceId, jobId, phase, total: ids.length, completed: counters.completed, uploaded: counters.uploaded, failed: counters.failed,
      skipped: skippedLimited.length, ...extra
    });
    try {
      const authorityInfo = resolveAuthority(cloudWorkspaceId);
      progress('started');
      for (const submissionId of ids) {
        assertCurrent();
        if (controller.signal.aborted) break;
        progress('grading', { submissionId });
        try {
          const result = await gradeOne({ cloudWorkspaceId, submissionId, authorityInfo, confirmLimitedExternal, signal: controller.signal, recordAsOfficialGrade, assertCurrent });
          if (result.skipped) {
            skippedLimited.push(submissionId);
            limitedProblems.set(result.detail.submission.problemId, { problemId: result.detail.submission.problemId, title: String(result.problem.title || '문제').slice(0, 200), kind: result.limited.kind, gui: result.limited.gui, engine: result.limited.engine });
            continue;
          }
          counters.completed++;
          if (result.run.outcome === 'failed') counters.fail(submissionId, 'grading_unavailable');
          buffer.push({ payload: { submissionId, requestId: uuid(), ...result.run } });
          if (buffer.length >= BATCH_LIMIT) { progress('uploading'); await flush(cloudWorkspaceId, buffer, counters, assertCurrent); }
        } catch (error) {
          if (controller.signal.aborted) break;
          counters.fail(submissionId, error?.code || 'internal');
        }
      }
      assertCurrent();
      // Results graded before a cancellation are still official runs: upload them rather than discard work.
      if (buffer.length) { progress('uploading'); await flush(cloudWorkspaceId, buffer, counters, assertCurrent); }
      assertCurrent();
      if (skippedLimited.length) {
        emit('limited_external_confirm', { cloudWorkspaceId, jobId, submissionIds: skippedLimited, problems: [...limitedProblems.values()] });
      }
      const cancelled = controller.signal.aborted;
      progress(cancelled ? 'cancelled' : 'done');
      return {
        jobId, total: ids.length, completed: counters.completed, failed: counters.failed, uploaded: counters.uploaded,
        skippedLimited, cancelled, errors: counters.errors.slice(0, 100), revisionConflictIds: [...conflictIds], hasLocalChanges: authorityInfo.hasLocalChanges
      };
    } finally {
      jobs.delete(jobId);
      done();
    }
  }

  function cancelBatch({ jobId }) {
    const controller = jobs.get(jobId);
    if (!controller) return { cancelled: false };
    controller.abort();
    return { cancelled: true };
  }

  async function recordManualGrade({ cloudWorkspaceId, submissionId, score, passed, reason, expectedRevision }) {
    const assertCurrent = bindAccount();
    const res = await requireClient().recordManualGrade({ workspaceId: cloudWorkspaceId, submissionId, score, passed, reason, expectedRevision, idempotencyKey: uuid() });
    assertCurrent();
    return { officialGrade: res.officialGrade };
  }

  async function addFeedback(params) {
    const res = await requireClient().addFeedback({ ...params, workspaceId: params.cloudWorkspaceId, idempotencyKey: uuid() });
    return { feedback: res.feedback };
  }

  async function requestResubmission({ cloudWorkspaceId, submissionId, message, expiresAt }) {
    return requireClient().createResubmissionRequest({ workspaceId: cloudWorkspaceId, submissionId, message, expiresAt, idempotencyKey: uuid() });
  }

  async function closeResubmission({ cloudWorkspaceId, submissionId, requestId }) {
    return requireClient().closeResubmissionRequest({ workspaceId: cloudWorkspaceId, submissionId, requestId });
  }

  function gradebookStats(book) {
    // A student without any official score yet has a total of 0; that is not a score to average.
    const scores = book.students.filter(s => s.problems.some(p => Number.isFinite(p.officialScore))).map(s => s.officialScoreTotal).filter(Number.isFinite);
    const maxTotal = book.problems.reduce((sum, p) => sum + (Number(p.maxPoints) || 0), 0);
    const cells = book.students.flatMap(s => s.problems);
    const count = status => cells.filter(p => p.status === status).length;
    const average = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length * 100) / 100 : null;
    return {
      students: book.students.length, problems: book.problems.length, maxTotal,
      averageScore: average, highestScore: scores.length ? Math.max(...scores) : null, lowestScore: scores.length ? Math.min(...scores) : null,
      graded: count('graded'), pending: count('pending'), submitted: count('submitted'),
      notSubmitted: book.students.length * book.problems.length - count('graded') - count('pending') - count('submitted'),
      late: cells.filter(p => p.isLate).length
    };
  }

  async function loadGradebook(cloudWorkspaceId) {
    const book = await requireClient().getGradebook({ workspaceId: cloudWorkspaceId });
    const title = await titleFor(cloudWorkspaceId);
    const index = await problemIndex(cloudWorkspaceId);
    for (const p of book.problems) {
      p.title = await title(p.id);
      // The Editor orders the columns by the open workspace's lessons, which use these ids.
      p.localProblemId = index.legacy.get(p.id) || null;
    }
    return book;
  }

  async function getGradebook({ cloudWorkspaceId }) {
    const book = await loadGradebook(cloudWorkspaceId);
    const computed = gradebookStats(book);
    const server = book.stats || {};
    const stats = { ...computed };
    for (const key of Object.keys(computed)) if (server[key] !== null && Number.isFinite(Number(server[key]))) stats[key] = Number(server[key]);
    return { problems: book.problems, students: book.students, problemStats: book.problemStats || [], stats };
  }

  const STATUS_LABEL = { not_submitted: '미제출', submitted: '제출 완료', pending: '채점 대기', graded: '채점 완료' };
  function gradebookRows(book) {
    const header = ['이름', ...book.problems.map(p => p.title), '공식 점수 합계', '채점된 만점 합계', '미제출 문제', '지각 제출'];
    const rows = [header];
    for (const s of [...book.students].sort((a, b) => a.displayName.localeCompare(b.displayName, 'ko', { numeric: true }))) {
      const cells = book.problems.map(p => {
        const cell = s.problems.find(x => x.problemId === p.id);
        if (!cell || cell.status === 'not_submitted') return STATUS_LABEL.not_submitted;
        if (cell.status === 'graded' && Number.isFinite(cell.officialScore)) return cell.officialScore;
        return STATUS_LABEL[cell.status] || '';
      });
      const missing = book.problems.filter(p => { const cell = s.problems.find(x => x.problemId === p.id); return !cell || cell.status === 'not_submitted'; }).length;
      rows.push([s.displayName, ...cells, s.officialScoreTotal, s.gradedMaxPointsTotal, missing, s.problems.filter(x => x.isLate).length]);
    }
    return rows;
  }

  async function exportGradebookCsv({ cloudWorkspaceId }) {
    const assertCurrent = bindAccount();
    const book = await loadGradebook(cloudWorkspaceId);
    assertCurrent();
    if (!dialog?.showSaveDialog) throw new CloudError('not_configured');
    const choice = await dialog.showSaveDialog({ defaultPath: 'ClassTime_온라인_공식성적.csv', filters: [{ name: 'CSV 성적표', extensions: ['csv'] }] });
    assertCurrent();
    if (choice?.canceled || !choice?.filePath) return { path: null, count: 0 };
    const target = choice.filePath.toLowerCase().endsWith('.csv') ? choice.filePath : `${choice.filePath}.csv`;
    const rows = gradebookRows(book);
    const { encodeCsv } = require('../../../core/csv.cjs');
    await writeFile(target, encodeCsv(rows));
    return { path: target, count: rows.length - 1 };
  }

  async function listAnnouncements({ cloudWorkspaceId, cursor, limit } = {}) {
    const res = await requireClient().listAnnouncements({ workspaceId: cloudWorkspaceId, cursor, limit });
    return {
      items: res.items.filter(item => !item.withdrawnAt),
      page: res.page
    };
  }

  async function createAnnouncement({ cloudWorkspaceId, title, body } = {}) {
    return requireClient().createAnnouncement({ workspaceId: cloudWorkspaceId, title, body, idempotencyKey: uuid() });
  }

  async function updateAnnouncement({ cloudWorkspaceId, announcementId, title, body } = {}) {
    const c = requireClient();
    // Create the replacement announcement before withdrawing the old one so a failure never leaves the class without a notice.
    const assertCurrent = bindAccount();
    const created = await c.createAnnouncement({ workspaceId: cloudWorkspaceId, title, body, idempotencyKey: uuid() });
    assertCurrent();
    let withdrawWarning = null;
    try {
      await c.withdrawAnnouncement({ workspaceId: cloudWorkspaceId, announcementId });
    } catch (error) {
      withdrawWarning = error?.message || '이전 공지를 정리하지 못했습니다.';
    }
    return {
      announcement: created.announcement,
      replacedId: announcementId,
      ...(withdrawWarning ? { withdrawWarning } : {})
    };
  }

  async function withdrawAnnouncement({ cloudWorkspaceId, announcementId } = {}) {
    return requireClient().withdrawAnnouncement({ workspaceId: cloudWorkspaceId, announcementId });
  }

  // ---- 실시간 학습 현황 (docs/backend/LIVE_LEARNING_MONITOR.md) -----------------------------------------------
  // 조회만 한다. 학생 초안은 읽기 전용으로 내려받고, 교사가 학생 코드를 바꾸는 경로는 없다.
  async function getLiveOverview({ cloudWorkspaceId }) {
    const res = await requireClient().getLiveOverview({ workspaceId: cloudWorkspaceId });
    const title = await titleFor(cloudWorkspaceId);
    for (const row of res.items) row.currentProblemTitle = row.currentProblemId ? await title(row.currentProblemId) : null;
    return res;
  }

  async function getLiveStudentDetail({ cloudWorkspaceId, enrollmentId }) {
    const res = await requireClient().getLiveStudentDetail({ workspaceId: cloudWorkspaceId, enrollmentId });
    const index = await problemIndex(cloudWorkspaceId);
    const title = await titleFor(cloudWorkspaceId);
    for (const row of res.items) {
      row.problemTitle = await title(row.problemId);
      row.localProblemId = index.legacy.get(row.problemId) || null;
    }
    return res;
  }

  async function loadLiveDraftCode({ cloudWorkspaceId, draftObjectId, draftSha256 }) {
    const assertCurrent = bindAccount();
    if (!OPAQUE_ID.test(draftObjectId || '') || !SHA256.test(draftSha256 || '')) throw new CloudError('invalid_request');
    // 초안 manifest 객체는 리비전마다 새 객체라 불변이다(객체 ID로 캐시).
    const cacheKey = accountKey(`${cloudWorkspaceId}:draft:${draftObjectId}`);
    const code = codeCache.get(cacheKey) || await loadManifestFiles({
      cloudWorkspaceId, ref: { objectId: draftObjectId, sha256: draftSha256 }, kind: 'student_draft', cacheKey, assertCurrent
    });
    return { manifest: code.manifest, files: code.files.map(({ path, content, sha256, origin }) => ({ path, content, sha256, origin })) };
  }

  async function listLiveGrades({ cloudWorkspaceId, enrollmentId, problemId }) {
    return requireClient().listLiveGrades({ workspaceId: cloudWorkspaceId, enrollmentId, problemId });
  }

  async function recordLiveGrade({ cloudWorkspaceId, enrollmentId, problemId, expectedDraftRevision, expectedPreviousGradeId = null, passed, score = null, reason = '', feedback = '' }) {
    const assertCurrent = bindAccount();
    const result = await requireClient().recordLiveGrade({
      workspaceId: cloudWorkspaceId, enrollmentId, problemId, expectedDraftRevision, expectedPreviousGradeId,
      passed, score, reason, feedback, idempotencyKey: uuid()
    });
    assertCurrent();
    emit('live_grade_recorded', { cloudWorkspaceId, enrollmentId, problemId, gradeId: result.grade?.gradeId || null });
    return result;
  }

  function handleAccountChange() {
    singleJob?.abort();
    codeCache.clear();
    problemMaps.clear();
    limitedApprovals.clear();
    for (const controller of jobs.values()) controller.abort();
  }

  return {
    listSubmissions, getSubmissionDetail, loadSubmissionCode, gradeSubmission, gradeBatch, cancelBatch,
    recordManualGrade, addFeedback, requestResubmission, closeResubmission, getGradebook, exportGradebookCsv,
    listAnnouncements, createAnnouncement, updateAnnouncement, withdrawAnnouncement,
    getLiveOverview, getLiveStudentDetail, loadLiveDraftCode, listLiveGrades, recordLiveGrade,
    handleAccountChange, gradebookRows,
    busyReason: () => (active ? '온라인 제출 채점이 진행 중입니다.' : null)
  };
}

module.exports = { createCloudGradingService, extractIssue, sanitizeGradebook, safePath };

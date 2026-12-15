'use strict';
// Builds, uploads (with SHA-256 delta dedup), parses, and applies classtime.manifest v1
// for student_draft and submission R2 objects (LEARNING_SUBMISSION_API_CONTRACT.md 2.1).
const { createHash } = require('node:crypto');
const { locate, sources, solutionFiles } = require('../../../core/learning.cjs');
const { isQuiz, parseAnswer, answerFile } = require('../../../core/quiz.cjs');
const { CloudError } = require('../errors.cjs');
const { mapPool } = require('../pool.cjs');

function sha256Text(text) {
  return createHash('sha256').update(Buffer.from(String(text ?? ''), 'utf8')).digest('hex');
}

function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function extractProblemPayload(session, problemId) {
  const { problem, progress } = locate(session, problemId);
  const quiz = isQuiz(problem);
  const starterIds = new Set((problem.files || []).map(f => f.id));
  const studentProject = session.studentProject?.[problemId]
    ? structuredClone(session.studentProject[problemId])
    : { files: [], folders: [] };
  const sourceEdits = session.sourceEdits?.[problemId]
    ? structuredClone(session.sourceEdits[problemId])
    : {};
  const externalProject = session.projects?.[problemId]
    ? structuredClone(session.projects[problemId])
    : null;

  let rawFiles;
  let quizAnswer = null;
  if (quiz) {
    const af = answerFile(problem);
    const content = session.codes?.[af.id] ?? af.content ?? '';
    rawFiles = [{ id: af.id, path: af.path, content, origin: 'starter' }];
    quizAnswer = { values: parseAnswer(content) };
  } else if (problem.externalIde?.enabled) {
    rawFiles = solutionFiles(session, problem).map(f => ({
      id: f.id,
      path: f.path,
      content: f.content ?? '',
      origin: f.id.startsWith('project:') ? 'external' : (starterIds.has(f.id) ? 'starter' : 'student')
    }));
  } else {
    rawFiles = sources(session, problem).map(f => ({
      id: f.id,
      path: f.path,
      content: f.content ?? '',
      origin: starterIds.has(f.id) ? 'starter' : 'student'
    }));
  }

  const files = rawFiles.map(f => {
    const buf = Buffer.from(String(f.content ?? ''), 'utf8');
    return {
      fileId: f.id,
      path: f.path,
      origin: f.origin,
      content: String(f.content ?? ''),
      sha256: sha256Buffer(buf),
      sizeBytes: buf.length,
      encoding: 'utf-8'
    };
  });

  const canonical = {
    files: files.map(f => ({ fileId: f.fileId, path: f.path, origin: f.origin, sha256: f.sha256 })),
    sourceEdits,
    studentProject,
    externalProject,
    quizAnswer
  };
  const contentFingerprint = sha256Text(JSON.stringify(canonical));

  return {
    problem,
    progress,
    files,
    sourceEdits,
    studentProject,
    externalProject,
    quizAnswer,
    contentFingerprint
  };
}

function buildManifestObject({
  kind,
  workspaceId,
  enrollmentId,
  problemId,
  snapshotId,
  gradingVersion = 1,
  createdAt = new Date().toISOString(),
  fileEntries,
  sourceEdits,
  studentProject,
  externalProject,
  quizAnswer
}) {
  return {
    format: 'classtime.manifest',
    version: 1,
    kind,
    workspaceId,
    enrollmentId,
    problemId,
    snapshotId: snapshotId || null,
    gradingVersion,
    createdAt,
    files: fileEntries,
    sourceEdits: sourceEdits || {},
    studentProject: studentProject || { files: [], folders: [] },
    externalProject: externalProject || null,
    quizAnswer: quizAnswer || null
  };
}

async function uploadProblemManifest({
  client,
  session,
  workspaceId,
  enrollmentId,
  problemId,
  snapshotId,
  kind = 'student_draft',
  submissionId = null,
  knownFileObjects = {},
  lastContentFingerprint = null,
  forceUpload = false,
  now = Date.now,
  signal
} = {}) {
  const payload = extractProblemPayload(session, problemId);
  if (kind === 'student_draft' && !forceUpload && lastContentFingerprint && lastContentFingerprint === payload.contentFingerprint) {
    return {
      skipped: true,
      contentFingerprint: payload.contentFingerprint,
      progress: payload.progress
    };
  }

  const fileEntries = [];
  const childObjectSet = new Set();
  const nextFileObjects = { ...knownFileObjects };
  let uploadedFileCount = 0;
  let reusedFileCount = 0;

  // Files with the same content are uploaded once; different files go up in parallel.
  const missing = [...new Map(payload.files.filter(f => !knownFileObjects[f.sha256]).map(f => [f.sha256, f])).values()];
  const uploads = new Map(await mapPool(missing, async file => {
    // Source files are always student_draft objects, also for a submission: guard_manifest_scope only accepts
    // student_draft children of the same (workspace, enrollment, problem) under a submission manifest
    // (PHASE_6_DATABASE_STORAGE_PLAN.md 3.2). Only the manifest itself is a 'submission' object.
    const scope = { workspaceId, enrollmentId, problemId };
    return [file.sha256, await client.uploadStudentBlob({
      purpose: 'student_draft',
      buffer: Buffer.from(file.content, 'utf8'),
      scope,
      signal
    })];
  }));

  for (const file of payload.files) {
    let objectId = knownFileObjects[file.sha256] || null;
    if (objectId) {
      reusedFileCount++;
    } else {
      const uploaded = uploads.get(file.sha256);
      objectId = uploaded.objectId;
      const repeated = Boolean(objectId && nextFileObjects[file.sha256]);
      if (objectId) nextFileObjects[file.sha256] = objectId;
      if (uploaded.alreadyStored || repeated) reusedFileCount++;
      else uploadedFileCount++;
    }

    if (objectId) childObjectSet.add(objectId);
    fileEntries.push({
      fileId: file.fileId,
      path: file.path,
      origin: file.origin,
      objectId,
      sha256: file.sha256,
      sizeBytes: file.sizeBytes,
      encoding: file.encoding
    });
  }

  const manifest = buildManifestObject({
    kind,
    workspaceId,
    enrollmentId,
    problemId,
    snapshotId: snapshotId || session.distribution?.metadata?.snapshotId || session.distribution?.id || null,
    gradingVersion: session.distribution?.metadata?.contentVersion ?? 1,
    createdAt: new Date(now()).toISOString(),
    fileEntries,
    sourceEdits: payload.sourceEdits,
    studentProject: payload.studentProject,
    externalProject: payload.externalProject,
    quizAnswer: payload.quizAnswer
  });

  const manifestBuffer = Buffer.from(JSON.stringify(manifest), 'utf8');
  const manifestUpload = await client.uploadStudentBlob({
    purpose: kind === 'submission' ? 'submission' : 'student_draft',
    buffer: manifestBuffer,
    scope: {
      workspaceId,
      enrollmentId,
      problemId,
      ...(kind === 'submission' ? { submissionId } : {})
    },
    skipDedup: true,
    signal
  });

  return {
    skipped: false,
    manifest,
    manifestObjectId: manifestUpload.objectId,
    sha256: manifestUpload.sha256,
    sizeBytes: manifestBuffer.length,
    childObjectIds: [...childObjectSet],
    contentFingerprint: payload.contentFingerprint,
    progress: payload.progress,
    uploadedFileCount,
    reusedFileCount,
    fileObjects: nextFileObjects
  };
}

function parseStudentManifest(buffer) {
  let parsed;
  try {
    const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '');
    parsed = JSON.parse(text);
  } catch {
    throw new CloudError('invalid_response', { message: '학습 매니페스트를 해석할 수 없습니다.' });
  }
  if (!parsed || typeof parsed !== 'object'
    || parsed.format !== 'classtime.manifest'
    || parsed.version !== 1
    || !['student_draft', 'submission'].includes(parsed.kind)
    || !Array.isArray(parsed.files)) {
    throw new CloudError('invalid_response', { message: '학생 매니페스트 형식이 올바르지 않습니다.' });
  }
  return parsed;
}

async function downloadManifestWithFiles({ client, objectId, expectedSha256 = null, signal } = {}) {
  const manifestRes = await client.downloadStudentBlob({ objectId, expectedSha256, signal });
  const manifest = parseStudentManifest(manifestRes.buffer);
  const entries = manifest.files.filter(entry => entry && typeof entry === 'object');
  const files = await mapPool(entries, async entry => {
    let content = typeof entry.content === 'string' ? entry.content : '';
    if (entry.objectId) {
      const downloaded = await client.downloadStudentBlob({
        objectId: entry.objectId,
        expectedSha256: entry.sha256 || null,
        signal
      });
      content = downloaded.buffer.toString('utf8');
    }
    return {
      fileId: entry.fileId,
      path: entry.path,
      origin: entry.origin || 'starter',
      objectId: entry.objectId || null,
      sha256: entry.sha256 || sha256Text(content),
      sizeBytes: Number.isSafeInteger(entry.sizeBytes) ? entry.sizeBytes : Buffer.byteLength(content, 'utf8'),
      content
    };
  });
  return { manifest, files };
}

function applyManifestToSession(session, problemId, manifest, files) {
  const { problem, progress } = locate(session, problemId);
  if (manifest.sourceEdits && typeof manifest.sourceEdits === 'object') {
    session.sourceEdits = session.sourceEdits || {};
    session.sourceEdits[problemId] = structuredClone(manifest.sourceEdits);
  }
  if (manifest.studentProject && typeof manifest.studentProject === 'object') {
    session.studentProject = session.studentProject || {};
    session.studentProject[problemId] = {
      files: Array.isArray(manifest.studentProject.files) ? structuredClone(manifest.studentProject.files) : [],
      folders: Array.isArray(manifest.studentProject.folders) ? structuredClone(manifest.studentProject.folders) : []
    };
  }
  if (manifest.externalProject) {
    session.projects = session.projects || {};
    session.projects[problemId] = structuredClone(manifest.externalProject);
  }
  for (const file of files) {
    if (file.fileId && !String(file.fileId).startsWith('project:')) {
      session.codes[file.fileId] = file.content;
    }
  }
  if (isQuiz(problem) && manifest.quizAnswer && Array.isArray(manifest.quizAnswer.values)) {
    const af = answerFile(problem);
    session.codes[af.id] = JSON.stringify({ values: manifest.quizAnswer.values });
  }
  // Never reduce used attempt count on cloud apply.
  if (progress.everPassed) {
    progress.currentPassed = false;
    progress.needsCheck = true;
  }
  return session;
}

module.exports = {
  extractProblemPayload,
  buildManifestObject,
  uploadProblemManifest,
  parseStudentManifest,
  downloadManifestWithFiles,
  applyManifestToSession,
  sha256Text,
  sha256Buffer
};

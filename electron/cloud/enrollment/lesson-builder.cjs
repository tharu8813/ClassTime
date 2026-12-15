'use strict';
// Assembles a standard .classtime (fresh) buffer from a StudentLesson response,
// verified student_manifest, and public R2 objects (workspace_file / library).
// Enforces projectPublicProblem / assertPublicProblem so teacher private data is never included.
const { normalizeWorkspace } = require('../../../core/workspace.cjs');
const { projectPublicProblem, assertPublicProblem } = require('../../../core/assessment-policy.cjs');
const classtimeFile = require('../../../core/classtime-file.cjs');
const { reconstructWorkspaceFromDraft } = require('../sync/mapper.cjs');
const { CloudError } = require('../errors.cjs');
const { sha256Hex } = require('./client.cjs');

const FORBIDDEN_PURPOSES = new Set(['private_material', 'test', 'publication_private']);
const ALLOWED_PUBLIC_PURPOSES = new Set(['workspace_file', 'library']);

function assertPublicPurpose(purpose) {
  if (!purpose) return;
  if (FORBIDDEN_PURPOSES.has(purpose) || !ALLOWED_PUBLIC_PURPOSES.has(purpose)) {
    throw new CloudError('forbidden', { message: '교사 비공개 자료에는 접근할 수 없습니다.' });
  }
}

function parseManifestBuffer(manifestBuffer) {
  let manifest;
  try {
    const text = Buffer.isBuffer(manifestBuffer) ? manifestBuffer.toString('utf8') : String(manifestBuffer || '');
    manifest = JSON.parse(text);
  } catch {
    throw new CloudError('invalid_response', { message: '수업 매니페스트를 해석할 수 없습니다.' });
  }
  if (!manifest || typeof manifest !== 'object'
    || manifest.format !== 'classtime.manifest'
    || manifest.version !== 1
    || manifest.kind !== 'publication_student') {
    throw new CloudError('forbidden', { message: '학생용 공개 매니페스트 형식이 아닙니다.' });
  }
  return manifest;
}

async function resolveTextBlob(entry, downloadObject, expectedPurpose, progressHook) {
  if (entry.purpose) assertPublicPurpose(entry.purpose);
  if (typeof entry.content === 'string' && !entry.objectId) {
    return entry.content;
  }
  if (!entry.objectId) return typeof entry.content === 'string' ? entry.content : '';
  assertPublicPurpose(entry.purpose || expectedPurpose);
  const downloaded = await downloadObject({
    objectId: entry.objectId,
    expectedSha256: entry.sha256 || null
  });
  progressHook?.();
  return downloaded.buffer.toString('utf8');
}

async function resolveLibraryBlob(lib, downloadObject, progressHook) {
  if (lib.purpose) assertPublicPurpose(lib.purpose);
  if (typeof lib.data === 'string' && !lib.objectId) return lib.data;
  if (typeof lib.contentBase64 === 'string' && !lib.objectId) return lib.contentBase64;
  if (!lib.objectId) return '';
  assertPublicPurpose(lib.purpose || 'library');
  const downloaded = await downloadObject({
    objectId: lib.objectId,
    expectedSha256: lib.sha256 || null
  });
  progressHook?.();
  return downloaded.buffer.toString('base64');
}

async function buildStudentLesson({ studentLesson, manifestBuffer, downloadObject, onProgress = () => {}, signal } = {}) {
  if (!studentLesson || typeof studentLesson !== 'object') throw new CloudError('invalid_response');
  const manifest = parseManifestBuffer(manifestBuffer);

  const visibilityMap = new Map();
  for (const item of studentLesson.problems || []) {
    if (item && typeof item.problemId === 'string') {
      visibilityMap.set(item.problemId, item);
    }
  }

  let candidateWorkspace;
  let problemsCount = 0;

  if (Array.isArray(manifest.problems)) {
    // Phase 5A flat WorkspaceDraft-style publication_student manifest.
    const visibleProblems = manifest.problems.filter(p => {
      if (!p || typeof p !== 'object') return false;
      const vis = visibilityMap.get(p.id) || (p.legacyId ? visibilityMap.get(p.legacyId) : null);
      return !(vis && vis.visible === false);
    });
    const visibleProblemIds = new Set(visibleProblems.flatMap(p => [p.id, p.legacyId].filter(Boolean)));

    const rawNodes = Array.isArray(manifest.projectNodes) ? manifest.projectNodes : [];
    const rawLibs = Array.isArray(manifest.libraries) ? manifest.libraries : [];
    for (const node of rawNodes) {
      if (node?.purpose) assertPublicPurpose(node.purpose);
    }
    for (const lib of rawLibs) {
      if (lib?.purpose) assertPublicPurpose(lib.purpose);
    }

    const filteredNodes = rawNodes.filter(n => visibleProblemIds.has(n?.problemId || n?.problemLegacyId));
    // A file used in several places is downloaded once.
    const totalObjects = new Set([...rawLibs, ...filteredNodes].map(entry => entry?.objectId).filter(Boolean)).size;

    let completedObjects = 0;
    const tick = () => {
      completedObjects++;
      onProgress({ phase: 'blobs', completed: completedObjects, total: totalObjects });
    };

    if (signal?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });

    const filteredDraft = {
      ...manifest,
      problems: visibleProblems,
      projectNodes: filteredNodes,
      tests: (Array.isArray(manifest.tests) ? manifest.tests : []).map(t =>
        (t && typeof t === 'object' && t.config && typeof t.config === 'object')
          ? { ...t.config, ...t }
          : t
      ),
      privateMaterials: []
    };

    const reconstructed = await reconstructWorkspaceFromDraft(filteredDraft, {
      resolveBlob: async ({ objectId, expectedSha256 }) => {
        if (signal?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });
        const downloaded = await downloadObject({ objectId, expectedSha256: expectedSha256 || null });
        tick();
        return downloaded.buffer;
      }
    });

    for (const lesson of reconstructed.lessons || []) {
      for (const problem of lesson.problems || []) {
        const vis = visibilityMap.get(problem.id) || visibleProblems.find(p => (p.legacyId || p.id) === problem.id && visibilityMap.get(p.id));
        const visEntry = vis && typeof vis === 'object' && 'visible' in vis ? vis : (vis ? visibilityMap.get(vis.id) : null);
        if (visEntry && Number.isSafeInteger(visEntry.attemptLimit)) {
          problem.settings = { ...(problem.settings || {}), attemptLimit: visEntry.attemptLimit };
        }
        if (visEntry && typeof visEntry.dueAt === 'string') {
          problem.dueAt = visEntry.dueAt;
        }
        projectPublicProblem(problem);
        assertPublicProblem(problem);
        problemsCount++;
      }
      lesson.problems = (lesson.problems || []).filter(Boolean);
    }
    reconstructed.lessons = (reconstructed.lessons || []).filter(l => Array.isArray(l.problems) && l.problems.length > 0);
    candidateWorkspace = reconstructed;
  } else {
    const rawWorkspace = manifest.workspace && typeof manifest.workspace === 'object'
      ? manifest.workspace
      : manifest;
    const rawLessons = Array.isArray(rawWorkspace.lessons)
      ? rawWorkspace.lessons
      : (Array.isArray(manifest.lessons) ? manifest.lessons : []);
    const rawLibraries = Array.isArray(rawWorkspace.libraries)
      ? rawWorkspace.libraries
      : (Array.isArray(manifest.libraries) ? manifest.libraries : []);

    // Count downloadable objects for progress events.
    let totalObjects = 0;
    for (const lib of rawLibraries) if (lib?.objectId) totalObjects++;
    for (const lesson of rawLessons) {
      for (const problem of lesson?.problems || []) {
        const vis = visibilityMap.get(problem.id);
        if (vis && vis.visible === false) continue;
        for (const file of problem?.files || []) if (file?.objectId) totalObjects++;
      }
    }
    let completedObjects = 0;
    const tick = () => {
      completedObjects++;
      onProgress({ phase: 'blobs', completed: completedObjects, total: totalObjects });
    };

    if (signal?.aborted) throw Object.assign(new Error('요청을 취소했습니다.'), { name: 'AbortError' });

    const libraries = [];
    for (const lib of rawLibraries) {
      if (!lib || typeof lib !== 'object') continue;
      const data = await resolveLibraryBlob(lib, downloadObject, tick);
      libraries.push({
        id: lib.id,
        name: lib.name,
        sha256: lib.sha256 || sha256Hex(Buffer.from(data, 'base64')),
        size: Number.isSafeInteger(lib.size) ? lib.size : Buffer.from(data, 'base64').length,
        data
      });
    }

    const lessons = [];
    for (const lesson of rawLessons) {
      if (!lesson || typeof lesson !== 'object') continue;
      const problems = [];
      for (const rawProblem of lesson.problems || []) {
        if (!rawProblem || typeof rawProblem !== 'object') continue;
        const vis = visibilityMap.get(rawProblem.id);
        if (vis && vis.visible === false) continue;

        const problemCopy = structuredClone(rawProblem);
        if (Array.isArray(problemCopy.files)) {
          for (const file of problemCopy.files) {
            file.content = await resolveTextBlob(file, downloadObject, 'workspace_file', tick);
            delete file.objectId;
            delete file.sha256;
            delete file.purpose;
          }
        }

        if (vis && Number.isSafeInteger(vis.attemptLimit)) {
          problemCopy.settings = {
            ...(problemCopy.settings || {}),
            attemptLimit: vis.attemptLimit
          };
        }
        if (vis && typeof vis.dueAt === 'string') {
          problemCopy.dueAt = vis.dueAt;
        }

        projectPublicProblem(problemCopy);
        assertPublicProblem(problemCopy);
        problems.push(problemCopy);
        problemsCount++;
      }
      if (problems.length > 0) {
        lessons.push({
          ...lesson,
          problems
        });
      }
    }

    candidateWorkspace = {
      kind: 'classtime.workspace',
      schemaVersion: 3,
      id: rawWorkspace.id || manifest.workspaceId,
      title: rawWorkspace.title || manifest.title || '온라인 수업',
      settings: rawWorkspace.settings || manifest.settings || {},
      libraries,
      lessons
    };
  }

  const normalized = normalizeWorkspace(candidateWorkspace);
  for (const lesson of normalized.lessons) {
    for (const problem of lesson.problems) {
      projectPublicProblem(problem);
      assertPublicProblem(problem);
    }
  }

  const versionNumber = Number.isSafeInteger(studentLesson.versionNumber) && studentLesson.versionNumber > 0
    ? studentLesson.versionNumber
    : (Number.isSafeInteger(manifest.versionNumber) && manifest.versionNumber > 0 ? manifest.versionNumber : 1);

  const contentHash = sha256Hex(Buffer.from(JSON.stringify(normalized), 'utf8'));
  const cloudWorkspaceId = [manifest.meta?.workspaceId, manifest.workspace?.id, manifest.workspaceId].find(id => typeof id === 'string' && UUID_RE.test(id)) || null;
  const distribution = {
    id: studentLesson.snapshotId,
    contentHash,
    metadata: {
      workspaceId: normalized.id,
      ...(cloudWorkspaceId ? { cloudWorkspaceId } : {}),
      contentVersion: versionNumber,
      snapshotId: studentLesson.snapshotId,
      enrollmentId: studentLesson.enrollmentId,
      source: 'cloud'
    }
  };

  const buffer = classtimeFile.encodeFresh({ workspace: normalized, distribution });

  // The .classtime keeps the teacher local problem ids; Phase 6 learning APIs need the cloud problem UUIDs.
  const problemIds = {};
  for (const p of Array.isArray(manifest.problems) ? manifest.problems : []) {
    if (p && typeof p.legacyId === 'string' && p.legacyId && typeof p.id === 'string' && UUID_RE.test(p.id)) Object.defineProperty(problemIds, p.legacyId, { value: p.id.toLowerCase(), enumerable: true, configurable: true, writable: true });
  }

  return {
    buffer,
    workspace: normalized,
    distribution,
    versionNumber,
    problemsCount,
    problemIds
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

module.exports = {
  buildStudentLesson,
  parseManifestBuffer,
  assertPublicPurpose,
  FORBIDDEN_PURPOSES,
  ALLOWED_PUBLIC_PURPOSES
};

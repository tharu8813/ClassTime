'use strict';
// Local .classworkspace <-> Cloud DraftChangeBatch / WorkspaceDraft mapper & incremental diff engine.
// Teacher-only fields (teacherNotes, referenceCode) are emitted strictly as `private_material` entities.
const { createHash } = require('node:crypto');
const { normalizeWorkspace } = require('../../../core/workspace.cjs');
const { CloudError } = require('../errors.cjs');
const { mapPool } = require('../pool.cjs');

const LARGE_TEXT_THRESHOLD_BYTES = 32 * 1024;
const DATA_URI_IMAGE_RE = /data:image\/(?:png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=]{64,})/g;

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(sortKeys(value));
}

function entityHash(value) {
  return sha256Hex(canonicalJson(value));
}

function extractInlineAttachments(text, blobs) {
  if (typeof text !== 'string' || !text.includes('data:image/')) return { text, attachmentRefs: [] };
  const refs = [];
  const rewritten = text.replace(DATA_URI_IMAGE_RE, (full, b64) => {
    try {
      const buf = Buffer.from(b64, 'base64');
      if (buf.length < 1024) return full;
      const sha256 = sha256Hex(buf);
      if (!blobs.has(sha256)) blobs.set(sha256, { sha256, purpose: 'attachment', buffer: buf, sizeBytes: buf.length });
      refs.push(sha256);
      return `classtime-blob://${sha256}`;
    } catch { return full; }
  });
  return { text: rewritten, attachmentRefs: refs };
}

function buildEntitySnapshot(rawWorkspace) {
  const workspace = normalizeWorkspace(rawWorkspace);
  const blobs = new Map(); // sha256 -> { sha256, purpose, buffer, sizeBytes }

  const wsHeader = {
    legacyId: workspace.id,
    localWorkspaceId: workspace.id,
    title: workspace.title,
    settings: workspace.settings || {},
    sourceSchemaVersion: workspace.schemaVersion
  };
  const snapshot = {
    workspaceId: workspace.id,
    workspace: { fields: wsHeader, hash: entityHash(wsHeader) },
    lessons: {},
    problems: {},
    projectNodes: {},
    tests: {},
    libraries: {},
    problemLibraries: {},
    privateMaterials: {},
    blobs: {}
  };

  for (const lib of workspace.libraries || []) {
    const buf = Buffer.from(lib.data, 'base64');
    const sha256 = lib.sha256 || sha256Hex(buf);
    if (!blobs.has(sha256)) blobs.set(sha256, { sha256, purpose: 'library', buffer: buf, sizeBytes: buf.length });
    const fields = { legacyId: lib.id, name: lib.name, purpose: lib.purpose || 'classpath', sha256, sizeBytes: buf.length };
    snapshot.libraries[lib.id] = { fields, hash: entityHash(fields) };
  }

  (workspace.lessons || []).forEach((lesson, lessonPos) => {
    const lessonFields = { legacyId: lesson.id, title: lesson.title, position: lessonPos, settings: lesson.settings || {} };
    snapshot.lessons[lesson.id] = { fields: lessonFields, hash: entityHash(lessonFields) };

    (lesson.problems || []).forEach((problem, problemPos) => {
      const { text: description, attachmentRefs } = extractInlineAttachments(problem.description || '', blobs);
      const projectSettings = {
        gradingVersion: problem.gradingVersion || 1,
        projectFolders: problem.projectFolders || [],
        ...(problem.nugetPackages ? { nugetPackages: problem.nugetPackages } : {}),
        ...(problem.externalIde ? { externalIde: problem.externalIde } : {}),
        ...(attachmentRefs.length ? { attachmentRefs } : {})
      };
      const problemFields = {
        legacyId: problem.id,
        lessonLegacyId: lesson.id,
        position: problemPos,
        title: problem.title,
        description,
        problemType: problem.type,
        language: problem.settings?.language || workspace.settings?.language || 'java',
        points: problem.points,
        settings: problem.settings || {},
        learningObjectives: problem.learningObjectives || '',
        difficulty: problem.difficulty || null,
        examples: problem.examples || [],
        hint: problem.hint || '',
        aiHelp: problem.aiHelp === true,
        aiTutorGuidance: problem.aiTutorGuidance || '',
        deferredGrading: problem.deferredGrading === true,
        assessmentMode: problem.assessmentMode || 'learning',
        requireIdentityConfirmation: problem.requireIdentityConfirmation === true,
        allowStudentCreateFile: problem.allowStudentCreateFile === true,
        allowStudentCreateFolder: problem.allowStudentCreateFolder === true,
        projectSettings,
        ...(problem.quiz ? { quizPrompt: problem.quiz } : {})
      };
      snapshot.problems[problem.id] = { fields: problemFields, hash: entityHash(problemFields) };

      // Teacher-only private materials (strictly isolated from public problem fields).
      if ((problem.teacherNotes && problem.teacherNotes.length > 0) ||
          (problem.referenceCode && Object.keys(problem.referenceCode).length > 0)) {
        const pmFields = {
          legacyId: problem.id,
          problemLegacyId: problem.id,
          teacherNotes: problem.teacherNotes || '',
          gradingSettings: problem.referenceCode ? { referenceCode: problem.referenceCode } : {}
        };
        snapshot.privateMaterials[problem.id] = { fields: pmFields, hash: entityHash(pmFields) };
      }

      for (const libId of problem.libraryIds || []) {
        const key = `${problem.id}:${libId}`;
        const plFields = { legacyId: key, problemLegacyId: problem.id, libraryLegacyId: libId };
        snapshot.problemLibraries[key] = { fields: plFields, hash: entityHash(plFields) };
      }

      (problem.files || []).forEach((file, filePos) => {
        const contentBuf = Buffer.from(file.content || '', 'utf8');
        const sha256 = sha256Hex(contentBuf);
        if (!blobs.has(sha256)) blobs.set(sha256, { sha256, purpose: 'workspace_file', buffer: contentBuf, sizeBytes: contentBuf.length });
        const nodeFields = {
          legacyId: file.id,
          problemLegacyId: problem.id,
          position: filePos,
          path: file.path,
          nodeType: 'file',
          readOnly: file.readOnly === true,
          blobSha256: sha256,
          sizeBytes: contentBuf.length,
          ...(file.guiForm ? { requiredGuiForm: file.guiForm } : {}),
          ...(file.allowStudentDelete ? { allowStudentDelete: true } : {}),
          ...(file.allowStudentRename ? { allowStudentRename: true } : {})
        };
        snapshot.projectNodes[file.id] = { fields: nodeFields, hash: entityHash(nodeFields) };
      });

      (problem.tests || []).forEach((test, testPos) => {
        const testBuf = Buffer.from(canonicalJson(test), 'utf8');
        const sha256 = sha256Hex(testBuf);
        if (!blobs.has(sha256)) blobs.set(sha256, { sha256, purpose: 'test', buffer: testBuf, sizeBytes: testBuf.length });
        const testFields = {
          legacyId: test.id,
          problemLegacyId: problem.id,
          position: testPos,
          testType: test.type,
          visibility: test.visibility || (test.officialOnly ? 'hidden' : 'public'),
          officialOnly: test.officialOnly === true,
          weight: test.weight ?? 1,
          required: test.required === true,
          testSha256: sha256,
          sizeBytes: testBuf.length
        };
        snapshot.tests[test.id] = { fields: testFields, hash: entityHash(testFields) };
      });
    });
  });

  for (const [sha, entry] of blobs.entries()) {
    snapshot.blobs[sha] = { sha256: sha, purpose: entry.purpose, sizeBytes: entry.sizeBytes };
  }

  return { snapshot, blobs };
}

function stripBlobsFromSnapshot(snapshot) {
  return snapshot;
}

const ENTITY_COLLECTIONS = [
  ['library', 'libraries'],
  ['lesson', 'lessons'],
  ['problem', 'problems'],
  ['private_material', 'privateMaterials'],
  ['project_node', 'projectNodes'],
  ['test', 'tests'],
  ['problem_library', 'problemLibraries']
];

function attachBlobRefs(fields, uploadedBlobs) {
  if (!uploadedBlobs || !(uploadedBlobs instanceof Map)) return fields;
  const out = { ...fields };
  if (out.sha256 && uploadedBlobs.has(out.sha256)) out.objectId = uploadedBlobs.get(out.sha256);
  if (out.blobSha256 && uploadedBlobs.has(out.blobSha256)) out.objectId = uploadedBlobs.get(out.blobSha256);
  if (out.testSha256 && uploadedBlobs.has(out.testSha256)) out.objectId = uploadedBlobs.get(out.testSha256);
  const refs = out.projectSettings?.attachmentRefs || out.attachmentRefs;
  if (Array.isArray(refs) && refs.length) {
    const map = {};
    for (const sha of refs) {
      if (uploadedBlobs.has(sha)) map[sha] = uploadedBlobs.get(sha);
    }
    if (out.projectSettings) {
      out.projectSettings = { ...out.projectSettings, attachmentObjectIds: map };
    } else {
      out.attachmentObjectIds = map;
    }
  }
  return out;
}

function collectRequiredBlobs(fields, blobs, requiredBlobs, uploadedBlobs) {
  const add = sha => {
    if (!sha) return;
    if (uploadedBlobs && uploadedBlobs.has(sha)) return;
    if (blobs?.has(sha) && !requiredBlobs.has(sha)) requiredBlobs.set(sha, blobs.get(sha));
  };
  add(fields.sha256);
  add(fields.blobSha256);
  add(fields.testSha256);
  const refs = fields.projectSettings?.attachmentRefs || fields.attachmentRefs;
  if (Array.isArray(refs)) {
    for (const sha of refs) add(sha);
  }
}

function computeDraftDiff(baseSnapshot, nextSnapshot, { blobs = null, uploadedBlobs = null } = {}) {
  const changes = [];
  const requiredBlobs = new Map();
  let unchangedCount = 0;

  if (!baseSnapshot || baseSnapshot.workspace?.hash !== nextSnapshot.workspace.hash) {
    changes.push({ op: 'upsert', entity: 'workspace', legacyId: nextSnapshot.workspace.fields.legacyId, fields: nextSnapshot.workspace.fields });
  } else {
    unchangedCount++;
  }

  for (const [entityName, key] of ENTITY_COLLECTIONS) {
    const prevMap = baseSnapshot?.[key] || {};
    const nextMap = nextSnapshot[key] || {};

    for (const [legacyId, entry] of Object.entries(nextMap)) {
      const prev = prevMap[legacyId];
      if (!prev || prev.hash !== entry.hash) {
        collectRequiredBlobs(entry.fields, blobs, requiredBlobs, uploadedBlobs);
        changes.push({ op: 'upsert', entity: entityName, legacyId, fields: attachBlobRefs(entry.fields, uploadedBlobs) });
      } else {
        unchangedCount++;
      }
    }

    for (const legacyId of Object.keys(prevMap)) {
      if (!Object.hasOwn(nextMap, legacyId)) {
        changes.push({ op: 'delete', entity: entityName, legacyId });
      }
    }
  }

  const totalBlobs = Object.keys(nextSnapshot.blobs || {}).length;
  return {
    changes,
    requiredBlobs: Array.from(requiredBlobs.values()),
    unchangedCount,
    unchangedBlobCount: Math.max(0, totalBlobs - requiredBlobs.size)
  };
}

function chunkDraftChanges(changes, { maxItems = 500, maxBytes = 900_000 } = {}) {
  if (!changes.length) return [];
  const batches = [];
  let current = [];
  let currentBytes = 20;
  for (const item of changes) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item)) + 2;
    if (itemBytes > maxBytes) throw new CloudError('payload_too_large');
    if (current.length >= maxItems || (current.length > 0 && currentBytes + itemBytes > maxBytes)) {
      batches.push(current);
      current = [];
      currentBytes = 20;
    }
    current.push(item);
    currentBytes += itemBytes;
  }
  if (current.length) batches.push(current);
  return batches;
}

// Blobs are fetched in parallel: a first pass with a recording resolver finds every blob the draft needs,
// then each distinct one is loaded once and the workspace is built from memory.
async function reconstructWorkspaceFromDraft(draft, { resolveBlob } = {}) {
  if (!resolveBlob) return normalizeWorkspace(await buildWorkspaceFromDraft(draft));
  const keyOf = ref => `${ref.objectId}:${ref.expectedSha256 || ''}`;
  const refs = new Map();
  await buildWorkspaceFromDraft(draft, { resolveBlob: async ref => { refs.set(keyOf(ref), ref); return Buffer.alloc(0); } });
  const keys = [...refs.keys()];
  const buffers = await mapPool(keys, key => resolveBlob(refs.get(key)));
  const loaded = new Map(keys.map((key, index) => [key, buffers[index]]));
  return normalizeWorkspace(await buildWorkspaceFromDraft(draft, { resolveBlob: async ref => loaded.get(keyOf(ref)) }));
}

// Not validated here: the recording pass has empty blobs.
async function buildWorkspaceFromDraft(draft, { resolveBlob } = {}) {
  if (!draft || typeof draft !== 'object' || !draft.workspace) throw new CloudError('invalid_response');
  const wsMeta = draft.workspace;
  const libraries = [];
  const libIdToLegacy = new Map();
  for (const lib of draft.libraries || []) {
    const legacy = lib.legacyId || lib.id;
    if (lib.id) libIdToLegacy.set(lib.id, legacy);
    let data = lib.data;
    if (!data && lib.objectId) {
      if (!resolveBlob) throw new CloudError('invalid_response');
      const buf = await resolveBlob({ objectId: lib.objectId, expectedSha256: lib.sha256 });
      data = buf.toString('base64');
    }
    libraries.push({
      id: legacy,
      name: lib.name,
      data,
      ...(lib.purpose ? { purpose: lib.purpose } : {})
    });
  }

  // Index flat top-level arrays (Phase 4A API shape) by parent UUID if present.
  const isFlatShape = Array.isArray(draft.problems);
  const problemsByLesson = new Map();
  if (isFlatShape) {
    for (const p of draft.problems) {
      const lid = p.lessonId || p.lessonLegacyId;
      if (!problemsByLesson.has(lid)) problemsByLesson.set(lid, []);
      problemsByLesson.get(lid).push(p);
    }
  }
  const nodesByProblem = new Map();
  for (const n of draft.projectNodes || []) {
    const pid = n.problemId || n.problemLegacyId;
    if (!nodesByProblem.has(pid)) nodesByProblem.set(pid, []);
    nodesByProblem.get(pid).push(n);
  }
  const testsByProblem = new Map();
  for (const t of draft.tests || []) {
    const pid = t.problemId || t.problemLegacyId;
    if (!testsByProblem.has(pid)) testsByProblem.set(pid, []);
    testsByProblem.get(pid).push(t);
  }
  const libIdsByProblem = new Map();
  for (const pl of draft.problemLibraries || []) {
    const pid = pl.problemId || pl.problemLegacyId;
    const lid = libIdToLegacy.get(pl.libraryId) || pl.libraryLegacyId || pl.libraryId;
    if (!libIdsByProblem.has(pid)) libIdsByProblem.set(pid, []);
    if (lid) libIdsByProblem.get(pid).push(lid);
  }
  const privateByProblem = new Map();
  for (const pm of draft.privateMaterials || []) {
    const pid = pm.problemId || pm.problemLegacyId;
    if (pid) privateByProblem.set(pid, pm);
  }

  const lessons = [];
  const rawLessons = [...(draft.lessons || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const lesson of rawLessons) {
    const problems = [];
    const lessonProblems = isFlatShape
      ? (problemsByLesson.get(lesson.id) || problemsByLesson.get(lesson.legacyId) || [])
      : (lesson.problems || []);
    const rawProblems = [...lessonProblems].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const p of rawProblems) {
      const ps = p.projectSettings || {};
      let description = p.description || '';
      const attachmentMap = ps.attachmentObjectIds || p.attachmentObjectIds;
      if (attachmentMap && typeof attachmentMap === 'object') {
        for (const [sha, objectId] of Object.entries(attachmentMap)) {
          if (description.includes(`classtime-blob://${sha}`) && resolveBlob) {
            const buf = await resolveBlob({ objectId, expectedSha256: sha });
            description = description.split(`classtime-blob://${sha}`).join(`data:image/png;base64,${buf.toString('base64')}`);
          }
        }
      }
      const files = [];
      const rawNodeList = isFlatShape
        ? (nodesByProblem.get(p.id) || nodesByProblem.get(p.legacyId) || [])
        : (p.projectNodes || p.files || []);
      const rawNodes = [...rawNodeList].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      for (const f of rawNodes) {
        let content = f.content;
        if (content === undefined && f.objectId) {
          if (!resolveBlob) throw new CloudError('invalid_response');
          const buf = await resolveBlob({ objectId: f.objectId, expectedSha256: f.blobSha256 || f.sha256 });
          content = buf.toString('utf8');
        }
        const guiForm = f.requiredGuiForm || f.guiForm;
        files.push({
          id: f.legacyId || f.id,
          path: f.path,
          content: content ?? '',
          readOnly: f.readOnly === true,
          ...(guiForm ? { guiForm } : {}),
          ...(f.allowStudentDelete ? { allowStudentDelete: true } : {}),
          ...(f.allowStudentRename ? { allowStudentRename: true } : {})
        });
      }
      const rawTestList = isFlatShape
        ? (testsByProblem.get(p.id) || testsByProblem.get(p.legacyId) || [])
        : (p.tests || []);
      const tests = [];
      for (const t of [...rawTestList].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
        let parsed = null;
        if (t.objectId && resolveBlob) {
          const buf = await resolveBlob({ objectId: t.objectId, expectedSha256: t.testSha256 || t.sha256 });
          try { parsed = JSON.parse(buf.toString('utf8')); } catch { parsed = null; }
        }
        if (parsed && typeof parsed === 'object') {
          tests.push({ ...parsed, id: t.legacyId || parsed.id || t.id });
        } else {
          const copy = { ...t, id: t.legacyId || t.id };
          if (!copy.type && copy.testType) copy.type = copy.testType;
          delete copy.legacyId;
          delete copy.problemLegacyId;
          delete copy.problemId;
          delete copy.position;
          delete copy.testType;
          delete copy.testSha256;
          delete copy.sha256;
          delete copy.sizeBytes;
          delete copy.objectId;
          tests.push(copy);
        }
      }

      const pm = p.privateMaterial || privateByProblem.get(p.id) || privateByProblem.get(p.legacyId) || {};
      const refCode = p.referenceCode || pm.referenceCode || pm.gradingSettings?.referenceCode;
      const quiz = p.quizPrompt || p.quiz;
      const projectFolders = ps.projectFolders || p.projectFolders;
      const nugetPackages = ps.nugetPackages || p.nugetPackages;
      const externalIde = ps.externalIde || p.externalIde;
      const libraryIds = p.libraryIds || libIdsByProblem.get(p.id) || libIdsByProblem.get(p.legacyId) || [];
      const problemObj = {
        id: p.legacyId || p.id,
        title: p.title,
        description,
        type: p.problemType || p.type,
        points: p.points,
        settings: p.settings || {},
        learningObjectives: p.learningObjectives || '',
        difficulty: p.difficulty || '',
        examples: p.examples || [],
        hint: p.hint || '',
        teacherNotes: p.teacherNotes ?? pm.teacherNotes ?? '',
        ...(p.aiHelp ? { aiHelp: true } : {}),
        ...(p.aiTutorGuidance ? { aiTutorGuidance: p.aiTutorGuidance } : {}),
        ...(p.deferredGrading ? { deferredGrading: true } : {}),
        ...(p.assessmentMode && p.assessmentMode !== 'learning' ? { assessmentMode: p.assessmentMode } : {}),
        ...(p.requireIdentityConfirmation ? { requireIdentityConfirmation: true } : {}),
        gradingVersion: ps.gradingVersion || p.gradingVersion || 1,
        libraryIds,
        ...(nugetPackages ? { nugetPackages } : {}),
        tests,
        ...(quiz ? { quiz } : {}),
        ...(projectFolders?.length ? { projectFolders } : {}),
        ...(p.allowStudentCreateFile ? { allowStudentCreateFile: true } : {}),
        ...(p.allowStudentCreateFolder ? { allowStudentCreateFolder: true } : {}),
        files,
        ...(refCode ? { referenceCode: refCode } : {}),
        ...(externalIde ? { externalIde } : {})
      };
      problems.push(problemObj);
    }
    lessons.push({
      id: lesson.legacyId || lesson.id,
      title: lesson.title,
      settings: lesson.settings || {},
      problems
    });
  }

  return {
    kind: 'classtime.workspace',
    schemaVersion: wsMeta.sourceSchemaVersion || wsMeta.schemaVersion || 3,
    id: wsMeta.legacyId || wsMeta.localWorkspaceId || wsMeta.id,
    title: wsMeta.title,
    settings: wsMeta.settings || {},
    libraries,
    lessons
  };
}

module.exports = {
  LARGE_TEXT_THRESHOLD_BYTES,
  sha256Hex,
  canonicalJson,
  entityHash,
  buildEntitySnapshot,
  stripBlobsFromSnapshot,
  computeDraftDiff,
  chunkDraftChanges,
  reconstructWorkspaceFromDraft
};

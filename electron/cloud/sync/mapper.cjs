'use strict';
// Local .classworkspace <-> Cloud DraftChangeBatch / WorkspaceDraft mapper & incremental diff engine.
// Teacher-only fields (teacherNotes, referenceCode) are emitted strictly as `private_material` entities.
const { createHash } = require('node:crypto');
const { normalizeWorkspace } = require('../../../core/workspace.cjs');
const { CloudError } = require('../errors.cjs');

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
    title: workspace.title,
    settings: workspace.settings || {},
    schemaVersion: workspace.schemaVersion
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
      const problemFields = {
        legacyId: problem.id,
        lessonLegacyId: lesson.id,
        position: problemPos,
        title: problem.title,
        description,
        attachmentRefs,
        type: problem.type,
        points: problem.points,
        settings: problem.settings || {},
        learningObjectives: problem.learningObjectives || '',
        difficulty: problem.difficulty || '',
        examples: problem.examples || [],
        hint: problem.hint || '',
        aiHelp: problem.aiHelp === true,
        aiTutorGuidance: problem.aiTutorGuidance || '',
        deferredGrading: problem.deferredGrading === true,
        assessmentMode: problem.assessmentMode || 'learning',
        requireIdentityConfirmation: problem.requireIdentityConfirmation === true,
        gradingVersion: problem.gradingVersion || 1,
        projectFolders: problem.projectFolders || [],
        allowStudentCreateFile: problem.allowStudentCreateFile === true,
        allowStudentCreateFolder: problem.allowStudentCreateFolder === true,
        ...(problem.quiz ? { quiz: problem.quiz } : {}),
        ...(problem.nugetPackages ? { nugetPackages: problem.nugetPackages } : {}),
        ...(problem.externalIde ? { externalIde: problem.externalIde } : {})
      };
      snapshot.problems[problem.id] = { fields: problemFields, hash: entityHash(problemFields) };

      // Teacher-only private materials (strictly isolated from public problem fields).
      if ((problem.teacherNotes && problem.teacherNotes.length > 0) ||
          (problem.referenceCode && Object.keys(problem.referenceCode).length > 0)) {
        const pmFields = {
          legacyId: problem.id,
          problemLegacyId: problem.id,
          teacherNotes: problem.teacherNotes || '',
          referenceCode: problem.referenceCode || {}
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
        let contentFields;
        if (contentBuf.length >= LARGE_TEXT_THRESHOLD_BYTES) {
          const sha256 = sha256Hex(contentBuf);
          if (!blobs.has(sha256)) blobs.set(sha256, { sha256, purpose: 'workspace_file', buffer: contentBuf, sizeBytes: contentBuf.length });
          contentFields = { blobSha256: sha256, sizeBytes: contentBuf.length };
        } else {
          contentFields = { content: file.content };
        }
        const nodeFields = {
          legacyId: file.id,
          problemLegacyId: problem.id,
          position: filePos,
          path: file.path,
          readOnly: file.readOnly === true,
          ...contentFields,
          ...(file.guiForm ? { guiForm: file.guiForm } : {}),
          ...(file.allowStudentDelete ? { allowStudentDelete: true } : {}),
          ...(file.allowStudentRename ? { allowStudentRename: true } : {})
        };
        snapshot.projectNodes[file.id] = { fields: nodeFields, hash: entityHash(nodeFields) };
      });

      (problem.tests || []).forEach((test, testPos) => {
        const testFields = {
          legacyId: test.id,
          problemLegacyId: problem.id,
          position: testPos,
          ...test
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
  if (Array.isArray(out.attachmentRefs) && out.attachmentRefs.length) {
    out.attachmentObjectIds = {};
    for (const sha of out.attachmentRefs) {
      if (uploadedBlobs.has(sha)) out.attachmentObjectIds[sha] = uploadedBlobs.get(sha);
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
  if (Array.isArray(fields.attachmentRefs)) {
    for (const sha of fields.attachmentRefs) add(sha);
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

async function reconstructWorkspaceFromDraft(draft, { resolveBlob } = {}) {
  if (!draft || typeof draft !== 'object' || !draft.workspace) throw new CloudError('invalid_response');
  const wsMeta = draft.workspace;
  const libraries = [];
  for (const lib of draft.libraries || []) {
    let data = lib.data;
    if (!data && lib.objectId) {
      if (!resolveBlob) throw new CloudError('invalid_response');
      const buf = await resolveBlob({ objectId: lib.objectId, expectedSha256: lib.sha256 });
      data = buf.toString('base64');
    }
    libraries.push({
      id: lib.legacyId || lib.id,
      name: lib.name,
      data,
      ...(lib.purpose ? { purpose: lib.purpose } : {})
    });
  }

  const lessons = [];
  const rawLessons = [...(draft.lessons || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const lesson of rawLessons) {
    const problems = [];
    const rawProblems = [...(lesson.problems || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const p of rawProblems) {
      let description = p.description || '';
      if (p.attachmentObjectIds && typeof p.attachmentObjectIds === 'object') {
        for (const [sha, objectId] of Object.entries(p.attachmentObjectIds)) {
          if (description.includes(`classtime-blob://${sha}`) && resolveBlob) {
            const buf = await resolveBlob({ objectId, expectedSha256: sha });
            description = description.split(`classtime-blob://${sha}`).join(`data:image/png;base64,${buf.toString('base64')}`);
          }
        }
      }
      const files = [];
      const rawNodes = [...(p.projectNodes || p.files || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      for (const f of rawNodes) {
        let content = f.content;
        if (content === undefined && f.objectId) {
          if (!resolveBlob) throw new CloudError('invalid_response');
          const buf = await resolveBlob({ objectId: f.objectId, expectedSha256: f.blobSha256 || f.sha256 });
          content = buf.toString('utf8');
        }
        files.push({
          id: f.legacyId || f.id,
          path: f.path,
          content: content ?? '',
          readOnly: f.readOnly === true,
          ...(f.guiForm ? { guiForm: f.guiForm } : {}),
          ...(f.allowStudentDelete ? { allowStudentDelete: true } : {}),
          ...(f.allowStudentRename ? { allowStudentRename: true } : {})
        });
      }
      const tests = [...(p.tests || [])]
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
        .map(t => {
          const copy = { ...t, id: t.legacyId || t.id };
          delete copy.legacyId;
          delete copy.problemLegacyId;
          delete copy.position;
          return copy;
        });

      const pm = p.privateMaterial || {};
      const problemObj = {
        id: p.legacyId || p.id,
        title: p.title,
        description,
        type: p.type,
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
        gradingVersion: p.gradingVersion || 1,
        libraryIds: p.libraryIds || [],
        ...(p.nugetPackages ? { nugetPackages: p.nugetPackages } : {}),
        tests,
        ...(p.quiz ? { quiz: p.quiz } : {}),
        ...(p.projectFolders?.length ? { projectFolders: p.projectFolders } : {}),
        ...(p.allowStudentCreateFile ? { allowStudentCreateFile: true } : {}),
        ...(p.allowStudentCreateFolder ? { allowStudentCreateFolder: true } : {}),
        files,
        ...(p.referenceCode || pm.referenceCode ? { referenceCode: p.referenceCode || pm.referenceCode } : {}),
        ...(p.externalIde ? { externalIde: p.externalIde } : {})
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

  return normalizeWorkspace({
    kind: 'classtime.workspace',
    schemaVersion: wsMeta.schemaVersion || 3,
    id: wsMeta.legacyId || wsMeta.localWorkspaceId || wsMeta.id,
    title: wsMeta.title,
    settings: wsMeta.settings || {},
    libraries,
    lessons
  });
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

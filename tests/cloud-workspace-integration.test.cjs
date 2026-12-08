'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCloudAuth } = require('../electron/cloud/auth.cjs');
const { resolveCloudConfig } = require('../electron/cloud/config.cjs');
const { createSessionStore } = require('../electron/cloud/session-store.cjs');
const { createCloudStatus } = require('../electron/cloud/status.cjs');
const { createApiClient } = require('../electron/cloud/api-client.cjs');
const { createCloudWorkspaceSyncEngine } = require('../electron/cloud/sync/engine.cjs');
const { registerCloudWorkspaceHandlers, WORKSPACE_CLOUD_CHANNELS } = require('../electron/cloud/sync/ipc.cjs');
const { buildEntitySnapshot, reconstructWorkspaceFromDraft } = require('../electron/cloud/sync/mapper.cjs');
const { startFakeWorkspaceCloud, TEACHER_USER, PUBLISHABLE_KEY } = require('./helpers/cloud-workspace-fake-server.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');

test('4A flat WorkspaceDraft shape round-trips with inline image, files, tests, and privateMaterials', async () => {
  const pngBytes = Buffer.alloc(1400, 0x89);
  const pngDataUri = `data:image/png;base64,${pngBytes.toString('base64')}`;
  const raw = {
    kind: 'classtime.workspace',
    schemaVersion: 3,
    id: 'ws_flat_test',
    title: 'Flat Roundtrip',
    settings: { language: 'java' },
    libraries: [{ id: 'lib1', name: 'helper.jar', data: Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('jar-bytes')]).toString('base64'), purpose: 'classpath' }],
    lessons: [{
      id: 'l1',
      title: 'Lesson 1',
      settings: {},
      problems: [{
        id: 'p1',
        title: 'Problem 1',
        description: `![img](${pngDataUri})`,
        type: 'console',
        points: 10,
        settings: { language: 'java', comparison: 'trim-lines' },
        learningObjectives: 'obj',
        difficulty: 'beginner',
        examples: [{ input: '1', output: '1' }],
        hint: 'hint',
        teacherNotes: 'secret note',
        referenceCode: { f1: 'class Main {}' },
        libraryIds: ['lib1'],
        files: [{ id: 'f1', path: 'Main.java', content: 'class Main { }', readOnly: false }],
        tests: [{ id: 't1', type: 'console', input: '1\n', expectedOutput: '1\n', weight: 1, required: true }]
      }]
    }]
  };

  const { snapshot, blobs } = buildEntitySnapshot(raw);
  const blobStore = new Map();
  let seq = 1;
  const uploadedBlobs = new Map();
  for (const [sha, entry] of blobs.entries()) {
    const oid = `obj_${seq++}`;
    blobStore.set(oid, entry.buffer);
    uploadedBlobs.set(sha, oid);
  }

  const pFields = snapshot.problems.p1.fields;
  assert.equal(pFields.problemType, 'console');
  assert.equal(pFields.language, 'java');
  assert.equal(pFields.difficulty, 'beginner');

  const flatDraft = {
    workspace: { id: '00000000-0000-4000-8000-000000000001', localWorkspaceId: 'ws_flat_test', title: 'Flat Roundtrip', settings: { language: 'java' }, sourceSchemaVersion: 3, draftRevision: 2 },
    lessons: [{ id: 'l-uuid-1', legacyId: 'l1', title: 'Lesson 1', position: 0, settings: {} }],
    problems: [{
      ...pFields,
      id: 'p-uuid-1',
      lessonId: 'l-uuid-1',
      projectSettings: {
        ...pFields.projectSettings,
        attachmentObjectIds: { [pFields.projectSettings.attachmentRefs[0]]: uploadedBlobs.get(pFields.projectSettings.attachmentRefs[0]) }
      }
    }],
    projectNodes: [{ ...snapshot.projectNodes.f1.fields, id: 'n-uuid-1', problemId: 'p-uuid-1', objectId: uploadedBlobs.get(snapshot.projectNodes.f1.fields.blobSha256) }],
    tests: [{ ...snapshot.tests.t1.fields, id: 't-uuid-1', problemId: 'p-uuid-1', objectId: uploadedBlobs.get(snapshot.tests.t1.fields.testSha256) }],
    libraries: [{ ...snapshot.libraries.lib1.fields, id: 'lib-uuid-1', objectId: uploadedBlobs.get(snapshot.libraries.lib1.fields.sha256) }],
    problemLibraries: [{ problemId: 'p-uuid-1', libraryId: 'lib-uuid-1' }],
    privateMaterials: [{ problemId: 'p-uuid-1', ...snapshot.privateMaterials.p1.fields }]
  };

  const reconstructed = await reconstructWorkspaceFromDraft(flatDraft, {
    resolveBlob: async ({ objectId }) => blobStore.get(objectId)
  });

  assert.equal(reconstructed.title, 'Flat Roundtrip');
  assert.equal(reconstructed.lessons[0].problems[0].teacherNotes, 'secret note');
  assert.deepEqual(reconstructed.lessons[0].problems[0].referenceCode, { f1: 'class Main {}' });
  assert.equal(reconstructed.lessons[0].problems[0].files[0].content, 'class Main { }');
  assert.equal(reconstructed.lessons[0].problems[0].tests[0].expectedOutput, '1\n');
  assert.ok(reconstructed.lessons[0].problems[0].description.includes(pngDataUri));
  assert.deepEqual(reconstructed.lessons[0].problems[0].libraryIds, ['lib1']);
});

test('4C UI IPC channels (create, open, list, trash, quota, import/export, sync-status) work with 4B engine', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-4d-ipc-'));
  const fake = await startFakeWorkspaceCloud();
  const baseUrl = fake.base;
  try {
    const config = resolveCloudConfig({
      packaged: false,
      env: {
        CLASSTIME_SUPABASE_URL: baseUrl,
        CLASSTIME_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
        CLASSTIME_CLOUD_API_URL: baseUrl,
        CLASSTIME_CLOUD_WEB_URL: baseUrl
      }
    });
    const status = createCloudStatus({ config, isOnline: () => true });
    const store = createSessionStore({
      userData: tmpDir,
      safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s, 'utf8'), decryptString: b => b.toString('utf8') }
    });
    const auth = createCloudAuth({ config, fetch: globalThis.fetch, store, status });
    const api = createApiClient({ baseUrl, auth, status, fetch: globalThis.fetch, version: '2.0.1', role: 'teacher', sleep: async () => {} });
    auth.setApi(api);
    await auth.signIn({ email: TEACHER_USER.email, password: TEACHER_USER.password });
    const engine = createCloudWorkspaceSyncEngine({ auth, api, userData: tmpDir });

    let openFile = null;
    const workspaceApi = {
      hasOpenWorkspace: () => !!openFile,
      getFilename: () => { if (!openFile) throw new Error('no workspace'); return openFile; },
      openPath: target => {
        openFile = target;
        const store = new WorkspaceStore(target, { readOnly: true });
        try { return { filename: target, ...store.load() }; } finally { store.close(); }
      }
    };
    const handlers = new Map();
    const ipc = { handle: (ch, fn) => handlers.set(ch, fn) };
    registerCloudWorkspaceHandlers(ipc, { engine, workspaceApi, dialog: null });

    for (const ch of ['cloud:workspace-create', 'cloud:workspace-open', 'cloud:workspace-rename', 'cloud:workspace-duplicate', 'cloud:workspace-trash', 'cloud:workspace-quota', 'cloud:workspace-sync-status', 'cloud:workspace-conflict-detail', 'cloud:workspace-import-local', 'cloud:workspace-export-local']) {
      assert.ok(WORKSPACE_CLOUD_CHANNELS.includes(ch), `channel ${ch} registered`);
      assert.ok(handlers.has(ch), `handler ${ch} registered`);
    }

    const created = await handlers.get('cloud:workspace-create')({}, { title: '4D Test WS' });
    assert.equal(created.ok, true);
    assert.ok(created.cloud.workspaceId);

    const quota = await handlers.get('cloud:workspace-quota')({}, {});
    assert.equal(quota.ok, true);
    assert.ok(quota.usage);

    const syncStatus = await handlers.get('cloud:workspace-sync-status')({}, { workspaceId: created.cloud.workspaceId });
    assert.equal(syncStatus.ok, true);
    assert.equal(syncStatus.status.linked, true);

    engine.close();
  } finally {
    await fake.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

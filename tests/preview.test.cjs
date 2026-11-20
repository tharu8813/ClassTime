const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { registerPreviewHandlers } = require('../electron/preview-ipc.cjs');
const { WorkspaceStore } = require('../core/workspace-store.cjs');
const { createWorkspace } = require('../core/workspace.cjs');
const available = spawnSync('javac', ['-version'], { timeout: 5000, windowsHide: true }).status === 0;
test('학생 미리보기의 확인 횟수는 교사 원본과 분리되고 비공개 테스트는 전달하지 않음', { skip: !available }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-preview-')), filename = path.join(root, 'w.classworkspace');
  t.after(() => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  const w = createWorkspace(); w.settings = { attemptLimit: 1 };
  w.lessons.push({ id: 'l', title: '수업', settings: {}, problems: [{ id: 'p', title: '문제', type: 'console', description: '', points: 10, settings: {},
    files: [{ id: 'f', path: 'Main.java', readOnly: false, content: 'public class Main { public static void main(String[] a){System.out.println(1);} }' }],
    tests: [{ id: 't1', type: 'console', visibility: 'public', weight: 1, required: true, input: '', expectedOutput: '1\n' },
      { id: 't2', type: 'console', visibility: 'private', weight: 1, required: true, input: '', expectedOutput: 'private-secret' }] }] });
  const store = new WorkspaceStore(filename, { create: true }); store.save(w, 0); store.close();
  const handlers = new Map(), callbacks = new Map();
  registerPreviewHandlers({ handle: (name, handler) => handlers.set(name, handler) }, { getFilename: () => filename }, () => ({}), () => ({ webContents: { id: 42 }, on: (name, fn) => callbacks.set(name, fn) }));
  await handlers.get('workspace:preview')({ sender: { getOwnerBrowserWindow: () => null } }, { problemId: 'p' });
  const event = { sender: { id: 42 } };
  assert.equal(handlers.get('preview:info')(event).preview, true);
  const session = handlers.get('preview:open')(event); assert.equal(JSON.stringify(session).includes('private-secret'), false);
  const result = await handlers.get('preview:check')(event, { problemId: 'p' }); assert.equal(result.result.passed, true); assert.equal(result.session.progress.p.used, 1);
  const reopened = new WorkspaceStore(filename); assert.equal(reopened.history().length, 1); reopened.close();
  assert.throws(() => handlers.get('preview:info')({ sender: { id: 43 } }), /미리보기/);
  callbacks.get('closed')(); assert.throws(() => handlers.get('preview:info')(event), /미리보기/);
});

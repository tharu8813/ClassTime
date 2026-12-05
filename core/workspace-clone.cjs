'use strict';
// Clone authored lesson content, never the original database or its student records.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WorkspaceStore, openWorkspace } = require('./workspace-store.cjs');
const { normalizeWorkspace } = require('./workspace.cjs');

async function cloneWorkspace(source, destination, { workspaceId, revision } = {}) {
  if (!Number.isSafeInteger(revision) || revision < 1 || typeof workspaceId !== 'string') throw new Error('복제할 저장본 정보가 올바르지 않습니다.');
  const current = openWorkspace(source);
  if (current.workspace.id !== workspaceId || current.revision !== revision) throw new Error('워크스페이스가 변경되었습니다. 다시 저장하고 복제하세요.');
  const suffix = ' (복제)';
  const workspace = normalizeWorkspace({ ...current.workspace, id: randomUUID(),
    title: current.workspace.title.slice(0, 150 - suffix.length) + suffix });
  // New database: no submissions, student identities, verification history, deployment records,
  // recovery keys, or old revisions. Nested authored IDs remain scoped to the new workspace.
  const dir = await fs.mkdtemp(path.join(path.dirname(path.resolve(destination)), '.classtime-clone-'));
  try {
    const staged = path.join(dir, 'clone.classworkspace');
    const store = new WorkspaceStore(staged, { create: true });
    try { store.save(workspace, 0, 'create'); store.validateIntegrity(); }
    finally { store.close(); }
    const handle = await fs.open(staged, 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
    // Publish without ever replacing a user's existing file.
    await fs.link(staged, destination);
    return destination;
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
module.exports = { cloneWorkspace };

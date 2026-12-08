'use strict';
// Conflict detection comparison and safe resolution strategies (docs/backend/OFFLINE_SYNC.md 6).
// Never overwrites the local .classworkspace automatically.
const { WorkspaceStore } = require('../../../core/workspace-store.cjs');
const { workspaceBackupDirectory } = require('../../../core/workspace-files.cjs');
const { canonicalJson } = require('./mapper.cjs');

const CONFLICT_STRATEGIES = Object.freeze([
  'keep_local_save_remote_copy',
  'replace_local_with_remote',
  'force_push_local_over_remote',
  'save_local_copy_and_pull'
]);

function indexProblems(workspace) {
  const map = new Map();
  for (const lesson of workspace?.lessons || []) {
    for (const problem of lesson.problems || []) {
      map.set(problem.id, { lessonId: lesson.id, lessonTitle: lesson.title, problem });
    }
  }
  return map;
}

function compareWorkspaces({ baseWorkspace = null, localWorkspace, remoteWorkspace, meta = {} } = {}) {
  const localProblems = indexProblems(localWorkspace);
  const remoteProblems = indexProblems(remoteWorkspace);
  const baseProblems = baseWorkspace ? indexProblems(baseWorkspace) : new Map();

  const items = [];
  if (localWorkspace?.title !== remoteWorkspace?.title ||
      canonicalJson(localWorkspace?.settings || {}) !== canonicalJson(remoteWorkspace?.settings || {})) {
    items.push({ kind: 'workspace', id: localWorkspace?.id || remoteWorkspace?.id, title: remoteWorkspace?.title || localWorkspace?.title || '', status: 'modified_both' });
  }

  const allIds = new Set([...localProblems.keys(), ...remoteProblems.keys()]);
  for (const id of allIds) {
    const localEntry = localProblems.get(id);
    const remoteEntry = remoteProblems.get(id);
    const baseEntry = baseProblems.get(id);

    if (localEntry && !remoteEntry) {
      items.push({ kind: 'problem', id, title: localEntry.problem.title, lessonTitle: localEntry.lessonTitle, status: baseEntry ? 'deleted_remote' : 'added_local' });
    } else if (!localEntry && remoteEntry) {
      items.push({ kind: 'problem', id, title: remoteEntry.problem.title, lessonTitle: remoteEntry.lessonTitle, status: baseEntry ? 'deleted_local' : 'added_remote' });
    } else if (localEntry && remoteEntry) {
      const localJson = canonicalJson(localEntry.problem);
      const remoteJson = canonicalJson(remoteEntry.problem);
      if (localJson !== remoteJson) {
        const baseJson = baseEntry ? canonicalJson(baseEntry.problem) : null;
        let status = 'modified_both';
        if (baseJson !== null) {
          if (localJson === baseJson) status = 'modified_remote';
          else if (remoteJson === baseJson) status = 'modified_local';
        }
        items.push({ kind: 'problem', id, title: localEntry.problem.title, lessonTitle: localEntry.lessonTitle, status });
      }
    }
  }

  return {
    cloudWorkspaceId: meta.cloudWorkspaceId || null,
    localRevision: meta.localRevision ?? null,
    baseDraftRevision: meta.baseDraftRevision ?? null,
    remoteDraftRevision: meta.remoteDraftRevision ?? null,
    remoteEtag: meta.remoteEtag ?? null,
    detectedAt: meta.detectedAt || new Date().toISOString(),
    summary: {
      totalDifferences: items.length,
      modifiedBoth: items.filter(i => i.status === 'modified_both').length,
      localOnly: items.filter(i => i.status === 'added_local' || i.status === 'modified_local').length,
      remoteOnly: items.filter(i => i.status === 'added_remote' || i.status === 'modified_remote').length
    },
    items
  };
}

function createCopyFile(targetPath, workspace) {
  const store = new WorkspaceStore(targetPath, { create: true });
  try {
    return store.save(workspace, 0, 'cloud-copy');
  } finally { store.close(); }
}

function applyRemoteToLocal({ filename, remoteWorkspace, expectedRevision, backupDir, cloudLink }) {
  let backupPath = null;
  const store = new WorkspaceStore(filename, { readOnly: false });
  try {
    // Always create a verified local backup BEFORE applying remote changes.
    backupPath = store.backup(backupDir, { automatic: true });
    const saved = store.save(remoteWorkspace, expectedRevision, 'cloud-pull');
    const updatedLink = cloudLink ? store.setCloudLink({ ...cloudLink, lastSyncedDigest: store.db.prepare('SELECT digest FROM revisions WHERE revision = ?').get(saved.revision).digest }) : null;
    return { saved, backupPath, cloudLink: updatedLink };
  } finally { store.close(); }
}

function resolveConflictLocally({ strategy, filename, localWorkspace, remoteWorkspace, expectedRevision, userData = null, copyTargetPath = null, cloudLink = null }) {
  if (!CONFLICT_STRATEGIES.includes(strategy)) {
    throw new Error('지원하지 않는 충돌 해결 방식입니다.');
  }
  const backupDir = workspaceBackupDirectory(filename, userData);

  if (strategy === 'keep_local_save_remote_copy') {
    if (!copyTargetPath) throw new Error('원격 사본을 저장할 경로가 필요합니다.');
    const copy = createCopyFile(copyTargetPath, remoteWorkspace);
    return { strategy, localChanged: false, copyPath: copyTargetPath, copyRevision: copy.revision };
  }

  if (strategy === 'replace_local_with_remote') {
    const applied = applyRemoteToLocal({ filename, remoteWorkspace, expectedRevision, backupDir, cloudLink });
    return { strategy, localChanged: true, ...applied };
  }

  if (strategy === 'save_local_copy_and_pull') {
    if (!copyTargetPath) throw new Error('로컬 사본을 저장할 경로가 필요합니다.');
    const localCopy = createCopyFile(copyTargetPath, localWorkspace);
    const applied = applyRemoteToLocal({ filename, remoteWorkspace, expectedRevision, backupDir, cloudLink });
    return { strategy, localChanged: true, localCopyPath: copyTargetPath, localCopyRevision: localCopy.revision, ...applied };
  }

  // force_push_local_over_remote is executed by the sync engine against remoteDraftRevision.
  return { strategy, localChanged: false, needsRemotePush: true };
}

module.exports = { CONFLICT_STRATEGIES, compareWorkspaces, resolveConflictLocally };

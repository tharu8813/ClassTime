'use strict';
// A student picks the wrong file: the message names what it is and which file to choose instead.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readLesson } = require('../electron/learning-ipc.cjs');
const { createSubmission } = require('../core/submission.cjs');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');
const { newSession } = require('../core/learning.cjs');

test('수업 파일 대신 제출 파일이나 손상된 파일을 고르면 무엇을 골라야 하는지 안내한다', async () => {
  const w = createWorkspace('수업');
  const session = newSession({ id: 's', name: '학생', className: '1', number: '1' }, normalizeWorkspace(w),
    { id: 'd', contentHash: 'a'.repeat(64), metadata: { workspaceId: w.id, contentVersion: 1 } });
  const created = await createSubmission(session);
  await assert.rejects(readLesson(created.buffer || created), /제출 파일\(\.classresult\)입니다\..*\.classtime/);
  await assert.rejects(readLesson(Buffer.from('not a lesson')), /^Error: 수업 파일이 아니거나 손상된 파일입니다\./);
});

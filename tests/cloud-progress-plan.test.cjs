'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../src/shared/cloud-progress-plan.mjs');
const ids = list => list.map(item => item.problemId);

describe('planCloudProgress', () => {
  it('applies a cloud-only change without asking the student', async () => {
    const { planCloudProgress } = await load();
    const plan = planCloudProgress([{ problemId: 'p1', remoteNewer: true, hasConflict: false, needsUpload: false }]);
    assert.deepEqual(ids(plan.fastForward), ['p1']);
    assert.deepEqual(plan.conflicts, []);
  });

  it('asks only when both sides changed or a conflict is already recorded', async () => {
    const { planCloudProgress } = await load();
    const plan = planCloudProgress([
      { problemId: 'both', remoteNewer: true, hasConflict: true },
      { problemId: 'recorded', remoteNewer: false, hasConflict: true },
      { problemId: 'known', remoteNewer: true, hasConflict: false }
    ], { knownConflicts: new Set(['known']) });
    assert.deepEqual(ids(plan.conflicts), ['both', 'recorded', 'known']);
    assert.deepEqual(plan.fastForward, []);
  });

  it('turns a cloud-only change into a choice when the student edited it during the check', async () => {
    const { planCloudProgress } = await load();
    const plan = planCloudProgress([{ problemId: 'p1', remoteNewer: true, hasConflict: false }], { editedSince: new Set(['p1']) });
    assert.deepEqual(ids(plan.conflicts), ['p1']);
    assert.deepEqual(plan.fastForward, []);
  });

  it('re-uploads only local-only changes and ignores up-to-date problems', async () => {
    const { planCloudProgress } = await load();
    const plan = planCloudProgress([
      { problemId: 'local', remoteNewer: false, hasConflict: false, needsUpload: true },
      { problemId: 'same', remoteNewer: false, hasConflict: false, needsUpload: false },
      null,
      { remoteNewer: true }
    ]);
    assert.deepEqual(ids(plan.recover), ['local']);
    assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.fastForward, []);
  });
});

describe('student workspace progress sync wiring', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/student-workspace.mjs'), 'utf8');
  it('no longer treats remoteNewer by itself as a conflict', () => {
    assert.ok(!source.includes('item.hasConflict || item.remoteNewer'));
    assert.ok(source.includes('planCloudProgress(res.items'));
  });
  it('applies cloud-only changes through the backed-up use-cloud path and reports it once', () => {
    assert.ok(source.includes("resolveOneCloudConflict(enrollmentId, item.problemId, 'use-cloud')"));
    assert.ok(source.includes('이 PC의 이전 답안은 백업했습니다.'));
  });
  it('records edits made while the progress check runs', () => {
    assert.ok(source.includes('cloudEditedProblems.add(selected)'));
    assert.ok(source.includes('cloudEditedProblems.clear()'));
  });
});

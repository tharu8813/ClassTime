import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationView, createTeacherPreview } from '../assets/js/teacher-preview.mjs';
import { createMockAuth } from '../assets/js/mock-auth.mjs';

const id = 'd1000000-0000-4000-8000-000000000001';
test('teacher application statuses use strict server-shaped data', () => {
  assert.equal(applicationView({ status: 'none' }).canApply, true);
  for (const status of ['pending', 'rejected', 'withdrawn']) {
    const view = applicationView({ status, id, teacherStatus: null });
    assert.equal(view.state, status);
    assert.equal(view.canApply, status !== 'pending');
  }
  for (const teacherStatus of ['active', 'suspended', 'revoked']) {
    const view = applicationView({ status: 'approved', id, teacherStatus });
    assert.equal(view.state, teacherStatus);
    assert.equal(view.canApply, false);
  }
  for (const row of [null, [], {}, { status: 'approved', id }, { status: 'approved', id: 'bad', teacherStatus: 'active' },
    { status: 'pending', id, teacherStatus: 'active' }, { status: 'none', teacherStatus: 'active' }, { roles: ['teacher'] }]) {
    assert.equal(applicationView(row).state, 'unavailable');
    assert.equal(applicationView(row).canApply, false);
  }
});
test('mock-only application requires session and denies duplicate/past approval requests', async () => {
  const auth = createMockAuth({ delayMs: 0 });
  const api = createTeacherPreview({ mode: 'mock', auth });
  assert.equal(api.getStatus().ok, false);
  assert.equal(api.request().ok, false);
  assert.equal(api.simulate('active').ok, false);
  assert.equal((await auth.signInWithPassword({ email: 'unconfirmed@example.invalid' })).ok, false);
  assert.equal(api.request().ok, false);
  await auth.signInWithPassword({ email: 'teacher@example.invalid' });
  assert.equal(api.getStatus().data.status, 'none');
  assert.equal(api.request().data.status, 'pending');
  assert.equal(api.request().ok, false);
  assert.equal(api.simulate('rejected').ok, true);
  assert.equal(api.request().ok, true);
  for (const state of ['active','suspended','revoked']) {
    assert.equal(api.simulate(state).ok, true);
    assert.equal(api.request().ok, false);
  }
  await auth.signOut();
  api.clear();
  assert.equal(api.getStatus().ok, false);
  await auth.signInWithPassword({ email: 'another@example.invalid' });
  assert.equal(api.getStatus().data.status, 'none');
});
test('live and invalid modes never activate mock or real teacher requests', () => {
  for (const mode of ['live', 'invalid', undefined]) {
    const api = createTeacherPreview({ mode, auth: { kind: 'mock', hasSession: () => { throw Error('must not call'); } } });
    assert.equal(api.getStatus().ok, false);
    assert.equal(api.request().ok, false);
    assert.equal(api.simulate('active').ok, false);
  }
});

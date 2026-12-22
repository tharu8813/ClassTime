'use strict';
// Phase 5B: ClassTime Editor online publish UI/UX, 6-digit join code, enrollment, and plan limit tests.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createWorkspace, normalizeWorkspace } = require('../core/workspace.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };

class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.isConnected = true;
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.open = false;
    this.inert = false;
    this.className = '';
    const classes = new Set();
    this.classList = {
      add: (...names) => { for (const n of names) if (n) classes.add(n); this.className = [...classes].join(' '); },
      remove: (...names) => { for (const n of names) classes.delete(n); this.className = [...classes].join(' '); },
      toggle: (n, on) => { const next = on === undefined ? !classes.has(n) : !!on; if (next) classes.add(n); else classes.delete(n); this.className = [...classes].join(' '); return next; },
      contains: n => classes.has(n)
    };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (!node || typeof node === 'string') continue;
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node);
      node.parentElement = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  get firstChild() { return this.children[0] || null; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  select() {}
  remove() {
    this.isConnected = false;
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this);
  }
  all(pred) { return [...(pred(this) ? [this] : []), ...this.children.flatMap(c => c.all(pred))]; }
  find(pred) { return this.all(pred)[0]; }
  text() { return [this.textContent, ...this.children.map(c => c.text())].join(' '); }
}

function installDom(t, invoke) {
  const original = { window: global.window, document: global.document, confirm: global.confirm };
  const savedTimeout = global.setTimeout;
  t.after(() => { Object.assign(global, original); global.setTimeout = savedTimeout; });
  global.setTimeout = (fn, ms) => { const timer = savedTimeout(fn, ms); timer.unref?.(); return timer; };

  const publishListeners = [];
  const body = new Element('body');
  global.document = {
    body,
    documentElement: new Element('html'),
    activeElement: null,
    createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    getElementById: () => body
  };
  global.confirm = () => true;
  global.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    close: () => {},
    classTime: {
      invoke,
      onCloudPublishEvent: cb => { publishListeners.push(cb); return () => {}; }
    }
  };
  return {
    body,
    emitPublish: payload => { for (const cb of publishListeners) cb(payload); }
  };
}

test('describePublishStatus, describePublishError 및 describeEnrollmentStatus 한국어 포맷 검증', async () => {
  const { describePublishStatus, describePublishError, describeEnrollmentStatus } = await import('../src/shared/cloud-publish-client.mjs');

  assert.equal(describePublishStatus(null).label, '미게시');
  assert.equal(describePublishStatus({ isLive: true, hasUnpublishedChanges: false }).label, '게시 중');
  assert.equal(describePublishStatus({ isLive: true, hasUnpublishedChanges: true }).label, '게시 중 · 수정 내용 반영 전');
  assert.equal(describePublishStatus({ isLive: false, status: 'offline', snapshotId: 's1' }).label, '게시 중지');
  assert.equal(describePublishStatus({ isLive: false, status: 'scheduled' }).label, '예약 게시');

  for (const issue of ['published_workspace_limit', 'student_limit', 'plan_required', 'read_only_account']) {
    const info = describePublishError({ code: issue === 'plan_required' ? 'plan_required' : 'limit_exceeded', issue });
    assert.equal(info.isPlanLimit, true);
    assert.ok(info.message.length > 10);
    assert.doesNotMatch(`${info.title} ${info.message}`, /요금제|업그레이드|Pro|구독/);
  }

  assert.equal(describeEnrollmentStatus('pending').label, '승인 대기');
  assert.equal(describeEnrollmentStatus('active').label, '참여 중');
  assert.equal(describeEnrollmentStatus('rejected').label, '거절됨');
  assert.equal(describeEnrollmentStatus('blocked').label, '차단됨');
});

test('openCloudPublishDialog 게시, 6자리 코드 1회 표시·복사, 수강생 승인 및 플랜 제한 안내', async t => {
  const ws = normalizeWorkspace({
    ...createWorkspace('파이썬 기초'),
    lessons: [{
      id: crypto.randomUUID(),
      title: '1교시',
      problems: [{
        id: crypto.randomUUID(),
        title: '문제 1',
        type: 'console',
        points: 100,
        description: '설명',
        files: [{ id: crypto.randomUUID(), path: 'main.py', content: 'print(1)', readOnly: false }],
        tests: [{ id: 't1', type: 'console', officialOnly: false, weight: 1, required: true, input: '', expectedOutput: '1' }]
      }]
    }]
  });
  const probId = ws.lessons[0].problems[0].id;
  const calls = [];
  const copied = [];
  let publication = {
    workspaceId: '11111111-1111-4111-8111-111111111111',
    status: 'offline',
    snapshotId: null,
    isLive: false,
    approvalRequired: false,
    joinEnabled: true,
    activeStudents: 0,
    pendingStudents: 1,
    studentLimit: 30,
    currentDraftRevision: 2,
    publishedDraftRevision: null,
    hasUnpublishedChanges: true,
    activeJoinCode: null
  };
  let selectedIds = [], revision = 1, selectionError = null, failWrite = false;
  let enrollments = [
    { id: '22222222-2222-4222-8222-222222222222', displayName: '이학생', status: 'pending', requestedAt: '2026-12-09T01:00:00Z' }
  ];

  const dom = installDom(t, async (channel, payload) => {
    calls.push({ channel, payload });
    if (channel === 'window:confirm') return true;
    if (channel === 'cloud:publish-status') return { ok: true, publication };
    if (channel === 'cloud:publish-validate') {
      return { ok: true, valid: true, issues: [], summary: { lessonsCount: 1, problemsCount: 1, hiddenTestsCount: 0 } };
    }
    if (channel === 'cloud:publish-lesson-selection') {
      if (selectionError) return { ok: false, error: selectionError };
      return { ok: true, selection: { workspaceId: publication.workspaceId, localIds: selectedIds, missingCloudIds: [],
        complete: true, draftRevision: 2, localRevision: 1, settingsRevision: revision } };
    }
    if (channel === 'cloud:publish-local-selection') {
      if (failWrite) return { ok: false, error: { code: 'revision_conflict' } };
      selectedIds = payload.localLessonIds;
      revision += 1;
      publication = { ...publication, status: 'published', isLive: true, snapshotId: 'snap-1', publishedDraftRevision: 2, hasUnpublishedChanges: false };
      return { ok: true, publication };
    }
    if (channel === 'cloud:publish-publish') throw Error('unsafe full-draft fallback');
    if (channel === 'cloud:publish-join-code-issue') {
      publication = { ...publication, activeJoinCode: { hasActiveCode: true, joinCodeId: 'jc-1', createdAt: '2026-12-09T01:05:00Z', expiresAt: null } };
      return { ok: true, joinCode: { id: 'jc-1', code: '482913', expiresAt: null, createdAt: '2026-12-09T01:05:00Z' } };
    }
    if (channel === 'cloud:publish-settings') {
      publication = { ...publication, joinEnabled: payload.joinEnabled };
      return { ok: true, publication };
    }
    if (channel === 'cloud:publish-enrollments') return { ok: true, items: enrollments };
    if (channel === 'cloud:publish-enrollment-update') {
      enrollments = enrollments.map(e => e.id === payload.enrollmentId ? { ...e, status: payload.status } : e);
      return { ok: true, enrollment: enrollments[0] };
    }
    if (channel === 'cloud:publish-visibility-set') return { ok: true, visibility: { enrollmentId: payload.enrollmentId, problemId: payload.problemId, visible: payload.visible } };
    if (channel === 'cloud:publish-deadline-set') return { ok: true, deadline: { problemId: payload.problemId, dueAt: payload.dueAt } };
    if (channel === 'cloud:publish-snapshots') return { ok: true, items: [{ id: 'snap-1', versionNumber: 1, sourceDraftRevision: 2, sealedAt: '2026-12-09T01:02:00Z' }] };
    return { ok: true };
  });

  const { createCloudPublishClient } = await import('../src/shared/cloud-publish-client.mjs');
  const { openCloudPublishDialog } = await import('../src/shared/cloud-publish-ui.mjs');

  const client = createCloudPublishClient();
  const dialogPromise = openCloudPublishDialog({
    client,
    cloudWorkspaceId: publication.workspaceId,
    workspace: ws,
    clipboardWrite: async text => { copied.push(text); }
  });
  await flush();

  const dialog = dom.body.find(node => node.tag === 'dialog');
  assert.ok(dialog);
  assert.ok(dialog.text().includes('게시 가능 · 문제 없음'));

  const publishButton = () => dialog.find(n => n.tag === 'button' && n.textContent === '선택 수업 게시');
  const lessonCheck = () => dialog.find(n => n.tag === 'input' && n.getAttribute('data-publish-lesson-id') === ws.lessons[0].id);
  assert.equal(lessonCheck().checked, false, 'first publication never defaults to all lessons');
  assert.equal(publishButton().disabled, true);
  lessonCheck().checked = true;
  lessonCheck().dispatchEvent(new Event('change'));
  assert.equal(publishButton().disabled, false);
  publishButton().dispatchEvent(new Event('click'));
  await flush();
  assert.deepEqual(calls.find(c => c.channel === 'cloud:publish-local-selection').payload, {
    cloudWorkspaceId: publication.workspaceId, localLessonIds: [ws.lessons[0].id],
    expectedDraftRevision: 2, expectedLocalRevision: 1, expectedSettingsRevision: 1
  });
  assert.ok(dialog.text().includes('게시 중'));
  assert.equal(lessonCheck().checked, true, 'published selection is restored after success');
  failWrite = true;
  publishButton().dispatchEvent(new Event('click'));
  await flush();
  assert.equal(calls.filter(c => c.channel === 'cloud:publish-local-selection').length, 2);
  assert.ok(dialog.text().includes('게시 기준이 변경됨'));
  assert.equal(publishButton(), undefined, 'failed write requires explicit refresh');
  selectionError = { code: 'not_found' };
  dialog.find(n => n.tag === 'button' && n.textContent === '게시 목록 새로고침').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(publishButton(), undefined, 'failed read does not expose full-draft fallback');
  assert.equal(calls.filter(c => c.channel === 'cloud:publish-publish').length, 0);
  failWrite = false;
  selectionError = null;
  dialog.find(n => n.tag === 'button' && n.textContent === '게시 목록 새로고침').dispatchEvent(new Event('click'));
  await flush();
  assert.equal(lessonCheck().checked, true);

  // Switch to 입장 코드 tab, issue & copy 6-digit code
  const codeTab = dialog.find(n => n.tag === 'button' && n.textContent === '입장 코드');
  codeTab.dispatchEvent(new Event('click'));
  await flush();
  const issueBtn = dialog.find(n => n.tag === 'button' && n.textContent === '입장 코드 만들기');
  // Approval is a fixed rule: it is stated, never offered as a switch, and always sent as true.
  assert.ok(dialog.text().includes('교사 승인 필수'));
  const switches = () => dialog.all(n => n.tag === 'input' && n.type === 'checkbox');
  assert.equal(switches().length, 1, 'only 새 학생 받기 can be changed');
  switches()[0].checked = false;
  switches()[0].dispatchEvent(new Event('change'));
  await flush();
  assert.deepEqual(calls.find(c => c.channel === 'cloud:publish-settings').payload, {
    cloudWorkspaceId: publication.workspaceId, approvalRequired: true, joinEnabled: false, scheduledStartAt: null, scheduledEndAt: null
  });
  issueBtn.dispatchEvent(new Event('click'));
  await flush();
  assert.ok(dialog.text().includes('482913'));
  const copyBtn = dialog.find(n => n.tag === 'button' && n.textContent === '코드 복사');
  copyBtn.dispatchEvent(new Event('click'));
  await flush();
  assert.deepEqual(copied, ['482913']);

  // Switch to 학생 tab and approve
  const enrTab = dialog.find(n => n.tag === 'button' && n.getAttribute('role') === 'tab' && n.textContent.startsWith('참여 학생'));
  enrTab.dispatchEvent(new Event('click'));
  await flush();
  assert.ok(dialog.text().includes('이학생'));
  assert.ok(!dialog.text().includes('482913'), 'the one-time code is gone after leaving its tab');
  const approveBtn = dialog.find(n => n.tag === 'button' && n.textContent === '승인');
  approveBtn.dispatchEvent(new Event('click'));
  await flush();
  assert.ok(calls.some(c => c.channel === 'cloud:publish-enrollment-update' && c.payload.status === 'active'));

  // Toggle visibility
  const visOpenBtn = dialog.find(n => n.tag === 'button' && n.textContent === '문제별 공개 설정');
  visOpenBtn.dispatchEvent(new Event('click'));
  await flush();
  const choices = () => dialog.all(n => n.tag === 'button' && ['공개', '숨김'].includes(n.textContent));
  assert.deepEqual(choices().map(n => n.getAttribute('aria-pressed')), ['false', 'false'], 'a value the server did not report is not shown as set');
  const hideBtn = choices().find(n => n.textContent === '숨김');
  hideBtn.dispatchEvent(new Event('click'));
  await flush();
  assert.ok(calls.some(c => c.channel === 'cloud:publish-visibility-set' && c.payload.problemId === probId && c.payload.visible === false));
  assert.deepEqual(choices().map(n => n.getAttribute('aria-pressed')), ['false', 'true']);

  // Deadlines: one value for every problem, after a confirmation
  dialog.find(n => n.tag === 'button' && n.textContent === '마감').dispatchEvent(new Event('click'));
  await flush();
  const bulk = () => dialog.find(n => n.tag === 'button' && n.textContent === '마감 정하기');
  assert.equal(bulk().disabled, true, 'no date, nothing to apply');
  const bulkInput = dialog.find(n => n.getAttribute('aria-label') === '한 번에 정할 마감 시각');
  bulkInput.value = '2099-01-02T03:04';
  bulkInput.dispatchEvent(new Event('input'));
  bulk().dispatchEvent(new Event('click'));
  await flush(12);
  assert.deepEqual(calls.filter(c => c.channel === 'cloud:publish-deadline-set').map(c => c.payload), [
    { cloudWorkspaceId: publication.workspaceId, problemId: probId, dueAt: new Date('2099-01-02T03:04').toISOString() }]);

  // Close dialog
  const closeBtn = dialog.find(n => n.tag === 'button' && n.textContent === '닫기');
  closeBtn.dispatchEvent(new Event('click'));
  await dialogPromise;
});

test('대기 학생 모두 승인: 모든 쪽을 읽고 승인하며 오류가 나면 멈춘다', async t => {
  const W = '11111111-1111-4111-8111-111111111111';
  const approved = [];
  let failAt = null;
  const pages = { '': { items: ['a', 'b'].map(id => ({ id, displayName: id, status: 'pending' })), page: { nextCursor: 'next' } },
    next: { items: [{ id: 'c', displayName: 'c', status: 'pending' }], page: { nextCursor: null } } };
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'window:confirm') return true;
    if (channel === 'cloud:publish-status') return { ok: true, publication: { workspaceId: W, status: 'published', isLive: true, pendingStudents: 3, activeStudents: 0 } };
    if (channel === 'cloud:publish-enrollments') return { ok: true, ...pages[payload.cursor || ''] };
    if (channel === 'cloud:publish-enrollment-update') {
      if (payload.enrollmentId === failAt) return { ok: false, error: { code: 'limit_exceeded', issue: 'student_limit' } };
      approved.push(payload.enrollmentId);
      return { ok: true };
    }
    return { ok: false, error: { code: 'not_found' } };
  });
  const { createCloudPublishClient } = await import('../src/shared/cloud-publish-client.mjs');
  const { openCloudPublishDialog } = await import('../src/shared/cloud-publish-ui.mjs');
  const done = openCloudPublishDialog({ client: createCloudPublishClient(), cloudWorkspaceId: W, initialTab: 'enrollments' });
  await flush();
  const dialog = dom.body.find(n => n.tag === 'dialog');
  const press = async label => { dialog.find(n => n.tag === 'button' && n.textContent === label).dispatchEvent(new Event('click')); await flush(20); };
  await press('모두 승인');
  assert.deepEqual(approved, ['a', 'b', 'c']);
  approved.length = 0;
  failAt = 'b';
  await press('모두 승인');
  assert.deepEqual(approved, ['a'], 'stops at the first refusal');
  assert.ok(dialog.text().includes('3명 중 1명을 승인하고 멈췄습니다'));
  await press('닫기');
  await done;
});

test('강의 운영 페이지 모드: 창 안에 그리고, 맡은 탭만 보이며, 다른 탭 링크는 해당 페이지로 넘긴다', async t => {
  const publication = { workspaceId: '11111111-1111-4111-8111-111111111111', status: 'offline', isLive: false, joinEnabled: true,
    activeStudents: 0, pendingStudents: 2, studentLimit: 30, hasUnpublishedChanges: false, activeJoinCode: null };
  const dom = installDom(t, async channel => {
    if (channel === 'cloud:publish-status') return { ok: true, publication };
    if (channel === 'cloud:publish-validate') return { ok: true, valid: true, issues: [], summary: { lessonsCount: 0, problemsCount: 0, hiddenTestsCount: 0 } };
    if (channel === 'cloud:publish-enrollments') return { ok: true, items: [] };
    return { ok: true };
  });
  const { createCloudPublishClient } = await import('../src/shared/cloud-publish-client.mjs');
  const { openCloudPublishDialog } = await import('../src/shared/cloud-publish-ui.mjs');
  const host = new Element('div');
  const navigated = [];
  let controller = null;
  const done = openCloudPublishDialog({ client: createCloudPublishClient(), cloudWorkspaceId: publication.workspaceId,
    host, tabs: ['enrollments', 'join-code'], title: '학생', onNavigate: tab => navigated.push(tab), onController: c => { controller = c; } });
  await flush();
  assert.equal(dom.body.find(node => node.tag === 'dialog'), undefined, 'no modal dialog in page mode');
  const page = host.find(node => node.tag === 'section' && node.className.includes('online-page'));
  assert.ok(page);
  assert.ok(page.find(node => node.tag === 'h2' && node.textContent === '학생'));
  const tabs = page.all(node => node.getAttribute('role') === 'tab').map(node => node.textContent);
  assert.deepEqual(tabs, ['참여 학생 (2명 대기)', '입장 코드'], 'the tab a page opens on comes first');
  assert.equal(page.find(node => node.tag === 'button' && node.textContent === '닫기'), undefined, 'a page has no close button');
  // 참여 학생 shows 입장 코드 link in the empty state; 게시 belongs to another page.
  const goPublish = page.find(node => node.tag === 'button' && node.textContent === '게시하러 가기');
  if (goPublish) { goPublish.dispatchEvent(new Event('click')); await flush(); assert.deepEqual(navigated, ['publish']); }
  assert.ok(controller);
  controller.dispose();
  await done;
  assert.equal(host.children.length, 0, 'disposing removes the page');
});

test('강의 운영 페이지를 다시 열면 배지를 갱신하고, 쓰던 예약 시각은 남기며, 한 번 보인 입장 코드는 숨긴다', async t => {
  const W = '11111111-1111-4111-8111-111111111111';
  let publication = { workspaceId: W, status: 'published', isLive: true, joinEnabled: true, activeStudents: 0, pendingStudents: 0,
    studentLimit: 30, hasUnpublishedChanges: false, activeJoinCode: null };
  installDom(t, async channel => {
    if (channel === 'cloud:publish-status') return { ok: true, publication };
    if (channel === 'cloud:publish-validate') return { ok: true, valid: true, issues: [], summary: {} };
    if (channel === 'cloud:publish-lesson-selection') return { ok: false, error: { code: 'not_found' } };
    if (channel === 'cloud:publish-join-code-issue') {
      publication = { ...publication, activeJoinCode: { hasActiveCode: true, joinCodeId: 'jc-1', createdAt: '2026-12-22T01:00:00Z', expiresAt: null } };
      return { ok: true, joinCode: { id: 'jc-1', code: '482913' } };
    }
    return { ok: true };
  });
  const { createCloudPublishClient } = await import('../src/shared/cloud-publish-client.mjs');
  const { openCloudPublishDialog } = await import('../src/shared/cloud-publish-ui.mjs');
  const client = createCloudPublishClient();

  // 게시 page: a status read on revisit reaches the left-menu badges.
  const updates = [];
  let ctl = null;
  const host = new Element('div');
  const done = openCloudPublishDialog({ client, cloudWorkspaceId: W, host, tabs: ['publish', 'deadlines'], title: '게시',
    onUpdated: pub => updates.push(pub.pendingStudents), onController: c => { ctl = c; } });
  await flush(20);
  assert.equal(updates.length, 1, 'the first read is reported');
  publication = { ...publication, pendingStudents: 4 };
  ctl.setVisible(false); ctl.setVisible(true);
  await flush(20);
  assert.deepEqual(updates, [0, 4], 'shown again: the new count reaches the badges');

  // 예약 게시: typed but not saved survives the redraw of the next status read.
  const start = () => host.find(n => n.tag === 'input' && n.getAttribute('data-focus-key') === 'schedule-start');
  start().value = '2027-01-05T09:00';
  start().dispatchEvent(new Event('input'));
  ctl.setVisible(false); ctl.setVisible(true);
  await flush(20);
  assert.equal(start().value, '2027-01-05T09:00');
  ctl.dispose();
  await done;

  // 학생 page: the one-time code is gone after the teacher leaves the page.
  const studentsHost = new Element('div');
  let studentsCtl = null;
  const students = openCloudPublishDialog({ client, cloudWorkspaceId: W, host: studentsHost, tabs: ['join-code', 'enrollments'], title: '학생',
    onController: c => { studentsCtl = c; } });
  await flush(20);
  studentsHost.find(n => n.tag === 'button' && n.textContent === '입장 코드 만들기').dispatchEvent(new Event('click'));
  await flush(20);
  assert.ok(studentsHost.text().includes('482913'));
  studentsCtl.setVisible(false);
  studentsCtl.setVisible(true);
  await flush(20);
  assert.ok(!studentsHost.text().includes('482913'), 'not shown again after leaving the page');
  assert.ok(studentsHost.text().includes('••••••'));
  studentsCtl.dispose();
  await students;
});

test('로그인 만료·권한 없음·요청 과다는 게시와 채점 모두 다음 행동을 알려 준다', async () => {
  const { describePublishError } = await import('../src/shared/cloud-publish-client.mjs');
  const { describeGradingError } = await import('../src/shared/cloud-grading-client.mjs');
  for (const code of ['session_expired', 'session_revoked', 'token_expired']) {
    assert.equal(describePublishError({ code, message: '로그인이 만료되었습니다.' }).title, '다시 로그인하세요', code);
    assert.equal(describeGradingError({ code }).title, '다시 로그인하세요', code);
  }
  assert.match(describePublishError({ code: 'forbidden', message: '이 작업을 할 권한이 없습니다.' }).message, /공동 관리 권한/);
  assert.equal(describePublishError({ code: 'rate_limited' }).title, '요청이 너무 많습니다');
  assert.equal(describeGradingError({ code: 'rate_limited' }).title, '요청이 너무 많습니다');
  // Issue-specific guidance still wins over the code.
  assert.equal(describePublishError({ code: 'forbidden', issue: 'read_only_account' }).title, '보기만 할 수 있는 계정입니다');
});

test('강의 운영을 게시 페이지로 열면 게시 상태를 한 번만 묻고, 다른 페이지로 열면 배지용으로 한 번 묻는다', async t => {
  const W = '11111111-1111-4111-8111-111111111111';
  const calls = [];
  const publication = { workspaceId: W, status: 'published', isLive: true, joinEnabled: true, pendingStudents: 2, activeJoinCode: null };
  installDom(t, async channel => {
    calls.push(channel);
    if (channel === 'cloud:publish-status') return { ok: true, publication };
    if (channel === 'cloud:publish-validate') return { ok: true, valid: true, issues: [], summary: {} };
    if (channel === 'cloud:grading-list-announcements') return { ok: true, items: [] };
    return { ok: false, error: { code: 'not_found' } };
  });
  global.window.classTime.onCloudGradingEvent = () => () => {};
  const { createCloudPublishClient } = await import('../src/shared/cloud-publish-client.mjs');
  const { createCloudGradingClient } = await import('../src/shared/cloud-grading-client.mjs');
  const { renderOnlineManage } = await import('../src/teacher-online-manage.mjs');
  const open = async activeView => {
    calls.length = 0;
    const reported = [];
    const controller = {};
    renderOnlineManage(new Element('div'), { ide: { settings: { activeView }, showView() {} }, controller,
      context: { cloudWorkspaceId: W, workspace: null, publication: null, publishClient: createCloudPublishClient(), gradingClient: createCloudGradingClient() },
      onPublication: pub => reported.push(pub.pendingStudents) });
    await flush(20);
    controller.dispose();
    return reported;
  };
  assert.deepEqual(await open('online-publish'), [2]);
  assert.equal(calls.filter(c => c === 'cloud:publish-status').length, 1);
  assert.deepEqual(await open('online-notices'), [2]);
  assert.equal(calls.filter(c => c === 'cloud:publish-status').length, 1);
});

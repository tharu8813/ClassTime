'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

describe('cloud learning renderer client helpers and student workspace integration', () => {
  it('shows immediate conflict feedback, blocks duplicate writes and permits deferral', async t => {
    const { openMultiConflictResolveDialog } = await import('../src/shared/cloud-learning-ui.mjs');
    class Element extends EventTarget {
      children = [];
      append(...nodes) { this.children.push(...nodes); }
      replaceChildren(...nodes) { this.children = nodes; }
      setAttribute(name, value) { this[name] = value; }
      showModal() { this.open = true; }
      remove() { this.open = false; }
      find(text) { return this.textContent === text ? this : this.children.map(n => n.find(text)).find(Boolean); }
    }
    const previous = global.document;
    t.after(() => { if (previous) global.document = previous; else delete global.document; });
    global.document = { body: new Element(), createElement: () => new Element() };
    let calls = 0, remaining;
    const wait = Promise.withResolvers();
    const dialog = openMultiConflictResolveDialog({
      conflicts: [{ problemId: 'p1' }, { problemId: 'p2' }],
      onResolveOne: () => { calls++; return wait.promise; },
      onClose: items => { remaining = items; }
    });
    const local = dialog.find('내 PC 코드 유지');
    local.dispatchEvent(new Event('click'));
    local.dispatchEvent(new Event('click'));
    await Promise.resolve();
    assert.equal(calls, 1);
    assert.ok(dialog.find('선택한 코드를 적용하는 중…'));
    assert.equal(dialog.find('나중에 결정').disabled, true);
    wait.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(dialog.find('남은 문제 1개'));
    dialog.find('나중에 결정').dispatchEvent(new Event('click'));
    await Promise.resolve();
    assert.deepEqual(remaining.map(item => item.problemId), ['p2']);
    assert.equal(dialog.open, false);
  });

  it('opens the comparison at once, shows only changed files side by side, and moves to the next problem', async t => {
    const { openMultiConflictResolveDialog } = await import('../src/shared/cloud-learning-ui.mjs');
    class Element extends EventTarget {
      children = [];
      append(...nodes) { this.children.push(...nodes); }
      replaceChildren(...nodes) { this.children = nodes; }
      setAttribute(name, value) { this[name] = value; }
      showModal() { this.open = true; }
      remove() { this.open = false; }
      all() { return [this, ...this.children.filter(n => typeof n === 'object').flatMap(n => n.all())]; }
      find(text) { return this.all().find(n => n.textContent === text); }
    }
    const previous = global.document;
    t.after(() => { if (previous) global.document = previous; else delete global.document; });
    global.document = { body: new Element(), createElement: tag => Object.assign(new Element(), { tag }) };
    const compared = [];
    const client = { compareConflict: async (_e, problemId) => {
      compared.push(problemId);
      return { ok: true, serverUpdatedAt: '2026-12-14T10:40:00Z', files: [
        { path: 'Main.java', status: 'modified', localContent: 'mine', cloudContent: 'theirs' },
        { path: 'Util.java', status: 'same', localContent: 'x', cloudContent: 'x' }] };
    } };
    const resolved = [];
    const dialog = openMultiConflictResolveDialog({
      conflicts: [{ problemId: 'p1', problemTitle: '첫 문제' }, { problemId: 'p2', problemTitle: '둘째 문제' }],
      client, enrollmentId: 'e1', onResolveOne: async (id, how) => { resolved.push([id, how]); }, onClose: () => {}
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(compared, ['p1'], 'the first problem is compared without pressing a button');
    const codes = dialog.all().filter(n => n.tag === 'pre').map(n => n.textContent);
    assert.deepEqual(codes, ['theirs', 'mine'], 'cloud on the left, this PC on the right');
    assert.ok(dialog.find('Main.java · 다름 · 같은 파일 1개는 생략했습니다'));
    dialog.find('온라인 코드 적용').dispatchEvent(new Event('click'));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(resolved, [['p1', 'use-cloud']]);
    assert.deepEqual(compared, ['p1', 'p2'], 'after a choice the next unresolved problem opens');
    assert.ok(dialog.all().some(n => n.tag === 'h3' && n.textContent === '둘째 문제'));
  });

  it('formats errors, autosave states, submission status, and filters hidden tests', async () => {
    const mod = await import('../src/shared/cloud-learning-client.mjs');

    assert.match(mod.formatLearningError({ issue: 'deadline_passed' }), /마감이 지났습니다/);
    assert.match(mod.formatLearningError({ issue: 'attempt_limit' }), /횟수를 모두/);
    assert.match(mod.formatLearningError({ code: 'network_unavailable' }), /이 PC에 보관했다가/);
    assert.match(mod.formatLearningError({ code: 'gone' }), /종료되었거나/);
    assert.match(mod.formatLearningError({ code: 'forbidden' }), /접근 권한/);
    assert.match(mod.formatLearningError({ code: 'upstream_unavailable' }), /일시적으로 원활하지/);
    assert.match(mod.formatLearningError({ code: 'rate_limited' }), /요청이 많아/);

    assert.deepEqual(mod.describeAutosaveState({ status: 'conflict' }), { label: '다른 PC와 답안이 다름', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'conflict', conflictCount: 3 }), { label: '다른 PC와 답안이 다름 (3문제)', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'offline' }), { label: '오프라인 · 이 PC에 저장됨', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'offline', pending: 2 }), { label: '오프라인 · 보낼 기록 2건', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'access_changed' }), { label: '강의 상태가 바뀜', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ pending: 2 }), { label: '보낼 기록 2건', tone: 'warn' });
    assert.deepEqual(mod.describeAutosaveState({ status: 'saved', draftRevision: 4 }), { label: '온라인에 저장됨', tone: 'success' });
    // A failed save says why, and that the answer is still on this PC.
    assert.equal(mod.describeAutosaveProblem({ status: 'error', code: 'quota_exceeded' }), '강의의 저장 공간이 가득 찼습니다. 선생님에게 알려 주세요. 작성한 내용은 이 PC에 그대로 남아 있습니다.');
    assert.match(mod.describeAutosaveProblem({ status: 'error', code: 'internal' }), /다시 저장.*이 PC에 그대로/);
    assert.equal(mod.describeAutosaveProblem({ status: 'access_changed', code: 'gone' }).match(/이 PC/g).length, 1);
    assert.equal(mod.describeAutosaveProblem({ status: 'saved' }), '');

    const client = mod.createCloudLearningClient({ invoke: async (ch, p) => ({ ok: true, ch, p }) });
    const cmpRes = await client.compareConflict('e1', 'p1');
    assert.equal(cmpRes.ch, 'cloud:learning-compare-conflict');

    assert.equal(mod.describeSubmissionProblem({ visible: false }).canSubmit, false);
    assert.equal(mod.describeSubmissionProblem({ visible: true, isPastDue: true, hasOpenResubmission: false }).canSubmit, false);
    assert.equal(mod.describeSubmissionProblem({ visible: true, isPastDue: true, hasOpenResubmission: true }).canSubmit, true);

    const filtered = mod.filterPublicTests([
      { testRef: 'pub', visibility: 'public' },
      { testRef: 'hid', visibility: 'hidden' }
    ]);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].testRef, 'pub');
  });

  it('online lesson header: one submit, notices visible, history and the file export under 더 보기', async t => {
    const { mountCloudLearningControls } = await import('../src/shared/cloud-learning-ui.mjs');
    const { mountOnlineLessonSyncControl } = await import('../src/shared/cloud-enrollment-ui.mjs');
    class Element extends EventTarget {
      children = []; attributes = {}; hidden = false; className = ''; textContent = '';
      constructor(tag) { super(); this.tag = tag; this.classList = { add: () => {}, remove: () => {}, toggle: () => {} }; }
      append(...nodes) { this.children.push(...nodes.filter(n => typeof n === 'object')); }
      replaceChildren(...nodes) { this.children = nodes; }
      get childNodes() { return this.children; }
      setAttribute(name, value) { this.attributes[name] = value; }
      remove() {}
      all() { return [this, ...this.children.flatMap(n => n.all ? n.all() : [])]; }
      label() { return [this.textContent, ...this.children.map(n => n.label ? n.label() : '')].join(''); }
    }
    const previous = global.document;
    t.after(() => { if (previous) global.document = previous; else delete global.document; });
    global.document = { body: new Element('body'), createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
    const bar = new Element('div');
    const fileExport = new Element('button'); fileExport.textContent = '제출 파일 만들기';
    mountOnlineLessonSyncControl(bar, { cloud: { isLive: true, versionNumber: 3 }, onSync: () => {} });
    const controls = mountCloudLearningControls(bar, { onOpenSubmit() {}, onOpenHistory() {}, onOpenAnnouncements() {}, onRetryQueue() {}, extraMenuItems: [fileExport] });
    const top = bar.children.filter(n => !n.hidden).map(n => n.tag === 'details' ? 'details' : n.label().trim());
    assert.equal(top.some(text => /온라인 수업 v|오프라인 캐시 v/.test(text)), false, 'no version badge while the lecture is live');
    assert.deepEqual(top.filter(text => text.includes('제출')), ['제출'], 'exactly one submit button in the header');
    assert.ok(top.includes('공지'));
    const more = bar.children.find(n => n.tag === 'details');
    const menuLabels = more.all().filter(n => n.tag === 'button').map(n => n.label().trim());
    assert.deepEqual(menuLabels, ['제출 기록과 채점 결과', '제출 파일 만들기']);
    controls.update({ status: 'saved', pending: 2 });
    assert.ok(bar.children.some(n => !n.hidden && n.label().includes('보내지 못한 기록 보내기 (2)')));
    const stopped = new Element('div');
    mountOnlineLessonSyncControl(stopped, { cloud: { isLive: false, versionNumber: 3 }, onSync: () => {} });
    assert.ok(stopped.children[0].label().includes('게시 중지됨'), 'a stopped lecture is still called out');
  });

  it('keeps student.html CSP connect-src self untouched and wires cloud-learning in student-workspace.mjs', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../src/student.html'), 'utf8');
    assert.ok(html.includes("connect-src 'self'"));

    const ws = fs.readFileSync(path.resolve(__dirname, '../src/student-workspace.mjs'), 'utf8');
    assert.ok(ws.includes('cloud-learning-client.mjs'));
    assert.ok(ws.includes('cloud-learning-ui.mjs'));
    assert.ok(ws.includes('mountCloudLearningControls'));
    assert.ok(ws.includes('openMultiConflictResolveDialog'));
    assert.ok(ws.includes('openOnlineSubmitDialog'));
    assert.ok(ws.includes('openSubmissionHistoryDialog'));
    assert.ok(ws.includes('openAnnouncementsDialog'));
    assert.ok(ws.includes('recordAttempt'));
  });
});

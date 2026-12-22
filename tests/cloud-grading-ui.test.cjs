'use strict';
// Phase 6C: Editor online submissions dialog (list/filter/sort, batch progress + cancel, read-only code viewer,
// line feedback, manual grade reason, limited-isolation confirmation, gradebook stats/CSV) and pure helpers.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };

class Element extends EventTarget {
  constructor(tag) {
    super();
    Object.assign(this, { tag, children: [], attributes: {}, dataset: {}, style: { setProperty() {} }, isConnected: true, value: '',
      textContent: '', hidden: false, disabled: false, checked: false, open: false, className: '' });
    const classes = new Set();
    this.classList = {
      add: (...names) => { for (const n of names) if (n) classes.add(n); this.className = [...classes].join(' '); },
      remove: (...names) => { for (const n of names) classes.delete(n); this.className = [...classes].join(' '); },
      toggle: (n, on) => { const next = on === undefined ? !classes.has(n) : !!on; if (next) classes.add(n); else classes.delete(n); return next; },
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
  replaceChildren(...nodes) { for (const c of this.children) c.parentElement = null; this.children = []; this.append(...nodes); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  remove() { this.isConnected = false; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); }
  all(pred) { return [...(pred(this) ? [this] : []), ...this.children.flatMap(c => c.all(pred))]; }
  find(pred) { return this.all(pred)[0]; }
  text() { return [this.textContent, ...this.children.map(c => c.text())].join(' '); }
}

function installDom(t, invoke) {
  const original = { window: global.window, document: global.document };
  const savedTimeout = global.setTimeout;
  t.after(() => { Object.assign(global, original); global.setTimeout = savedTimeout; });
  global.setTimeout = (fn, ms) => { const timer = savedTimeout(fn, ms); timer.unref?.(); return timer; };
  const listeners = [];
  const body = new Element('body');
  global.document = { body, documentElement: new Element('html'), activeElement: null, createElement: tag => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag), getElementById: () => body };
  global.window = { addEventListener: () => {}, removeEventListener: () => {},
    classTime: { invoke, onCloudGradingEvent: cb => { listeners.push(cb); return () => { listeners.splice(listeners.indexOf(cb), 1); }; } } };
  return { body, emit: payload => [...listeners].forEach(cb => cb(payload)) };
}

const click = node => node.dispatchEvent(new Event('click'));
const button = (root, label) => root.find(n => n.tag === 'button' && n.textContent === label);

test('순수 도우미: 상태·점수·줄 선택·진행률·제한 격리 안내·오류 문구', async () => {
  const m = await import('../src/shared/cloud-grading-client.mjs');
  assert.equal(m.describeSubmissionStatus('pending').label, '채점 대기');
  assert.equal(m.formatScore(7.5, 10), '7.5 / 10');
  assert.equal(m.formatScore(null, 10), '—');
  assert.deepEqual(m.splitCodeLines('a\r\nb\n'), ['a', 'b']);
  let sel = m.nextLineSelection(null, 3);
  assert.deepEqual(sel, { anchor: 3, start: 3, end: 3 });
  sel = m.nextLineSelection(sel, 1, true);
  assert.deepEqual(sel, { anchor: 3, start: 1, end: 3 });
  assert.equal(m.nextLineSelection({ anchor: 2, start: 2, end: 2 }, 2), null);
  assert.equal(m.feedbackLocation({ filePath: 'Main.java', lineStart: 2, lineEnd: 4 }), 'Main.java 2–4줄');
  assert.equal(m.feedbackLocation({}), '제출 전체');
  assert.equal(m.batchPercent({ total: 4, completed: 1, skipped: 1 }), 50);
  assert.match(m.describeBatchProgress({ phase: 'cancelled', total: 5, completed: 2 }), /취소/);
  assert.match(m.limitedConfirmDetail([{ title: '계산기', gui: true }, { title: '성적DB', engine: 'mysql' }]), /계산기 \(화면 앱\)[\s\S]*성적DB \(DB MySQL\)/);
  assert.equal(m.describeGradingError({ code: 'integrity_mismatch' }).title, '제출 파일을 믿을 수 없습니다');
  assert.equal(m.describeGradingError({ code: 'conflict', issue: 'resubmission_already_open' }).title, '이미 다시 제출을 요청했습니다');
  assert.equal(m.describeGradingError({ code: 'workspace_not_linked' }).title, '이 강의를 열어야 채점할 수 있습니다');
});

test('온라인 제출 대화상자: 목록·필터·일괄 채점 진행률·코드 열람·줄 피드백·수동 성적·제한 격리 확인·성적표', async t => {
  const WS = '9a2b7c1d-0000-4000-8000-000000000001';
  const SUB = '9a2b7c1d-0000-4000-8000-0000000000a1';
  const PROB = '9a2b7c1d-0000-4000-8000-0000000000b1';
  const calls = [];
  let gradeAttempts = 0, confirmAnswer = true;
  const rows = [
    { id: SUB, enrollmentId: 'e1', studentName: '김학생', problemId: PROB, problemTitle: '윈폼 계산기', order: 1, submittedAt: '2026-12-09T01:00:00Z', status: 'submitted', officialScore: null, maxPoints: 10, isLate: true, hasFeedback: false, openResubmission: null },
    { id: null, enrollmentId: 'e2', studentName: '이학생', problemId: PROB, problemTitle: '윈폼 계산기', status: 'not_submitted', maxPoints: 10 }
  ];
  let dom;
  let announcements = [{ id: '9a2b7c1d-0000-4000-8000-0000000000d1', title: '기존 공지', body: '안내 본문', createdAt: '2026-12-09T00:00:00Z', withdrawnAt: null }];
  const invoke = async (channel, payload) => {
    calls.push({ channel, payload });
    switch (channel) {
      case 'cloud:grading-list-announcements': return { ok: true, items: announcements, page: { nextCursor: null } };
      case 'cloud:grading-create-announcement': {
        const created = { id: '9a2b7c1d-0000-4000-8000-0000000000d2', title: payload.title, body: payload.body, createdAt: '2026-12-09T02:00:00Z', withdrawnAt: null };
        announcements = [created, ...announcements];
        return { ok: true, announcement: created };
      }
      case 'cloud:grading-update-announcement': {
        const updated = { id: '9a2b7c1d-0000-4000-8000-0000000000d3', title: payload.title, body: payload.body, createdAt: '2026-12-09T03:00:00Z', withdrawnAt: null };
        announcements = [updated, ...announcements.filter(a => a.id !== payload.announcementId)];
        return { ok: true, announcement: updated, replacedId: payload.announcementId };
      }
      case 'cloud:grading-withdraw-announcement':
        announcements = announcements.filter(a => a.id !== payload.announcementId);
        return { ok: true, announcement: { id: payload.announcementId, withdrawnAt: '2026-12-09T04:00:00Z' } };
      case 'cloud:grading-list-submissions': return { ok: true, items: payload.status === 'graded' ? [] : rows, page: { nextCursor: null } };
      case 'cloud:grading-get-gradebook': return { ok: true, problems: [{ id: PROB, title: '윈폼 계산기', maxPoints: 10 }],
        students: [{ enrollmentId: 'e1', displayName: '김학생', officialScoreTotal: 0, gradedMaxPointsTotal: 0, problems: [{ problemId: PROB, status: 'submitted', submissionId: SUB }] }],
        stats: { students: 1, averageScore: 0, highestScore: 0, lowestScore: 0, graded: 0, pending: 0, submitted: 1, notSubmitted: 0 } };
      case 'cloud:grading-grade-batch':
        dom.emit({ type: 'batch_progress', cloudWorkspaceId: WS, jobId: '9a2b7c1d-0000-4000-8000-0000000000c1', phase: 'grading', total: 1, completed: 0, failed: 0 });
        return { ok: true, jobId: '9a2b7c1d-0000-4000-8000-0000000000c1', total: 1, completed: 1, failed: 0, skippedLimited: [], cancelled: false };
      case 'cloud:grading-get-submission-detail': return { ok: true, submission: rows[0], grades: [], feedback: [], resubmissionRequests: [], testResults: [{ testRef: 'secret', visibility: 'hidden', outcome: 'passed', earnedPoints: 5, maxPoints: 5 }] };
      case 'cloud:grading-load-submission-code': return { ok: true, manifest: { fileCount: 1 }, files: [{ path: 'Program.cs', content: 'class P {\n  // <img src=x onerror=alert(1)>\n}\n', sha256: 'a'.repeat(64), origin: 'starter' }] };
      case 'cloud:grading-grade-submission':
        gradeAttempts++;
        return payload.confirmLimitedExternal ? { ok: true, requiresLimitedConfirm: false, verification: { status: 'verified', score: 10, maxScore: 10 } } : { ok: true, requiresLimitedConfirm: true, gradingRun: null };
      case 'window:confirm': return confirmAnswer;
      default: return { ok: true, feedback: {}, officialGrade: {} };
    }
  };
  dom = installDom(t, invoke);
  const { createCloudGradingClient } = await import('../src/shared/cloud-grading-client.mjs');
  const { openCloudGradingDialog } = await import('../src/shared/cloud-grading-ui.mjs');
  const done = openCloudGradingDialog({ client: createCloudGradingClient(), cloudWorkspaceId: WS, workspace: { title: '수업' } });
  await flush();
  const dialog = dom.body.find(n => n.tag === 'dialog');
  assert.ok(dialog.text().includes('김학생'));
  assert.ok(dialog.text().includes('미제출'));
  assert.ok(dialog.text().includes('마감 후'));

  // Status filter → server query
  const statusSelect = dialog.find(n => n.tag === 'select' && n.attributes['aria-label'] === '제출 상태');
  statusSelect.value = 'graded';
  statusSelect.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(calls.filter(c => c.channel === 'cloud:grading-list-submissions').at(-1).payload.status, 'graded');
  assert.ok(dialog.text().includes('조건에 맞는 제출이 없습니다.'));
  statusSelect.value = '';
  statusSelect.dispatchEvent(new Event('change'));
  await flush();

  // Batch over every gradable row (rows without a submission are excluded)
  click(button(dialog, '목록 전체 채점'));
  await flush();
  const batch = calls.find(c => c.channel === 'cloud:grading-grade-batch');
  assert.deepEqual(batch.payload.submissionIds, [SUB]);
  assert.equal(batch.payload.recordAsOfficialGrade, true);
  assert.ok(dialog.text().includes('채점을 마쳤습니다'));

  // Open detail: code is text only, hidden tests are labeled
  click(button(dialog, '열기'));
  await flush();
  assert.ok(dialog.text().includes('Program.cs'));
  assert.ok(dialog.all(n => n.tag === 'code').some(n => n.textContent.includes('<img src=x onerror=alert(1)>')));
  assert.ok(dialog.text().includes('비공개 테스트'));

  // Line feedback
  click(button(dialog, '2'));
  await flush();
  assert.ok(dialog.text().includes('Program.cs 2줄'));
  const feedbackBox = dialog.find(n => n.tag === 'textarea' && n.placeholder === '학생에게 보낼 피드백을 입력하세요.');
  feedbackBox.value = '주석을 정리하세요.';
  click(button(dialog, '피드백 보내기'));
  await flush();
  const fb = calls.find(c => c.channel === 'cloud:grading-add-feedback');
  assert.deepEqual([fb.payload.filePath, fb.payload.lineStart, fb.payload.lineEnd, fb.payload.body], ['Program.cs', 2, 2, '주석을 정리하세요.']);

  // Manual grade requires a reason
  const score = dialog.find(n => n.tag === 'input' && n.type === 'number');
  score.value = '8';
  click(button(dialog, '점수 저장'));
  await flush();
  assert.ok(!calls.some(c => c.channel === 'cloud:grading-record-manual-grade'));
  dialog.find(n => n.tag === 'textarea' && n.placeholder.startsWith('예: 채점 환경')).value = '부분 점수';
  click(button(dialog, '점수 저장'));
  await flush();
  const manual = calls.find(c => c.channel === 'cloud:grading-record-manual-grade');
  assert.deepEqual([manual.payload.score, manual.payload.reason], [8, '부분 점수']);

  // Limited external: first call asks, teacher confirms, second call carries confirmLimitedExternal
  click(button(dialog, '공식 채점 실행'));
  await flush(12);
  assert.equal(gradeAttempts, 2);
  assert.ok(calls.some(c => c.channel === 'window:confirm'));
  assert.equal(calls.filter(c => c.channel === 'cloud:grading-grade-submission').at(-1).payload.confirmLimitedExternal, true);

  // Gradebook tab + late policy note
  click(button(dialog, '제출 목록'));
  await flush();
  click(button(dialog, '온라인 성적표'));
  await flush();
  assert.ok(dialog.text().includes('학생별 공식 점수'));
  assert.ok(dialog.text().includes('현재 설정된 마감 시각을 기준으로'));
  click(button(dialog, 'CSV로 내보내기'));
  await flush();
  assert.ok(calls.some(c => c.channel === 'cloud:grading-export-gradebook-csv' && c.payload.cloudWorkspaceId === WS));

  // Announcements tab: list, create, edit, withdraw
  click(button(dialog, '공지'));
  await flush();
  assert.ok(dialog.text().includes('기존 공지'));
  const annTitle = dialog.find(n => n.tag === 'input' && n.type === 'text');
  const annBody = dialog.find(n => n.tag === 'textarea');
  annTitle.value = '새 공지 제목';
  annBody.value = '새 공지 내용';
  click(button(dialog, '공지 등록'));
  await flush();
  assert.ok(calls.some(c => c.channel === 'cloud:grading-create-announcement' && c.payload.title === '새 공지 제목'));
  assert.ok(dialog.text().includes('새 공지 제목'));

  // A typed but unsent notice is not lost by closing: the teacher is asked first.
  const unsent = dialog.find(n => n.tag === 'textarea');
  unsent.value = '보내지 않은 공지';
  unsent.dispatchEvent(new Event('input'));
  const asked = calls.filter(c => c.channel === 'window:confirm').length;
  confirmAnswer = false;
  click(button(dialog, '닫기'));
  await flush();
  assert.equal(calls.filter(c => c.channel === 'window:confirm').length, asked + 1);
  assert.equal(dialog.isConnected, true);
  assert.equal(dialog.find(n => n.tag === 'textarea').value, '보내지 않은 공지');
  confirmAnswer = true;
  click(button(dialog, '닫기'));
  await done;
});

test('목록 전체 채점: 이미 채점한 제출은 확인을 받고, 검색 입력은 목록이 갱신돼도 같은 칸에 남는다', async t => {
  const WS = '9a2b7c1d-0000-4000-8000-000000000001';
  const row = (id, status) => ({ id, enrollmentId: 'e', studentName: id, problemId: 'p', problemTitle: '문제', order: 1, submittedAt: '2026-12-09T01:00:00Z', status, officialScore: status === 'graded' ? 7 : null, maxPoints: 10 });
  const batches = [];
  let confirmed = false, asked = 0;
  const dom = installDom(t, async (channel, payload) => {
    if (channel === 'cloud:grading-list-submissions') return { ok: true, items: [row('A', 'graded'), row('B', 'submitted')], page: { nextCursor: null } };
    if (channel === 'cloud:grading-get-gradebook') return { ok: false, error: { code: 'network_unavailable' } };
    if (channel === 'cloud:grading-grade-batch') { batches.push(payload.submissionIds); return { ok: true, jobId: 'j', total: payload.submissionIds.length, completed: payload.submissionIds.length, uploaded: payload.submissionIds.length, failed: 0, skippedLimited: [], cancelled: false }; }
    if (channel === 'window:confirm') { asked++; return confirmed; }
    return { ok: true };
  });
  const { createCloudGradingClient } = await import('../src/shared/cloud-grading-client.mjs');
  const { openCloudGradingDialog } = await import('../src/shared/cloud-grading-ui.mjs');
  const done = openCloudGradingDialog({ client: createCloudGradingClient(), cloudWorkspaceId: WS, workspace: { title: '수업' } });
  await flush();
  const dialog = dom.body.find(n => n.tag === 'dialog');
  const search = dialog.find(n => n.type === 'search');
  click(button(dialog, '목록 전체 채점'));
  await flush();
  assert.deepEqual([asked, batches.length], [1, 0], 'refusing keeps the existing grade');
  click(button(dialog, '채점 안 된 제출 1건 선택'));
  await flush();
  click(button(dialog, '선택한 1건 채점'));
  await flush(12);
  assert.deepEqual([asked, batches], [1, [['B']]]);
  confirmed = true;
  click(button(dialog, '목록 전체 채점'));
  await flush(12);
  assert.deepEqual(batches.at(-1), ['A', 'B']);
  assert.equal(dialog.find(n => n.type === 'search'), search, 'the search box is not rebuilt while the list reloads');
  // A gradebook that could not be loaded offers a retry instead of loading forever.
  click(button(dialog, '온라인 성적표'));
  await flush();
  assert.ok(button(dialog, '다시 시도'));
  click(button(dialog, '닫기'));
  await done;
});

test('성적표 페이지에서 연 제출에 점수를 저장해도 보이지 않는 제출 목록은 다시 부르지 않고, 채점 멈추기는 한 번만 보낸다', async t => {
  const W = '9a2b7c1d-0000-4000-8000-0000000000f0';
  const SUB = '9a2b7c1d-0000-4000-8000-0000000000f1';
  const PROB = '9a2b7c1d-0000-4000-8000-0000000000f2';
  const JOB = '9a2b7c1d-0000-4000-8000-0000000000f3';
  const calls = [];
  let dom, finishBatch;
  const submission = { id: SUB, studentName: '김학생', problemId: PROB, problemTitle: '덧셈', status: 'submitted', maxPoints: 10 };
  dom = installDom(t, async (channel, payload) => {
    calls.push(channel);
    switch (channel) {
      case 'cloud:grading-get-gradebook': return { ok: true, problems: [{ id: PROB, title: '덧셈', maxPoints: 10 }],
        students: [{ enrollmentId: 'e1', displayName: '김학생', officialScoreTotal: 0, gradedMaxPointsTotal: 0, problems: [{ problemId: PROB, status: 'submitted', submissionId: SUB }] }],
        stats: { students: 1 } };
      case 'cloud:grading-get-submission-detail': return { ok: true, submission, grades: [], feedback: [], resubmissionRequests: [], testResults: [] };
      case 'cloud:grading-load-submission-code': return { ok: true, manifest: {}, files: [] };
      case 'cloud:grading-record-manual-grade': return { ok: true, grade: { score: payload.score } };
      case 'cloud:grading-list-submissions': return { ok: true, items: [submission], page: { nextCursor: null } };
      case 'cloud:grading-grade-batch':
        dom.emit({ type: 'batch_progress', cloudWorkspaceId: W, jobId: JOB, phase: 'grading', total: 1, completed: 0, failed: 0 });
        return new Promise(resolve => { finishBatch = () => resolve({ ok: true, jobId: JOB, total: 1, completed: 0, failed: 0, cancelled: true, skippedLimited: [] }); });
      case 'cloud:grading-cancel-batch': return { ok: true };
      case 'window:confirm': return true;
      default: return { ok: true };
    }
  });
  const { createCloudGradingClient } = await import('../src/shared/cloud-grading-client.mjs');
  const { openCloudGradingDialog } = await import('../src/shared/cloud-grading-ui.mjs');
  const client = createCloudGradingClient();

  const host = new Element('div');
  let ctl = null;
  const book = openCloudGradingDialog({ client, cloudWorkspaceId: W, host, tabs: ['gradebook'], title: '온라인 성적표', onController: c => { ctl = c; } });
  await flush();
  click(host.find(n => n.tag === 'button' && n.textContent === '제출 완료'));
  await flush();
  const score = host.find(n => n.tag === 'input' && n.type === 'number');
  const reason = host.find(n => n.tag === 'textarea' && n.placeholder?.startsWith('예: 채점 환경'));
  score.value = '7'; score.dispatchEvent(new Event('input'));
  reason.value = '직접 확인'; reason.dispatchEvent(new Event('input'));
  click(button(host, '점수 저장'));
  await flush(20);
  assert.ok(calls.includes('cloud:grading-record-manual-grade'));
  assert.ok(!calls.includes('cloud:grading-list-submissions'), 'the gradebook page has no submission list to reload');
  ctl.dispose();
  await book;

  // 제출·채점 page: stopping a batch sends one request however often the button is pressed.
  const listHost = new Element('div');
  let listCtl = null;
  const list = openCloudGradingDialog({ client, cloudWorkspaceId: W, host: listHost, tabs: ['submissions'], title: '제출·채점', onController: c => { listCtl = c; } });
  await flush();
  click(button(listHost, '목록 전체 채점'));
  await flush();
  const stop = button(listHost, '채점 멈추기');
  click(stop); click(stop); click(stop);
  await flush();
  assert.equal(calls.filter(c => c === 'cloud:grading-cancel-batch').length, 1);
  assert.equal(stop.disabled, true);
  finishBatch();
  await flush(20);
  listCtl.dispose();
  await list;
});

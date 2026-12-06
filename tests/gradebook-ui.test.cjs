'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.textContent = ''; this.isConnected = true; this.attributes = {}; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); this.isConnected = false; }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  find(predicate) { return this.all(predicate)[0]; }
  text() { return [this.textContent, ...this.children.map(node => node.text())].join(' '); }
}
test('성적 관리는 대시보드·학생 관리·제출 기록·통계 화면과 점수 변화·과제 확인을 제공한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  const runtime = { javaVersion: '21', isolated: true, platform: 'win32' };
  const summary = { total: 2, attempted: 1, correct: 1, wrong: 0, unattempted: 1, unavailable: 0, maxScore: 20 };
  const data = { workspace: { id: 'workspace-test', revision: 7, title: '수업', lessons: [{ id: 'l', title: '1차시', problems: [{ id: 'p', title: '덧셈', points: 10 }, { id: 'q', title: '곱셈', points: 10 }] }] },
    students: [{ id: 's', name: '학생', className: '1', number: '1', status: 'approved' }, { id: 'alias', name: '다른 프로필', className: '1', number: '2', status: 'approved' }],
    records: [2, 1].map(sequence => ({ id: 'r' + sequence, sequence, studentId: 's', official: sequence === 2, profile: { name: '학생' }, score: sequence === 1 ? 0 : 10, status: 'verified', receivedAt: '2026-11-22T00:00:00Z',
      summary, problems: [{ problemId: 'p', state: 'correct', score: 10, maxScore: 10 }, { problemId: 'q', state: 'unattempted', score: 0, maxScore: 10 }] })) };
  const detail = { id: 'r2', sequence: 2, receivedAt: '2026-11-22T00:00:00Z', score: 10, status: 'verified', profile: { name: '학생', className: '1', number: '1' }, summary,
    lessons: [{ id: 'l', title: '1차시', problems: [{ id: 'p', title: '덧셈', points: 10, files: [{ id: 'f', path: 'Main.java', starter: 'start', content: 'final', readOnly: false }], project: null,
      result: { state: 'correct', score: 10, maxScore: 10, error: null, details: [{ name: '예제 1', passed: true, message: '' }] },
      attempts: [{ id: 'a', startedAt: '2026-11-21T00:00:00Z', status: 'finished', score: 5, passed: false, files: [{ id: 'f', path: 'Main.java', content: 'first try' }] }] }] }] };
  const comparison = { before: { sequence: 1, score: 0, status: 'verified', runtime }, after: { sequence: 2, score: 10, status: 'verified', runtime }, scoreChange: { delta: 10, notice: '' },
    files: [{ path: 'Main.java', beforePath: 'Old.java', afterPath: 'Main.java', before: 'before', after: 'after' }, { path: 'Deleted.java', beforePath: 'Deleted.java', afterPath: null, before: 'deleted', after: null }] };
  const requests = [];
  let approveBatch = false, holdSingle = null, failGradebook = false;
  global.window = { classTime: { invoke: async (channel, payload) => {
    requests.push({ channel, payload });
    if (channel === 'teacher:gradebook') { if (failGradebook) throw new Error('DB read failed'); return data; }
    if (channel === 'window:confirm') return approveBatch;
    if (channel === 'teacher:verification-history') return Array.from({ length: 101 }, (_, i) => ({ createdAt: '2026-12-06T12:00:00Z', status: i === 0 ? 'verified' : 'unavailable', score: i === 0 ? 0 : null, error: '환경 기록 ' + i }));
    if (channel === 'teacher:regrade') { if (holdSingle) await holdSingle; return { status: payload.id === 'r1' ? 'unavailable' : 'verified' }; }
    if (channel === 'teacher:regrade-batch') return { results: payload.ids.map(id => ({ id, status: id === 'r1' ? 'unavailable' : 'verified' })), remaining: 0, warning: null };
    if (channel === 'teacher:compare') return comparison;
    if (channel === 'teacher:submission-detail') return detail;
    if (channel === 'teacher:submission-export') return { path: 'x.classresult' };
    if (['teacher:student-delete', 'teacher:submission-delete', 'teacher:export-csv'].includes(channel)) return null;
    throw new Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host }; global.localStorage = { getItem: () => null };
  const allocated = []; let currentModels;
  let viewerModel;
  const monaco = { editor: { create: (_host, options) => { viewerModel = options.model; return { dispose() {} }; }, createDiffEditor: () => ({ setModel(models) { currentModels = models; }, dispose() {} }), createModel(value) { const model = { value, disposed: false, dispose() { this.disposed = true; } }; allocated.push(model); return model; } } };
  const { renderGradebook, disposeGradebook } = await import('../src/teacher-gradebook.mjs'); t.after(disposeGradebook);
  await renderGradebook(host, monaco);
  for (const text of ['대시보드', '학생 관리', '제출 기록', '통계', '푼 문제 1/2 · 정답 1 · 오답 0', '문제별 현황', '덧셈', '50%']) assert.ok(host.text().includes(text), text);
  assert.equal(host.text().includes('승인'), false, '승인 절차가 화면에 없다');
  const search = host.find(node => node.type === 'search');
  const recordCards = () => host.all(node => node.tag === 'article' && node.children.some(child => child.className === 'result-summary'));
  search.value = '다른 프로필';
  search.dispatchEvent(new Event('input'));
  assert.equal(recordCards().length, 0);
  assert.equal(host.find(node => node.textContent === '일치하는 학생과 제출이 없습니다.').hidden, true);
  search.value = '없는 이름';
  search.dispatchEvent(new Event('input'));
  assert.equal(host.find(node => node.textContent === '일치하는 학생과 제출이 없습니다.').hidden, false);
  search.value = '';
  search.dispatchEvent(new Event('input'));
  assert.equal(recordCards().length, 2);
  const recordStatus = host.find(node => node.attributes['aria-label'] === '제출 검증 상태');
  recordStatus.value = 'pending-verification'; recordStatus.dispatchEvent(new Event('change'));
  assert.equal(recordCards().length, 0);
  recordStatus.value = 'verified'; recordStatus.dispatchEvent(new Event('change'));
  assert.equal(recordCards().length, 2);
  const recordSort = host.find(node => node.attributes['aria-label'] === '제출 정렬');
  recordSort.value = 'score'; recordSort.dispatchEvent(new Event('change'));
  const checks = host.all(node => node.tag === 'input' && node.type === 'checkbox');
  for (const checkbox of checks) { checkbox.checked = true; checkbox.dispatchEvent(new Event('change')); }
  const compareButton = host.find(node => node.textContent === '선택한 두 제출 코드 비교');
  assert.equal(compareButton.disabled, false);
  assert.equal(host.find(node => node.textContent === '선택 제출 일괄 재채점').disabled, false);
  const click = async node => { node.dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); };
  await click(compareButton);
  for (const text of ['이전 제출 1 · 공식 0점', '이후 제출 2 · 공식 10점', '점수 변화: +10점', 'Old.java → Main.java (이름 변경)']) assert.ok(host.text().includes(text), text);
  assert.equal(currentModels.original.value, 'before'); assert.equal(currentModels.modified.value, 'after');
  const selector = host.find(node => node.attributes['aria-label'] === '비교 파일'); selector.value = '1'; selector.dispatchEvent(new Event('change'));
  assert.equal(currentModels.original.value, 'deleted'); assert.equal(currentModels.modified.value, '');
  await click(compareButton); assert.equal(host.all(node => node.className === 'diff-host').length, 1);
  assert.ok(allocated.slice(0, -2).every(model => model.disposed));
  comparison.after.score = null; comparison.scoreChange = { delta: null, notice: '공식 점수가 미확정인 제출이 있어 점수 차이를 계산하지 않습니다.' }; comparison.files = [];
  await click(compareButton); assert.ok(host.text().includes('공식 점수 미확정')); assert.ok(host.text().includes('비교할 소스 파일이 없습니다.'));
  assert.equal(host.text().includes('점수 변화: +10점'), false);
  assert.ok(allocated.every(model => model.disposed));
  await click(host.find(node => node.textContent === '비교 닫기'));
  assert.equal(host.text().includes('비교할 소스 파일이 없습니다.'), false);
  const exportButton = host.find(node => node.textContent === '공식 성적표 CSV 저장');
  await click(exportButton); assert.deepEqual(requests.at(-1), { channel: 'teacher:export-csv', payload: { scope: 'latest' } });
  host.find(node => node.attributes['aria-label'] === '성적표 내보내기 범위').value = 'all';
  await click(exportButton); assert.deepEqual(requests.at(-1), { channel: 'teacher:export-csv', payload: { scope: 'all' } });
  await click(host.find(node => node.textContent === '학생 기록 삭제')); assert.deepEqual(requests.at(-1), { channel: 'teacher:student-delete', payload: { id: 's' } });
  await click(host.find(node => node.textContent === '제출 기록 삭제')); assert.deepEqual(requests.at(-1), { channel: 'teacher:submission-delete', payload: { id: 'r2' } });
  assert.ok(host.text().includes('문제별 현황'), '삭제를 취소하면 화면을 유지한다');
  // 과제 확인: the submitted code, the student's earlier check, and the starter-code diff.
  await click(host.find(node => node.textContent === '과제 확인'));
  assert.deepEqual(requests.at(-1), { channel: 'teacher:submission-detail', payload: { id: 'r2' } });
  for (const text of ['맞은 문제', '1차시 · 덧셈', '✔ 예제 1', '확인 1회']) assert.ok(host.text().includes(text), text);
  assert.equal(viewerModel.value, 'final');
  const moment = host.find(node => node.attributes['aria-label'] === '풀이 시점'); moment.value = 'attempt-0'; moment.dispatchEvent(new Event('change'));
  assert.equal(viewerModel.value, 'first try');
  await click(host.find(node => node.textContent === '이 시점 복원용 파일 저장'));
  assert.deepEqual(requests.at(-1), { channel: 'teacher:submission-export', payload: { id: 'r2' } });
  await click(host.find(node => node.textContent === '제출 기록으로 돌아가기'));
  const statHost = new Element('main'); await renderGradebook(statHost, monaco);
  const statSearch = statHost.find(node => node.attributes['aria-label'] === '문제 통계 검색');
  statSearch.value = '덧셈'; statSearch.dispatchEvent(new Event('input'));
  assert.ok(statHost.text().includes('검색 결과 1 / 2문제'));
  const studentStatFilter = statHost.find(node => node.attributes['aria-label'] === '학생 성적 상태');
  studentStatFilter.value = 'missing'; studentStatFilter.dispatchEvent(new Event('change'));
  assert.ok(statHost.text().includes('검색 결과 1 / 2명'));
  await click(statHost.find(node => node.textContent === '새로 고침'));
  assert.equal(statHost.find(node => node.attributes['aria-label'] === '학생 성적 상태').value, 'missing');
  await click(statHost.find(node => node.textContent === '검증 이력'));
  assert.equal(statHost.all(node => node.className === 'gradebook-history-raw').length, 50);
  assert.equal(statHost.all(node => node.className === 'code-preview').length, 0);
  await click(statHost.find(node => node.textContent === '검증 이력 다음 페이지'));
  await click(statHost.find(node => node.textContent === '검증 이력 다음 페이지'));
  assert.equal(statHost.all(node => node.className === 'gradebook-history-raw').length, 1);
  const raw = statHost.find(node => node.className === 'gradebook-history-raw'); raw.open = true; raw.dispatchEvent(new Event('toggle'));
  assert.equal(statHost.all(node => node.className === 'code-preview').length, 1);
  const singleHost = new Element('main'); await renderGradebook(singleHost, monaco);
  approveBatch = true;
  let finishSingle; holdSingle = new Promise(resolve => { finishSingle = resolve; });
  const beforeSingle = requests.length;
  const singleButton = singleHost.find(node => node.textContent === '배포 당시 기준 재채점');
  await click(singleButton);
  assert.equal(singleButton.disabled, true);
  assert.equal(singleHost.find(node => node.textContent === '제출 파일 가져오기 · 자동 채점').disabled, true);
  await click(singleButton); await click(singleHost.find(node => node.textContent === '새로 고침'));
  assert.equal(requests.slice(beforeSingle).filter(r => r.channel === 'teacher:regrade').length, 1);
  finishSingle(); holdSingle = null; await new Promise(resolve => setImmediate(resolve));
  assert.ok(singleHost.text().includes('최근 제출 재채점 결과'));
  assert.ok(singleHost.text().includes('검증 완료 1건'));
  approveBatch = false;
  const batchHost = new Element('main'); await renderGradebook(batchHost, monaco);
  await click(batchHost.find(node => node.textContent === '검색 결과 전체 선택'));
  batchHost.find(node => node.attributes['aria-label'] === '일괄 재채점 기준').value = 'current';
  const batchButton = batchHost.find(node => node.textContent === '선택 제출 일괄 재채점');
  const requestStart = requests.length;
  await click(batchButton);
  assert.equal(requests.slice(requestStart).filter(request => request.channel.startsWith('teacher:regrade')).length, 0, '취소 시 재채점하지 않음');
  approveBatch = true;
  await click(batchButton);
  assert.deepEqual(requests.slice(requestStart).filter(request => request.channel === 'teacher:regrade-batch').map(request => request.payload), [
    { ids: ['r2', 'r1'], workspaceId: 'workspace-test', currentCriteria: true, revision: 7 }
  ]);
  assert.ok(batchHost.text().includes('검증 완료 1건 · 검증 미완료 1건 · 요청 실패 0건 · 결과 미확인 0건'));
  assert.ok(batchHost.text().includes('선택 1건'));
  data.records = Array.from({ length: 123 }, (_, index) => ({ ...data.records[0], id: `bulk-${index}`, sequence: 123 - index, score: index }));
  const bulk = new Element('main'); await renderGradebook(bulk, monaco);
  const cards = () => bulk.all(node => node.tag === 'article' && node.children.some(child => child.className === 'result-summary'));
  assert.equal(cards().length, 50);
  await click(bulk.find(node => node.textContent === '현재 페이지 모두 선택'));
  assert.ok(bulk.text().includes('선택 50건'));
  await click(bulk.find(node => node.textContent === '제출 다음 페이지'));
  assert.equal(cards().length, 50);
  await click(bulk.find(node => node.textContent === '현재 페이지 모두 선택'));
  assert.ok(bulk.text().includes('선택 100건'));
  await click(bulk.find(node => node.textContent === '제출 다음 페이지'));
  assert.equal(cards().length, 23);
  await click(bulk.find(node => node.textContent === '검색 결과 전체 선택'));
  assert.ok(bulk.text().includes('선택 123건'));
  await click(bulk.find(node => node.textContent === '새로 고침'));
  assert.equal(cards().length, 23, '새로 고침 이후 이전 페이지 복원');
  assert.ok(bulk.text().includes('선택 123건'), '선택 상태 복원');
  const bulkStatus = bulk.find(node => node.attributes['aria-label'] === '제출 검증 상태'); bulkStatus.value = 'unavailable'; bulkStatus.dispatchEvent(new Event('change'));
  assert.equal(cards().length, 0); assert.ok(bulk.text().includes('선택 0건'));
  const recovery = new Element('main'); await renderGradebook(recovery, monaco);
  await click(recovery.find(node => node.textContent === '검색 결과 전체 선택'));
  await click(recovery.find(node => node.textContent === '제출 다음 페이지'));
  failGradebook = true;
  await click(recovery.find(node => node.textContent === '새로 고침'));
  assert.ok(recovery.text().includes('성적 데이터를 불러오지 못했습니다'));
  assert.ok(recovery.all(node => node.attributes['data-page']).every(node => node.hidden));
  const beforeRetry = requests.length;
  await click(recovery.find(node => node.textContent === '제출 기록 삭제'));
  assert.equal(requests.length, beforeRetry, 'stale hidden mutation cannot run');
  failGradebook = false;
  await click(recovery.find(node => node.textContent === '성적 데이터 다시 불러오기'));
  assert.ok(recovery.text().includes('선택 123건'));
  assert.ok(recovery.text().includes('2/3 페이지'));
  failGradebook = true;
  const failedInitial = new Element('main'); await renderGradebook(failedInitial, monaco);
  assert.ok(failedInitial.text().includes('성적 데이터를 불러오지 못했습니다'));
  failGradebook = false; await click(failedInitial.find(node => node.textContent === '다시 시도'));
  assert.ok(failedInitial.text().includes('제출 기록'));
  data.records = []; const empty = new Element('main'); await renderGradebook(empty, monaco);
  assert.ok(empty.text().includes('가져온 제출이 없습니다.'));
});

// A reproducible renderer-only large-class check. Timings are observations,
// never wall-clock assertions; real Electron and SQLite/IPC are separate measurements.
test('Phase 7: 대규모 데이터 지연 렌더링, 학생 ID 필터, 부분 실패 결과', async t => {
  const previous = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, previous));
  const problems = Array.from({ length: 20 }, (_, i) => ({ id: 'p' + i, title: '문제 ' + i, points: 10 }));
  const students = Array.from({ length: 1000 }, (_, i) => ({ id: 's' + i, name: i < 2 ? '동명이인' : '학생 ' + i, grade: '2', className: String(1 + i % 10), number: String(i + 1), status: 'approved' }));
  const records = Array.from({ length: 5000 }, (_, i) => {
    const { id: studentId, name, grade, className, number } = students[i % students.length];
    return { id: 'r' + i, sequence: 5000 - i, studentId, profile: { name, grade, className, number }, scoreEligible: true, official: i < students.length, signature: 'signed', status: 'verified', score: i % 101, receivedAt: '2026-12-06T12:00:00Z',
      summary: { total: 20, attempted: 20, correct: 19, wrong: 1, unattempted: 0, maxScore: 200 }, criteria: { mode: 'distributed', version: 1 },
      problems: problems.map(p => ({ problemId: p.id, state: 'correct', score: 10, maxScore: 10, error: null })) };
  });
  const data = { workspace: { id: 'large-class', revision: 1, title: '수업', lessons: [{ id: 'l', title: '수업', problems }] }, students, records };
  const requests = [];
  global.window = { classTime: { invoke: async (channel, payload) => {
    requests.push({ channel, payload });
    if (channel === 'teacher:gradebook') return data;
    if (channel === 'window:confirm') return true;
    if (channel === 'teacher:import-results') return [{ id: 'new', verificationStatus: 'verified' }, { id: 'r0', duplicate: true }, { filename: 'bad.classresult', error: '손상' }, { id: 'r1', verificationStatus: 'pending-verification', verificationError: '환경' }];
    if (channel === 'teacher:regrade-batch') return { results: payload.ids.map((id, i) => i === 0 ? { id, status: 'verified' } : i === 1 ? { id, status: 'unavailable' } : { id, error: '실패' }), remaining: 0 };
    throw Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag), getElementById: () => host, body: host }; global.localStorage = { getItem: () => null };
  const { renderGradebook, disposeGradebook } = await import('../src/teacher-gradebook.mjs'); t.after(disposeGradebook);
  const controller = { show() {} }, ide = { settings: { activeView: 'dashboard' }, showView: id => controller.show(id) };
  const start = performance.now();
  await renderGradebook(host, {}, { ide, controller });
  const initialMs = performance.now() - start;
  const cards = () => host.all(n => n.tag === 'article' && n.children.some(c => c.className === 'result-summary'));
  const initialNodes = host.all(() => true).length;
  assert.equal(cards().length, 0, 'dashboard does not mount hidden submission cards');
  assert.equal(requests.filter(r => r.channel === 'teacher:gradebook').length, 1);
  const tabStart = performance.now(); controller.show('submissions'); const tabMs = performance.now() - tabStart;
  assert.equal(cards().length, 50);
  const search = host.find(n => n.attributes['aria-label'] === '제출 검색');
  const searchStart = performance.now();
  for (const q of ['학생 1','학생 12','학생','없는 학생','']) { search.value = q; search.dispatchEvent(new Event('input')); }
  const searchMs = performance.now() - searchStart;
  t.diagnostic(JSON.stringify({ students: students.length, records: records.length, problems: problems.length, jsonUtf8Bytes: Buffer.byteLength(JSON.stringify(data), 'utf8'), initialMs, tabMs, searchMs, initialNodes, method: 'mock DOM and mocked IPC, not Electron' }));
  const click = async node => { node.dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); };
  controller.show('students');
  await click(host.find(n => n.textContent === '제출 보기'));
  assert.equal(cards().length, 5, 'only first student ID, not the other student with identical name');
  assert.ok(host.text().includes('선택 학생: 2학년 1반 1번 동명이인'));
  await click(host.find(n => n.textContent === '검색 결과 전체 선택'));
  await click(host.find(n => n.textContent === '선택 제출 일괄 재채점'));
  assert.ok(host.text().includes('검증 완료 1건 · 검증 미완료 1건 · 요청 실패 3건 · 결과 미확인 0건'));
  assert.ok(host.text().includes('선택 4건'));
  await click(host.find(n => n.textContent === '제출 파일 가져오기 · 자동 채점'));
  assert.ok(host.text().includes('등록 2건 · 중복(기존 기록 유지) 1건 · 검증 완료 1건 · 검증 미완료 1건 · 등록 실패 1건'));
});

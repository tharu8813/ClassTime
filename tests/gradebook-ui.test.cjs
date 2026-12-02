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
test('공식 성적 화면은 승인 처리 이력과 점수 변화를 표시하고 반복 비교·빈 결과를 정리한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage };
  t.after(() => Object.assign(global, original));
  const runtime = { javaVersion: '21', isolated: true, platform: 'win32' };
  const data = { students: [{ id: 's', name: '학생', className: '1', number: '1', status: 'approved' }, { id: 'alias', name: '다른 프로필', className: '1', number: '2', status: 'pending' }],
    records: [2, 1].map(sequence => ({ id: 'r' + sequence, sequence, studentId: 's', profile: { name: '학생' }, score: sequence === 1 ? 0 : 10, status: 'verified', receivedAt: '2026-11-22T00:00:00Z' })),
    approvals: [{ profile_id: 'missing', target_id: 'missing', action: 'reject', created_at: '2026-11-22T00:00:00Z' }, { profile_id: 'alias', target_id: 's', action: 'approve', created_at: '2026-11-21T01:00:00Z' }, { profile_id: 's', target_id: 's', action: 'approve', created_at: '2026-11-21T00:00:00Z' }] };
  const comparison = { before: { sequence: 1, score: 0, status: 'verified', runtime }, after: { sequence: 2, score: 10, status: 'verified', runtime }, scoreChange: { delta: 10, notice: '' },
    files: [{ path: 'Main.java', beforePath: 'Old.java', afterPath: 'Main.java', before: 'before', after: 'after' }, { path: 'Deleted.java', beforePath: 'Deleted.java', afterPath: null, before: 'deleted', after: null }] };
  const requests = [];
  global.window = { classTime: { invoke: async (channel, payload) => {
    requests.push({ channel, payload });
    if (channel === 'teacher:gradebook') return data;
    if (channel === 'teacher:compare') return comparison;
    if (['teacher:student-delete', 'teacher:submission-delete', 'teacher:export-csv'].includes(channel)) return null;
    throw new Error(channel);
  } } };
  const host = new Element('main'); global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => host, body: host }; global.localStorage = { getItem: () => null };
  const allocated = []; let currentModels;
  const monaco = { editor: { createDiffEditor: () => ({ setModel(models) { currentModels = models; }, dispose() {} }), createModel(value) { const model = { value, disposed: false, dispose() { this.disposed = true; } }; allocated.push(model); return model; } } };
  const { renderGradebook, disposeGradebook } = await import('../src/teacher-gradebook.mjs'); t.after(disposeGradebook);
  await renderGradebook(host, monaco);
  for (const text of ['학생 승인 처리 이력 (3)', '신규 학생 승인', '기존 학생 연결', '등록 거절', '학생 정보 없음', '연결 대상: 1반 1번 학생']) assert.ok(host.text().includes(text), text);
  assert.equal(host.all(node => node.tag === 'time').length, 3);
  const search = host.find(node => node.type === 'search');
  const recordCards = host.all(node => node.tag === 'article' && node.children.some(child => child.className === 'result-summary'));
  search.value = '다른 프로필';
  search.dispatchEvent(new Event('input'));
  assert.ok(recordCards.every(card => card.hidden));
  assert.equal(host.find(node => node.textContent === '일치하는 학생과 제출이 없습니다.').hidden, true);
  search.value = '없는 이름';
  search.dispatchEvent(new Event('input'));
  assert.equal(host.find(node => node.textContent === '일치하는 학생과 제출이 없습니다.').hidden, false);
  search.value = '';
  search.dispatchEvent(new Event('input'));
  assert.ok(recordCards.every(card => !card.hidden));
  const checks = host.all(node => node.tag === 'input' && node.type === 'checkbox');
  for (const checkbox of checks) { checkbox.checked = true; checkbox.dispatchEvent(new Event('change')); }
  const compareButton = host.find(node => node.textContent === '선택한 두 제출 코드 비교');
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
  assert.ok(host.text().includes('학생 승인 처리 이력 (3)'), '삭제를 취소하면 화면을 유지한다');
  data.approvals = []; data.records = []; const empty = new Element('main'); await renderGradebook(empty, monaco);
  assert.ok(empty.text().includes('아직 승인 처리 이력이 없습니다.')); assert.ok(empty.text().includes('가져온 제출이 없습니다.'));
});

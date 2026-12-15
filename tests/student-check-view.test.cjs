'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.children = []; this.style = {}; this.attributes = {}; }
  append(...children) { this.children.push(...children); }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  all(fn) { return [...(fn(this) ? [this] : []), ...this.children.flatMap(child => child.all(fn))]; }
}
test('학생 채점 결과가 통과/실패 카드와 예상/실제 출력으로 구분된다', async t => {
  const old = global.document;
  t.after(() => { global.document = old; });
  global.document = { createElement: tag => new Element(tag) };
  const { renderStudentCheck, renderCheckMessage } = await import('../src/shared/student-check-view.mjs');
  const host = new Element('div');
  const tests = [{ id: 'a', type: 'console', input: '1' }, { id: 'b', type: 'console', input: '2' }];
  renderStudentCheck(host, { title: '더하기', tests, result: { passed: false, score: 50, details: [
    { id: 'a', passed: true, stdout: '2\n', expectedOutput: '2\n' },
    { id: 'b', passed: false, stdout: '', expectedOutput: ' 4\n' }
  ] } });
  const cards = host.all(n => n.tag === 'details');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].open, false);
  assert.equal(cards[1].open, true);
  assert.ok(host.all(n => n.textContent === '통과 1').length);
  assert.ok(host.all(n => n.textContent === '미통과 1').length);
  assert.ok(host.all(n => n.textContent === '예상 출력').length);
  assert.ok(host.all(n => n.textContent === '실제 출력').length);
  assert.ok(host.all(n => n.textContent === ' 4\n').length);
  assert.ok(host.all(n => n.textContent === '(출력 없음)').length);
  assert.ok(host.all(n => n.textContent === '50점').length);
  renderCheckMessage(host, '정답 확인 중…', 'waiting');
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].attributes.role, 'status');
});
test('최소 공개 피드백 및 숨겨진 입력값을 새 결과 UI에서도 노출하지 않는다', async t => {
  const old = global.document;
  t.after(() => { global.document = old; });
  global.document = { createElement: tag => new Element(tag) };
  const { renderStudentCheck } = await import('../src/shared/student-check-view.mjs');
  const host = new Element('div');
  const tests = [{ id: 'a', type: 'console', visibility: 'hidden', input: 'secret-input', expectedOutput: 'secret-answer' }];
  renderStudentCheck(host, { theory: true, title: '개념', result: { passed: true, score: 5, details: [{ id: 'read', stage: 'answer', passed: true, label: '읽기 완료' }] } });
  assert.equal(host.all(node => node.className === 'student-check-outcome')[0].textContent, '읽기 완료');
  assert.equal(host.all(node => node.className === 'student-check-counts').length, 0);
  renderStudentCheck(host, { practice: true, result: { passed: true, score: 10, details: [] } });
  assert.equal(host.all(node => node.className === 'student-check-outcome')[0].textContent, '연습 통과');
  assert.equal(host.all(node => node.className === 'student-check-score').length, 0, '연습 결과에 얻은 점수처럼 보이는 값을 붙이지 않는다');
  renderStudentCheck(host, { tests, minimal: true, result: { passed: false, details: [{ stage: 'compile', passed: false, stderr: 'missing ;' }] } });
  assert.ok(host.all(n => n.textContent === 'missing ;').length);
  assert.ok(!host.all(n => ['예상 출력', '실제 출력', '입력값', '통과 0', 'secret-answer'].includes(n.textContent)).length);
  renderStudentCheck(host, { tests, result: { passed: false, details: [{ id: 'a', passed: false, stdout: 'wrong', expectedOutput: 'visible' }] } });
  assert.ok(!host.all(n => n.textContent === 'secret-input').length);
  assert.ok(host.all(n => n.textContent === 'visible').length);
  renderStudentCheck(host, { tests, result: { passed: false, details: [{ id: 'a', passed: false, stdout: 'wrong', compareOutput: false }] } });
  assert.ok(!host.all(n => n.textContent === '실제 출력').length);
});

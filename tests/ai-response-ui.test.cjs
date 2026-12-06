'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
class Node extends EventTarget {
  constructor(tag) { super(); this.tag = tag; this.dataset = {}; this.children = []; this.textContent = ''; }
  get childNodes() { return this.children; }
  append(...nodes) { for (const n of nodes) { n.remove(); this.children.push(n); n.parent = this; } }
  insertBefore(node, before) { node.remove(); const index = before ? this.children.indexOf(before) : this.children.length; this.children.splice(index, 0, node); node.parent = this; }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; } }
  querySelector(sel) { return this.children.find(n => n.className === sel.slice(1)) || null; }
  isEqualNode(other) { return this.tag === other.tag && this.textContent === other.textContent && this.children.length === other.children.length && this.children.every((n, i) => n.isEqualNode(other.children[i])); }
}
test('AI 작업 카드는 상태만 달라져도 동일한 제목, 아이콘, 상세와 diff DOM을 유지한다', async t => {
  const old = global.document; t.after(() => { global.document = old; });
  global.document = { createElement: tag => new Node(tag) };
  const { paintStableStep } = await import('../src/shared/ai-response.mjs');
  const card = new Node('div');
  const make = () => ({ icon: () => new Node('icon'), statusText: '상태', tools: open => {
    const tools = new Node('div'), detail = new Node('details'); detail.className = 'aia-step-details'; detail.open = !!open; tools.append(detail); return tools;
  }, diff: () => new Node('details') });
  const event = { label: '문제', status: 'working', items: ['설명'], diff: [{ before: 'A', after: 'B' }] };
  paintStableStep(card, event, make());
  const [icon, title, state, tools, diff] = card.children; tools.children[0].open = true; diff.open = true;
  paintStableStep(card, { ...event, status: 'done' }, { ...make(), statusText: '완료' });
  assert.deepEqual(card.children, [icon, title, state, tools, diff]);
  assert.equal(state.textContent, '완료'); assert.equal(diff.open, true);
  paintStableStep(card, { ...event, status: 'failed', error: '오류' }, make());
  assert.equal(card.children[0], icon); assert.equal(card.children[4], diff);
  assert.equal(card.children[3].children[0].open, true);
});
test('AI 채팅은 이전 내용을 읽는 중 스크롤을 강제로 이동시키지 않는다', async () => {
  const { createAiScrollFollower } = await import('../src/shared/ai-response.mjs');
  const log = new Node('div'); Object.assign(log, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 });
  const scroll = createAiScrollFollower(log); scroll(); assert.equal(log.scrollTop, 800);
  log.scrollTop = 300; log.dispatchEvent(new Event('scroll')); log.scrollHeight = 1300; scroll();
  assert.equal(log.scrollTop, 300); scroll(true); assert.equal(log.scrollTop, 1100);
});
test('스트리밍 Markdown은 변경되지 않은 블록을 다시 마운트하지 않는다', async t => {
  const old = global.document; t.after(() => { global.document = old; }); global.document = { createElement: tag => new Node(tag) };
  const { paintStableMarkdown } = await import('../src/shared/ai-response.mjs');
  const host = new Node('div');
  const render = (parent, text) => { for (const line of text.split('\n')) { const n = new Node('p'); n.textContent = line; parent.append(n); } };
  paintStableMarkdown(host, '첫 문단\n두 번째', render); const first = host.children[0], second = host.children[1];
  paintStableMarkdown(host, '첫 문단\n두 번째 문단', render);
  assert.equal(host.children[0], first); assert.notEqual(host.children[1], second);
  const updated = host.children[1]; paintStableMarkdown(host, '첫 문단\n두 번째 문단', render); assert.equal(host.children[1], updated);
});

test('Clio composer ignores IME confirmation and inserts @ without dropping selected text', async () => {
  const { isAiComposition, insertAiMention } = await import('../src/shared/ai-composer.mjs');
  assert.equal(isAiComposition({ isComposing: true, key: 'Enter' }), true);
  assert.equal(isAiComposition({ keyCode: 229, key: 'Enter' }), true);
  assert.equal(isAiComposition({ key: 'Enter' }), false);
  const input = { value: '앞 문장 뒤', maxLength: 30, selectionEnd: 4, focus() {}, setSelectionRange(start, end) { this.selectionEnd = end; } };
  assert.equal(insertAiMention(input), true);
  assert.equal(input.value, '앞 문장 @ 뒤');
  assert.equal(input.selectionEnd, 6);
  input.maxLength = input.value.length;
  assert.equal(insertAiMention(input), false);
});
test('Clio distinguishes credentials, CLI availability and the selected local model', async () => {
  const { aiConnectionLabel } = await import('../src/shared/ai-composer.mjs');
  assert.equal(aiConnectionLabel(null), '연결 상태 확인 중');
  assert.equal(aiConnectionLabel({ kind: 'key', loggedIn: false }), '연결 필요');
  assert.match(aiConnectionLabel({ kind: 'key', loggedIn: true }), /응답 미확인/);
  assert.match(aiConnectionLabel({ kind: 'cli', loggedIn: true }), /CLI 감지됨/);
  const provider = { kind: 'local', loggedIn: true }, status = { local: { models: [{ id: 'a' }] } };
  assert.equal(aiConnectionLabel(provider, status, 'b'), '모델 다운로드 필요');
  assert.equal(aiConnectionLabel(provider, status, 'a'), '로컬 모델 준비됨');
  assert.equal(aiConnectionLabel(provider, { local: { error: 'failed' } }, 'a'), '로컬 실행 오류');
});

test('Clio distinguishes cancelled, quota, credentials, missing model and network failures', async () => {
  const { aiFailureInfo } = await import('../src/shared/ai-composer.mjs');
  for (const [detail, kind] of [
    ['AI 요청을 취소했습니다.', 'cancelled'],
    ['Groq 사용량 한도에 도달했습니다.', 'quota'],
    ['Gemini 로그인 정보(API 키)가 올바르지 않거나 권한이 없습니다.', 'auth'],
    ['로컬 AI(Ollama)가 실행 중이 아닙니다.', 'model'],
    ['AI에 연결할 수 없습니다. 인터넷 연결과 서버 주소를 확인하세요.', 'network'],
    ['AI 요청 실패', 'failure']
  ]) {
    const result = aiFailureInfo(detail);
    assert.equal(result.kind, kind);
    assert.equal(result.detail, detail);
    assert.ok(result.title);
  }
});

test('teacher review selects only known IDs, locks in flight and restores selection on failure', async () => {
  const { createAiReviewSelection } = await import('../src/shared/ai-response.mjs');
  const review = createAiReviewSelection(['a', 'b', 'c']);
  assert.equal(review.count, 3);
  review.set('b', false); review.set('unknown', true);
  assert.deepEqual(review.begin(), ['a', 'c']);
  review.setAll(false);
  assert.equal(review.count, 2);
  assert.equal(review.begin(true), null);
  review.unlock(); review.setAll(false);
  assert.equal(review.begin(), null);
  assert.deepEqual(review.begin(true), []);
  review.unlock(); review.setAll(true);
  assert.deepEqual(review.begin(), ['a', 'b', 'c']);
});
test('model search keeps the current model first and does not invent recommendations or quota', async () => {
  const { filterAiModels, aiSessionUsageLabel } = await import('../src/shared/ai-response.mjs');
  const models = [['a', 'Alpha'], ['b', 'Beta'], ['c', 'Alpha Light']];
  assert.deepEqual(filterAiModels(models, 'c', 'alpha'), [models[2], models[0]]);
  assert.deepEqual(filterAiModels(models, 'b', 'missing'), []);
  assert.deepEqual(models[0], ['a', 'Alpha']);
  assert.equal(aiSessionUsageLabel({}), '');
  assert.equal(aiSessionUsageLabel({ costUsage: { accountedMicros: 500000, unpricedRequests: 1 }, preferences: { costPolicy: { sessionBudgetMicros: 1000000 } } }), '이번 앱 실행 추정액 $0.5 / 예산 $1 · 비용 미확인 1회');
});

test('Skill summary deduplicates trusted labels and records fallback separately from execution', async () => {
  const { summarizeAiSkills } = await import('../src/shared/ai-response.mjs');
  assert.deepEqual(summarizeAiSkills([{ names: ['learning-guide', 'code-note'] }, { names: ['code-note', 'unknown'], reason: 'tool-fallback' }]), { labels: ['개념 설명 및 학습 힌트', '코드 메모'], fallback: true });
  assert.deepEqual(summarizeAiSkills([{ names: null }]), { labels: [], fallback: false });
});
test('unsent drafts are isolated by workspace and student, consumed on return and cleared on detach', async () => {
  const { createAiProblemDrafts } = await import('../src/shared/ai-response.mjs');
  const drafts = createAiProblemDrafts(2);
  const a = { workspaceId: 'w', studentId: 's', problemId: 'a', allowed: true };
  const b = { ...a, problemId: 'b' };
  const other = { ...a, studentId: 'other' };
  assert.equal(drafts.switch(null, a, ''), '');
  assert.equal(drafts.switch(a, b, '질문 A'), '');
  assert.equal(drafts.switch(b, a, '질문 B'), '질문 A');
  assert.equal(drafts.switch(a, b, ''), '질문 B');
  assert.equal(drafts.switch(b, other, '비공개'), '');
  assert.equal(drafts.switch(other, a, '다른 학생'), '');
  drafts.switch(a, b, '임시');
  drafts.clear();
  assert.equal(drafts.switch(b, a, ''), '');
});

test('history title search preserves authorized ordering and labels calendar days', async () => {
  const { filterAiSessions, aiSessionWhen } = await import('../src/shared/ai-response.mjs');
  const sessions = [{ title: 'Java 배열', id: 'a' }, { title: 'Python 반복문', id: 'b' }, { title: 'Java 반복문', id: 'c' }];
  assert.deepEqual(filterAiSessions(sessions, ' java '), [sessions[0], sessions[2]]);
  assert.deepEqual(filterAiSessions(sessions, '없는 제목'), []);
  assert.deepEqual(filterAiSessions(sessions, ''), sessions);
  assert.equal(aiSessionWhen(new Date(2026, 11, 5, 23, 59), new Date(2026, 11, 6, 0, 1)), '어제');
  assert.equal(aiSessionWhen('invalid'), '날짜 미확인');
});

test('Clio copies only explicit HTTP(S) addresses without credentials or local path navigation', async () => {
  const { aiCopyableLink } = await import('../src/shared/ai-response.mjs');
  assert.equal(aiCopyableLink('https://example.com/docs?q=java#loop'), 'https://example.com/docs?q=java#loop');
  assert.equal(aiCopyableLink('http://localhost:8080/'), 'http://localhost:8080/');
  for (const value of ['javascript:alert(1)', 'file:///C:/secret.txt', 'C:/secret.txt', 'https://', 'https://user:pass@example.com/', 'https://example.com/ bad', null])
    assert.equal(aiCopyableLink(value), '');
});

test('streaming preserves interactive state in an unchanged Markdown block', async t => {
  const old = global.document; t.after(() => { global.document = old; });
  global.document = { createElement: tag => new Node(tag) };
  const { paintStableMarkdown } = await import('../src/shared/ai-response.mjs');
  const host = new Node('div');
  const render = (parent, text) => {
    for (const line of text.split('\n')) {
      const node = new Node('div'); node.textContent = line;
      Object.defineProperty(node, 'outerHTML', { get: () => node.textContent + (node.wrapped ? ':wrapped' : '') });
      parent.append(node);
    }
  };
  paintStableMarkdown(host, 'code\nfirst', render);
  const original = host.children[0]; original.wrapped = true;
  paintStableMarkdown(host, 'code\nsecond', render);
  assert.equal(host.children[0], original);
  assert.equal(original.wrapped, true);
  assert.equal(host.children[1].textContent, 'second');
  paintStableMarkdown(host, 'changed\nsecond', render);
  assert.notEqual(host.children[0], original);
});

test('teacher drafts do not cross workspaces, are bounded and clear on closing the workspace', async () => {
  const { createAiWorkspaceDrafts } = await import('../src/shared/ai-response.mjs');
  const drafts = createAiWorkspaceDrafts(2);
  assert.equal(drafts.switch(null, 'a', ''), '');
  assert.equal(drafts.switch('a', 'a', '동일'), '동일');
  assert.equal(drafts.switch('a', 'b', 'A 문제 요청'), '');
  assert.equal(drafts.switch('b', 'a', 'B 문제 요청'), 'A 문제 요청');
  assert.equal(drafts.switch('a', 'c', 'A 수정'), '');
  assert.equal(drafts.switch('c', 'd', 'C 요청'), '');
  assert.equal(drafts.switch('d', 'b', ''), '', '오래된 초안은 한도에서 제거된다');
  assert.equal(drafts.switch('b', 'a', ''), 'A 수정');
  assert.equal(drafts.switch('a', null, '닫기'), '');
  assert.equal(drafts.switch(null, 'c', ''), '');
  drafts.clear();
});

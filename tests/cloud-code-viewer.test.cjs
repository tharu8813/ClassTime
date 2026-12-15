'use strict';
// 공통 읽기 전용 코드 뷰어(src/shared/code-viewer.mjs)와 실시간 학습 현황의 과거 채점 코드 열람·자동 갱신 일시 중지.
// Monaco는 최소 모의 객체로 대신한다(실제 화면 확인은 별도).
const { test } = require('node:test');
const assert = require('node:assert/strict');

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };

class Element extends EventTarget {
  constructor(tag) {
    super();
    Object.assign(this, { tag, children: [], attributes: {}, style: {}, textContent: '', disabled: false, value: '', className: '' });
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
  focus() {}
  all(pred) { return [...(pred(this) ? [this] : []), ...this.children.flatMap(c => c.all(pred))]; }
  find(pred) { return this.all(pred)[0]; }
  text() { return [this.textContent, ...this.children.map(c => c.text())].join(' '); }
}

function installDom(t) {
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  global.document = { body: new Element('body'), createElement: tag => new Element(tag), createElementNS: (_ns, tag) => new Element(tag) };
  global.window = { addEventListener() {}, removeEventListener() {} };
}

function fakeMonaco() {
  const log = { created: [], models: [], findRuns: 0 };
  const monaco = {
    editor: {
      defineTheme() {}, setTheme() {},
      createModel(value, language) {
        const model = { value, language, disposed: false, getValue() { return this.value; }, setValue(v) { this.value = v; log.setValue = (log.setValue || 0) + 1; }, dispose() { this.disposed = true; } };
        log.models.push(model);
        return model;
      },
      create(host, options) {
        const editor = {
          options, model: options.model || null, view: null, disposed: false,
          getModel() { return this.model; },
          setModel(model) { this.model = model; this.view = null; },
          saveViewState() { return this.view; },
          restoreViewState(view) { this.view = view; },
          getAction(id) { return id === 'actions.find' ? { run() { log.findRuns++; } } : null; },
          onDidChangeCursorSelection(cb) { editor.fireSelection = cb; },
          focus() {},
          dispose() { this.disposed = true; }
        };
        log.created.push(editor);
        return editor;
      }
    }
  };
  return { monaco, log };
}

const click = node => node.dispatchEvent(new Event('click'));
const button = (root, label) => root.find(n => n.tag === 'button' && n.textContent === label);

test('code viewer: read-only Monaco, language per file, view state kept across revisions, search, dispose', async t => {
  installDom(t);
  const { createReadOnlyCodeViewer, languageForPath, selectionToLines } = await import('../src/shared/code-viewer.mjs');
  assert.equal(languageForPath('src/Main.java'), 'java');
  assert.equal(languageForPath('main.PY'), 'python');
  assert.equal(languageForPath('Program.cs'), 'csharp');
  assert.equal(languageForPath('README'), 'plaintext');
  assert.deepEqual(selectionToLines({ startLineNumber: 3, startColumn: 4, endLineNumber: 5, endColumn: 2 }), { anchor: 3, start: 3, end: 5 });
  assert.deepEqual(selectionToLines({ startLineNumber: 2, startColumn: 1, endLineNumber: 4, endColumn: 1 }), { anchor: 2, start: 2, end: 3 });

  const { monaco, log } = fakeMonaco();
  const picked = [];
  const viewer = createReadOnlyCodeViewer({ monaco, onSelectLines: sel => picked.push(sel) });
  viewer.setFiles([{ path: 'Main.java', content: 'class A {}', origin: 'student' }, { path: 'util.py', content: 'x = 1', origin: 'student' }], 'rev1');
  const editor = log.created[0];
  assert.equal(log.created.length, 1);
  assert.equal(editor.options.readOnly, true);
  assert.equal(editor.options.domReadOnly, true);
  assert.equal(editor.options.lineNumbers, 'on');
  assert.equal(editor.getModel().language, 'java');

  // 스크롤 위치(보기 상태)는 같은 파일의 새 리비전에서도 유지된다.
  editor.view = { scrollTop: 420 };
  viewer.setFiles([{ path: 'Main.java', content: 'class A { int b; }', origin: 'student' }, { path: 'util.py', content: 'x = 1', origin: 'student' }], 'rev2');
  assert.equal(editor.getModel().getValue(), 'class A { int b; }');
  assert.deepEqual(editor.view, { scrollTop: 420 });
  assert.equal(log.created.length, 1, 'same editor instance is reused');
  viewer.setFiles([{ path: 'Main.java', content: 'ignored' }], 'rev2');
  assert.equal(editor.getModel().getValue(), 'class A { int b; }', 'same source key is a no-op');

  // 다중 파일 탐색 + 파일별 보기 상태
  click(button(viewer.element, 'util.py'));
  await flush();
  assert.equal(editor.getModel().language, 'python');
  click(button(viewer.element, 'Main.java'));
  await flush();
  assert.deepEqual(editor.view, { scrollTop: 420 });

  // 코드 검색은 Monaco 찾기 위젯
  click(button(viewer.element, '코드 검색'));
  await flush();
  assert.equal(log.findRuns, 1);

  // 사용자의 줄 선택만 피드백 위치로 전달한다(모델 교체로 생긴 선택은 무시).
  editor.fireSelection({ source: 'mouse', selection: { startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 3 } });
  editor.fireSelection({ source: 'modelChange', selection: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 } });
  assert.deepEqual(picked.filter(Boolean).map(s => [s.start, s.end]), [[2, 2]]);

  viewer.dispose();
  assert.equal(editor.disposed, true);
  assert.ok(log.models.every(m => m.disposed));
});

test('code viewer without Monaco falls back to a text table (no HTML interpretation)', async t => {
  installDom(t);
  const { createReadOnlyCodeViewer } = await import('../src/shared/code-viewer.mjs');
  const viewer = createReadOnlyCodeViewer({});
  viewer.setFiles([{ path: 'a.cs', content: '<img src=x onerror=alert(1)>\nline2' }], 'k');
  assert.equal(viewer.usesMonaco, false);
  assert.ok(viewer.element.all(n => n.tag === 'code').some(n => n.textContent === '<img src=x onerror=alert(1)>'));
  assert.ok(!viewer.element.find(n => n.tag === 'button' && n.textContent === '코드 검색'));
});

test('live tab: past graded revision opens its immutable snapshot; auto refresh pauses and resumes', async t => {
  installDom(t);
  const { createLiveLearningTab } = await import('../src/shared/live-learning-ui.mjs');
  const WS = '9a2b7c1d-0000-4000-8000-000000000001', EN = '9a2b7c1d-0000-4000-8000-000000000002', PR = '9a2b7c1d-0000-4000-8000-000000000003';
  const calls = [];
  const client = {
    getLiveOverview: async () => { calls.push('overview'); return { ok: true, serverTime: '2026-12-14T00:00:00Z', offlineAfterSeconds: 75, items: [{ enrollmentId: EN, studentDisplayName: '학생1', online: true, enrollmentStatus: 'active', lastSeenAt: null, currentProblemTitle: null, completedProblems: 0, totalProblems: 1, correctProblems: 0, incorrectProblems: 0, pendingReviewProblems: 1, lastDraftSyncedAt: null }] }; },
    getLiveStudent: async () => ({ ok: true, items: [{ problemId: PR, problemTitle: '문제', deferredGrading: true, state: 'in_progress', draftRevision: 3, draftObjectId: 'cur', draftSha256: 'c'.repeat(64), draftUpdatedAt: '2026-12-14T00:00:00Z', countedAttempts: 0, maxPoints: 10, officialPassed: null, liveGrade: { gradeId: '7', passed: false, score: 0, maxPoints: 10, reviewedRevision: 1, recordedAt: '2026-12-14T00:00:00Z' }, liveGradeCount: 1 }] }),
    loadLiveDraftCode: async payload => { calls.push(['code', payload.draftObjectId, payload.draftSha256]); return { ok: true, manifest: {}, files: [{ path: 'Main.java', content: payload.draftObjectId === 'old' ? 'old code' : 'new code' }] }; },
    listLiveGrades: async () => ({ ok: true, items: [{ gradeId: '7', passed: false, score: 0, maxPoints: 10, reason: '', feedback: '', reviewedRevision: 1, reviewObjectId: 'old', reviewSha256: 'a'.repeat(64), recordedByName: '교사', recordedAt: '2026-12-14T00:00:00Z' }] }),
    recordLiveGrade: async () => ({ ok: true })
  };
  const host = new Element('div');
  let tab;
  const rerender = () => { host.replaceChildren(tab.render()); };
  tab = createLiveLearningTab({ client, cloudWorkspaceId: WS, rerender, isActive: () => true, showError: () => {} });
  t.after(() => tab.dispose());
  tab.start();
  await flush();
  assert.equal(calls.filter(c => c === 'overview').length, 1);
  click(button(host, '자동 갱신 일시 중지'));
  await flush();
  assert.equal(tab.state.paused, true);
  assert.ok(button(host, '자동 갱신 다시 시작'));

  click(button(host, '열기'));
  await flush();
  click(host.find(n => n.tag === 'button' && n.attributes['aria-label']?.startsWith('문제 보기')));
  await flush();
  assert.ok(host.text().includes('new code'));
  click(button(host, '그때 코드'));
  await flush();
  assert.deepEqual(calls.at(-1), ['code', 'old', 'a'.repeat(64)]);
  assert.ok(host.text().includes('old code'));
  assert.ok(host.text().includes('채점했을 때의 코드입니다. 학생은 그 뒤에 코드를 고쳤습니다.'));
  assert.equal(button(host, '다시 채점해 보내기').disabled, true, 'old code is never graded as the current one');
  click(button(host, '지금 코드 보기'));
  await flush();
  assert.ok(host.text().includes('new code'));

  click(button(host, '자동 갱신 다시 시작'));
  await flush();
  assert.equal(tab.state.paused, false);
  assert.equal(calls.filter(c => c === 'overview').length, 2, 'resume polls immediately');
});

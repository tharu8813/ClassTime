const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.open = false; }
  append(...children) { this.children.push(...children); }
  addEventListener(event, handler) { this.events[event] = handler; }
}
function labels(node) { return node.children.filter(child => child.tag === 'label').map(child => child.children[0].textContent); }
function control(node, title) { return node.children.find(child => child.tag === 'label' && child.children[0].textContent === title)?.children[1]; }

test('authoring policy groups advanced controls, preserves scope and editing behavior', async () => {
  const { authoringPolicy } = await import('../src/shared/authoring-policy.mjs');
  const prior = global.document;
  global.document = { createElement: tag => new Element(tag) };
  try {
    for (const language of [undefined, 'java', 'python', 'csharp', 'quiz']) {
      const host = new Element('div');
      const target = { settings: { memoryMb: 256 } };
      let changes = 0;
      authoringPolicy(host, target, { memoryMb: 512, runCpuSeconds: 20 }, () => changes++, language);
      assert.deepEqual(labels(host), ['정답 확인 횟수', '통과 기준 (%)', '확인 소진 후', '피드백 공개', '부분 점수', '소진 시 다음 문제 해제']);
      const advanced = host.children.find(child => child.tag === 'details');
      if (language === 'quiz') {
        assert.equal(advanced, undefined);
        continue;
      }
      assert.equal(advanced.open, false);
      assert.equal(advanced.children[0].tag, 'summary');
      assert.equal(advanced.children[0].textContent, '고급 설정');
      const grid = advanced.children.find(child => child.className === 'policy-advanced-grid');
      assert.ok(labels(grid).includes('출력 비교'));
      assert.ok(labels(grid).includes('채점 시간 제한 (ms)'));
      assert.equal(labels(grid).includes('Java 소스 버전'), !language || language === 'java');
      assert.equal(labels(grid).includes('Java 실행 클래스'), !language || language === 'java');
      const memory = control(grid, '메모리 제한 (MB)');
      assert.equal(memory.value, 256);
      assert.equal(memory.placeholder, '512 (상속)');
      memory.value = '384'; memory.events.change();
      assert.equal(target.settings.memoryMb, 384);
      memory.value = ''; memory.events.change();
      assert.equal(Object.hasOwn(target.settings, 'memoryMb'), false);
      const cpu = control(grid, '[실행] CPU 시간 제한 (초)');
      assert.equal(cpu.placeholder, '20 (상속)');
      assert.equal(changes, 2);
      assert.equal(control(grid, '출력 비교').value, '');
    }
    const standalone = new Element('div'), separate = new Element('div'), separateDraft = { settings: { memoryMb: 256 } };
    authoringPolicy(standalone, separateDraft, { memoryMb: 512 }, () => {}, 'python', { advancedHost: separate });
    assert.equal(standalone.children.find(child => child.tag === 'details'), undefined);
    const separateGrid = separate.children.find(child => child.className === 'policy-advanced-grid');
    assert.ok(labels(separateGrid).includes('출력 비교'));
    assert.equal(labels(separateGrid).includes('Java 실행 클래스'), false);
    const separateMemory = control(separateGrid, '메모리 제한 (MB)');
    separateMemory.value = ''; separateMemory.events.change();
    assert.equal(Object.hasOwn(separateDraft.settings, 'memoryMb'), false);
    assert.equal(separateMemory.placeholder, '512 (상속)');
    const host = new Element('div'), draft = { settings: {} };
    authoringPolicy(host, draft, {}, () => {}, undefined, { live: true });
    const grid = host.children.find(child => child.tag === 'details').children.find(child => child.className === 'policy-advanced-grid');
    const cpu = control(grid, '[실행] CPU 시간 제한 (초)');
    cpu.value = '15'; cpu.events.input();
    assert.equal(draft.settings.runCpuSeconds, 15);
  } finally {
    if (prior === undefined) delete global.document;
    else global.document = prior;
  }
});

test('학생·교사 화면의 기본 확인 횟수는 채점 엔진 기본값과 같다', async () => {
  const { PROGRAM_DEFAULTS } = await import('../src/shared/authoring-policy.mjs');
  const { DEFAULT_SETTINGS } = require('../core/workspace.cjs');
  assert.equal(PROGRAM_DEFAULTS.attemptLimit, DEFAULT_SETTINGS.attemptLimit);
});

test('범위를 벗어난 정책 값은 저장 대상에 넣지 않아 자동 저장 전체가 막히지 않는다', async () => {
  const { authoringPolicy } = await import('../src/shared/authoring-policy.mjs');
  const prior = global.document;
  global.document = { createElement: tag => new Element(tag) };
  try {
    const host = new Element('div'), target = { settings: { timeLimitMs: 2000 } };
    let changes = 0;
    authoringPolicy(host, target, {}, () => changes++, 'java', { live: true });
    const grid = host.children.find(child => child.tag === 'details').children.find(child => child.className === 'policy-advanced-grid');
    const time = control(grid, '채점 시간 제한 (ms)'), wrap = grid.children.find(child => child.children?.[1] === time);
    time.value = '70000'; time.events.input();
    assert.equal(target.settings.timeLimitMs, 2000, '마지막 올바른 값을 유지한다');
    assert.equal(changes, 0);
    const warning = wrap.children.find(child => child.className === 'field-warning');
    assert.match(warning.textContent, /100~60000/); assert.equal(warning.hidden, false);
    time.value = '2.5'; time.events.input(); assert.equal(target.settings.timeLimitMs, 2000);
    time.value = '3000'; time.events.input();
    assert.equal(target.settings.timeLimitMs, 3000); assert.equal(warning.hidden, true); assert.equal(changes, 1);
    const percent = control(host, '통과 기준 (%)');
    percent.value = '0'; percent.events.input(); assert.equal(Object.hasOwn(target.settings, 'passPercent'), false);
    percent.value = '80'; percent.events.input(); assert.equal(target.settings.passPercent, 80);
    const main = control(grid, 'Java 실행 클래스');
    main.value = 'app.'; main.events.input(); assert.equal(Object.hasOwn(target.settings, 'mainClass'), false);
    main.value = 'app.Main'; main.events.input(); assert.equal(target.settings.mainClass, 'app.Main');
    // Every value the form accepts is one the workspace accepts.
    const { normalizeSettings } = require('../core/workspace.cjs');
    assert.doesNotThrow(() => normalizeSettings(target.settings));
  } finally { global.document = prior; }
});

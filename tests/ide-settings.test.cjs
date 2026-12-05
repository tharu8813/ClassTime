const { test } = require('node:test');
const assert = require('node:assert/strict');
test('개인 편집기 설정은 정책을 포함하지 않고 잘못된 값과 단축키 충돌을 복구', async () => {
  const { readIdeSettings, validateShortcuts, IDE_DEFAULTS } = await import('../src/shared/ide-settings.mjs');
  const preferences = readIdeSettings({ getItem: () => JSON.stringify({ fontSize: 200, panelSide: 'right', attemptLimit: 999, shortcuts: { run: 'Ctrl+S' } }) });
  assert.equal(preferences.fontSize, 14); assert.equal(preferences.panelSide, 'right'); assert.equal(preferences.attemptLimit, undefined);
  assert.deepEqual(preferences.shortcuts, IDE_DEFAULTS.shortcuts);
  assert.throws(() => validateShortcuts({ ...IDE_DEFAULTS.shortcuts, run: 'Shift+Ctrl+F' }), /충돌|예약/);
  assert.throws(() => validateShortcuts({ ...IDE_DEFAULTS.shortcuts, run: 'anything' }), /형식/);
});
test('단축키 충돌은 충돌한 두 동작 모두에 안내 문구를 만든다', async () => {
  const { shortcutIssues, matchesShortcut, canonicalShortcut, IDE_DEFAULTS } = await import('../src/shared/ide-settings.mjs');
  const issues = shortcutIssues({ ...IDE_DEFAULTS.shortcuts, run: 'Ctrl+S' });
  assert.match(issues.run, /충돌/);
  assert.match(issues.save, /충돌/);
  assert.match(issues.run, /저장/, '충돌 상대 동작의 이름을 알려야 한다');
  assert.equal(issues.check, undefined);
  // 예약된 조합과 형식 오류는 해당 항목에만 표시한다.
  assert.match(shortcutIssues({ ...IDE_DEFAULTS.shortcuts, run: 'Shift+Ctrl+F' }).run, /충돌|예약/);
  assert.match(shortcutIssues({ ...IDE_DEFAULTS.shortcuts, format: 'Ctrl+K', run: 'Shift+Ctrl+F' }).run, /예약/);
  assert.match(shortcutIssues({ ...IDE_DEFAULTS.shortcuts, run: 'nope' }).run, /형식/);
  assert.deepEqual(shortcutIssues(IDE_DEFAULTS.shortcuts), {});
  assert.equal(canonicalShortcut('Shift+Ctrl+F'), 'Ctrl+Shift+F');
  assert.equal(matchesShortcut({ ctrlKey: true, shiftKey: true, key: 'p' }, 'Ctrl+Shift+P'), true);
  assert.equal(matchesShortcut({ ctrlKey: true, key: 'p' }, 'Ctrl+Shift+P'), false);
  assert.equal(matchesShortcut({ key: 'F5' }, 'F5'), true);
  assert.equal(matchesShortcut({ ctrlKey: true, key: 'F5' }, 'F5'), false);
});

test('확장 개인 설정은 허용값만 저장하고 변경 통지를 프로필별로 분리한다', async t => {
  const original = { window: global.window, document: global.document, localStorage: global.localStorage, classtimeSettingsScope: global.classtimeSettingsScope };
  t.after(() => Object.assign(global, original));
  const store = new Map(); global.localStorage = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  global.window = new EventTarget(); global.document = { documentElement: { dataset: {} } }; global.classtimeSettingsScope = 'test-a';
  const { normalizeIdeSettings, readIdeSettings, writeIdeSettings, watchIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const invalid = normalizeIdeSettings({ fontFamily: 'unknown', accent: 'red', teacherStart: 'unknown', fontSize: 20.5, attemptLimit: 999 });
  assert.equal(invalid.fontFamily, 'cascadia'); assert.equal(invalid.accent, 'blue'); assert.equal(invalid.teacherStart, 'workspace'); assert.equal(invalid.fontSize, 14); assert.equal(invalid.attemptLimit, undefined);
  assert.equal(normalizeIdeSettings({ activeView: 'packs' }).activeView, 'packs');
  let notifications = 0; const unsubscribe = watchIdeSettings(() => notifications++);
  writeIdeSettings({ ...readIdeSettings(), teacherStart: 'gradebook', fontFamily: 'd2coding', autoIndent: false, completion: false });
  assert.equal(readIdeSettings().teacherStart, 'gradebook'); assert.equal(readIdeSettings().autoIndent, false); assert.equal(notifications, 1);
  global.classtimeSettingsScope = 'test-b'; writeIdeSettings({ ...readIdeSettings(), accent: 'orange' }); assert.equal(notifications, 1);
  unsubscribe(); global.classtimeSettingsScope = 'test-a'; writeIdeSettings(readIdeSettings()); assert.equal(notifications, 1);
});

test('한글 IME 조합 중이거나 이미 처리된 단축키를 다시 실행하지 않는다', async () => {
  const { matchesShortcut } = await import('../src/shared/ide-settings.mjs');
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    assert.equal(matchesShortcut({ key: 'Enter', ctrlKey: true, ...flags }, 'Ctrl+Enter'), false);
  }
  assert.equal(matchesShortcut({ key: 'Enter', ctrlKey: true }, 'Ctrl+Enter'), true);
});

test('UI text size is normalized independently of code font size', async () => {
  const { normalizeIdeSettings } = await import('../src/shared/ide-settings.mjs');
  assert.equal(normalizeIdeSettings({}).uiTextSize, 'normal');
  assert.equal(normalizeIdeSettings({ uiTextSize: 'invalid' }).uiTextSize, 'normal');
  assert.equal(normalizeIdeSettings({ uiTextSize: 'compact' }).uiTextSize, 'compact');
  const large = normalizeIdeSettings({ uiTextSize: 'large', fontSize: 18 });
  assert.equal(large.uiTextSize, 'large');
  assert.equal(large.fontSize, 18);
});

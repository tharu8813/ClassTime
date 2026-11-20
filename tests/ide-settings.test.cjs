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

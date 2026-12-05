const test = require('node:test');
const assert = require('node:assert/strict');
test('context menu stays inside the viewport', async () => {
  const { menuPosition } = await import('../src/shared/context-menu.mjs');
  assert.deepEqual(menuPosition(990, 790, 220, 160, 1000, 800), { left: 776, top: 636 });
  assert.deepEqual(menuPosition(2, 1, 100, 50, 1000, 800), { left: 4, top: 4 });
});
test('context menu keyboard wraps and handles empty menus', async () => {
  const { menuIndex, buttonMenuAction } = await import('../src/shared/context-menu.mjs');
  assert.equal(menuIndex(2, 3, 'ArrowDown'), 0);
  assert.equal(menuIndex(0, 3, 'ArrowUp'), 2);
  assert.equal(menuIndex(-1, 3, 'ArrowUp'), 2);
  assert.equal(menuIndex(1, 3, 'Home'), 0);
  assert.equal(menuIndex(1, 3, 'End'), 2);
  assert.equal(menuIndex(0, 0, 'Home'), -1);
  let clicked = 0;
  const button = { disabled: true, getAttribute: () => null, textContent: '삭제', click: () => clicked++ };
  const entry = buttonMenuAction(button);
  assert.equal(entry.disabled, true); entry.run(); assert.equal(clicked, 0);
  button.disabled = false; buttonMenuAction(button).run(); assert.equal(clicked, 1);
});

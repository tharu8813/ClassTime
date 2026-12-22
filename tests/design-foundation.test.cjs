'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = path.join(__dirname, '../src');
test('shared CSS entry imports all modules exactly once in cascade order', () => {
  const imports = [...fs.readFileSync(path.join(src, 'workspace.css'), 'utf8').matchAll(/@import '\.\/styles\/([^']+)';/g)].map(m => m[1]);
  assert.deepEqual(imports, ["tokens-themes.css","settings-and-base.css","ide-frame.css","editor.css","components.css","gradebook.css","pages-and-layout.css","commands.css","runtime-and-window.css","motion.css","authoring-and-quiz.css","clio-and-updates.css","workflow-polish.css","student-and-authoring.css","project-explorer.css","execution.css","student-learning-layout.css","teacher-workflow.css","usage-guide.css","teacher-rework.css","student-rework.css","online-rework.css","skeleton.css"]);
  assert.deepEqual([...imports].sort(), fs.readdirSync(path.join(src, 'styles')).filter(name => name.endsWith('.css')).sort());
  const styles = imports.map(name => fs.readFileSync(path.join(src, 'styles', name), 'utf8')).join('\n');
  for (const token of ['font-ui', 'font-label', 'font-control', 'font-reading', 'space-2', 'menu-radius', 'success-fill']) {
    assert.ok(styles.includes('--' + token + ':'), token + ' is defined');
    assert.ok(styles.includes('var(--' + token + ')') || token === 'menu-radius', token + ' is consumed');
  }
  assert.ok(styles.includes("data-ui-text-size='large'"));
  assert.ok(styles.includes("data-ui-text-size='compact'"));
  assert.ok(styles.includes("data-reduced-motion='true'"));
  assert.ok(styles.includes('prefers-reduced-motion: reduce'));
});

test('the hidden attribute is not overridden by component display rules', () => {
  // .start-empty { display: flex } kept the signed-out login card visible after login.
  const tokens = fs.readFileSync(path.join(src, 'styles', 'tokens-themes.css'), 'utf8');
  assert.match(tokens, /^\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/m);
});

test('status colors and micro labels use the canonical theme tokens', () => {
  const styles = fs.readdirSync(path.join(src, 'styles')).filter(name => name.endsWith('.css'))
    .map(name => fs.readFileSync(path.join(src, 'styles', name), 'utf8')).join('\n');
  // --err/--ok follow light, dark and high-contrast themes. Undefined aliases such as
  // --danger/--success silently fall back to one fixed color in every theme.
  assert.doesNotMatch(styles, /var\(--danger(?![\w-])/);
  assert.doesNotMatch(styles, /var\(--success(?![\w-])/);
  assert.doesNotMatch(styles, /font-size:\s*calc\(9px \+ var\(--ui-font-adjust\)\)/);
});

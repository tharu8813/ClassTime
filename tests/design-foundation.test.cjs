'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = path.join(__dirname, '../src');
test('shared CSS entry imports all modules exactly once in cascade order', () => {
  const imports = [...fs.readFileSync(path.join(src, 'workspace.css'), 'utf8').matchAll(/@import '\.\/styles\/([^']+)';/g)].map(m => m[1]);
  assert.deepEqual(imports, ["tokens-themes.css","settings-and-base.css","ide-frame.css","editor.css","components.css","gradebook.css","pages-and-layout.css","commands.css","runtime-and-window.css","motion.css","authoring-and-quiz.css","clio-and-updates.css","workflow-polish.css","student-and-authoring.css","project-explorer.css","execution.css","student-learning-layout.css","teacher-workflow.css"]);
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

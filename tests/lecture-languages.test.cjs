'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { lectureLanguages, normalizeLanguages } = require('../core/lecture-languages.cjs');

test('languages count only problems solved with code, and follow the lecture default', () => {
  const problem = (type, language) => ({ type, settings: language ? { language } : {} });
  const workspace = { settings: { language: 'csharp' }, lessons: [
    { problems: [problem('console', 'java'), problem('method', 'java'), problem('choice', 'python')] },
    { problems: [problem('class'), problem('theory', 'c'), problem('console', 'unknown')] }
  ] };
  assert.deepEqual(lectureLanguages(workspace), [{ language: 'java', problems: 2 }, { language: 'csharp', problems: 1 }]);
  assert.deepEqual(lectureLanguages(null), []);
});

test('language lists from the server or a cache are checked; a missing list stays unknown', () => {
  assert.equal(normalizeLanguages(undefined), undefined);
  assert.deepEqual(normalizeLanguages([{ language: 'c', problems: 1 }, { language: 'java', problems: 3, extra: 1 }, { language: 'c', problems: 9 },
    { language: '<b>', problems: 1 }, { language: 'cpp', problems: -1 }, null]), [{ language: 'java', problems: 3 }, { language: 'c', problems: 1 }]);
});

test('language shares are percentages with one decimal', async () => {
  const { languageShares } = await import('../src/shared/language-bar.mjs');
  assert.deepEqual(languageShares([{ language: 'java', problems: 2 }, { language: 'cpp', problems: 1 }]).map(x => [x.label, x.percent]), [['Java', 66.7], ['C++', 33.3]]);
  assert.deepEqual(languageShares(undefined), []);
});

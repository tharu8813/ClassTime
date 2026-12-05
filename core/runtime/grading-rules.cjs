'use strict';
// Language-neutral grading rules. Keep the published score/required-test semantics unchanged.
function compare(actual, expected, mode) {
  const normalize = x => String(x).replace(/\r\n?/g, '\n');
  if (mode === 'whitespace') return normalize(actual).trim().split(/\s+/).join(' ') === normalize(expected).trim().split(/\s+/).join(' ');
  if (mode === 'trim-lines') return normalize(actual).replace(/[\t ]+$/gm, '').trimEnd() === normalize(expected).replace(/[\t ]+$/gm, '').trimEnd();
  return normalize(actual) === normalize(expected);
}
function scoreTests(problem, tests, details, settings) {
  if (!tests.length) return { passed: false, score: null, available: false, details: [], error: '해당 테스트 세트가 없습니다.' };
  const total = tests.reduce((sum, t) => sum + t.weight, 0), earned = tests.reduce((sum, t, i) => sum + (details[i].passed ? t.weight : 0), 0);
  const anyRequired = tests.some(t => t.required);
  const required = tests.every((t, i) => (anyRequired && !t.required) || details[i].passed);
  const percent = settings.partialCredit ? 100 * earned / total : required ? 100 : 0;
  const infrastructure = details.some(t => !!t.error && !t.canceled);
  return { passed: !infrastructure && required && percent >= settings.passPercent, score: Math.round(problem.points * percent) / 100,
    available: !infrastructure, infrastructure, details };
}
module.exports = { compare, scoreTests };

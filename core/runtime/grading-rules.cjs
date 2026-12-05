// @ts-check
'use strict';
// Language-neutral grading rules. Keep the published score/required-test semantics unchanged.
/** @param {unknown} value */
function normalize(value) { return String(value).replace(/\r\n?/g, '\n'); }
/** @param {unknown} value */
function normalizeOutput(value) { return normalize(value).replace(/[\t ]+$/gm, '').trimEnd(); }
/** @param {unknown} actual @param {unknown} expected @param {string} mode */
function compare(actual, expected, mode) {
  if (mode === 'whitespace') return normalize(actual).trim().split(/\s+/).join(' ') === normalize(expected).trim().split(/\s+/).join(' ');
  if (mode === 'trim-lines') return normalizeOutput(actual) === normalizeOutput(expected);
  return normalize(actual) === normalize(expected);
}
/**
 * @template {{passed: boolean, error?: string|null, canceled?: boolean}} T
 * @param {{points: number}} problem
 * @param {readonly {weight: number, required?: boolean}[]} tests
 * @param {T[]} details
 * @param {{partialCredit?: boolean, passPercent: number}} settings
 * @returns {{passed: boolean, score: number|null, available: boolean, infrastructure?: boolean, details: T[], error?: string}}
 */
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
/** @param {unknown} actual @param {unknown} expected */
function compareOutput(actual, expected) { return compare(actual, expected, 'trim-lines'); }
module.exports = { compare, scoreTests, normalizeOutput, compareOutput };

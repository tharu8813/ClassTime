// @ts-check
'use strict';
// Shared execution outcome contract for compiler, batch and interactive adapters.
// Optional flags are absent on older runners. A resource-limited process never succeeds,
// even when a platform adapter reports a zero exit code.
/**
 * @typedef {object} ProcessOutcome
 * @property {number|null} [exitCode]
 * @property {string} [stdout]
 * @property {string} [stderr]
 * @property {string|null} [error]
 * @property {boolean} [timedOut]
 * @property {boolean} [overflow]
 * @property {boolean} [canceled]
 * @property {boolean} [cpuLimited]
 * @property {boolean} [memoryLimited]
 */
/** @param {ProcessOutcome} result */
function succeeded(result) {
  return result.exitCode === 0 && !result.error && !result.timedOut && !result.overflow
    && !result.canceled && !result.cpuLimited && !result.memoryLimited;
}
module.exports = { succeeded };

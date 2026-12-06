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
 * @property {boolean} [ownerExited]
 */
/** @param {ProcessOutcome} result */
function succeeded(result) {
  return result.exitCode === 0 && !result.error && !result.timedOut && !result.overflow
    && !result.canceled && !result.cpuLimited && !result.memoryLimited && !result.ownerExited;
}
/** @typedef {'normal'|'stopped'|'cpu-limit'|'memory-limit'|'idle-timeout'|'output-limit'|'build-failed'|'error'} ExitReason */
/** @param {ProcessOutcome} result @param {ExitReason|null} [requestedReason] @returns {{reason: ExitReason, message?: string}} */
function describeExit(result, requestedReason = null) {
  const reason = requestedReason || (result.cpuLimited ? 'cpu-limit' : result.memoryLimited ? 'memory-limit'
    : result.canceled ? 'stopped' : result.overflow ? 'output-limit' : result.error || result.timedOut || result.ownerExited ? 'error' : 'normal');
  const message = result.error || (result.ownerExited ? '실행 소유 프로세스가 종료되었습니다.' : '') || (reason === 'error' && result.timedOut ? '실행 시간 제한을 초과했습니다.' : '');
  return { reason, ...(message ? { message } : {}) };
}
/** A command canceled before launch has no output or infrastructure error.
 * @returns {ProcessOutcome}
 */
function canceledProcess() {
  return { exitCode: -1, stdout: '', stderr: '', timedOut: false, overflow: false, error: null, canceled: true };
}
module.exports = { succeeded, describeExit, canceledProcess };

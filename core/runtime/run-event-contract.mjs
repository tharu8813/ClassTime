// @ts-check
/** @typedef {'build-start'|'build-output'|'diagnostics'|'started'|'stdout'|'stderr'|'exit'} RunEventType */
/** @typedef {{runId:string, seq:number, type:RunEventType, data:Record<string,unknown>}} RunEvent */
/** @type {readonly RunEventType[]} */
const TYPES = Object.freeze(['build-start','build-output','diagnostics','started','stdout','stderr','exit']);
/** @param {unknown} value @returns {value is Record<string,unknown>} */
function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
/** @param {unknown} value @returns {value is {runId:string}} */
export function isRunStarted(value) {
  return record(value) && typeof value.runId === 'string' && value.runId.length > 0;
}
/** @param {unknown} value @returns {value is RunEvent} */
export function isRunEvent(value) {
  if (!record(value) || typeof value.runId !== 'string' || !value.runId || typeof value.seq !== 'number' ||
    !Number.isSafeInteger(value.seq) || value.seq < 1 || !TYPES.some(type => type === value.type) || !record(value.data)) return false;
  const { type, data } = value;
  if (type === 'stdout' || type === 'stderr' || type === 'build-output') return typeof data.text === 'string';
  if (type === 'diagnostics') return Array.isArray(data.items);
  if (type === 'exit') return typeof data.reason === 'string' &&
    (data.exitCode === null || (typeof data.exitCode === 'number' && Number.isSafeInteger(data.exitCode)));
  return true;
}
/** Create a per-run event source: strictly increasing sequence and one terminal event.
 * @param {string} runId
 * @param {(event: RunEvent) => void} emit
 */
export function createRunEventSource(runId, emit) {
  let seq = 0, ended = false;
  return {
    /** @param {RunEventType} type @param {Record<string,unknown>} [data] */
    send(type, data = {}) {
      if (ended) return false;
      const event = { runId, seq: seq + 1, type, data };
      if (!isRunEvent(event)) throw new TypeError('Invalid run event: ' + type);
      seq++;
      if (type === 'exit') ended = true;
      emit(event);
      return true;
    },
    get ended() { return ended; }
  };
}
/** Renderer cursor: discard stale, duplicate, reordered and post-terminal events.
 * @param {string} runId
 */
export function createRunEventCursor(runId) {
  let seq = 0, ended = false;
  return {
    /** @param {unknown} value @returns {value is RunEvent} */
    accept(value) {
      if (ended || !isRunEvent(value) || value.runId !== runId || value.seq <= seq) return false;
      seq = value.seq;
      if (value.type === 'exit') ended = true;
      return true;
    }
  };
}

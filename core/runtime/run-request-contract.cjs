// @ts-check
'use strict';
// Runtime IPC data only. The caller still resolves trusted workspace/problem data and permissions.
/** @typedef {{args:string[], mainClass?:string, input?:string, rebuild:boolean}} RunConfig */
/** @typedef {{problemId?:string, lessonId?:string, source?:string, config:RunConfig}} RunStartRequest */
/** @typedef {{runId:string}} RunStarted */
/** @typedef {{runId:string,text:string}} RunInput */
/** @typedef {{bytes:number}} CacheSize */
/** @typedef {{busy:true}|{items:import('./diagnostics.cjs').Diagnostic[],message:string}} DiagnoseResult */
/** @param {unknown} value @returns {Record<string,unknown>} */
function record(value) {
  return value && typeof value === 'object' ? /** @type {Record<string,unknown>} */ (value) : {};
}
/** @param {unknown} config @returns {RunConfig} */
function sanitizeConfig(config) {
  const c = record(config);
  const args = Array.isArray(c.args) ? c.args.slice(0, 50).map(a => String(a).slice(0, 1000)) : [];
  return {
    args,
    ...(typeof c.mainClass === 'string' && /^[\w.$]{1,200}$/.test(c.mainClass) ? { mainClass: c.mainClass } : {}),
    ...(typeof c.input === 'string' ? { input: c.input.slice(0, 100_000) } : {}),
    rebuild: c.rebuild === true
  };
}
/** @param {unknown} value @returns {RunStartRequest} */
function sanitizeStart(value) {
  const p = record(value);
  return {
    ...(typeof p.problemId === 'string' ? {problemId:p.problemId} : {}),
    ...(typeof p.lessonId === 'string' ? {lessonId:p.lessonId} : {}),
    ...(typeof p.source === 'string' ? {source:p.source} : {}),
    config: sanitizeConfig(p.config)
  };
}
/** @param {unknown} value @returns {RunInput} */
function sanitizeInput(value) {
  const p = record(value);
  return { runId: String(p.runId ?? ''), text: String(p.text ?? '') };
}
/** @param {unknown} value @returns {string} */
function sanitizeRunId(value) { return String(record(value).runId ?? ''); }
/** Preserve the legacy stop-current behavior for an absent/falsy run id.
 * @param {unknown} value @returns {string|undefined}
 */
function sanitizeStopId(value) {
  const id = record(value).runId;
  return id ? String(id) : undefined;
}
/** @param {number} bytes @returns {CacheSize} */
function cacheSize(bytes) { return { bytes }; }
/** @param {{ok:boolean,output:string,diagnostics:import('./diagnostics.cjs').Diagnostic[]}} result @returns {DiagnoseResult} */
function diagnoseResult(result) {
  return { items: result.diagnostics.slice(0, 100), message: !result.ok && !result.diagnostics.length ? result.output.slice(0, 1000) : '' };
}
module.exports = { sanitizeConfig, sanitizeStart, sanitizeInput, sanitizeRunId, sanitizeStopId, cacheSize, diagnoseResult };

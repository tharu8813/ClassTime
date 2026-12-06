'use strict';
// Declarative tool → required skill bindings. Skills are guidance, never permissions.
// The calling agent must still enforce scope, approval, file checks and tutor review.
const { bindingsFor } = require('./skill-engine.cjs');
const teacherBindings = bindingsFor('teacher');
const TEACHER = Object.freeze({
  read_workspace: [], read_lesson: [], read_problem: [],
  ...Object.fromEntries(Object.entries(teacherBindings).map(([tool, skill]) => [tool, Object.freeze([skill])]))
});
const STUDENT = bindingsFor('student');
const { ANNOTATION_TOOLS, MAX_ANNOTATION_PROPOSALS } = require('./tutor-tools.cjs');
function teacherRequired(action) {
  if (!Object.hasOwn(TEACHER, action?.op)) return [];
  const names = [...TEACHER[action.op]];
  if (action.op === 'create_problem' || action.op === 'update_problem') {
    let data;
    try { data = JSON.parse(action.data || '{}'); } catch { return names; }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      if (['tests','examples','referenceCode','deferredGrading','assessmentMode','requireIdentityConfirmation'].some(key => Object.hasOwn(data, key))) names.push('test-authoring');
      if (Object.hasOwn(data, 'externalIde')) names.push('external-ide');
    }
  }
  return names;
}
function teacherSchema(base, session, discovery = true) {
  const ops = Object.keys(TEACHER).filter(op => TEACHER[op].every(id => session.has(id)));
  if (discovery) ops.push('read_skill');
  const schema = structuredClone(base);
  schema.properties.actions.items.properties.op.enum = ops;
  return schema;
}
function studentSchema(base, session, allowed = Object.keys(STUDENT)) {
  const enabled = new Set(allowed.filter(tool => Object.hasOwn(STUDENT, tool) && session.has(STUDENT[tool])));
  const schema = { type: 'object', additionalProperties: false, required: ['reply'], properties: { reply: base.properties.reply } };
  if (enabled.has('highlight') || enabled.has('note')) {
    schema.required.push('highlights');
    schema.properties.highlights = structuredClone(base.properties.highlights);
    const note = schema.properties.highlights.items.properties.note;
    if (enabled.has('highlight') && !enabled.has('note')) note.description = '빈 문자열만 사용';
    if (enabled.has('note') && !enabled.has('highlight')) note.description = '비어 있지 않은 짧은 메모';
  }
  if (enabled.has('comment')) {
    schema.required.push('comments');
    schema.properties.comments = structuredClone(base.properties.comments);
  }
  const kinds = ANNOTATION_TOOLS.map(tool => tool.id).filter(id => enabled.has(id));
  if (kinds.length) {
    schema.required.push('annotations');
    schema.properties.annotations = { type: 'array', description: `전체 최대 ${MAX_ANNOTATION_PROPOSALS}개; 각 스킬의 개별 제한을 지키세요.`, items: {
      type: 'object', additionalProperties: false, required: ['kind', 'file', 'startLine', 'endLine', 'text', 'note'],
      properties: { kind: { type: 'string', enum: kinds }, file: { type: 'string' }, startLine: { type: 'integer' }, endLine: { type: 'integer' }, text: { type: 'string' }, note: { type: 'string' } }
    } };
  }
  return schema;
}
function studentProposed(result) {
  const out = new Set();
  if (Array.isArray(result?.highlights)) for (const item of result.highlights.slice(0, 8)) {
    if (item && typeof item === 'object') out.add(typeof item.note === 'string' && item.note.trim() ? 'note' : 'highlight');
  }
  if (Array.isArray(result?.annotations)) for (const item of result.annotations.slice(0, MAX_ANNOTATION_PROPOSALS)) {
    if (ANNOTATION_TOOLS.some(tool => tool.id === item?.kind)) out.add(item.kind);
  }
  if (Array.isArray(result?.comments) && result.comments.length) out.add('comment');
  return [...out];
}
module.exports = { TEACHER, STUDENT, teacherRequired, teacherSchema, studentSchema, studentProposed };

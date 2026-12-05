'use strict';
// Declarative tool → required skill bindings. Skills are guidance, never permissions.
// The calling agent must still enforce scope, approval, file checks and tutor review.
const TEACHER = Object.freeze({
  read_workspace: [], read_lesson: [], read_problem: [],
  update_workspace: ['workspace-management'], create_lesson: ['workspace-management'],
  update_lesson: ['workspace-management'], delete_lesson: ['workspace-management'],
  move_problem: ['workspace-management'], create_problem: ['problem-authoring'],
  update_problem: ['problem-authoring'], delete_problem: ['problem-authoring']
});
const STUDENT = Object.freeze({ highlight: 'code-highlight', note: 'code-note', comment: 'code-comment' });
function teacherRequired(action) {
  if (!Object.hasOwn(TEACHER, action?.op)) return [];
  const names = [...TEACHER[action.op]];
  if (action.op === 'create_problem' || action.op === 'update_problem') {
    let data;
    try { data = JSON.parse(action.data || '{}'); } catch { return names; }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      if (['tests','examples','referenceCode','deferredGrading'].some(key => Object.hasOwn(data, key))) names.push('test-authoring');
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
  return schema;
}
function studentProposed(result) {
  const out = new Set();
  if (Array.isArray(result?.highlights)) for (const item of result.highlights.slice(0, 8)) {
    if (item && typeof item === 'object') out.add(typeof item.note === 'string' && item.note.trim() ? 'note' : 'highlight');
  }
  if (Array.isArray(result?.comments) && result.comments.length) out.add('comment');
  return [...out];
}
module.exports = { TEACHER, STUDENT, teacherRequired, teacherSchema, studentSchema, studentProposed };

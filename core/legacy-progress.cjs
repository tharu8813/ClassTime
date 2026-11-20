'use strict';
const { legacyFileId } = require('./workspace.cjs');
const { updateCodes } = require('./learning.cjs');
function readLegacyProgress(raw, session) {
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (!data || data.kind !== 'classtime.progress' || ![1, 2].includes(data.schemaVersion) ||
      typeof data.lessonId !== 'string' || !data.lessonId || typeof data.studentName !== 'string' || !data.studentName.trim() ||
      !data.codes || typeof data.codes !== 'object' || Array.isArray(data.codes) || Object.keys(data.codes).length > 100) throw new Error('기존 진도 파일 형식이 올바르지 않습니다.');
  const files = new Map(session.workspace.lessons.flatMap(l => l.problems.flatMap(p => p.files.map(f => [f.id, f]))));
  const codes = {};
  for (const [taskId, code] of Object.entries(data.codes)) {
    const id = legacyFileId(data.lessonId, taskId);
    if (!files.has(id) || files.get(id).readOnly || typeof code !== 'string' || code.length > 150000) throw new Error('현재 수업과 일치하지 않는 코드가 있습니다. 기존 수업을 가져온 학습 공간에서 이관하세요.');
    codes[id] = code;
  }
  if (!Object.keys(codes).length) throw new Error('이관할 코드가 없습니다.');
  // Legacy progress stored source only; it cannot prove correctness or attempts.
  const candidate = structuredClone(session); updateCodes(candidate, codes);
  return { studentName: data.studentName, codes };
}
module.exports = { readLegacyProgress };

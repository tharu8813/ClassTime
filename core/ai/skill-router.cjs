'use strict';
const { STUDENT } = require('./tool-registry.cjs');
// Automatic mode avoids an extra skill-discovery round on local models.
// Assisted mode preloads strong lexical matches; other providers can discover freely.
function routeMode(target = {}) {
  if (target.provider === 'ollama') return 'automatic';
  if (/qwen|gemma|llama|gpt-oss|mistral|phi/i.test(String(target.model || ''))) return 'assisted';
  return 'autonomous';
}
function teacherSkills(text) {
  const q = String(text || '');
  const ids = [];
  if (/수업|워크스페이스|이동|순서|삭제|lesson|workspace|move/i.test(q)) ids.push('workspace-management');
  if (/문제|출제|힌트|설명|퀴즈|코드|추가|수정|삭제|problem|quiz|create|update/i.test(q)) ids.push('problem-authoring');
  if (/테스트|채점|예제|입출력|기준 코드|정답 코드|test|grading|example/i.test(q)) ids.push('test-authoring', 'problem-authoring');
  if (/eclipse|visual studio|외부\s*ide|swing|winforms?|윈폼|이클립스/i.test(q)) ids.push('external-ide', 'problem-authoring');
  return [...new Set(ids)];
}
function studentSkills(text, { canFocus, explicit = [], mode = 'autonomous' } = {}) {
  const q = String(text || '');
  if (explicit.length) return [...new Set(explicit.map(id => STUDENT[id]).filter(Boolean))];
  const ids = [];
  if (mode === 'automatic' || /힌트|설명|개념|오류|debug|error|help/i.test(q)) ids.push('learning-guide');
  if (canFocus) {
    if (/하이라이트|강조|표시|highlight/i.test(q)) ids.push('code-highlight');
    if (/메모|note/i.test(q)) ids.push('code-note');
    if (/주석|comment/i.test(q)) ids.push('code-comment');
    if (mode === 'automatic' && !ids.some(id => id.startsWith('code-'))) ids.push('code-highlight');
  }
  return [...new Set(ids)];
}
function fallbackSkills(session, preferred = []) {
  // The finite allowlist is the last-resort compatibility path, not an authorization expansion.
  return [...new Set([...preferred, ...session.allowed()])];
}
module.exports = { routeMode, teacherSkills, studentSkills, fallbackSkills };

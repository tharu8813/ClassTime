'use strict';
const { STUDENT } = require('./tool-registry.cjs');
// Automatic mode avoids an extra skill-discovery round on local models.
// Assisted mode preloads strong lexical matches; other providers can discover freely.
function routeMode(target = {}) {
  if (target.provider === 'ollama') return 'automatic';
  if (/qwen|gemma|llama|gpt-oss|mistral|phi/i.test(String(target.model || ''))) return 'assisted';
  return 'autonomous';
}
function routeText(text, history = []) {
  const q = String(text || '');
  if (!/다시|아까|이전|그대로|같이|똑같이|계속|이어서|마저|더\s*해|repeat|again|continue|same/i.test(q)) return q;
  return [...history.filter(m => m?.role === 'user').slice(-3).map(m => String(m.content || '').slice(0, 1200)), q].join('\n');
}
function teacherSkills(text, history = [], state = {}) {
  const q = routeText(text, history);
  const ids = [];
  if (/수업|워크스페이스|이동|순서|삭제|lesson|workspace|move/i.test(q)) ids.push('workspace-management');
  if (/문제|출제|힌트|설명|퀴즈|코드|추가|수정|삭제|problem|quiz|create|update|라이브러리|nuget|jar|dll|프로젝트|파일|폴더|패키지|권한/i.test(q)) ids.push('problem-authoring');
  if (/테스트|채점|예제|입출력|기준 코드|정답 코드|평가|시험|과제|비공개|공식\s*채점|본인\s*확인|test|grading|example|assessment|officialOnly/i.test(q)) ids.push('test-authoring', 'problem-authoring');
  if (/eclipse|visual studio|외부\s*ide|swing|winforms?|윈폼|이클립스|데이터베이스|mysql|mssql|sql\s*server|\bdb\b|ef\s*모델/i.test(q)) ids.push('external-ide', 'problem-authoring');
  if (state.activeProblem && /다시|계속|수정|이어서|continue/i.test(String(text))) {
    ids.push('problem-authoring');
    if (state.activeProblem.externalIde?.enabled || state.activeProblem.externalIde?.java?.projectType === 'swing') ids.push('external-ide');
  }
  return [...new Set(ids)];
}
function studentSkills(text, { canFocus, explicit = [], mode = 'autonomous', history = [] } = {}) {
  const q = routeText(text, history);
  if (explicit.length) return [...new Set(explicit.map(id => STUDENT[id]).filter(Boolean))];
  const ids = [];
  if (mode === 'automatic' || /힌트|설명|개념|오류|debug|error|help/i.test(q)) ids.push('learning-guide');
  if (canFocus) {
    if (/하이라이트|강조|표시|highlight/i.test(q)) ids.push('code-highlight');
    if (/메모|note/i.test(q)) ids.push('code-note');
    if (/주석|comment/i.test(q)) ids.push('code-comment');
    if (/진단|논리.*오류|diagnos/i.test(q)) ids.push('code-diagnosis');
    if (/관계|선언.*사용|호출.*정의|연결/i.test(q)) ids.push('code-relation');
    if (/실행.*순서|실행.*흐름|@흐름/i.test(q)) ids.push('code-flow');
    if (/인라인.*질문|생각해.*질문|@질문/i.test(q)) ids.push('code-question');
    if (/북마크|bookmark|복습.*위치/i.test(q)) ids.push('code-bookmark');
    if (/코드.*집중|@집중|관련.*만\s*보여/i.test(q)) ids.push('code-focus');
    if (/단계별\s*힌트|@힌트/i.test(q)) ids.push('code-hint');
    if (/체크리스트|checklist|자기\s*점검/i.test(q)) ids.push('code-checklist');
    if (/변수.*(?:변화|추적|시각화)|@변수/i.test(q)) ids.push('code-trace');
    if (/구조도|클래스.*관계|@구조/i.test(q)) ids.push('code-structure');
    if (/개념.*툴팁|@개념/i.test(q)) ids.push('code-concept');
    if (/오류.*추적|@오류추적/i.test(q)) ids.push('code-error-trace');
    if (/수정.*비교|변경.*비교|@비교/i.test(q)) ids.push('code-compare');
    if (/이해도|자기\s*설명/i.test(q)) ids.push('code-understanding');
    if (/맞춤.*복습|@복습/i.test(q)) ids.push('code-review');
    if (/유사.*연습|연습\s*문제|@연습/i.test(q)) ids.push('code-practice');
    if (mode === 'automatic' && !ids.some(id => id.startsWith('code-'))) ids.push('code-highlight');
  }
  return [...new Set(ids)];
}
function fallbackSkills(session, preferred = []) {
  // Select relevant unloaded skills or one bounded fallback, not the entire catalog.
  const allowed = session.allowed();
  const relevant = [...new Set(preferred)].filter(id => allowed.includes(id) && !session.has(id));
  return relevant.length ? relevant : allowed.filter(id => !session.has(id)).slice(0, 1);
}
module.exports = { routeMode, teacherSkills, studentSkills, fallbackSkills };

'use strict';
// What the teacher AI sees for one message. @수업:이름 / @문제:이름 (or a unique @이름) pick lessons and
// problems. Section switches decide which parts of those problems are included: 설명, 시작 코드, 채점 테스트,
// 테스트 기준 코드, 정답, 힌트, 예제, 설정, 교사 메모.
const SECTIONS = Object.freeze([
  ['description', '문제 설명'],
  ['files', '시작 코드'],
  ['tests', '채점 테스트'],
  ['referenceCode', '테스트 기준 코드'],
  ['quiz', '정답'],
  ['hint', '힌트'],
  ['examples', '예제'],
  ['settings', '설정'],
  ['teacherNotes', '교사 메모']
]);
const SECTION_IDS = new Set(SECTIONS.map(([id]) => id));

function sectionState(problem, key) {
  if (!problem) return '없음';
  switch (key) {
    case 'description': return problem.description?.trim() ? `${problem.description.trim().length}자` : '없음';
    case 'files': return problem.files?.length ? `${problem.files.length}개` : '없음';
    case 'tests': return problem.tests?.length ? `${problem.tests.length}개` : '없음';
    case 'referenceCode': {
      const count = problem.referenceCode ? Object.values(problem.referenceCode).filter(value => String(value || '').trim()).length : 0;
      return count ? `${count}개 파일` : '없음';
    }
    case 'quiz': return problem.quiz ? '있음' : '없음';
    case 'hint': return problem.hint?.trim() ? '있음' : '없음';
    case 'examples': return problem.examples?.length ? `${problem.examples.length}개` : '없음';
    case 'settings': return problem.settings && Object.keys(problem.settings).length ? Object.keys(problem.settings).join(', ') : '상속';
    case 'teacherNotes': return problem.teacherNotes?.trim() ? '있음' : '없음';
    default: return '';
  }
}

/** null/undefined means every section. An array keeps only known ids, in SECTIONS order. */
function normalizeSections(value) {
  if (value == null) return SECTIONS.map(([id]) => id);
  const on = new Set((Array.isArray(value) ? value : []).filter(id => SECTION_IDS.has(id)));
  return SECTIONS.map(([id]) => id).filter(id => on.has(id));
}

function indexWorkspace(workspace) {
  const lessons = [], problems = [];
  for (const lesson of workspace?.lessons || []) {
    lessons.push({ kind: 'lesson', id: lesson.id, title: lesson.title, lessonTitle: lesson.title });
    for (const problem of lesson.problems || []) problems.push({ kind: 'problem', id: problem.id, title: problem.title, lessonId: lesson.id, lessonTitle: lesson.title });
  }
  return { lessons, problems };
}

function bestMatches(list, after) {
  let length = 0;
  const hits = [];
  for (const item of list) {
    if (!item.title || !after.startsWith(item.title)) continue;
    if (item.title.length > length) { length = item.title.length; hits.length = 0; hits.push(item); }
    else if (item.title.length === length) hits.push(item);
  }
  return { hits, length };
}

/**
 * Tags in a teacher message. @수업:제목 and @문제:제목 win. A bare @제목 matches too, when it follows
 * the start or whitespace, and the same title can match more than one lesson or problem.
 */
function mentionRanges(workspace, text, { strict = false } = {}) {
  const { lessons, problems } = indexWorkspace(workspace);
  const ranges = [];
  const source = String(text ?? '');
  let i = 0;
  while (i < source.length) {
    const at = source.indexOf('@', i);
    if (at < 0) break;
    const after = source.slice(at + 1);
    let pool, rest, prefix;
    if (after.startsWith('수업:')) { pool = lessons; rest = after.slice('수업:'.length); prefix = '수업:'.length; }
    else if (after.startsWith('문제:')) { pool = problems; rest = after.slice('문제:'.length); prefix = '문제:'.length; }
    else { pool = [...lessons, ...problems]; rest = after; prefix = 0; }
    const before = at > 0 ? source[at - 1] : '';
    const byId = prefix && /^#([\w-]+)(?=\s|$)/.exec(rest);
    const found = byId ? { hits: pool.filter(item => item.id === byId[1]), length: byId[0].length } : bestMatches(pool, rest);
    const { hits, length } = found;
    if (strict && prefix && hits.length !== 1) throw new Error(hits.length
      ? '같은 이름의 항목이 있습니다. @ 목록에서 수업이나 문제를 직접 골라 주세요.'
      : '@로 지정한 수업이나 문제를 찾을 수 없습니다. @ 목록에서 다시 골라 주세요.');
    if (!length || (!prefix && before && !/\s/.test(before))) { i = at + 1; continue; }
    i = at + 1 + prefix + length;
    if (hits.length) ranges.push({ start: at, end: i, items: hits });
  }
  return ranges;
}

function parseMentions(workspace, text, options) {
  const found = new Map();
  for (const { items } of mentionRanges(workspace, text, options)) {
    for (const { kind, id, title, lessonTitle, lessonId } of items) {
      const key = `${kind}:${id}`;
      if (!found.has(key)) found.set(key, { kind, id, title, lessonTitle, lessonId });
    }
  }
  return [...found.values()];
}

/** The problem payload the model is allowed to see. referenceCode is keyed by file path, not file id. */
function focusProblem(problem, sections, meta = {}) {
  const on = new Set(normalizeSections(sections));
  const view = {
    id: problem.id, title: problem.title, type: problem.type, points: problem.points,
    language: meta.language || problem.settings?.language || '',
    lesson: meta.lessonTitle || ''
  };
  if (on.has('description')) view.description = problem.description || '';
  if (on.has('files')) {
    view.files = (problem.files || []).map(file => ({ id: file.id, path: file.path, readOnly: file.readOnly === true, allowStudentDelete: file.allowStudentDelete === true, allowStudentRename: file.allowStudentRename === true, ...(file.guiForm ? { guiForm: structuredClone(file.guiForm) } : {}), content: file.content || '' }));
    view.projectFolders = problem.projectFolders || [];
  }
  if (on.has('tests')) { view.tests = problem.tests || []; view.deferredGrading = problem.deferredGrading === true; }
  if (on.has('referenceCode')) {
    const byPath = {};
    for (const [id, source] of Object.entries(problem.referenceCode || {})) byPath[(problem.files || []).find(file => file.id === id)?.path || id] = source;
    view.referenceCode = byPath;
  }
  if (on.has('quiz') && problem.quiz) view.quiz = problem.quiz;
  if (on.has('hint')) view.hint = problem.hint || '';
  if (on.has('examples')) view.examples = problem.examples || [];
  if (on.has('settings')) {
    view.settings = problem.settings || {};
    view.assessmentMode = problem.assessmentMode || 'learning';
    view.requireIdentityConfirmation = problem.requireIdentityConfirmation === true;
    if (problem.difficulty) view.difficulty = problem.difficulty;
    if (problem.learningObjectives) view.learningObjectives = problem.learningObjectives;
    if (problem.aiHelp === true) view.aiHelp = true;
    if (problem.aiTutorGuidance) view.aiTutorGuidance = problem.aiTutorGuidance;
    if (problem.externalIde) view.externalIde = problem.externalIde;
    if (problem.libraryIds?.length) view.libraryIds = problem.libraryIds;
    if (problem.nugetPackages?.length) view.nugetPackages = problem.nugetPackages;
  }
  if (on.has('teacherNotes')) view.teacherNotes = problem.teacherNotes || '';
  return view;
}

function sectionCaption(problem, sections) {
  const on = new Set(normalizeSections(sections));
  return SECTIONS.filter(([id]) => on.has(id)).map(([id, label]) => `${label} ${sectionState(problem, id)}`);
}

module.exports = { SECTIONS, normalizeSections, parseMentions, mentionRanges, focusProblem, sectionState, sectionCaption, indexWorkspace };

'use strict';
// Code problems per language of a lecture, for the language bar in the teacher and student lists.
// The same rule as the cloud mapper and api.list_*_languages: only problems that are solved with code count.

const LANGUAGES = new Set(['java', 'python', 'c', 'cpp', 'csharp']);
const CODE_TYPES = new Set(['console', 'method', 'class']);
const order = (a, b) => b.problems - a.problems || a.language.localeCompare(b.language);

/** [{ language, problems }], most first. Used for the recent-file lists, which never open the files. */
function lectureLanguages(workspace) {
  const counts = new Map();
  for (const lesson of workspace?.lessons || []) {
    for (const problem of lesson?.problems || []) {
      if (!CODE_TYPES.has(problem?.type)) continue;
      const language = problem.settings?.language || workspace.settings?.language || 'java';
      if (LANGUAGES.has(language)) counts.set(language, (counts.get(language) || 0) + 1);
    }
  }
  return [...counts].map(([language, problems]) => ({ language, problems })).sort(order);
}

/** Checks a list from the server or a cache file. undefined means the languages are not known. */
function normalizeLanguages(value) {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set();
  return value.filter(item => LANGUAGES.has(item?.language) && Number.isSafeInteger(item.problems) && item.problems > 0
    && !seen.has(item.language) && seen.add(item.language))
    .map(({ language, problems }) => ({ language, problems })).sort(order);
}

module.exports = { lectureLanguages, normalizeLanguages };

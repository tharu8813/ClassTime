'use strict';
// C5 (docs/COMPETITION_DESIGN.md §3): the student's Eclipse / Visual Studio project folder is the
// real source of truth for an external-IDE problem. This module
//   - scans the folder for the files that make up the solution (sources, designer files, resources,
//     project and config files; never build output or IDE caches),
//   - maps the teacher's files to their place in the project (Eclipse: src/<path>, VS: <Name>/<path>),
//   - stores everything else the student added as the problem's "project snapshot",
//   - rebuilds the same project file set for grading, locally and on the teacher's PC.
const fs = require('node:fs/promises');
const path = require('node:path');
const { resolveSettings, validSourcePath } = require('../workspace.cjs');
const { buildProject, projectName } = require('./project.cjs');

const LIMITS = Object.freeze({ files: 300, fileChars: 150_000, totalChars: 4_000_000, depth: 12 });
// Build output, IDE state, package caches and version control: never part of a submission.
const SKIP_DIRS = new Set(['bin', 'obj', 'out', 'build', 'target', '.vs', '.metadata', '.settings', '.recommenders', '.git', '.svn', '.idea', 'packages', 'node_modules', 'testresults', 'debug', 'release']);
const TEXT_EXTENSIONS = new Set(['.java', '.cs', '.resx', '.config', '.settings', '.csproj', '.sln', '.edmx', '.tt', '.xsd', '.xss', '.xsc', '.datasource',
  '.sql', '.txt', '.properties', '.xml', '.json', '.md', '.form', '.fxml', '.css', '.html', '.htm', '.csv', '.manifest', '.mf']);
const TEXT_NAMES = new Set(['.project', '.classpath']);
const SKIP_FILES = new Set(['.classtime']);
const SKIP_SUFFIXES = ['.user', '.suo', '.cache', '.tmp', '~'];

const normalizeText = text => String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');

function projectKind(language) {
  if (language === 'java') return 'eclipse';
  if (language === 'csharp') return 'visualstudio';
  throw new Error('외부 IDE 풀이는 Java와 C# 문제만 지원합니다.');
}
/** Where a teacher file (problem.files[].path) lives inside the generated project. */
function projectPathOf(kind, name, sourcePath) { return kind === 'eclipse' ? `src/${sourcePath}` : `${name}/${sourcePath}`; }

function layout(workspace, lesson, problem) {
  const language = resolveSettings(workspace, lesson, problem).language, kind = projectKind(language), name = projectName(problem, language);
  return { language, kind, name, teacherPath: file => projectPathOf(kind, name, file.path) };
}

function skippedName(name) {
  const lower = name.toLowerCase();
  return SKIP_FILES.has(lower) || SKIP_SUFFIXES.some(suffix => lower.endsWith(suffix));
}
function isText(name) {
  const lower = name.toLowerCase();
  return TEXT_NAMES.has(lower) || TEXT_EXTENSIONS.has(path.extname(lower));
}

/**
 * Read the solution files of a project folder.
 * @returns {{ files: {path, content}[], skipped: {path, reason}[] }} paths are '/'-separated, relative
 */
async function collectProject(root) {
  const files = [], skipped = [];
  let total = 0;
  async function walk(dir, relative, depth) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name, full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) { skipped.push({ path: rel, reason: '링크' }); continue; }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name.toLowerCase()) || depth >= LIMITS.depth) continue;
        await walk(full, rel, depth + 1); continue;
      }
      if (!entry.isFile() || skippedName(entry.name)) continue;
      if (!isText(entry.name)) { skipped.push({ path: rel, reason: '제출 대상이 아닌 파일 형식' }); continue; }
      if (!validSourcePath(rel)) { skipped.push({ path: rel, reason: '파일 이름' }); continue; }
      if (files.length >= LIMITS.files) { skipped.push({ path: rel, reason: `파일 수 제한(${LIMITS.files}개)` }); continue; }
      const stat = await fs.stat(full);
      if (stat.size > LIMITS.fileChars * 4) { skipped.push({ path: rel, reason: '파일 크기 제한' }); continue; }
      const bytes = await fs.readFile(full);
      if (bytes.includes(0)) { skipped.push({ path: rel, reason: '텍스트 파일이 아님' }); continue; }
      const content = normalizeText(decode(bytes));
      if (content.length > LIMITS.fileChars) { skipped.push({ path: rel, reason: '파일 크기 제한' }); continue; }
      if (total + content.length > LIMITS.totalChars) { skipped.push({ path: rel, reason: '전체 크기 제한' }); continue; }
      total += content.length;
      files.push({ path: rel, content });
    }
  }
  await walk(path.resolve(root), '', 0);
  return { files, skipped };
}
// Visual Studio writes UTF-8; Eclipse is set to UTF-8 by ClassTime, but a file saved by another
// editor on Korean Windows may be CP949.
function decode(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('euc-kr').decode(bytes); }
}

/**
 * Split a scan into teacher-file changes and the project snapshot.
 * @param current   problem files with the student's current code: [{ id, path, content, readOnly }]
 * @returns {{ codes: {[fileId]: string}, snapshot: {files, missing, skipped}, warnings: string[] }}
 */
function splitScan({ workspace, lesson, problem, current, scan }) {
  const { kind, teacherPath } = layout(workspace, lesson, problem);
  // The teacher's linked JARs (Eclipse lib/) are added by the grader itself: not worth a notice.
  const linked = new Set(kind === 'eclipse' ? (problem.libraryIds || []).map(id => workspace.libraries?.find(lib => lib.id === id)).filter(Boolean).map(lib => `lib/${lib.name}`.toLowerCase()) : []);
  const byPath = new Map(scan.files.map(file => [file.path.toLowerCase(), file]));
  const codes = {}, missing = [], warnings = [], teacherPaths = new Set();
  for (const file of current) {
    const where = teacherPath(file), found = byPath.get(where.toLowerCase());
    teacherPaths.add(where.toLowerCase());
    if (!found) { missing.push(where); continue; }
    if (found.content === normalizeText(file.content)) continue;
    if (file.readOnly) { warnings.push(`${where}은(는) 읽기 전용 파일이라 바꾼 내용을 저장하지 않았습니다. 채점에는 원래 내용을 씁니다.`); continue; }
    codes[file.id] = found.content;
  }
  const files = scan.files.filter(file => !teacherPaths.has(file.path.toLowerCase()));
  if (missing.length) warnings.push(`프로젝트에서 찾지 못한 교사 파일: ${missing.join(', ')} (채점에서 제외합니다)`);
  return { codes, snapshot: { files, missing, skipped: scan.skipped.filter(item => !linked.has(item.path.toLowerCase())).slice(0, 50) }, warnings };
}

/**
 * The project files to build for grading: the synced snapshot when there is one, otherwise the
 * project ClassTime would generate from the current files (the student never opened the IDE).
 * Binary JARs are not included; the grader adds the teacher's libraries itself.
 * @returns {{ path, content }[]} project-relative, LF text
 */
function gradingFiles({ workspace, lesson, problem, sources, snapshot }) {
  const { kind, teacherPath } = layout(workspace, lesson, problem);
  if (snapshot) {
    const missing = new Set((snapshot.missing || []).map(p => p.toLowerCase()));
    const files = sources.filter(file => !missing.has(teacherPath(file).toLowerCase())).map(file => ({ path: teacherPath(file), content: normalizeText(file.content) }));
    const taken = new Set(files.map(file => file.path.toLowerCase()));
    for (const file of snapshot.files) if (!taken.has(file.path.toLowerCase())) files.push({ path: file.path, content: file.content });
    return files;
  }
  const project = buildProject({ workspace, lesson, problem, sources });
  return project.files.filter(file => typeof file.data === 'string').map(file => ({ path: file.path, content: normalizeText(file.data) }))
    .filter(file => kind !== 'eclipse' || !file.path.startsWith('lib/'));
}

/** Snapshot sanity for data that came from a file (.classresult) rather than from a scan. */
function checkSnapshot(snapshot) {
  const ok = value => { if (!value) throw new Error('제출 프로젝트 파일 형식 오류'); };
  ok(snapshot && typeof snapshot === 'object' && Array.isArray(snapshot.files) && snapshot.files.length <= LIMITS.files);
  let total = 0; const seen = new Set();
  for (const file of snapshot.files) {
    ok(file && typeof file.path === 'string' && typeof file.content === 'string' && file.content.length <= LIMITS.fileChars);
    ok(validSourcePath(file.path));
    ok(!seen.has(file.path.toLowerCase())); seen.add(file.path.toLowerCase());
    total += file.content.length;
  }
  ok(total <= LIMITS.totalChars);
  ok(Array.isArray(snapshot.missing ?? []) && (snapshot.missing ?? []).every(p => typeof p === 'string' && p.length <= 500));
  return { files: snapshot.files.map(f => ({ path: f.path, content: f.content })), missing: [...(snapshot.missing ?? [])],
    skipped: Array.isArray(snapshot.skipped) ? snapshot.skipped.slice(0, 50).filter(s => typeof s?.path === 'string' && typeof s?.reason === 'string').map(s => ({ path: s.path, reason: s.reason })) : [],
    ...(typeof snapshot.syncedAt === 'string' ? { syncedAt: snapshot.syncedAt } : {}) };
}

/** Is a path (relative to the project root, from fs.watch) one that a scan would read? */
function watchedPath(relative) {
  if (!relative) return true;
  const parts = String(relative).split(/[\\/]+/);
  if (parts.slice(0, -1).some(part => SKIP_DIRS.has(part.toLowerCase()))) return false;
  const name = parts[parts.length - 1];
  if (SKIP_DIRS.has(name.toLowerCase())) return false;
  return !path.extname(name) || (!skippedName(name) && isText(name));
}

module.exports = { collectProject, splitScan, gradingFiles, checkSnapshot, watchedPath, layout, projectPathOf, projectKind, normalizeText, LIMITS };

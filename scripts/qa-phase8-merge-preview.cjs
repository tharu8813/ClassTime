'use strict';
// Read-only three-way merge preview for shared text files; no ref or worktree writes.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const MAX = 32 * 1024 * 1024;
function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: null, maxBuffer: MAX });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('git ' + args[0] + ': ' + String(r.stderr).trim());
  return r.stdout;
}
function resolve(cwd, ref) {
  return git(cwd, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).toString().trim();
}
function blob(cwd, sha, file) {
  const spec = sha + ':' + file;
  if (git(cwd, ['cat-file', '-t', spec]).toString().trim() !== 'blob') throw new Error('not a blob');
  const value = git(cwd, ['cat-file', 'blob', spec]);
  if (value.includes(0) || !Buffer.from(value.toString('utf8')).equals(value)) throw new Error('binary or non-UTF-8 file');
  return value;
}
function preview(base, refs, cwd = root) {
  if (refs.length < 2 || new Set(refs).size !== refs.length) throw new Error('Supply at least two distinct refs');
  const baseline = resolve(cwd, base), owners = new Map();
  const branches = refs.map(ref => {
    const head = resolve(cwd, ref);
    const mergeBase = git(cwd, ['merge-base', baseline, head]).toString().trim();
    const files = git(cwd, ['diff', '--name-only', '--no-renames', '-z', mergeBase, head, '--']).toString().split('\0').filter(Boolean);
    const info = { ref, head, mergeBase };
    for (const file of files) { if (!owners.has(file)) owners.set(file, []); owners.get(file).push(info); }
    return info;
  });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'classtime-qa-merge-'));
  const results = [];
  try {
    for (const [file, group] of [...owners].sort(([a], [b]) => a.localeCompare(b))) {
      if (group.length < 2) continue;
      const record = { file, refs: group.map(b => b.ref) };
      if (group.some(b => b.mergeBase !== baseline)) { results.push({ ...record, status: 'manual', reason: 'different merge base' }); continue; }
      try {
        const original = blob(cwd, baseline, file);
        const variants = group.map(b => blob(cwd, b.head, file));
        let current = variants[0], conflict = false;
        const left = path.join(temp, 'left'), ancestor = path.join(temp, 'base'), right = path.join(temp, 'right');
        fs.writeFileSync(ancestor, original);
        for (let i = 1; i < variants.length; i++) {
          fs.writeFileSync(left, current); fs.writeFileSync(right, variants[i]);
          const merge = spawnSync('git', ['merge-file', '--stdout', '--diff3', left, ancestor, right], { cwd, encoding: null, maxBuffer: MAX });
          if (merge.error) throw merge.error;
          if (merge.status === null || merge.status < 0 || merge.status > 127) throw new Error(String(merge.stderr).trim() || 'merge-file failed');
          if (merge.status !== 0) { results.push({ ...record, status: 'conflict', at: group[i].ref, hunks: merge.status }); conflict = true; break; }
          current = merge.stdout;
        }
        if (!conflict) results.push({ ...record, status: 'text-clean' });
      } catch (error) { results.push({ ...record, status: 'manual', reason: error.message }); }
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  return { baseline, branches, results, limitations: 'Shared UTF-8 text only, supplied order; clean text does not prove behavior. Renames, deletion, binary, modes and full-tree conflicts require review.' };
}
if (require.main === module) {
  try {
    const [base, ...refs] = process.argv.slice(2);
    if (!base) throw new Error('Usage: node scripts/qa-phase8-merge-preview.cjs <base> <ref1> <ref2> [...]');
    const result = preview(base, refs);
    console.log(JSON.stringify(result, null, 2));
    if (result.results.some(r => r.status !== 'text-clean')) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
module.exports = { preview };

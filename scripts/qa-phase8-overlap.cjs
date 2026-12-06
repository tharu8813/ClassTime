'use strict';
// Read-only audit: compare each ref against its merge base with a pinned baseline.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}
function resolve(ref) { return git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).trim(); }
function audit(base, refs) {
  if (refs.length < 2 || new Set(refs).size !== refs.length) throw new Error('Supply at least two distinct refs');
  const baseline = resolve(base);
  const owners = new Map();
  const branches = refs.map(ref => {
    const head = resolve(ref);
    const mergeBase = git(['merge-base', baseline, head]).trim();
    // Disable rename detection so both old and new paths remain visible.
    const files = git(['diff', '--name-only', '--no-renames', '-z', mergeBase, head, '--']).split('\0').filter(Boolean).sort();
    for (const file of files) {
      if (!owners.has(file)) owners.set(file, []);
      owners.get(file).push(ref);
    }
    return { ref, head, mergeBase, files };
  });
  return { baseline, branches, overlaps: [...owners].filter(([, refs]) => refs.length > 1)
    .sort(([a], [b]) => a.localeCompare(b)).map(([file, refs]) => ({ file, refs })) };
}
if (require.main === module) {
  try {
    const [base, ...refs] = process.argv.slice(2);
    if (!base) throw new Error('Usage: node scripts/qa-phase8-overlap.cjs <base> <ref1> <ref2> [...]');
    console.log(JSON.stringify(audit(base, refs), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { audit };

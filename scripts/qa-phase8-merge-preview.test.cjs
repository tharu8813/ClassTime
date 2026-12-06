'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { preview } = require('./qa-phase8-merge-preview.cjs');
test('merge preview distinguishes clean, conflicting and deleted files without changing HEAD or worktree', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-fixture-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q'); git('config', 'user.email', 'qa@example.invalid'); git('config', 'user.name', 'QA');
    const write = (file, content) => fs.writeFileSync(path.join(dir, file), content);
    const base = Array.from({length:30}, (_,i) => 'line ' + i).join('\n') + '\n';
    for (const file of ['clean.txt','conflict.txt','deleted.txt']) write(file, base);
    git('add','.'); git('commit','-qm','base'); const sha = git('rev-parse','HEAD');
    git('checkout','-qb','one');
    write('clean.txt',base.replace('line 1\n','first\n'));
    write('conflict.txt',base.replace('line 15\n','left\n'));
    fs.unlinkSync(path.join(dir,'deleted.txt')); git('add','-A'); git('commit','-qm','one');
    git('checkout','-qb','two',sha);
    write('clean.txt',base.replace('line 28\n','last\n'));
    write('conflict.txt',base.replace('line 15\n','right\n'));
    write('deleted.txt',base+'extra\n'); git('add','.'); git('commit','-qm','two');
    const before = git('rev-parse','HEAD');
    const output = preview(sha,['one','two'],dir);
    assert.deepEqual(output.results.map(x=>[x.file,x.status]), [['clean.txt','text-clean'],['conflict.txt','conflict'],['deleted.txt','manual']]);
    assert.equal(git('rev-parse','HEAD'),before);
    assert.equal(git('status','--porcelain'),'');
    assert.equal(output.results.find(x=>x.file==='conflict.txt').hunks,1);
    assert.equal(output.baseline,sha);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

'use strict';
const fs=require('node:fs'),path=require('node:path');const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..');const files=fs.readdirSync(path.join(root,'tests')).filter(n=>n.endsWith('.test.cjs')).sort().map(n=>path.join(root,'tests',n));
if(!files.length){console.error('테스트 파일이 없습니다.');process.exitCode=1;}else{const child=spawn(process.execPath,['--test','--test-concurrency=1',...files],{cwd:root,stdio:'inherit'});child.on('error',e=>{console.error(e.message);process.exitCode=1;});child.on('exit',code=>{process.exitCode=code??1;});}

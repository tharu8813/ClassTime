'use strict';
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { executeCode, gradeCode } = require('../core/multi-runner.cjs');
const { spawnSync } = require('node:child_process');
const available = command => { const r = spawnSync(command, ['--version'], { encoding:'utf8', timeout: 5000 }); return !r.error && r.status === 0; };
test('Python 한글 출력과 채점', { skip: !available('python3') }, async () => { const code = 'n=int(input())\nprint("짝수" if n%2==0 else "홀수")\n'; const g = await gradeCode({ language:'python', code, tests:[{input:'2\n', expectedOutput:'짝수\n'}, {input:'3\n', expectedOutput:'홀수\n'}] }); assert.equal(g.passed,true,JSON.stringify(g)); });
test('C 컴파일 실행 및 재활용 테스트', { skip: !available('gcc') }, async () => { const code='#include <stdio.h>\nint main(){int a,b;scanf("%d%d",&a,&b);printf("%d\\n",a+b);return 0;}'; const g=await gradeCode({language:'c',code,tests:[{input:'2 5',expectedOutput:'7'}, {input:'-3 4',expectedOutput:'1'}]}); assert.equal(g.passed,true,JSON.stringify(g)); });
test('C++ 컴파일 실행', { skip: !available('g++') }, async () => { const code='#include <iostream>\nint main(){int x;std::cin>>x;std::cout<<x*x<<"\\n";}'; const r=await executeCode({language:'cpp',code,input:'8\n'}); assert.equal(r.stdout.trim(),'64', JSON.stringify(r)); });
test('Java 기존 실행기와 다른 새 실행기', { skip: !available('javac') }, async () => { const code='public class Main { public static void main(String[] a){System.out.println("안녕");} }'; const r=await executeCode({language:'java',code}); assert.equal(r.stdout.trim(),'안녕',JSON.stringify(r)); });
test('컴파일 오류를 종료 코드와 함께 반환', { skip: !available('gcc') }, async () => { const r=await executeCode({language:'c',code:'int main() { broken }'}); assert.equal(r.stage,'compile'); assert.notEqual(r.exitCode,0); });
test('C# .NET 8 SDK 있을 때 채점', { skip: !available('dotnet') }, async () => { const code='Console.WriteLine("안녕");'; const r=await executeCode({ language:'csharp',code }); assert.equal(r.stdout.trim(),'안녕',JSON.stringify(r)); });

test('C# ModuleInitializer로 UTF-8 콘솔 초기화 준비', () => {
  const { csharpConsoleBootstrap } = require('../core/multi-runner.cjs');
  const content = csharpConsoleBootstrap();
  assert.match(content, /ModuleInitializer/);
  assert.match(content, /OutputEncoding = utf8/);
  assert.match(content, /InputEncoding = utf8/);
});

test('legacy C# execution and grading disable reusable build servers without increasing deadlines', async () => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const runnerPath = require.resolve('../core/runtime/process-runner.cjs');
  const modulePath = require.resolve('../core/multi-runner.cjs');
  const originalRunner = require(runnerPath);
  const originalModule = require.cache[modulePath];
  const calls = [];
  let compileFails = false;
  let isolated;
  try {
    require.cache[runnerPath].exports = { ...originalRunner, runBinary: async (binary, args, cwd, input, limit) => {
      calls.push({ binary, args, cwd, input, limit });
      if (args[0] === 'build') {
        assert.match(await fs.readFile(path.join(cwd, 'NuGet.Config'), 'utf8'), /<packageSources><clear \/><\/packageSources>/);
        return { exitCode: compileFails ? 1 : 0, stdout: '', stderr: '', timedOut: compileFails, overflow: false, canceled: false };
      }
      return { exitCode: 0, stdout: 'OK\n', stderr: '', timedOut: false, overflow: false, canceled: false };
    } };
    delete require.cache[modulePath];
    isolated = require(modulePath);
  } finally {
    require.cache[runnerPath].exports = originalRunner;
    require.cache[modulePath] = originalModule;
  }
  const options = { language: 'csharp', code: 'Console.WriteLine("OK");' };
  assert.equal((await isolated.executeCode(options)).stdout, 'OK\n');
  assert.equal((await isolated.gradeCode({ ...options, tests: [{ input: '', expectedOutput: 'OK' }] })).passed, true);
  compileFails = true;
  const failed = await isolated.executeCode(options);
  assert.equal(failed.stage, 'compile');
  assert.equal(failed.timedOut, true);
  const builds = calls.filter(c => c.args[0] === 'build');
  assert.equal(builds.length, 3);
  assert.equal(calls.length, 5, 'failed build must not launch student code');
  assert.equal(new Set(builds.map(c => c.cwd)).size, 3);
  for (const build of builds) {
    for (const flag of ['--disable-build-servers', '-p:UseSharedCompilation=false', '-nr:false', '--ignore-failed-sources']) {
      assert.ok(build.args.includes(flag), flag);
    }
    assert.equal(build.limit, 30000);
    await assert.rejects(fs.stat(build.cwd), { code: 'ENOENT' });
  }
});

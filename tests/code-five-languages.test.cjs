'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LANGUAGES, createLesson, normalizeLesson, createResult, gradeSummary } = require('../core/course-v2.cjs');
const { executeCode, gradeCode } = require('../core/multi-runner.cjs');
const { spawnSync } = require('node:child_process');
const present = name => { const r = spawnSync(name, ['--version'], { timeout: 3000, encoding: 'utf8' }); return !r.error && r.status === 0; };
const source = {
  java: 'public class Main {public static void main(String[] a){System.out.println("OK");}}',
  python: 'print("OK")',
  c: '#include <stdio.h>\nint main(void){puts("OK");return 0;}',
  cpp: '#include <iostream>\nint main(){std::cout<<"OK"<<std::endl;}',
  csharp: 'System.Console.WriteLine("OK");'
};
for (const [language, tool] of Object.entries({ java: 'javac', python: 'python3', c: 'gcc', cpp: 'g++', csharp: 'dotnet' })) {
  test(`${language} 실행 및 채점`, { skip: !present(tool) }, async () => {
    const run = await executeCode({ language, code: source[language] });
    assert.equal(run.exitCode, 0, JSON.stringify(run));
    assert.equal(run.stdout.trim(), 'OK', JSON.stringify(run));
    const grade = await gradeCode({ language, code: source[language], tests: [{ input: '', expectedOutput: 'OK\n' }] });
    assert.equal(grade.passed, true, JSON.stringify(grade));
  });
}
test('다섯 언어 혼합 수업과 학생 제출 호환', () => {
  const lesson = createLesson({ title: '다섯 언어', tasks: Object.keys(LANGUAGES).map(language => ({
    title: `${language} 테스트`, language, description: 'OK 출력', starterCode: source[language],
    tests: [{ input: '', expectedOutput: 'OK\n' }] })) });
  assert.equal(normalizeLesson(lesson).tasks.length, 5);
  const codes = Object.fromEntries(lesson.tasks.map(t => [t.id, t.starterCode]));
  const grades = Object.fromEntries(lesson.tasks.map(t => [t.id, { passed: true, details: [{ number: 1, passed: true }] }]));
  const result = createResult({ lesson, studentName: '테스트학생', codes, grades });
  assert.equal(result.schemaVersion, 2);
  assert.deepEqual(gradeSummary(result), { passed: 5, total: 5, score: 50, max: 50 });
});

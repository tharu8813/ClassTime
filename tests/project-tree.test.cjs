'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
test('프로젝트 탐색기는 Java 경로와 빈 패키지를 실제 계층으로 묶는다', async () => {
  const { projectTree, classSource, canAddProjectPath } = await import('../src/shared/project-tree.mjs');
  const files = [{ id: 'a', path: 'com/example/Main.java' }, { id: 'b', path: 'com/model/Member.java' }];
  const root = projectTree(files, ['com/empty'], 'java');
  assert.equal(root.folders[0].name, 'com');
  assert.deepEqual(root.folders[0].folders.map(f => f.name), ['empty', 'example', 'model']);
  assert.equal(root.folders[0].folders[1].files[0].file.id, 'a');
  assert.match(classSource('java', 'com/model/Member.java'), /^package com\.model;[\s\S]*public class Member/);
  assert.equal(canAddProjectPath('com/model/Member.java', files), false);
  assert.equal(canAddProjectPath('com/model/Member.java/child', files, [], true), false);
  assert.equal(canAddProjectPath('com/model', files, [], true), true);
  assert.throws(() => classSource('java', 'bad-name/Foo.java'), /식별자/);
});
test('C# 폼의 디자이너와 리소스는 같은 폴더의 폼 아래에 묶이고 고아 파일은 유지한다', async () => {
  const { projectTree, classSource } = await import('../src/shared/project-tree.mjs');
  const files = ['Program.cs', 'Forms/Form1.cs', 'Forms/Form1.Designer.cs', 'Forms/Form1.resx', 'Forms/Orphan.resx'].map((path, id) => ({ id, path }));
  const root = projectTree(files, ['Models'], 'csharp');
  const form = root.folders[0].files[0];
  assert.equal(form.name, 'Form1.cs');
  assert.deepEqual(form.children.map(item => item.name), ['Form1.Designer.cs','Form1.resx']);
  assert.equal(root.folders[0].files[1].name, 'Orphan.resx');
  assert.match(classSource('csharp', 'Models/Member.cs', 'MemberApp'), /^namespace MemberApp\.Models[\s\S]*public class Member/);
});

test('파일 형식은 XML 설정과 일반 텍스트, 코드 파일을 명확히 구분한다', async () => {
  const { fileType, registerProjectFileLanguages } = await import('../src/shared/file-types.mjs');
  for (const path of ['App.config', 'Form1.resx', 'Model.edmx', 'project.csproj', '.classpath', 'Build.targets']) assert.equal(fileType(path).language, 'xml');
  assert.equal(fileType('Form1.Designer.cs').language, 'csharp');
  assert.equal(fileType('Form1.Designer.cs').designer, true);
  assert.equal(fileType('appsettings.json').language, 'json');
  assert.equal(fileType('config.yml').language, 'yaml');
  assert.equal(fileType('notes.unknown').language, 'plaintext');
  const registrations = [], providers = [];
  const monaco = { languages: { getLanguages: () => registrations, register: item => registrations.push(item), setMonarchTokensProvider: (id, def) => providers.push({id, def}), setLanguageConfiguration() {} } };
  registerProjectFileLanguages(monaco); registerProjectFileLanguages(monaco);
  assert.equal(registrations.length, 1); assert.equal(providers[0].id, 'json');
  assert.ok(providers[0].def.tokenizer.root.some(rule => rule[1] === 'string.key'));
});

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


test('인라인 이름 선택은 확장명을 제외하고 폴더와 점 파일은 전체 선택한다', async () => {
  const { nameSelection, extensionOf, projectFileKinds } = await import('../src/shared/project-tree-actions.mjs');
  assert.deepEqual(nameSelection('Main.java'), [0,4]);
  assert.deepEqual(nameSelection('com.example', true), [0,11]);
  assert.deepEqual(nameSelection('.gitignore'), [0,10]);
  assert.equal(extensionOf('Form.Designer.cs'), '.cs');
  assert.equal(projectFileKinds('python')[0].ext, '.py');
  assert.ok(projectFileKinds('csharp', true).some(k => k.kind === 'form'));
});
test('폴더 이동과 복사는 하위 경로 및 파일 ID를 보존하고 충돌과 자기 하위 이동을 차단한다', async () => {
  const { planProjectTransfer } = await import('../src/shared/project-path-actions.mjs');
  const files = [{id:'a',path:'src/Main.java',content:'x'}, {id:'b',path:'other/Util.java'}];
  const target = {kind:'folder',path:'src'};
  const plan = planProjectTransfer(files,['src/empty'],target,'renamed');
  assert.deepEqual(plan.mappedFolders,['renamed','renamed/empty']);
  assert.deepEqual(plan.mappedFiles,[{id:'a',path:'renamed/Main.java',content:'x'}]);
  assert.equal(plan.remainingFiles.length,1);
  assert.throws(() => planProjectTransfer(files,[],target,'src/sub'),/하위/);
  assert.throws(() => planProjectTransfer(files,[],target,'other'),/경로/);
  assert.throws(() => planProjectTransfer(files,[],target,'../bad'),/경로/);
  assert.equal(planProjectTransfer(files,[],target,'copy',true).remainingFiles.length,2);
});

test('동일 이름 대소문자 변경은 허용하지만 파일과 암시적 폴더 충돌은 차단한다', async () => {
  const { planProjectTransfer } = await import('../src/shared/project-path-actions.mjs');
  const files = [{id:'a',path:'Main.java'}, {id:'b',path:'src/Helper.java'}];
  const target = {kind:'file',id:'a',path:'Main.java'};
  assert.equal(planProjectTransfer(files,[],target,'main.java').mappedFiles[0].path,'main.java');
  assert.throws(() => planProjectTransfer(files,[],target,'SRC'),/경로/);
  assert.throws(() => planProjectTransfer(files,[],{kind:'folder',path:'missing'},'other'),/원본/);
});


test('순서 변경은 앞/뒤 삽입, 마지막 이동, 제자리 이동을 정확하게 처리한다', async () => {
  const { moveRelative, dropAfter } = await import('../src/shared/list-reorder.mjs');
  const items = ['a','b','c'];
  assert.equal(moveRelative(items,'a','c',true), true);
  assert.deepEqual(items,['b','c','a']);
  assert.equal(moveRelative(items,'a','b'), true);
  assert.deepEqual(items,['a','b','c']);
  assert.equal(moveRelative(items,'b','a',true), false);
  assert.equal(moveRelative(items,'missing','a'), false);
  assert.equal(dropAfter(19,10,20),false);
  assert.equal(dropAfter(20,10,20),true);
});
test('프로젝트 탐색기는 이전 사용자 지정 순서를 무시하고 폴더 우선 이름순과 폼 그룹을 유지한다', async () => {
  const { projectTree } = await import('../src/shared/project-tree.mjs');
  const files = ['Main.cs','Forms/Form.cs','Forms/Form.Designer.cs','Forms/Form.resx','Other.cs'].map((path,id)=>({id,path}));
  const root = projectTree(files,['Empty'],'csharp',['Other.cs','Forms','Main.cs','Empty']);
  assert.deepEqual(root.entries.map(e=>e.path),['Empty','Forms','Main.cs','Other.cs']);
  assert.deepEqual(root.folders.find(f=>f.path==='Forms').entries[0].item.children.map(c=>c.file.path),['Forms/Form.Designer.cs','Forms/Form.resx']);
  assert.equal(files[0].path,'Main.cs');
});


test('C and C++ projects offer matching source and header file kinds', async () => {
  const { projectFileKinds } = await import('../src/shared/project-tree-actions.mjs');
  for (const [language, extensions] of [['c', ['.c', '.h']], ['cpp', ['.cpp', '.hpp']]]) {
    const kinds = projectFileKinds(language);
    assert.deepEqual(kinds.slice(0, 2).map(kind => kind.ext), extensions);
    assert.ok(kinds.slice(0, 2).every(kind => kind.kind === 'file'));
  }
});

test('새 파일 창은 경로를 미리 보여 주고 생성 실패 후 이름을 유지한다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  class Node extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.children = []; this.value = ''; this.isConnected = true; this.classList = { add() {}, remove() {}, toggle() {} }; }
    setAttribute() {}
    append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    focus() {}
    setSelectionRange() {}
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent(new Event('close')); }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
    find(fn) { if (fn(this)) return this; for (const child of this.children) { const result = child.find?.(fn); if (result) return result; } }
  }
  const body = new Node('body');
  global.document = { body, createElement: tag => new Node(tag), createElementNS: (_ns, tag) => new Node(tag) };
  const { chooseProjectFile } = await import('../src/shared/project-tree-actions.mjs');
  const attempts = [];
  const pending = chooseProjectFile('java', false, { folder: 'src', create: async kind => {
    attempts.push(kind.initial); if (attempts.length === 1) throw new Error('이미 존재하는 파일입니다.');
  } });
  const dialog = body.find(node => node.tag === 'dialog');
  const form = dialog.find(node => node.tag === 'form'), name = dialog.find(node => node.tag === 'input');
  const submit = () => form.dispatchEvent(new Event('submit', { cancelable: true }));
  name.value = 'Member'; name.dispatchEvent(new Event('input'));
  assert.ok(dialog.find(node => node.textContent === 'src/Member.java'));
  submit(); await Promise.resolve(); await Promise.resolve();
  assert.equal(name.value, 'Member');
  assert.equal(dialog.open, true);
  assert.ok(dialog.find(node => node.textContent === '이미 존재하는 파일입니다.' && !node.hidden));
  name.value = 'Customer'; name.dispatchEvent(new Event('input'));
  submit();
  assert.equal((await pending).initial, 'Customer.java');
  assert.deepEqual(attempts, ['Member.java', 'Customer.java']);
  assert.equal(body.children.length, 0);
});

test('교사 프로젝트 파일 권한은 수정·삭제·이름 변경을 독립적으로 표시하며 GUI 및 외부 IDE 구조를 보호한다', async () => {
  const { projectFilePermissions } = await import('../src/shared/project-tree.mjs');
  const rights = (file, locked = false) => projectFilePermissions(file, locked).map(({ key, checked, disabled }) => [key, checked, disabled]);
  assert.deepEqual(rights({}), [['edit', true, false], ['allowStudentDelete', false, false], ['allowStudentRename', false, false]]);
  assert.deepEqual(rights({ readOnly: true, allowStudentDelete: true, allowStudentRename: true }), [['edit', false, false], ['allowStudentDelete', true, false], ['allowStudentRename', true, false]]);
  assert.deepEqual(rights({ guiForm: { controls: [] } }), [['edit', true, false], ['allowStudentDelete', false, true], ['allowStudentRename', false, true]]);
  assert.deepEqual(rights({ allowStudentDelete: true, allowStudentRename: true }, true), [['edit', true, false], ['allowStudentDelete', false, true], ['allowStudentRename', false, true]]);
});

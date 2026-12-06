'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

class Element extends EventTarget {
  constructor(tag) {
    super(); this.tag = tag; this.children = []; this.value = ''; this.attributes = {}; this.scrollHeight = 0; this.clientHeight = 0;
    const classes = () => new Set((this.className || '').split(/\s+/).filter(Boolean));
    this.classList = {
      contains: name => classes().has(name),
      add: (...names) => { this.className = [...new Set([...classes(), ...names])].join(' '); },
      remove: (...names) => { this.className = [...classes()].filter(name => !names.includes(name)).join(' '); },
      toggle: (name, force) => { if (force ?? !classes().has(name)) this.classList.add(name); else this.classList.remove(name); }
    };
  }
  append(...children) { for (const node of children) { this.children.push(node); node.parentElement = this; } }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = String(value); if (key === 'class') this.className = String(value); }
  querySelector(selector) { return this.all(node => selector.startsWith('.') && node.classList.contains(selector.slice(1)))[0] || null; }
  all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all(predicate))]; }
  contains(other) { return this.all(node => node === other).length > 0; }
  closest(selector) {
    const tags = selector.split(',').map(s => s.trim());
    for (let node = this; node; node = node.parentElement) if (tags.includes(node.tag)) return node;
    return null;
  }
}
const makeEvent = (type, properties = {}) => Object.assign(new Event(type, { cancelable: true }), properties);

test('교사용·학생용 탐색기에서 형제 행은 화살표 슬롯 하나만 갖고 폼 자식은 중첩 구조를 유지한다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const files = ['App.config','Form1.cs','Form1.Designer.cs','Form1.resx','Program.cs'].map((path,id)=>({path,id}));
  for (const editable of [true,false]) {
    const host = new Element('div');
    const tree = createProjectTree(host, {title:'Project',language:'csharp',files,folders:['Properties'],onFile(){},...(editable ? {operations:{move(){}}} : {})});
    const folder = host.querySelector('.project-folder-row');
    const form = host.querySelector('.project-form-row');
    const root = host.querySelector('.project-root-label');
    assert.ok(folder.children[0].classList.contains('project-chevron'));
    assert.ok(form.children[0].classList.contains('project-chevron'));
    assert.ok(root.children[0].classList.contains('project-chevron'));
    assert.equal(root.children[0].classList.contains('project-chevron-spacer'), false);
    for (const id of [0,2,3,4]) assert.ok(tree.buttons.get(id).children[0].classList.contains('project-chevron-spacer'));
    assert.ok(tree.buttons.get(1).children[0].classList.contains('project-type-icon'));
    assert.equal(host.all(n=>n.classList.contains('reorder-grip')).length,0);
    for (const row of [folder,form,tree.buttons.get(0),tree.buttons.get(4)]) assert.equal(!!row.draggable,editable);
    for (const row of [root,tree.buttons.get(2),tree.buttons.get(3)]) assert.equal(!!row.draggable,false);
  }
});

test('행 전체에서 드래그를 시작하고 대상 폴더에 드롭하면 실제 이동을 한 번 요청한다', async () => {
  const { attachProjectMove } = await import('../src/shared/project-move.mjs');
  const host = new Element('div'), row = new Element('div'), folder = new Element('summary');
  host.append(row,folder);
  const target = {kind:'file',id:'f',path:'Main.java'}, moves = [];
  let enabled = true;
  const mover = attachProjectMove(host,{move(...args){moves.push(args);}},()=>enabled);
  mover.source(row,target); mover.destination(folder,'model');
  const dataTransfer = {setData(){},effectAllowed:'',dropEffect:''};
  row.dispatchEvent(makeEvent('dragstart',{dataTransfer}));
  assert.equal(row.draggable,true);
  assert.equal(row.classList.contains('reorder-source'),true);
  folder.dispatchEvent(makeEvent('dragover',{dataTransfer,clientY:100}));
  assert.equal(folder.classList.contains('project-drop-target'),true);
  folder.dispatchEvent(makeEvent('drop',{dataTransfer}));
  assert.deepEqual(moves,[[target,'model']]);
  assert.equal(row.classList.contains('reorder-source'),false);
  assert.equal(folder.classList.contains('project-drop-target'),false);
  folder.dispatchEvent(makeEvent('drop',{dataTransfer}));
  assert.equal(moves.length,1);
  enabled=false;
  const blocked=makeEvent('dragstart',{dataTransfer}); row.dispatchEvent(blocked);
  assert.equal(blocked.defaultPrevented,true);
  assert.equal(row.classList.contains('reorder-source'),false);
  enabled=true;
  row.dispatchEvent(makeEvent('dragstart',{dataTransfer}));
  row.dispatchEvent(makeEvent('dragend'));
  assert.equal(row.classList.contains('reorder-source'),false);
});

test('편집 가능한 프로젝트 루트는 Enter와 Space로 선택할 수 있고 IME 입력은 무시한다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const host = new Element('div'), selected = [];
  createProjectTree(host, { title: 'Project', language: 'java', files: [], folders: ['model'], selectedFolder: 'model', onFolder: path => selected.push(path), onFile(){}, operations: {} });
  const root = host.querySelector('.project-root-label');
  assert.equal(root.attributes.role, 'button');
  assert.equal(root.tabIndex, 0);
  root.dispatchEvent(makeEvent('keydown', { key: 'Enter', isComposing: true }));
  assert.deepEqual(selected, ['model']);
  for (const key of ['Enter', ' ']) {
    const event = makeEvent('keydown', { key });
    root.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  assert.deepEqual(selected, ['model', '', '']);
});

test('키보드 이동 후보는 원래 위치와 자기 하위 폴더를 제외하고 루트를 허용한다', async () => {
  const { projectMoveDestinations } = await import('../src/shared/project-move.mjs');
  assert.deepEqual(projectMoveDestinations({ kind: 'folder', path: 'src/model' }, ['src/model/child', 'src', 'other', '', 'src/model', 'other']), ['', 'other']);
  assert.deepEqual(projectMoveDestinations({ kind: 'file', path: 'Main.java' }, ['', 'model']), ['model']);
});
test('교사용 탐색기의 키보드 잘라내기와 붙여넣기는 기존 프로젝트 동작을 호출한다', async t => {
  const original = global.document;
  t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const host = new Element('div'), calls = [];
  const tree = createProjectTree(host, { title: 'Project', language: 'java', files: [{ id: 'f', path: 'Main.java' }], folders: ['model'], onFile(){},
    operations: { move(){}, copy: (target, cut) => calls.push([target.path, cut]), canPaste: () => true, paste: path => calls.push(path) } });
  const event = makeEvent('keydown', { key: 'x', ctrlKey: true });
  tree.buttons.get('f').dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  const paste = makeEvent('keydown', { key: 'v', ctrlKey: true });
  host.querySelector('.project-folder-row').dispatchEvent(paste);
  await Promise.resolve();
  assert.equal(paste.defaultPrevented, true);
  assert.deepEqual(calls, [['Main.java', true], 'model']);
});


test('search keeps an empty matching nested folder and its ancestors visible', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const host = new Element('div');
  const folderOpen = new Map([['parent', false]]);
  createProjectTree(host, { title: 'Project', language: 'java', files: [], folders: ['parent/target', 'other'], onFile(){}, folderOpen });
  const search = host.querySelector('.project-search-input');
  search.value = 'target'; search.dispatchEvent(makeEvent('input'));
  const branches = host.all(node => node.tag === 'details');
  assert.equal(branches.filter(node => !node.hidden).length, 2);
  assert.equal(branches.filter(node => !node.hidden).every(node => node.open), true);
  search.value = ''; search.dispatchEvent(makeEvent('input'));
  const parentBranch = branches.find(node => node.children[0]?.title === 'parent');
  assert.equal(parentBranch.open, false);
});


test('tree rebuild preserves search and scroll for the same problem, not another problem', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const pane = new Element('div'), host = new Element('div'); pane.append(host);
  const files = [{ id: 'a', path: 'Main.java' }, { id: 'b', path: 'Helper.java' }];
  const folderOpen = new Map();
  const make = (scope = folderOpen) => createProjectTree(host, { title: 'Project', language: 'java', files, folders: [], onFile(){}, folderOpen: scope });
  make();
  const input = host.querySelector('.project-search-input');
  input.value = 'helper'; input.dispatchEvent(makeEvent('input'));
  pane.scrollTop = 42; pane.dispatchEvent(makeEvent('scroll'));
  const rebuilt = make();
  assert.equal(host.querySelector('.project-search-input').value, 'helper');
  assert.equal(rebuilt.buttons.get('a').hidden, true);
  assert.equal(rebuilt.buttons.get('b').hidden, false);
  assert.equal(pane.scrollTop, 42);
  const other = make(new Map());
  assert.equal(host.querySelector('.project-search-input').value, '');
  assert.equal(other.buttons.get('a').hidden, false);
  assert.equal(pane.scrollTop, 0);
  make(); assert.equal(host.querySelector('.project-search-input').value, 'helper');
});

test('selection updates only previous and next project file rows', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const files = Array.from({ length: 100 }, (_, id) => ({ id: String(id), path: 'File' + id + '.java' }));
  const tree = createProjectTree(new Element('div'), { title: 'Project', language: 'java', files, folders: [], onFile(){} });
  let writes = 0;
  for (const row of tree.buttons.values()) {
    const set = row.setAttribute.bind(row);
    row.setAttribute = (name, value) => { if (name === 'aria-current') writes++; set(name, value); };
  }
  tree.select('0'); tree.select('1'); tree.select('1');
  assert.equal(writes, 3);
  assert.equal(tree.buttons.get('0').attributes['aria-current'], 'false');
  assert.equal(tree.buttons.get('1').attributes['aria-current'], 'true');
});


test('a draggable button row is not treated as its own embedded control', async () => {
  const { attachProjectMove } = await import('../src/shared/project-move.mjs');
  const host = new Element('div'), row = new Element('button'), input = new Element('input'), folder = new Element('summary');
  row.append(input); host.append(row, folder);
  const moves = [], mover = attachProjectMove(host, { move: (...args) => moves.push(args) }, () => true);
  mover.source(row, { kind: 'file', path: 'Main.java' }); mover.destination(folder, 'pkg');
  const dataTransfer = { setData(){}, effectAllowed: '', dropEffect: '' };
  row.dispatchEvent(makeEvent('pointerdown'));
  const drag = makeEvent('dragstart', { dataTransfer });
  row.dispatchEvent(drag);
  assert.equal(drag.defaultPrevented, false);
  folder.dispatchEvent(makeEvent('drop', { dataTransfer }));
  assert.equal(moves.length, 1);
});

test('root collapse survives rebuild, search temporarily expands it and arrow keys toggle it', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const host = new Element('div'), folderOpen = new Map();
  const render = () => createProjectTree(host, { title: 'Project', language: 'java', files: [{ id: 'a', path: 'Main.java' }], folders: ['model'], folderOpen, onFile(){}, operations: {} });
  const root = () => host.querySelector('.project-root-label'), body = () => host.querySelector('.project-tree-root');
  render();
  assert.equal(body().hidden, false);
  root().dispatchEvent(makeEvent('keydown', { key: 'Enter' }));
  assert.equal(body().hidden, true);
  assert.equal(root().attributes['aria-expanded'], 'false');
  render().select('a');
  assert.equal(body().hidden, true, 'selected editor file must not force open the root');
  const search = host.querySelector('.project-search-input');
  search.value = 'main'; search.dispatchEvent(makeEvent('input'));
  assert.equal(body().hidden, false);
  search.value = ''; search.dispatchEvent(makeEvent('input'));
  assert.equal(body().hidden, true);
  root().dispatchEvent(makeEvent('keydown', { key: 'ArrowRight' }));
  assert.equal(body().hidden, false);
  root().dispatchEvent(makeEvent('keydown', { key: 'ArrowLeft' }));
  assert.equal(body().hidden, true);
});

test('empty directory gets a placeholder and nonempty directory does not', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree } = await import('../src/shared/project-tree.mjs');
  const host = new Element('div');
  createProjectTree(host, { title: 'Project', language: 'java', files: [{ id: 'a', path: 'model/Main.java' }], folders: ['empty', 'model'], onFile(){} });
  const placeholders = host.all(n => n.classList.contains('project-empty-folder'));
  assert.equal(placeholders.length, 1);
  assert.ok(placeholders[0].children.some(n => n.textContent === '비어있는 폴더'));
  assert.equal(placeholders[0].parentElement.parentElement.children[0].title, 'empty');
});

test('student explorer uses the same permission badges without exposing teacher permission editors', async t => {
  const original = global.document; t.after(() => { global.document = original; });
  global.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
  const { createProjectTree, projectFilePermissions } = await import('../src/shared/project-tree.mjs');
  const files = [
    { id: 'a', path: 'Main.cs', content: '', readOnly: false },
    { id: 'b', path: 'Helper.cs', content: '', readOnly: true },
    { id: 'c', path: 'Student.cs', content: '', readOnly: false, allowStudentDelete: true, allowStudentRename: true },
    { id: 'd', path: 'Form.cs', content: '', readOnly: false, guiForm: { className: 'Form', controls: [{ name: 'btnLogin', type: 'Button' }] } }
  ];
  const fileSettings = target => {
    const file = files.find(f => f.id === target.id);
    return { permissions: projectFilePermissions(file), ...(file.guiForm ? { controls: { count: file.guiForm.controls.length } } : {}) };
  };
  const make = options => createProjectTree(new Element('div'), { title: 'Project', language: 'csharp', files, folders: [], onFile(){}, ...options });
  const teacher = make({ operations: { fileSettings } });
  const student = make({ operations: { restricted: true }, fileSettings });
  const external = make({ fileSettings: target => ({ ...fileSettings(target), permissions: projectFilePermissions(files.find(f => f.id === target.id), true) }) });
  const badges = (tree, id) => tree.buttons.get(id).all(node => node.classList.contains('project-permission-badge')).map(node => node.textContent);
  for (const file of files) assert.deepEqual(badges(student, file.id), badges(teacher, file.id));
  assert.deepEqual(badges(student, 'a'), ['편집']);
  assert.deepEqual(badges(student, 'b'), ['읽기']);
  assert.deepEqual(badges(student, 'c'), ['편집', '삭제', '이름']);
  assert.deepEqual(badges(student, 'd'), ['편집', 'GUI 1']);
  assert.deepEqual(badges(external, 'c'), ['편집']);
  assert.match(student.buttons.get('b').attributes['aria-label'], /내용 수정 허용: 금지/);
  assert.match(student.buttons.get('c').title, /파일 삭제 허용: 허용/);
});

import { el, action, clear } from './dom.mjs';
import { svgIcon } from './icons.mjs';

// Paths are relative to the source root; never invent an extra src/ in the saved Java path.
export function projectTree(files, folders = [], language = 'java') {
  const root = { path: '', name: '', folders: [], files: [] };
  const byPath = new Map([['', root]]);
  function ensure(path) {
    const key = path.toLowerCase();
    if (byPath.has(key)) return byPath.get(key);
    const parts = path.split('/'), name = parts.pop(), parent = ensure(parts.join('/'));
    const node = { path, name, folders: [], files: [] }; parent.folders.push(node); byPath.set(key, node);
    return node;
  }
  for (const path of folders) ensure(path);
  for (const file of files) {
    const parts = file.path.split('/'), name = parts.pop();
    ensure(parts.join('/')).files.push({ name, file, children: [] });
  }
  for (const node of byPath.values()) {
    if (language === 'csharp') {
      const owners = new Map(node.files.map(item => [item.name.toLowerCase(), item]));
      node.files = node.files.filter(item => {
        const match = /^(.*)\.(?:designer\.cs|resx)$/i.exec(item.name);
        const owner = match && owners.get(match[1].toLowerCase() + '.cs');
        if (!owner || owner === item) return true;
        owner.children.push(item); return false;
      });
    }
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.name.localeCompare(b.name));
    for (const file of node.files) file.children.sort((a,b) => a.name.localeCompare(b.name));
  }
  return root;
}
export function createProjectTree(host, { title, language, files, folders, onFile, onFolder = () => {}, selectedFolder = '', folderOpen = new Map() }) {
  clear(host);
  const buttons = new Map(), folderRows = new Map();
  host.append(el('h3', 'project-heading', title));
  const root = el('div', 'project-tree-root');
  const rootLabel = action(language === 'java' ? 'src · 소스 루트' : '프로젝트 루트', () => chooseFolder(''), 'button subtle project-root-label', 'folderOpen');
  rootLabel.title = '프로젝트 루트'; host.append(rootLabel, root); folderRows.set('', rootLabel);
  function chooseFolder(path) {
    for (const [key, row] of folderRows) row.classList?.toggle?.('selected', key === path);
    onFolder(path);
  }
  function fileButton(item, parent) {
    const button = action(item.name, () => onFile(item.file), 'button subtle project-file', item.file.readOnly ? 'lock' : 'file');
    button.title = item.file.path; buttons.set(item.file.id, button); parent.append(button);
  }
  function visit(node, parent) {
    for (const dir of node.folders) {
      const details = el('details', 'project-folder'), summary = el('summary');
      summary.append(svgIcon(language === 'java' ? 'box' : 'folder'), el('span', '', dir.name));
      summary.title = dir.path; folderRows.set(dir.path, summary);
      details.open = folderOpen.get(dir.path) !== false;
      details.addEventListener('toggle', () => folderOpen.set(dir.path, details.open));
      summary.addEventListener('click', () => chooseFolder(dir.path));
      details.append(summary); visit(dir, details); parent.append(details);
    }
    for (const item of node.files) {
      if (!item.children.length) fileButton(item, parent);
      else {
        const details = el('details', 'project-folder project-form-group'), summary = el('summary');
        const key = 'form:' + item.file.path;
        details.open = folderOpen.get(key) !== false;
        details.addEventListener('toggle', () => folderOpen.set(key, details.open));
        fileButton(item, summary); details.append(summary);
        for (const child of item.children) fileButton(child, details);
        parent.append(details);
      }
    }
  }
  visit(projectTree(files, folders, language), root);
  chooseFolder(folderRows.has(selectedFolder) ? selectedFolder : '');
  return { buttons, select(fileId) {
    for (const [id, button] of buttons) {
      button.setAttribute('aria-current', String(id === fileId));
      button.classList?.toggle?.('selected', id === fileId);
    }
  } };
}
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const csharpIdentifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reserved = new Set('class public private protected internal static void int string namespace package import using new return if else for while switch case default null true false abstract final sealed interface enum struct extends implements this super base'.split(' '));
export function classSource(language, path, namespace = '') {
  const parts = path.split('/'), filename = parts.pop(), ext = language === 'java' ? '.java' : '.cs';
  if (!filename.endsWith(ext)) throw new Error('클래스 파일 확장자가 올바르지 않습니다.');
  const name = filename.slice(0, -ext.length), valid = language === 'java' ? identifier : csharpIdentifier;
  if (![...parts, name].every(part => valid.test(part) && !reserved.has(part))) throw new Error('클래스·패키지 이름에는 유효한 식별자를 사용하세요.');
  if (language === 'java') return (parts.length ? 'package ' + parts.join('.') + ';\n\n' : '') + 'public class ' + name + ' {\n}\n';
  const ns = [namespace, ...parts].filter(Boolean).join('.');
  if (!ns) return 'public class ' + name + '\n{\n}\n';
  if (!ns.split('.').every(part => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(part) && !reserved.has(part))) throw new Error('유효한 C# 네임스페이스를 사용하세요.');
  return 'namespace ' + ns + '\n{\n    public class ' + name + '\n    {\n    }\n}\n';
}
export function canAddProjectPath(path, files, folders = [], isFolder = false) {
  const key = path.toLowerCase(), paths = files.map(file => file.path.toLowerCase());
  if (paths.some(p => key === p || key.startsWith(p + '/') || (!isFolder && p.startsWith(key + '/')))) return false;
  return !folders.some(folder => { const p = folder.toLowerCase(); return p === key || (!isFolder && p.startsWith(key + '/')); });
}

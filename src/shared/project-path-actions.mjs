// Pure path planning shared by project-tree actions. Paths are case-insensitively unique on Windows.
export const parentPath = path => path.split('/').slice(0, -1).join('/');
export const childPath = (parent, name) => parent ? parent + '/' + name : name;
export function validProjectPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 240 && !/[\\:\x00-\x1f<>"|?*]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}
export function collectProjectItems(files, folders, target) {
  const prefix = target.path.toLowerCase() + '/';
  return { files: files.filter(f => target.kind === 'file' ? f.id === target.id : f.path.toLowerCase().startsWith(prefix)),
    folders: target.kind === 'folder' ? [...new Set([target.path, ...folders.filter(p => p.toLowerCase().startsWith(prefix))])] : [] };
}
export function planProjectTransfer(files, folders, target, destination, copy = false) {
  if (!validProjectPath(destination)) throw new Error('사용할 수 없는 경로입니다.');
  const old = target.path.toLowerCase(), next = destination.toLowerCase();
  if (target.kind === 'folder' && next.startsWith(old + '/')) throw new Error('폴더를 자기 하위로 이동하거나 복사할 수 없습니다.');
  const source = collectProjectItems(files, folders, target);
  if (target.kind === 'file' && !source.files.length) throw new Error('원본 파일이 없습니다.');
  if (target.kind === 'folder' && !source.files.length && !folders.some(p => p.toLowerCase() === old || p.toLowerCase().startsWith(old + '/'))) throw new Error('원본 폴더가 없습니다.');
  const convert = path => destination + path.slice(target.path.length);
  const mappedFiles = source.files.map(f => ({ ...f, path: convert(f.path) }));
  const mappedFolders = source.folders.map(convert);
  const remainingFiles = copy ? files : files.filter(f => !source.files.includes(f));
  const remainingFolders = copy ? folders : folders.filter(p => !source.folders.some(s => s.toLowerCase() === p.toLowerCase()));
  const occupiedFiles = remainingFiles.map(f => f.path.toLowerCase());
  const occupiedFolders = new Set(remainingFolders.map(p => p.toLowerCase()));
  for (const path of [...occupiedFiles, ...occupiedFolders]) {
    const parts = path.split('/');
    while (parts.length > 1) { parts.pop(); occupiedFolders.add(parts.join('/')); }
  }
  for (const path of mappedFolders) {
    const p = path.toLowerCase();
    if (!validProjectPath(path) || occupiedFolders.has(p) || occupiedFiles.some(f => f === p || p.startsWith(f + '/'))) throw new Error('이미 사용 중인 폴더 경로입니다.');
  }
  for (const file of mappedFiles) {
    const p = file.path.toLowerCase();
    if (!validProjectPath(file.path) || occupiedFolders.has(p) || occupiedFiles.some(f => f === p || p.startsWith(f + '/') || f.startsWith(p + '/'))) throw new Error('이미 사용 중인 파일 경로입니다.');
  }
  return { source, mappedFiles, mappedFolders, remainingFiles, remainingFolders };
}

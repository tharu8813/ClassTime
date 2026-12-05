// @ts-check
// Resolve only against the executed problem's own files, never the host filesystem.
/** @param {unknown} value */
const normalizedPath = value => String(value).replace(/\\/g, '/').replace(/^\.\//, '');
/** @param {string} name @param {readonly (string|{path:string})[]} files @param {string} [javaPackage] @returns {string|null} */
export function sourcePath(name, files, javaPackage) {
  const path = normalizedPath(name);
  const windows = /^[A-Za-z]:\//.test(path) || path.startsWith('//');
  /** @param {string} value */
  const key = value => windows ? value.toLowerCase() : value;
  const target = key(path);
  const absolute = windows || path.startsWith('/');
  const entries = files.map(file => ({ original: typeof file === 'string' ? file : file.path, normalized: key(normalizedPath(typeof file === 'string' ? file : file.path)) }));
  let candidates;
  if (javaPackage !== undefined) {
    const qualified = javaPackage ? javaPackage + '/' + path : path;
    candidates = entries.filter(f => f.normalized === qualified || (javaPackage && f.normalized.endsWith('/' + qualified)));
    // Default-package classes can also be stored under a source root. Never fall back
    // to an unrelated package for a qualified frame (including JDK/library frames).
    if (!javaPackage && !candidates.length) candidates = entries.filter(f => f.normalized.endsWith('/' + path));
  } else {
    candidates = entries.filter(f => f.normalized === target || target.endsWith('/' + f.normalized));
    if (candidates.length) {
      const longest = Math.max(...candidates.map(f => f.normalized.length));
      candidates = candidates.filter(f => f.normalized.length === longest);
    } else if (!absolute && !path.includes('/')) candidates = entries.filter(f => f.normalized.endsWith('/' + target));
  }
  return candidates?.length === 1 ? candidates[0].original : null;
}


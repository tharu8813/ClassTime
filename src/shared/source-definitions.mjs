import { extractSymbols } from '../java-completion.mjs';
import { analyzeSourceSymbols } from '../language-assist.mjs';
import { fileType } from './file-types.mjs';

function analyze(language, source) {
  if (language !== 'java') return analyzeSourceSymbols(language, source);
  const { masked, classes, variables, fields, methods, parents, ids } = extractSymbols(source, source.length);
  return { masked, classes, parents, scopeAt: offset => ids[offset], symbols: [
    ...[...classes.values()].map(type => ({ ...type, kind: 'Class', scope: ids[type.position] })),
    ...variables.values(),
    ...[...fields.values()].flatMap(entries => [...entries.values()]),
    ...[...methods.values()].flat().map(method => ({ ...method, kind: 'Method' }))
  ] };
}

const local = symbol => symbol.kind === 'Variable' || symbol.kind === 'Parameter';
const callable = symbol => symbol.kind === 'Method' || symbol.kind === 'Function';
const pathOf = file => file.path.replaceAll('\\', '/');
const wordChar = /[\w$]/;
export function projectSourceLanguage(path, projectLanguage) {
  return projectLanguage === 'cpp' && /\.h$/i.test(path) ? 'cpp' : fileType(path).language;
}

function selectCandidates(candidates, call) {
  if (call && candidates.some(({ symbol }) => callable(symbol) || symbol.kind === 'Class')) {
    candidates = candidates.filter(({ symbol }) => callable(symbol) || symbol.kind === 'Class');
  }
  const definitions = candidates.filter(({ symbol }) => !symbol.prototype);
  return definitions.length ? definitions : candidates;
}

export function createSourceDefinitionLookup(language) {
  const cache = new WeakMap();
  function index(file) {
    let data = cache.get(file);
    if (data?.source !== file.content) {
      data = { source: file.content, ...analyze(language, file.content) };
      cache.set(file, data);
    }
    return data;
  }
  function inFile(file, name, matches) {
    return index(file).symbols.filter(symbol => symbol.name === name && matches(symbol)).map(symbol => ({ file, symbol }));
  }

  return (files, file, offset) => {
    if (projectSourceLanguage(file.path, language) !== language || !Number.isSafeInteger(offset) || offset < 0 || offset > file.content.length) return [];
    files = files.filter(target => projectSourceLanguage(target.path, language) === language);
    const { masked, classes, parents, scopeAt } = index(file);
    let start = offset;
    while (start > 0 && wordChar.test(masked[start - 1])) start--;
    const name = masked.slice(start).match(/^[A-Za-z_$][\w$]*/)?.[0];
    const end = start + (name?.length || 0);
    if (!name || offset > end) return [];

    const before = masked.slice(0, start), after = masked.slice(end);
    const qualified = before.match(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(?:\.|->|::)\s*$/)?.[1];
    const call = /^\s*\(/.test(after);
    const scopes = [];
    for (let scope = scopeAt(start); scope >= 0; scope = parents.get(scope)) scopes.push(scope);
    const visible = (symbol, scope) => symbol.scope === scope && (!local(symbol) || symbol.nameOffset < start);
    const findVisible = word => {
      for (const scope of scopes) {
        const matches = inFile(file, word, symbol => visible(symbol, scope));
        if (matches.length) return matches.sort((a, b) => b.symbol.nameOffset - a.symbol.nameOffset);
      }
      return [];
    };
    const currentClass = [...classes.values()].filter(type => scopes.includes(type.scope)).at(-1);
    function moduleFiles(module) {
      const relative = module.match(/^\.+/)?.[0].length || 0;
      const modulePath = module.slice(relative).replaceAll('.', '/');
      if (relative) {
        const directory = pathOf(file).split('/').slice(0, -relative).join('/');
        const path = [directory, modulePath].filter(Boolean).join('/');
        return files.filter(target => pathOf(target) === path + '.py' || pathOf(target) === [path, '__init__.py'].filter(Boolean).join('/'));
      }
      return files.filter(target => {
        const path = pathOf(target);
        return path === modulePath + '.py' || path.endsWith('/' + modulePath + '.py')
          || path === modulePath + '/__init__.py' || path.endsWith('/' + modulePath + '/__init__.py');
      });
    }
    function members(owner) {
      const visited = new Set();
      while (owner && !visited.has(owner)) {
        visited.add(owner);
        const matches = files.flatMap(target => inFile(target, name, symbol => symbol.owner === owner));
        if (matches.length) return selectCandidates(matches, call);
        owner = files.map(target => index(target).classes.get(owner)?.parent).find(Boolean);
      }
      return [];
    }
    let candidates;
    if (qualified) {
      const root = qualified.split('.')[0];
      const receiver = findVisible(root)[0]?.symbol;
      if (receiver?.kind === 'Module') {
        const suffix = qualified.split('.').slice(1).join('.');
        const module = receiver.module;
        // import pkg.helper binds pkg, whereas import pkg.helper as h binds h.
        const unaliased = root === module.split('.')[0];
        const full = unaliased ? qualified : [module, suffix].filter(Boolean).join('.');
        candidates = moduleFiles(full).flatMap(target => inFile(target, name, symbol => symbol.scope === 0));
      } else if (language === 'python' && receiver?.importedName) {
        const base = receiver.module.endsWith('.') ? receiver.module : receiver.module + '.';
        const full = base + receiver.importedName + (qualified.includes('.') ? '.' + qualified.split('.').slice(1).join('.') : '');
        candidates = moduleFiles(full).flatMap(target => inFile(target, name, symbol => symbol.scope === 0));
      } else if (['this', 'self', 'base', 'super'].includes(qualified)) {
        candidates = members(qualified === 'base' || qualified === 'super' ? currentClass?.parent : currentClass?.name);
      } else {
        const owner = receiver?.type && receiver.type !== 'class' ? receiver.type.split('<')[0].split(/\.|::/).at(-1) : qualified.split('.').at(-1);
        candidates = members(owner);
      }
    } else {
      const visibleMatches = findVisible(name);
      const first = visibleMatches[0]?.symbol;
      if (first?.importedName) {
        candidates = moduleFiles(first.module).flatMap(target => inFile(target, first.importedName, symbol => symbol.scope === 0));
      } else if (first && (local(first) || first.kind === 'Module')) {
        candidates = visibleMatches.slice(0, 1);
      } else if (visibleMatches.length) {
        candidates = visibleMatches;
      } else {
        // C# partial classes can declare private members in a different source file.
        candidates = language === 'csharp' ? members(currentClass?.name) : [];
        if (!candidates.length) candidates = members(currentClass?.parent);
        if (!candidates.length && language !== 'python') {
          candidates = files.filter(target => target !== file).flatMap(target => inFile(target, name, symbol =>
            !symbol.owner && !local(symbol) && (symbol.scope === 0 || symbol.kind === 'Class')));
        }
      }
      if ((language === 'c' || language === 'cpp') && candidates.length && candidates.every(({ symbol }) => symbol.prototype)) {
        candidates = [...candidates, ...files.filter(target => target !== file).flatMap(target =>
          inFile(target, name, symbol => symbol.kind === 'Function' && symbol.scope === 0))];
      }
    }
    const seen = new Map();
    return selectCandidates(candidates, call).flatMap(({ file: target, symbol }) => {
      if (target === file && symbol.nameOffset === start) return [];
      const offsets = seen.get(target) || new Set();
      if (offsets.has(symbol.nameOffset)) return [];
      offsets.add(symbol.nameOffset);
      seen.set(target, offsets);
      return [{ file: target, offset: symbol.nameOffset, length: symbol.name.length }];
    });
  };
}

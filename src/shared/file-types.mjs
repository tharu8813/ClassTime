import { el } from './dom.mjs';
import { svgIcon } from './icons.mjs';

// Single source of truth for editor modes, status labels and file-tree/tab icons.
// Unknown extensions are plain text, not the parent project's programming language.
const types = {
  java: ['java', 'Java', 'JV', 'java'], cs: ['csharp', 'C#', 'C#', 'csharp'],
  py: ['python', 'Python', 'PY', 'python'], c: ['c', 'C', 'C', 'cpp'], h: ['c', 'C header', 'H', 'cpp'],
  cpp: ['cpp', 'C++', 'C+', 'cpp'], cc: ['cpp', 'C++', 'C+', 'cpp'], hpp: ['cpp', 'C++ header', 'H+', 'cpp'],
  xml: ['xml', 'XML', '<>', 'xml'], config: ['xml', 'XML 설정', '<>', 'xml'],
  resx: ['xml', '리소스 (XML)', 'R', 'resource'], csproj: ['xml', 'MSBuild 프로젝트', '<>', 'xml'],
  props: ['xml', 'MSBuild 설정', '<>', 'xml'], targets: ['xml', 'MSBuild 대상', '<>', 'xml'],
  edmx: ['xml', 'EF 모델 (XML)', 'DB', 'resource'], settings: ['xml', 'XML 설정', '<>', 'xml'],
  xaml: ['xml', 'XAML', '<>', 'xml'], xsd: ['xml', 'XML 스키마', '<>', 'xml'],
  json: ['json', 'JSON', '{}', 'json'], jsonc: ['json', 'JSON (주석)', '{}', 'json'],
  yaml: ['yaml', 'YAML', 'Y', 'config'], yml: ['yaml', 'YAML', 'Y', 'config'],
  ini: ['ini', 'INI 설정', '≡', 'config'], properties: ['ini', 'Properties', '≡', 'config'],
  prefs: ['ini', '설정', '≡', 'config'], toml: ['ini', 'TOML', '≡', 'config'],
  sql: ['sql', 'SQL', 'DB', 'sql'], md: ['markdown', 'Markdown', 'M', 'markdown'],
  html: ['html', 'HTML', '<>', 'xml'], htm: ['html', 'HTML', '<>', 'xml'],
  css: ['css', 'CSS', '#', 'css'], js: ['javascript', 'JavaScript', 'JS', 'json'],
  ts: ['typescript', 'TypeScript', 'TS', 'cpp'], txt: ['plaintext', '일반 텍스트', '≡', 'text'],
  sln: ['plaintext', 'Visual Studio 솔루션', 'VS', 'csharp']
};
export function fileType(path) {
  const name = String(path || '').split('/').at(-1).toLowerCase();
  const ext = name.includes('.') ? name.split('.').at(-1) : '';
  const entry = ['.project', '.classpath', 'pom.xml'].includes(name) ? types.xml :
    ['.gitignore', '.editorconfig', '.env'].includes(name) ? types.ini : Object.hasOwn(types, ext) ? types[ext] : types.txt;
  return { language: entry[0], label: entry[1], mark: entry[2], tone: entry[3], designer: name.endsWith('.designer.cs') };
}
export function fileIcon(path, { form = false } = {}) {
  const type = fileType(path);
  if (form) return svgIcon('panel', 'project-type-icon type-csharp');
  const badge = el('span', 'project-type-icon type-' + type.tone, type.mark);
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}

// JSON's language service is intentionally not required for this lightweight, offline editor.
// Syntax highlighting is local and never sends config or secrets to a server.
export function registerProjectFileLanguages(monaco) {
  const api = monaco.languages;
  if (!api.getLanguages().some(item => item.id === 'json')) {
    api.register({ id: 'json', extensions: ['.json', '.jsonc'], aliases: ['JSON'] });
    api.setMonarchTokensProvider('json', {
      tokenPostfix: '.json',
      tokenizer: { root: [
        [/\/\/.*$/, 'comment'], [/\/\*/, 'comment', '@comment'],
        [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'string.key'],
        [/"(?:[^"\\]|\\.)*"/, 'string.value'],
        [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
        [/\b(?:true|false|null)\b/, 'keyword'],
        [/[{}\[\]]/, '@brackets'], [/[,:]/, 'delimiter'], [/\s+/, 'white']
      ], comment: [[/[^*]+/, 'comment'], [/\*\//, 'comment', '@pop'], [/\*/, 'comment']] }
    });
    api.setLanguageConfiguration('json', {
      comments: { lineComment: '//', blockComment: ['/*', '*/'] },
      brackets: [['{', '}'], ['[', ']']],
      autoClosingPairs: [{ open: '{', close: '}' }, { open: '[', close: ']' }, { open: '"', close: '"' }]
    });
  }
}

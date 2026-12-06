const { test } = require('node:test');
const assert = require('node:assert/strict');

test('언어별 스타일과 자동완성 설정은 허용값만 남긴다', async () => {
  const { normalizeIdeSettings, completionEnabled } = await import('../src/shared/ide-settings.mjs');
  const settings = normalizeIdeSettings({ completion: false, fontSize: 16, languageStyles: {
    python: { fontFamily: 'd2coding', fontSize: 18, tabSize: 2, fontLigatures: false, lineHeight: 22, keyword: '#ABC', string: 'red' },
    c: { keyword: '#112233' }, java: { fontFamily: 'comic', fontSize: 9 }
  }, completionOptions: { snippets: false, delay: 250, acceptOnEnter: 'smart', selection: 'first', languages: { python: false } } });
  assert.equal(settings.completion, false);
  assert.equal(settings.completionOptions.enabled, false);
  assert.equal(settings.completionOptions.snippets, false);
  assert.equal(settings.completionOptions.delay, 250);
  assert.equal(settings.languageStyles.python.fontFamily, 'd2coding');
  assert.equal(settings.languageStyles.python.fontSize, 18);
  assert.equal(settings.languageStyles.python.tabSize, 2);
  assert.equal(settings.languageStyles.python.keyword, '#aabbcc');
  assert.equal(settings.languageStyles.python.string, '');
  assert.equal(settings.languageStyles.java.fontFamily, 'inherit');
  assert.equal(settings.languageStyles.java.fontSize, null);
  assert.equal(settings.languageStyles.c.keyword, '#112233');
  assert.equal(completionEnabled(settings, 'java'), false);
  const enabled = normalizeIdeSettings({ completionOptions: { languages: { python: false }, wordBased: false } });
  assert.equal(completionEnabled(enabled, 'python'), false);
  assert.equal(completionEnabled(enabled, 'java'), true);
  assert.equal(enabled.completionOptions.wordBased, false);
});

test('문법 색은 언어 토큰에만 적용되고 편집기 옵션은 언어 스타일을 따른다', async () => {
  const { normalizeIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const { syntaxThemeRules, editorOptionsFor } = await import('../src/shared/editor-style.mjs');
  const settings = normalizeIdeSettings({ fontSize: 16, fontFamily: 'consolas', languageStyles: {
    java: { keyword: '#ff0000' }, python: { string: '#00ff00', fontSize: 20, fontFamily: 'd2coding', tabSize: 2 }
  } });
  const rules = syntaxThemeRules(settings);
  assert.ok(rules.some(rule => rule.token === 'keyword.if.java' && rule.foreground === 'ff0000'));
  assert.ok(rules.some(rule => rule.token === 'string.python' && rule.foreground === '00ff00'));
  assert.equal(rules.some(rule => rule.token.endsWith('.cpp')), false);
  const python = editorOptionsFor(settings, 'python');
  assert.equal(python.fontSize, 20); assert.equal(python.tabSize, 2); assert.match(python.fontFamily, /D2Coding/);
  const java = editorOptionsFor(settings, 'java');
  assert.equal(java.fontSize, 16); assert.equal(java.fontFamily, 'Consolas, monospace');
  assert.equal(editorOptionsFor(normalizeIdeSettings({ completion: false }), 'java').quickSuggestions, false);
});

test('Java는 Eclipse 색상을 기본으로 사용하고 사용자 색상과 다른 언어는 유지한다', async () => {
  const { normalizeIdeSettings } = await import('../src/shared/ide-settings.mjs');
  const { syntaxThemeRules, editorOptionsFor } = await import('../src/shared/editor-style.mjs');
  const rules = (theme, languageStyles) => syntaxThemeRules(normalizeIdeSettings({ theme, languageStyles }));
  const find = (all, token) => all.find(rule => rule.token === token);
  const dark = rules('vs-dark'), light = rules('vs');
  assert.deepEqual(find(dark, 'keyword.public.java'), { token: 'keyword.public.java', foreground: 'cc6c1d', fontStyle: '' });
  assert.deepEqual(find(light, 'keyword.public.java'), { token: 'keyword.public.java', foreground: '7f0055', fontStyle: 'bold' });
  assert.equal(find(dark, 'string.java').foreground, '17c6a3');
  assert.equal(find(light, 'string.escape.java').foreground, '2a00ff');
  assert.equal(find(light, 'comment.doc.java').foreground, '3f5fbf');
  assert.equal(find(light, 'comment.java').foreground, '3f7f5f');
  assert.equal(find(dark, 'number.hex.java').foreground, '6897bb');
  assert.equal(find(dark, 'identifier.java').foreground, 'd9e8f7');
  assert.equal(find(dark, 'annotation.java').fontStyle, 'italic');
  assert.ok(dark.every(rule => rule.token.endsWith('.java')));
  assert.ok(light.every(rule => rule.token.endsWith('.java')));
  assert.deepEqual(rules('hc-black'), []);
  const custom = rules('vs', { java: { keyword: '#123456', comment: '#112233' }, csharp: { keyword: '#abcdef' } });
  assert.equal(find(custom, 'keyword.public.java').foreground, '123456');
  assert.equal(find(custom, 'comment.doc.java').foreground, '112233');
  assert.equal(find(custom, 'keyword.public.cs').foreground, 'abcdef');
  const settings = normalizeIdeSettings({});
  assert.equal(editorOptionsFor(settings, 'java').bracketPairColorization.enabled, false);
  assert.equal(editorOptionsFor(settings, 'csharp').bracketPairColorization.enabled, true);
  assert.equal(editorOptionsFor(normalizeIdeSettings({ theme: 'hc-black' }), 'java').bracketPairColorization.enabled, true);
});

test('다른 언어 자동완성과 실시간 괄호·문자열 진단을 만든다', async () => {
  const { assistSuggestions, signatureHelp, syntaxDiagnostics } = await import('../src/language-assist.mjs');
  assert.ok(assistSuggestions('python', 'items.str').some(item => item.label.startsWith('strip')));
  assert.ok(assistSuggestions('python', 'for').some(item => item.kind === 'Snippet'));
  assert.ok(assistSuggestions('csharp', 'Console.Wri').some(item => item.label.startsWith('WriteLine')));
  assert.equal(assistSuggestions('python', 'zzz').length, 0);
  assert.ok(assistSuggestions('python', 'pri').some(item => item.label === 'print'));
  assert.ok(assistSuggestions('python', 'name = "hi"\nna').some(item => item.label === 'name'));
  const typed = assistSuggestions('python', 'text = "hi"\ntext.up');
  assert.ok(typed.some(item => item.label.startsWith('upper')));
  assert.equal(typed.some(item => item.label.startsWith('update')), false);
  assert.ok(assistSuggestions('python', 'def greet(name):\n    gre').some(item => item.label === 'greet'));
  assert.ok(assistSuggestions('csharp', 'string name = "a";\nname.Tri').some(item => item.label.startsWith('Trim')));
  assert.equal(assistSuggestions('python', '# pri').length, 0);
  assert.equal(assistSuggestions('python', 'def a(secret):\n    hidden = 1\ndef b():\n    sec').some(item => item.label === 'secret' || item.label === 'hidden'), false);
  assert.ok(assistSuggestions('python', 'def greet(name):\n    na').some(item => item.label === 'name'));
  const student = 'class Student:\n    def __init__(self, name):\n        self.name = name\n    def greet(self):\n        return self.name\ns = Student()\ns.';
  assert.ok(assistSuggestions('python', student + 'na').some(item => item.label === 'name'));
  assert.ok(assistSuggestions('python', student + 'gre').some(item => item.label.startsWith('greet')));
  assert.ok(assistSuggestions('python', 'text = "hi"\ntext.upper().sta').some(item => item.label.startsWith('startswith')));
  assert.ok(assistSuggestions('python', 'import math\nmath.sq').some(item => item.label.startsWith('sqrt')));
  assert.equal(assistSuggestions('c', '// printf').length, 0);
  assert.equal(assistSuggestions('c', 'void a(void) { int secret = 1; }\nvoid b(void) { sec').some(item => item.label === 'secret'), false);
  assert.ok(assistSuggestions('c', 'pri').some(item => item.label === 'printf'));
  assert.ok(assistSuggestions('c', '#include <std').some(item => item.label === 'stdio.h'));
  assert.ok(assistSuggestions('cpp', 'std::cou').some(item => item.label === 'cout'));
  assert.ok(assistSuggestions('cpp', 'std::vector<int> nums;\nnums.pu').some(item => item.label.startsWith('push_back')));
  assert.ok(assistSuggestions('cpp', 'std::string word = "hi";\nword.sub').some(item => item.label.startsWith('substr')));
  assert.ok(assistSuggestions('cpp', 'struct Point { int x; int y; };\nint main() { Point p; p.').some(item => item.label === 'x'));
  assert.ok(assistSuggestions('csharp', 'int.Pa').some(item => item.label.startsWith('Parse')));
  assert.equal(assistSuggestions('csharp', 'int count = 1; count.Pa').some(item => item.label.startsWith('Parse')), false);
  assert.ok(assistSuggestions('csharp', 'int count = 1; count.To').some(item => item.label.startsWith('ToString')));
  assert.ok(assistSuggestions('csharp', 'new Lis').some(item => item.insertText.includes('List<')));
  const csharpStudent = 'class Student { string name; void Greet() {} }\nclass Program { void Run() { Student s = new Student(); s.';
  assert.ok(assistSuggestions('csharp', csharpStudent + 'na').some(item => item.label === 'name'));
  assert.ok(assistSuggestions('csharp', csharpStudent + 'Gre').some(item => item.label.startsWith('Greet')));
  assert.ok(assistSuggestions('csharp', 'foreach (string name in names) { na').some(item => item.label === 'name'));
  const helpAdd = signatureHelp('python', 'def add(a, b):\n    return a\nadd(');
  assert.match(helpAdd.signatures[0].label, /add\(a, b\)/);
  const help = signatureHelp('python', 'print(');
  assert.match(help.signatures[0].label, /print/);
  assert.equal(signatureHelp('java', 'Integer.parseInt(').signatures[0].label.includes('parseInt'), true);
  assert.equal(syntaxDiagnostics('int main() { return 0; }', 'c').length, 0);
  assert.match(syntaxDiagnostics('int main() {', 'c')[0].message, /닫히지 않았습니다/);
  assert.match(syntaxDiagnostics('if (a > 0 }', 'java')[0].message, /닫았습니다/);
  assert.equal(syntaxDiagnostics('String s = "a ) b";', 'java').length, 0);
  assert.match(syntaxDiagnostics('print("hi', 'python')[0].message, /문자열/);
  assert.match(syntaxDiagnostics('/* 주석', 'cpp')[0].message, /주석/);
});


test('signature hints ignore delimiters in strings/comments and nested list arguments', async () => {
  const { callContext } = await import('../src/language-assist.mjs');
  assert.deepEqual(callContext('print("a,b", [1, 2], ', 'python'), { name: 'print', argument: 2 });
  assert.deepEqual(callContext('f(")", /* , */ value, ', 'csharp'), { name: 'f', argument: 2 });
  assert.deepEqual(callContext('f(g(1, ', 'java'), { name: 'g', argument: 1 });
  assert.deepEqual(callContext('f ([1, 2', 'python'), { name: 'f', argument: 0 });
});

test('C header completion supports quotes and replaces dotted header prefix', async () => {
  const { assistSuggestions, registerLanguageAssist } = await import('../src/language-assist.mjs');
  assert.ok(assistSuggestions('c', '#include "std').some(item => item.label === 'stdio.h'));
  assert.equal(assistSuggestions('c', '/*\n#include "std').length, 0);
  const providers = new Map();
  registerLanguageAssist({ languages: { registerCompletionItemProvider: (id, provider) => providers.set(id, provider),
    CompletionItemKind: { Module: 9, Text: 0 }, CompletionItemInsertTextRule: { InsertAsSnippet: 4 } } });
  const source = '#include <stdio.';
  const model = { getValue: () => source, getOffsetAt: () => source.length, getWordUntilPosition: () => ({ startColumn: source.length + 1, endColumn: source.length + 1 }) };
  const position = { lineNumber: 1, column: source.length + 1 };
  const provider = providers.get('c') || providers.get('cpp');
  const suggestion = provider.provideCompletionItems(model, position).suggestions.find(item => item.label === 'stdio.h');
  assert.equal(suggestion.range.startColumn, source.indexOf('stdio.') + 1);
  assert.equal(suggestion.range.endColumn, position.column);
  assert.deepEqual(provider.provideCompletionItems(model, position, {}, { isCancellationRequested: true }).suggestions, []);
});

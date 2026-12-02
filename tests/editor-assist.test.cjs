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

test('다른 언어 자동완성과 실시간 괄호·문자열 진단을 만든다', async () => {
  const { assistSuggestions, signatureHelp, syntaxDiagnostics } = await import('../src/language-assist.mjs');
  assert.ok(assistSuggestions('python', 'items.str').some(item => item.label.startsWith('strip')));
  assert.ok(assistSuggestions('python', 'for').some(item => item.kind === 'Snippet'));
  assert.ok(assistSuggestions('csharp', 'Console.Wri').some(item => item.label.startsWith('WriteLine')));
  assert.equal(assistSuggestions('python', 'zzz').length, 0);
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

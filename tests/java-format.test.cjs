const { test } = require('node:test');
const assert = require('node:assert/strict');
test('코드 정리는 문자열/주석의 중괄호와 텍스트 블록 내용을 보존', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  assert.equal(formatJava('class Main {\nString s = "}"; // {\nvoid f() {\nreturn;\n}\n}'),
    'class Main {\n    String s = "}"; // {\n    void f() {\n        return;\n    }\n}');
  const source = 'class Main {\nString s = """\n  hi\n    there\n  """;\n}';
  const result = formatJava(source);
  assert.ok(result.includes('"""\n  hi\n    there\n  """;'));
  assert.equal(formatJava(result), result);
});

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
test('한 줄의 클래스와 메서드를 펼치고 반복문의 헤더를 보존한다', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const source = 'import java.util.Scanner;\npublic class Main { public static void main(String[] args) { Scanner s = new Scanner(System.in); int a=s.nextInt(), b=s.nextInt(); System.out.println(0); } }';
  const result = formatJava(source);
  assert.equal(result, [
    'import java.util.Scanner;',
    'public class Main {',
    '    public static void main(String[] args) {',
    '        Scanner s = new Scanner(System.in);',
    '        int a = s.nextInt(), b = s.nextInt();',
    '        System.out.println(0);',
    '    }',
    '}'
  ].join('\n'));
  assert.equal(formatJava(result), result);
  assert.match(formatJava('class Main { void loop(){ for(int i=0;i<3;i++) { call("x;{}"); } } }'), /for\(int i = 0;i<3;i\+\+\).*\n\s+call\("x;\{\}"\);/);
});

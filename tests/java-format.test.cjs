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
  assert.equal(formatJava('class Main { void loop(){ for(int i=0;i<3;i++) { call("x;{}"); } } }'), [
    'class Main {',
    '    void loop() {',
    '        for (int i = 0; i < 3; i++) {',
    '            call("x;{}");',
    '        }',
    '    }',
    '}'
  ].join('\n'));
});
test('연산자, 제네릭, switch, 탭 너비, 전처리기를 정리하고 같은 결과를 유지한다', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const source = [
    'class Main {',
    'List<Map<String,Integer>> a=new ArrayList<>();',
    'void f(int n){ if(n<=0)return -1; switch(n){ case 1: a=1; break; default: a=0; } }',
    '/**',
    '* note',
    '*/',
    'void g(){ list.forEach(x->x++); String s="a=b;{<}"; }',
    '}'
  ].join('\n');
  const once = formatJava(source);
  assert.equal(formatJava(once), once);
  assert.match(once, /List<Map<String, Integer>> a = new ArrayList<>\(\);/);
  assert.match(once, /if \(n <= 0\) return -1;/);
  assert.match(once, /forEach\(x -> x\+\+\);/);
  assert.match(once, /String s = "a=b;\{<}";/);
  assert.match(once, / \* note/);
  const body = once.slice(once.indexOf('switch (n) {'));
  assert.match(body, /switch \(n\) \{\n {12}case 1:\n {16}a = 1;/);
  assert.match(body, /\n {12}default:\n {16}a = 0;/);
  assert.equal(formatJava('class A {\nvoid f() {\nreturn;\n}\n}', 2), 'class A {\n  void f() {\n    return;\n  }\n}');
  assert.equal(formatJava('#include <stdio.h>\n\nint main(){return 0;}'), '#include <stdio.h>\n\nint main() {\n    return 0;\n}');
  assert.equal(formatJava('int x=1; // \\u0041'), 'int x=1; // \\u0041');
  assert.equal(formatJava('List<? extends Comparable<? super T>> a;'), 'List<? extends Comparable<? super T>> a;');
  assert.equal(formatJava('int f(int x)=>x+1;'), 'int f(int x) => x + 1;');
  assert.equal(formatJava('a>>=1;'), 'a >>= 1;');
  assert.equal(formatJava('for(;;){return;}'), 'for (;;) {\n    return;\n}');
  assert.equal(formatJava('class M {\n/**\n * a\n */\nvoid f(){}\n}'), 'class M {\n    /**\n     * a\n     */\n    void f() {\n    }\n}');
});
test('중괄호 목록은 값마다 줄을 나누고, 이미 한 줄로 정돈된 목록은 유지한다', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const messy = 'void test(String a,int b){\n    int c=b +10 ;\n    String d={"테스트","입니다" ,"안녕하세요" } ;\n}';
  const broken = [
    'void test(String a, int b) {',
    '    int c = b + 10;',
    '    String d = {',
    '        "테스트",',
    '        "입니다",',
    '        "안녕하세요"',
    '    };',
    '}'
  ].join('\n');
  assert.equal(formatJava(messy), broken);
  assert.equal(formatJava(broken), broken);
  const oneLine = [
    'void test(String a, int b) {',
    '    int c = b + 10;',
    '    String d = { "테스트", "입니다", "안녕하세요" };',
    '}'
  ].join('\n');
  assert.equal(formatJava(oneLine), oneLine);
  assert.equal(formatJava('int[] a = { 1, 2, 3 };'), 'int[] a = { 1, 2, 3 };');
  assert.equal(formatJava('int[][] a={{1,2},{3,4}};'), [
    'int[][] a = {',
    '    {',
    '        1,',
    '        2',
    '    },',
    '    {',
    '        3,',
    '        4',
    '    }',
    '};'
  ].join('\n'));
});


test('C# WinForms constructors and event handlers are aligned within the class, not treated as initializer elements', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const source = [
    'using System;',
    'using System.Windows.Forms;',
    '',
    'namespace LoginApp',
    '{',
    '    public partial class LoginForm : Form',
    '    {',
    '        public LoginForm()',
    '        {',
    '            InitializeComponent();',
    '        }',
    '',
    '        private void btnLogin_Click(object sender, EventArgs e)',
    '        {',
    '            // TODO: 로그인 처리',
    '        }',
    '    }',
    '}'
  ].join('\n');
  const expected = source.replace('LoginForm : Form', 'LoginForm: Form');
  const once = formatJava(source);
  assert.equal(once, expected);
  assert.equal(formatJava(once), once);
  for (const size of [2, 8]) {
    assert.equal(formatJava(source, size), expected.replace(/^ +/gm, spaces => ' '.repeat(spaces.length / 4 * size)));
  }
});

test('member signatures with generics and attribute arguments are not brace initializer lists', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const source = [
    'class C',
    '{',
    '    [Example(1, 2)]',
    '    void M<T, U>(T a, U b)',
    '    {',
    '        Work();',
    '    }',
    '    void N()',
    '    {',
    '        Work();',
    '    }',
    '}'
  ].join('\n');
  assert.equal(formatJava(source), source);
  assert.equal(formatJava('int[] a={1,2,3};'), 'int[] a = {\n    1,\n    2,\n    3\n};');
});


test('unbraced C# Dispose keeps the conditional call nested and the following call aligned', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const expected = [
    'protected override void Dispose(bool disposing)',
    '{',
    '    if (disposing && (components != null))',
    '        components.Dispose();',
    '    base.Dispose(disposing);',
    '}'
  ].join('\n');
  assert.equal(formatJava(expected), expected);
  assert.equal(formatJava(expected.replace('        components.Dispose();', '    components.Dispose();').replace('&& (', '&&(')), expected);
  for (const size of [2, 8]) {
    assert.equal(formatJava(expected, size), expected.replace(/^ +/gm, s => ' '.repeat(s.length / 4 * size)));
  }
});

test('nested unbraced if/else, loops, comments and do/while stop indenting at the correct statement', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  const expected = [
    'void M()',
    '{',
    '    if (a)',
    '        if (b)',
    '            // keep the comment with the body',
    '            X();',
    '        else',
    '            Y();',
    '    else if (c)',
    '        Z();',
    '    else',
    '        W();',
    '    for (int i = 0; i < 3; i++)',
    '        while (ready)',
    '        {',
    '            Run();',
    '        }',
    '    do',
    '        Tick();',
    '    while (ready);',
    '    Done();',
    '}'
  ].join('\n');
  assert.equal(formatJava(expected.replace(/^ +/gm, '')), expected);
  assert.equal(formatJava(expected), expected);
});

test('grouped expressions preserve operator spacing without changing invocation parentheses', async () => {
  const { formatJava } = await import('../src/shared/java-format.mjs');
  assert.equal(formatJava('if(a&&(b||c))\nF(a,(b+c));\nDone();'), 'if (a && (b || c))\n    F(a, (b + c));\nDone();');
  assert.equal(formatJava('x=!(a==b);'), 'x = !(a == b);');
});

test('C# 축자·보간·raw 문자열은 안전하지 않은 포매팅을 건너뛰고 Java CRLF는 유지한다', async () => {
  const { formatJava, formatSafetyReason } = await import('../src/shared/java-format.mjs');
  for (const source of ['class C { string s = @"C:\\temp"; }', 'class C { string s = $"x {1+2}"; }', 'class C { string s = """raw"""; }']) {
    assert.ok(formatSafetyReason(source, 'csharp'));
    assert.equal(formatJava(source, 4, 'csharp'), source);
  }
  const java = 'class Main {\r\nint x=1;\r\n}';
  const formatted = formatJava(java, 4, 'java');
  assert.match(formatted, /\r\n    int x = 1;/);
  assert.equal(/(?<!\r)\n/.test(formatted), false);
});


test('C/C++ raw strings and line splices are not changed by the classroom formatter', async () => {
  const { formatJava, formatSafetyReason } = await import('../src/shared/java-format.mjs');
  const raw = 'auto value = R"tag(line one\n"quoted" { braces }\n)tag";';
  const macro = '#define SUM(a,b) \\' + '\n ((a)+(b))\n';
  for (const [language, source] of [['cpp', raw], ['c', macro], ['cpp', macro]]) {
    assert.ok(formatSafetyReason(source, language));
    assert.equal(formatJava(source, 4, language), source);
  }
  assert.equal(formatSafetyReason('int a=1;', 'c'), '');
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
let getJavaSuggestions;

async function suggest(source) {
  if (!getJavaSuggestions) ({ getJavaSuggestions } = await import('../src/java-completion.mjs'));
  return getJavaSuggestions(source, source);
}

const has = (list, search) => list.some(item => item.label.startsWith(search));

test('Sys 타이핑 시 System과 println 추천', async () => {
  const list = await suggest('public class Main { void demo() { Sys');
  assert.ok(has(list, 'System'));
  assert.ok(has(list, 'System.out.println'));
});

test('System.out. 멤버 자동완성', async () => {
  const list = await suggest('System.out.pr');
  assert.ok(has(list, 'println'));
  assert.ok(has(list, 'printf'));
  assert.ok(has(list, 'print'));
  assert.equal(has(list, 'nextInt'), false);
});

test('Scanner 지역 변수의 메서드 추천', async () => {
  const list = await suggest('Scanner sc = new Scanner(System.in);\nsc.next');
  assert.ok(has(list, 'nextInt'));
  assert.ok(has(list, 'nextLine'));
});

test('String 변수에 substring 추천', async () => {
  const list = await suggest('String name = "hello";\nname.sub');
  assert.ok(has(list, 'substring'));
});

test('Math 메서드 및 클래스 이름 추천', async () => {
  assert.ok(has(await suggest('Math.sq'), 'sqrt'));
  assert.ok(has(await suggest('Mat'), 'Math'));
});

test('sout 코드 조각 추천', async () => {
  const list = await suggest('sout');
  assert.ok(list.some(item => item.insertText.includes('System.out.println') && item.snippet));
});

test('한 줄 주석 및 문자열 안에서는 추천하지 않음', async () => {
  assert.deepEqual(await suggest('// Sys'), []);
  assert.deepEqual(await suggest('System.out.println("Sys'), []);
});

test('알 수 없는 타입에 Java 내장 메서드 제안하지 않음', async () => {
  assert.deepEqual(await suggest('unknownObject.'), []);
});

test('String 클래스는 정적 메서드, String 변수는 인스턴스 메서드를 추천', async () => {
  assert.ok(has(await suggest('String.va'), 'valueOf'));
  assert.equal(has(await suggest('String.len'), 'length'), false);
  assert.ok(has(await suggest('String word = "hello";\nword.len'), 'length'));
});

// 2026-11-21 symbol-aware, offline Java completion regressions.
test('직접 선언한 지역 변수 자체를 제안', async () => {
  const items = await suggest('class Main { void test() { int count = 1; String name = "Hi"; cou');
  assert.ok(has(items, 'count'));
  assert.ok(items.some(s => s.label === 'count' && s.detail.includes('int')));
});

test('Scanner 변수명과 인스턴스 메서드를 모두 제안', async () => {
  const src = 'import java.util.Scanner;\nclass Main { void run() { Scanner sc = new Scanner(System.in);\ns';
  assert.ok(has(await suggest(src), 'sc'));
  assert.ok(has(await suggest(src + 'c.ne'), 'nextInt'));
});

test('메서드 매개변수 이름 자동완성', async () => {
  const items = await suggest('class Main { void test(String greeting, int count) { gre');
  assert.ok(has(items, 'greeting'));
  assert.ok(items.some(s => s.label === 'greeting' && s.detail.includes('String')));
});

test('클래스 필드와 직접 작성한 메서드 추천', async () => {
  const doc = 'class Student { String name; int age; String getName() { return name; } } class Main { void run() { Student student = new Student(); student.';
  const list = await suggest(doc);
  assert.ok(has(list, 'name'));
  assert.ok(has(list, 'age'));
  assert.ok(has(list, 'getName'));
});

test('자체 정의 객체 메서드 반환값의 연쇄 자동완성', async () => {
  const doc = 'class Student { String getName() { return "A"; } } class Main { void run() { Student student = new Student(); student.getName().sub';
  assert.ok(has(await suggest(doc), 'substring'));
});

test('List 제네릭 get 반환값의 메서드 제안', async () => {
  const doc = 'class Main {void run() {List<String> names = new ArrayList<>(); names.get(0).toU';
  assert.ok(has(await suggest(doc), 'toUpperCase'));
});

test('배열에는 length 필드, String에는 length 메서드를 제안', async () => {
  assert.ok(has(await suggest('int[] scores = new int[3]; scores.len'), 'length'));
  assert.ok(has(await suggest('String text = "hi"; text.len'), 'length()'));
});

test('var new 및 문자열 간단 타입 추론', async () => {
  assert.ok(has(await suggest('var scanner = new Scanner(System.in); scanner.next'), 'nextInt'));
  assert.ok(has(await suggest('var message = "hello"; message.sub'), 'substring'));
});

test('블록을 벗어난 지역 변수는 제안하지 않음', async () => {
  const items = await suggest('class Main { void run() { if (true) { int hidden = 1; } hid');
  assert.equal(has(items, 'hidden'), false);
});

test('다른 메서드의 지역 변수는 제안하지 않음', async () => {
  const items = await suggest('class Main { void a() { int secret = 4; } void b() { sec');
  assert.equal(has(items, 'secret'), false);
});

test('주석/문자열 속 가짜 변수는 제안하지 않음', async () => {
  const items = await suggest('class Main { void a(){ // int fake = 1;\nString s = "int wrong = 2"; fa');
  assert.equal(has(items, 'fake'), false);
  assert.equal(has(items, 'wrong'), false);
});

test('java.util import 경로 추천', async () => {
  assert.ok(has(await suggest('import java.util.Sc'), 'java.util.Scanner'));
});

test('로컬 객체가 없으면 타입 불명 인스턴스 멤버는 허위 제안하지 않음', async () => {
  assert.deepEqual(await suggest('class Main { void run() { missing.'), []);
});

test('메서드 자체 이름 추천', async () => {
  const list = await suggest('class Main { int calculate(int value) { return value; } void main() { cal');
  assert.ok(has(list, 'calculate'));
});

test('자동 import 생성 조건 검증', async () => {
  const { autoImportTextEdit } = await import('../src/java-completion.mjs');
  assert.deepEqual(autoImportTextEdit('class Main {}', 'Scanner'), { afterLine: 0, text: 'import java.util.Scanner;\n' });
  assert.equal(autoImportTextEdit('import java.util.Scanner;\nclass Main {}', 'Scanner'), null);
  assert.equal(autoImportTextEdit('import java.util.*;\nclass Main {}', 'Scanner'), null);
  assert.equal(autoImportTextEdit('class Scanner {}', 'Scanner'), null);
  assert.equal(autoImportTextEdit('class Main {}', 'String'), null);
});

test('커서 뒤 선언이 지역 변수 목록에 새어 나오지 않음', async () => {
  const { getJavaSuggestions } = await import('../src/java-completion.mjs');
  const prefix = 'class Main { void a() { on';
  const all = prefix + '; int onlyLater = 42; } }';
  assert.equal(has(getJavaSuggestions(all, prefix), 'onlyLater'), false);
});

test('한 선언문에 쉼표로 나열한 변수들 추천', async () => {
  const list = await suggest('class Main { void run() { int a = Math.max(1, 2), total = 3; tot');
  assert.ok(has(list, 'total'));
});

test('클래스의 인스턴스 멤버를 정적 클래스로 잘못 추천하지 않음', async () => {
  assert.equal(has(await suggest('Scanner.next'), 'nextInt'), false);
  assert.ok(has(await suggest('Math.sq'), 'sqrt'));
});

test('this. 는 현재 클래스의 필드와 메서드를 추천', async () => {
  const src = 'class Main { String message; void say() {} void run() { this.';
  assert.ok(has(await suggest(src), 'message'));
  assert.ok(has(await suggest(src), 'say'));
});

test('실제 Monaco provider에 변수/멤버/자동 import 전달', async () => {
  const { registerJavaCompletion } = await import('../src/java-completion.mjs');
  let provider;
  const monaco = {
    languages: {
      CompletionItemKind: { Class: 1, Variable: 2, Field: 3, Method: 4, Text: 5, Keyword: 6, Snippet: 7 },
      CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      registerCompletionItemProvider: (lang, implementation) => { assert.equal(lang, 'java'); provider = implementation; return { dispose() {} }; }
    }
  };
  registerJavaCompletion(monaco);
  const doc = 'class Main { void f(){ Scanner sc = new Scanner(System.in); sc.ne';
  const mockModel = {
    getValue: () => doc,
    getOffsetAt: () => doc.length,
    getWordUntilPosition: () => ({ startColumn: doc.split('\\n').at(-1).length - 1, endColumn: doc.split('\\n').at(-1).length + 1 }),
    getLineContent: () => doc.split('\\n').at(-1)
  };
  const member = provider.provideCompletionItems(mockModel, {lineNumber: 1, column: doc.length + 1}).suggestions;
  assert.ok(member.some(s => s.label.startsWith('nextInt')));
  const doc2 = 'class Main { void f(){ Sca';
  const secondModel = { ...mockModel,
    getValue: () => doc2,
    getOffsetAt: () => doc2.length,
    getWordUntilPosition: () => ({ startColumn: doc2.length - 2, endColumn: doc2.length + 1 }),
    getLineContent: () => doc2
  };
  const cls = provider.provideCompletionItems(secondModel, { lineNumber: 1, column: doc2.length + 1 }).suggestions.find(s => s.label === 'Scanner');
  assert.ok(cls);
  assert.ok(cls.additionalTextEdits?.[0]?.text.includes('import java.util.Scanner'));
});

test('배열 원소와 메서드 반환값의 연쇄 추천', async () => {
  assert.ok(has(await suggest('class Main { void run() { String[] words = new String[1]; words[0].toU'), 'toUpperCase'));
  assert.ok(has(await suggest('class Main { String getName() { return "A"; } void run() { getName().sub'), 'substring'));
  assert.ok(has(await suggest('Files.readString(path).tri'), 'trim'));
});

test('같은 파일의 부모 멤버와 super를 추천', async () => {
  const child = 'class Parent { String title; void greet() {} } class Child extends Parent {} class Main { void run() { Child c = new Child(); c.';
  assert.ok(has(await suggest(child), 'title'));
  assert.ok(has(await suggest(child), 'greet'));
  assert.ok(has(await suggest('class Parent { String title; } class Child extends Parent { void run() { super.'), 'title'));
});

test('new 뒤에서 생성자를 추천하고 참조 타입에 toString을 추천', async () => {
  const created = await suggest('class Main { void run() { new Sca');
  assert.ok(created.some(item => item.insertText.includes('Scanner(${1:System.in})') && item.snippet && item.importClass === 'Scanner'));
  assert.ok(has(await suggest('class Box {} class Main { void run() { Box box = new Box(); box.toS'), 'toString'));
  assert.equal(has(await suggest('Integer value = 1; value.pa'), 'parseInt'), false);
  assert.ok(has(await suggest('Integer value = 1; value.int'), 'intValue'));
});

test('Swing setVisible은 setV에서 나오고 setSize만 남지 않는다', async () => {
  const onFrame = await suggest('JFrame frame = new JFrame();\nframe.setV');
  assert.ok(has(onFrame, 'setVisible'));
  assert.equal(has(onFrame, 'setSize'), false);
  const inside = await suggest('class App extends JFrame { void open() { setV');
  assert.ok(has(inside, 'setVisible'));
  assert.equal(has(inside, 'setSize'), false);
  assert.ok(has(await suggest('class App extends JFrame { void open() { setS'), 'setSize'));
  assert.ok(has(await suggest('JFrame.EX'), 'EXIT_ON_CLOSE'));
  const created = await suggest('new JFra');
  assert.ok(created.some(item => item.label === 'JFrame' && item.kind === 'Class'));
  assert.ok(created.some(item => item.insertText.startsWith('JFrame(') && item.importClass === 'JFrame'));
});

test('Queue와 직접 작성한 생성자를 추천', async () => {
  assert.ok(has(await suggest('Queue<String> jobs = new LinkedList<>(); jobs.po'), 'poll'));
  const ctor = await suggest('class Student { Student(String name) { } void run() { new Stu');
  assert.ok(ctor.some(item => item.label.startsWith('Student(String name)') && item.insertText.includes('${1:name}')));
  assert.equal(ctor.some(item => item.label === 'Student()'), false);
});

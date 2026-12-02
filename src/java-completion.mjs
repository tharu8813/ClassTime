/**
 * Lightweight, entirely offline Java completion for ClassTime's starter IDE.
 * This is a curated completion catalog, NOT a semantic Java language server.
 */
import { completionEnabled, readIdeSettings } from './shared/ide-settings.mjs';

const I = (label, insertText = label, detail = '', kind = 'Method', snippet = false) =>
  ({ label, insertText, detail, kind, snippet });

const MEMBER_CATALOG = {
  System: [
    I('out', 'out', '표준 출력 스트림', 'Field'),
    I('err', 'err', '오류 출력 스트림', 'Field'),
    I('in', 'in', '표준 입력 스트림', 'Field'),
    I('currentTimeMillis()', 'currentTimeMillis()', '현재 시간을 밀리초로 반환'),
    I('nanoTime()', 'nanoTime()', '경과 시간 측정용 나노초'),
    I('getProperty(String key)', 'getProperty(${1:key})', '시스템 속성 조회', 'Method', true),
    I('exit(int status)', 'exit(${1:0})', '프로그램 종료', 'Method', true)
  ],
  'System.out': [
    I('println(Object x)', 'println(${1:value})', '값 출력 후 줄바꿈', 'Method', true),
    I('println()', 'println()', '줄바꿈 출력'),
    I('print(Object x)', 'print(${1:value})', '줄바꿈 없이 출력', 'Method', true),
    I('printf(String format, ...)', 'printf("${1:%s}", ${2:value})', '서식에 맞춰 출력', 'Method', true),
    I('flush()', 'flush()', '출력 버퍼 비우기')
  ],
  'System.err': [
    I('println(Object x)', 'println(${1:error})', '오류 메시지 출력', 'Method', true),
    I('print(Object x)', 'print(${1:error})', '오류 메시지 출력', 'Method', true)
  ],
  Math: [
    I('abs(x)', 'abs(${1:value})', '절댓값', 'Method', true),
    I('max(a, b)', 'max(${1:a}, ${2:b})', '큰 값', 'Method', true),
    I('min(a, b)', 'min(${1:a}, ${2:b})', '작은 값', 'Method', true),
    I('pow(a, b)', 'pow(${1:a}, ${2:b})', '거듭제곱', 'Method', true),
    I('sqrt(x)', 'sqrt(${1:value})', '제곱근', 'Method', true),
    I('random()', 'random()', '0 이상 1 미만 난수'),
    I('round(x)', 'round(${1:value})', '반올림', 'Method', true),
    I('floor(x)', 'floor(${1:value})', '내림', 'Method', true),
    I('ceil(x)', 'ceil(${1:value})', '올림', 'Method', true),
    I('PI', 'PI', '원주율 상수', 'Constant'),
    I('E', 'E', '자연로그의 밑', 'Constant')
  ],
  Integer: [
    I('parseInt(String s)', 'parseInt(${1:text})', '문자열을 int로 변환', 'Method', true),
    I('valueOf(String s)', 'valueOf(${1:text})', 'Integer 객체로 변환', 'Method', true),
    I('toString(int i)', 'toString(${1:value})', '정수를 문자열로 변환', 'Method', true),
    I('MAX_VALUE', 'MAX_VALUE', 'int 최댓값', 'Constant'),
    I('MIN_VALUE', 'MIN_VALUE', 'int 최솟값', 'Constant')
  ],
  Double: [
    I('parseDouble(String s)', 'parseDouble(${1:text})', '문자열을 double로 변환', 'Method', true),
    I('valueOf(String s)', 'valueOf(${1:text})', 'Double 객체로 변환', 'Method', true),
    I('MAX_VALUE', 'MAX_VALUE', 'double 최댓값', 'Constant')
  ],
  Character: [
    I('isDigit(char c)', 'isDigit(${1:ch})', '숫자인지 확인', 'Method', true),
    I('isLetter(char c)', 'isLetter(${1:ch})', '문자인지 확인', 'Method', true),
    I('toUpperCase(char c)', 'toUpperCase(${1:ch})', '대문자 변환', 'Method', true),
    I('toLowerCase(char c)', 'toLowerCase(${1:ch})', '소문자 변환', 'Method', true)
  ],
  Arrays: [
    I('sort(array)', 'sort(${1:array})', '배열 정렬', 'Method', true),
    I('toString(array)', 'toString(${1:array})', '배열 문자열 변환', 'Method', true),
    I('fill(array, value)', 'fill(${1:array}, ${2:value})', '배열 값 채우기', 'Method', true),
    I('binarySearch(array, key)', 'binarySearch(${1:array}, ${2:key})', '정렬된 배열 검색', 'Method', true),
    I('equals(a, b)', 'equals(${1:a}, ${2:b})', '배열 비교', 'Method', true)
  ],
  Collections: [
    I('sort(list)', 'sort(${1:list})', '리스트 정렬', 'Method', true),
    I('reverse(list)', 'reverse(${1:list})', '리스트 순서 뒤집기', 'Method', true),
    I('shuffle(list)', 'shuffle(${1:list})', '리스트 섞기', 'Method', true)
  ],
  Scanner: [
    I('nextInt()', 'nextInt()', '다음 정수 입력'),
    I('nextLong()', 'nextLong()', '다음 long 입력'),
    I('nextDouble()', 'nextDouble()', '다음 실수 입력'),
    I('next()', 'next()', '다음 단어 입력'),
    I('nextLine()', 'nextLine()', '한 줄 입력'),
    I('hasNextInt()', 'hasNextInt()', '다음 정수 존재 여부'),
    I('hasNextLine()', 'hasNextLine()', '다음 줄 존재 여부'),
    I('close()', 'close()', '입력 스트림 닫기')
  ],
  StringStatic: [
    I('valueOf(value)', 'valueOf(${1:value})', '값을 문자열로 변환', 'Method', true),
    I('format(format, ...)', 'format("${1:%s}", ${2:value})', '서식 문자열 생성', 'Method', true),
    I('join(delimiter, ...)', 'join("${1:,}", ${2:items})', '문자열 결합', 'Method', true)
  ],
  String: [
    I('length()', 'length()', '문자열 길이'),
    I('charAt(index)', 'charAt(${1:index})', '문자 가져오기', 'Method', true),
    I('substring(begin, end)', 'substring(${1:begin}, ${2:end})', '부분 문자열', 'Method', true),
    I('equals(other)', 'equals(${1:other})', '문자열 내용 비교', 'Method', true),
    I('equalsIgnoreCase(other)', 'equalsIgnoreCase(${1:other})', '대소문자 무시 비교', 'Method', true),
    I('contains(text)', 'contains(${1:text})', '포함 여부', 'Method', true),
    I('indexOf(text)', 'indexOf(${1:text})', '처음 등장 위치', 'Method', true),
    I('toUpperCase()', 'toUpperCase()', '대문자로 변환'),
    I('toLowerCase()', 'toLowerCase()', '소문자로 변환'),
    I('trim()', 'trim()', '양쪽 공백 제거'),
    I('split(regex)', 'split("${1:regex}")', '문자열 분리', 'Method', true),
    I('replace(old, next)', 'replace(${1:oldText}, ${2:newText})', '문자열 치환', 'Method', true),
    I('isEmpty()', 'isEmpty()', '빈 문자열 여부')
  ],
  StringBuilder: [
    I('append(value)', 'append(${1:value})', '문자열 추가', 'Method', true),
    I('toString()', 'toString()', '문자열 반환'),
    I('length()', 'length()', '길이 반환'),
    I('reverse()', 'reverse()', '문자열 뒤집기')
  ],
  List: [
    I('add(item)', 'add(${1:item})', '요소 추가', 'Method', true),
    I('get(index)', 'get(${1:index})', '요소 가져오기', 'Method', true),
    I('set(index, item)', 'set(${1:index}, ${2:item})', '요소 변경', 'Method', true),
    I('remove(index)', 'remove(${1:index})', '요소 제거', 'Method', true),
    I('size()', 'size()', '요소 수'),
    I('isEmpty()', 'isEmpty()', '비어있는지 확인'),
    I('contains(item)', 'contains(${1:item})', '포함 여부', 'Method', true),
    I('clear()', 'clear()', '모든 요소 삭제')
  ],
  Map: [
    I('put(key, value)', 'put(${1:key}, ${2:value})', '키와 값 저장', 'Method', true),
    I('get(key)', 'get(${1:key})', '키로 값 조회', 'Method', true),
    I('containsKey(key)', 'containsKey(${1:key})', '키 존재 여부', 'Method', true),
    I('remove(key)', 'remove(${1:key})', '키 삭제', 'Method', true),
    I('size()', 'size()', '요소 수'),
    I('keySet()', 'keySet()', '모든 키 반환')
  ],
  Random: [
    I('nextInt(bound)', 'nextInt(${1:bound})', '0 이상 bound 미만 난수', 'Method', true),
    I('nextDouble()', 'nextDouble()', '0 이상 1 미만 실수'),
    I('nextBoolean()', 'nextBoolean()', '임의의 boolean')
  ]
};

MEMBER_CATALOG.ArrayList = MEMBER_CATALOG.List;
MEMBER_CATALOG.HashMap = MEMBER_CATALOG.Map;

const CLASS_NAMES = [
  'System', 'String', 'Math', 'Integer', 'Double', 'Boolean', 'Character',
  'Scanner', 'Arrays', 'Collections', 'ArrayList', 'List', 'Map', 'HashMap',
  'StringBuilder', 'Random', 'Object', 'Exception'
];
const KEYWORDS = [
  'public', 'private', 'protected', 'static', 'final', 'void', 'class', 'interface',
  'extends', 'implements', 'new', 'return', 'if', 'else', 'for', 'while',
  'do', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally',
  'throw', 'throws', 'int', 'long', 'double', 'float', 'boolean', 'char',
  'byte', 'short', 'true', 'false', 'null', 'this', 'super', 'import', 'package'
];
const SNIPPETS = [
  I('sout · System.out.println', 'System.out.println(${1:value});', '표준 출력문', 'Snippet', true),
  I('soutv · 변수 출력', 'System.out.println("${1:name} = " + ${1:name});', '변수 이름과 값 출력', 'Snippet', true),
  I('main · main 메서드', 'public static void main(String[] args) {\n    $0\n}', 'Java 진입점', 'Snippet', true),
  I('psvm · main 메서드', 'public static void main(String[] args) {\n    $0\n}', 'Java 진입점', 'Snippet', true),
  I('fori · for 반복문', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n    $0\n}', '인덱스 반복문', 'Snippet', true),
  I('foreach · 향상된 for', 'for (${1:String} ${2:item} : ${3:items}) {\n    $0\n}', '향상된 반복문', 'Snippet', true),
  I('if · 조건문', 'if (${1:condition}) {\n    $0\n}', '조건문', 'Snippet', true),
  I('while · 반복문', 'while (${1:condition}) {\n    $0\n}', 'while 반복문', 'Snippet', true),
  I('try · 예외 처리', 'try {\n    $1\n} catch (${2:Exception} ${3:e}) {\n    $0\n}', 'try/catch', 'Snippet', true),
  I('System.out.println', 'System.out.println(${1:value});', '출력문 전체 자동완성', 'Snippet', true)
];

// ClassTime local Java assistance. This deliberately avoids pretending to be a full Java compiler.
// All analysis is performed in the renderer on the current document with no network requests.
const AUTO_IMPORTS = {
  Scanner: 'java.util.Scanner', Random: 'java.util.Random', Arrays: 'java.util.Arrays',
  Collections: 'java.util.Collections', ArrayList: 'java.util.ArrayList',
  List: 'java.util.List', Map: 'java.util.Map', HashMap: 'java.util.HashMap',
  Set: 'java.util.Set', HashSet: 'java.util.HashSet', LinkedList: 'java.util.LinkedList',
  Queue: 'java.util.Queue', Deque: 'java.util.Deque', ArrayDeque: 'java.util.ArrayDeque',
  Iterator: 'java.util.Iterator', Optional: 'java.util.Optional',
  BufferedReader: 'java.io.BufferedReader', InputStreamReader: 'java.io.InputStreamReader',
  IOException: 'java.io.IOException', File: 'java.io.File',
  Path: 'java.nio.file.Path', Files: 'java.nio.file.Files',
  LocalDate: 'java.time.LocalDate', LocalDateTime: 'java.time.LocalDateTime',
  DateTimeFormatter: 'java.time.format.DateTimeFormatter'
};

Object.assign(MEMBER_CATALOG, {
  PrintStream: MEMBER_CATALOG['System.out'],
  'System.in': [I('read()', 'read()', '바이트 입력'), I('close()', 'close()', '입력 종료')],
  Array: [I('length', 'length', '배열 길이', 'Field'), I('clone()', 'clone()', '배열 복사')],
  Set: [I('add(item)', 'add(${1:item})', '집합에 추가', 'Method', true), I('contains(item)', 'contains(${1:item})', '요소 확인', 'Method', true), I('remove(item)', 'remove(${1:item})', '요소 제거', 'Method', true), I('size()', 'size()', '요소 수'), I('clear()', 'clear()', '모두 삭제'), I('isEmpty()', 'isEmpty()', '비었는지 확인'), I('iterator()', 'iterator()', '반복자')],
  Iterator: [I('hasNext()', 'hasNext()', '다음 요소 존재'), I('next()', 'next()', '다음 요소'), I('remove()', 'remove()', '현재 요소 삭제')],
  BufferedReader: [I('readLine()', 'readLine()', '한 줄 읽기'), I('read()', 'read()', '문자 읽기'), I('close()', 'close()', '닫기')],
  Optional: [I('isPresent()', 'isPresent()', '값 존재'), I('isEmpty()', 'isEmpty()', '값 없음'), I('get()', 'get()', '값 가져오기'), I('orElse(other)', 'orElse(${1:other})', '대체 값', 'Method', true)],
  File: [I('exists()', 'exists()', '파일 존재'), I('getName()', 'getName()', '파일 이름'), I('getPath()', 'getPath()', '파일 경로'), I('length()', 'length()', '파일 길이'), I('isDirectory()', 'isDirectory()', '디렉터리 여부')],
  LocalDate: [I('now()', 'now()', '오늘 날짜'), I('of(year, month, day)', 'of(${1:year}, ${2:month}, ${3:day})', '날짜 생성', 'Method', true), I('getYear()', 'getYear()', '연도'), I('getMonthValue()', 'getMonthValue()', '월'), I('getDayOfMonth()', 'getDayOfMonth()', '일'), I('plusDays(days)', 'plusDays(${1:days})', '날짜 더하기', 'Method', true)]
});
MEMBER_CATALOG.HashSet = MEMBER_CATALOG.Set;
MEMBER_CATALOG.LinkedList = MEMBER_CATALOG.List;
MEMBER_CATALOG.Queue = MEMBER_CATALOG.List;
MEMBER_CATALOG.Deque = MEMBER_CATALOG.List;
MEMBER_CATALOG.ArrayDeque = MEMBER_CATALOG.List;

const JAVA_PRIMITIVES = new Set(['byte', 'short', 'int', 'long', 'float', 'double', 'char', 'boolean', 'void']);
const FORBIDDEN_TYPES = new Set(['class','interface','enum','record','new','return','throw','throws','import','package','extends','implements','public','private','protected','static','final','abstract','native','synchronized','default','if','while','for','switch','catch','try','else','do','case','assert','break','continue','super','this','instanceof']);
const TYPE_TEXT = String.raw`(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?:\s*<\s*[\w$.,?\s<>\[\]]+>)?(?:\s*\[\s*\])*`;
const IDENT = String.raw`[A-Za-z_$][\w$]*`;

// Preserve exact positions while masking comments, quoted literals, and text blocks.
// This prevents keywords and variable names inside comments and strings becoming symbols.
export function maskJava(source) {
  let masked = '', mode = 'code', escaped = false;
  for (let index = 0; index < source.length; index++) {
    const c = source[index], next = source[index + 1], third = source[index + 2];
    if (mode === 'code') {
      if (c === '/' && next === '/') { mode = 'line'; masked += '  '; index++; }
      else if (c === '/' && next === '*') { mode = 'block'; masked += '  '; index++; }
      else if (c === '"' && next === '"' && third === '"') { mode = 'textBlock'; masked += '   '; index += 2; }
      else if (c === '"') { mode = 'string'; escaped = false; masked += ' '; }
      else if (c === "'") { mode = 'char'; escaped = false; masked += ' '; }
      else masked += c;
    } else if (mode === 'line') {
      if (c === '\n' || c === '\r') { mode = 'code'; masked += c; } else masked += ' ';
    } else if (mode === 'block') {
      if (c === '*' && next === '/') { masked += '  '; index++; mode = 'code'; }
      else masked += c === '\n' || c === '\r' ? c : ' ';
    } else if (mode === 'textBlock') {
      if (c === '"' && next === '"' && third === '"') { masked += '   '; index += 2; mode = 'code'; }
      else masked += c === '\n' || c === '\r' ? c : ' ';
    } else {
      if (!escaped && c === (mode === 'string' ? '"' : "'")) mode = 'code';
      if (!escaped && c === '\\') escaped = true; else escaped = false;
      masked += c === '\n' || c === '\r' ? c : ' ';
    }
  }
  return { masked, mode };
}

function normalizeType(type = '') {
  const trimmed = type.replace(/\s+/g, ' ').trim().replace(/\s*\.\s*/g, '.');
  const unqualified = trimmed.replace(/\b(?:[a-z][\w$]*\.)+([A-Z][\w$]*)/g, '$1');
  return unqualified.replace(/\s*\[\s*\]/g, '[]').replace(/\s*<\s*/g, '<').replace(/\s*>\s*/g, '>').replace(/\s*,\s*/g, ',');
}
const baseType = type => normalizeType(type).replace(/<.*>/g, '').replace(/\[\]/g, '').trim();
const isArray = type => normalizeType(type).endsWith('[]');
const genericType = type => normalizeType(type).match(/<([^,<>()]+)>/)?.[1] || '';

function scopeData(masked) {
  const ids = new Int32Array(masked.length + 1), parents = new Map([[0, -1]]);
  let current = 0, nextId = 0;
  for (let i = 0; i < masked.length; i++) {
    ids[i] = current;
    if (masked[i] === '{') { parents.set(++nextId, current); current = nextId; }
    if (masked[i] === '}') current = parents.get(current) ?? 0;
  }
  ids[masked.length] = current;
  return { ids, parents };
}
function inScope(declarationScope, currentScope, parents) {
  for (let s = currentScope; s >= 0; s = parents.get(s) ?? -1) if (s === declarationScope) return true;
  return false;
}
function splitParams(parameterText) {
  const parts = []; let angle = 0, start = 0;
  for (let i = 0; i < parameterText.length; i++) {
    if (parameterText[i] === '<') angle++;
    if (parameterText[i] === '>') angle = Math.max(0, angle - 1);
    if (parameterText[i] === ',' && !angle) { parts.push(parameterText.slice(start, i)); start = i + 1; }
  }
  parts.push(parameterText.slice(start));
  return parts.map(p => p.trim().replace(/\bfinal\s+/g, '').replace(/\.\.\./g, '[]')).map(p => {
    const m = p.match(new RegExp(`^(${TYPE_TEXT})\\s+(${IDENT})$`));
    return m ? { type: normalizeType(m[1]), name: m[2] } : null;
  }).filter(Boolean);
}
function extractSymbols(source, caret) {
  const { masked } = maskJava(source);
  const { ids, parents } = scopeData(masked);
  const activeScope = ids[Math.min(caret, masked.length)];
  const classes = new Map(), variables = new Map(), methods = new Map(), fields = new Map();
  const classRe = /\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)\b[^\{;]*\{/g;
  let m;
  while ((m = classRe.exec(masked))) {
    const open = masked.indexOf('{', m.index + m[0].length - 1);
    classes.set(m[1], { name: m[1], scope: ids[open + 1], position: m.index });
  }
  const scopeClass = scope => [...classes.values()].find(c => c.scope === scope)?.name;
  // Parse method signatures, but ignore constructor calls and control-flow keywords.
  const methodRe = new RegExp(`\\b((?:(?:public|protected|private|static|final|synchronized|abstract|native|default)\\s+)*)((?:${TYPE_TEXT})|void)\\s+(${IDENT})\\s*\\(([^(){};]*)\\)\\s*(?:throws\\s+[\\w$.,\\s]+)?\\s*\\{`, 'g');
  const paramRanges = [];
  while ((m = methodRe.exec(masked))) {
    const [all, modifiers, returnType, name, params] = m;
    if (FORBIDDEN_TYPES.has(baseType(returnType)) && returnType !== 'void') continue;
    const open = masked.indexOf('{', m.index + all.length - 1);
    const declScope = ids[m.index];
    const method = { name, type: normalizeType(returnType), static: /\bstatic\b/.test(modifiers), owner: scopeClass(declScope), params: splitParams(params) };
    if (!methods.has(name)) methods.set(name, []);
    methods.get(name).push(method);
    const begin = m.index + all.indexOf('(') + 1;
    paramRanges.push([begin, begin + params.length]);
    for (const p of method.params) variables.set(`${p.name}@${open}`, { ...p, kind: 'Parameter', scope: ids[open + 1], position: open });
  }
  // Explicitly typed variables; includes method locals, fields, loop counters and arrays.
  const variableRe = new RegExp(`\\b(${TYPE_TEXT})\\s+(${IDENT})\\s*(?=[=;,:\\[\\)]|$)`, 'g');
  while ((m = variableRe.exec(masked))) {
    const type = normalizeType(m[1]), name = m[2];
    if (FORBIDDEN_TYPES.has(baseType(type))) continue;
    if (paramRanges.some(([start, end]) => m.index >= start && m.index < end)) continue;
    if (JAVA_PRIMITIVES.has(name)) continue;
    const after = masked.slice(m.index + m[0].length);
    if (/^\s*\(/.test(after)) continue;
    const scope = ids[m.index];
    const entry = { type, name, scope, position: m.index, kind: 'Variable' };
    const owner = scopeClass(scope);
    if (owner) { if (!fields.has(owner)) fields.set(owner, new Map()); fields.get(owner).set(name, entry); entry.kind = 'Field'; }
    if (m.index <= caret) variables.set(`${name}@${m.index}`, entry);
    // Java permits `int first = 1, second = 2;`. Collect additional declarators.
    // Only split at top-level commas (not commas inside a constructor/method call).
    const terminator = masked.indexOf(';', m.index + m[0].length);
    if (terminator >= 0 && terminator - m.index < 3000) {
      const tailStart = m.index + m[0].length;
      const tail = masked.slice(tailStart, terminator);
      let parens = 0, squares = 0, angle = 0;
      for (let j = 0; j < tail.length; j++) {
        if (tail[j] === '(') parens++;
        else if (tail[j] === ')') parens = Math.max(0, parens - 1);
        else if (tail[j] === '[') squares++;
        else if (tail[j] === ']') squares = Math.max(0, squares - 1);
        else if (tail[j] === '<' && /new\s+\w+\s*<[^>]*$/.test(tail.slice(0, j))) angle++;
        else if (tail[j] === '>' && angle) angle--;
        if (tail[j] === ',' && parens === 0 && squares === 0 && angle === 0) {
          const trailing = tail.slice(j + 1).match(/^\s*([A-Za-z_$][\w$]*)\s*(?=[=,;]|$)/);
          if (trailing) {
            const position = tailStart + j + 1;
            if (position <= caret) variables.set(`${trailing[1]}@${position}`,
              { type, name: trailing[1], scope, position, kind: entry.kind });
          }
        }
      }
    }
  }
  // `var` inference for common classroom expressions, without claiming compiler-grade typing.
  const inferred = /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/g;
  while ((m = inferred.exec(source))) {
    if (m.index > caret || maskJava(source.slice(0, m.index)).mode !== 'code') continue;
    const initializer = m[2].trim();
    const type = initializer.match(/^new\s+([\w$.]+(?:<[^>]+>)?(?:\[[^\]]*\])?)/)?.[1]?.replace(/\[[^\]]*\]/g, '[]')
      || (/^"/.test(initializer) ? 'String' : null)
      || (/^\d+L\b/i.test(initializer) ? 'long' : /^\d+(?:\.\d+)?[dDfF]?\b/.test(initializer) ? (initializer.includes('.') ? 'double' : 'int') : null);
    if (type) variables.set(`${m[1]}@${m.index}`, { type: normalizeType(type), name: m[1], kind: 'Variable', scope: ids[m.index], position: m.index });
  }
  const visible = new Map();
  for (const variable of [...variables.values()].sort((a, b) => a.position - b.position)) {
    if (inScope(variable.scope, activeScope, parents)) visible.set(variable.name, variable);
  }
  const currentClass = [...classes.values()].filter(c => inScope(c.scope, activeScope, parents)).at(-1)?.name;
  return { visible, fields, methods, classes, currentClass, masked, activeScope, parents };
}

const RETURN_TYPES = {
  System: { out: 'PrintStream', err: 'PrintStream', in: 'InputStream', currentTimeMillis: 'long', nanoTime: 'long' },
  PrintStream: { printf: 'PrintStream', append: 'PrintStream' },
  Scanner: { next: 'String', nextLine: 'String', nextInt: 'int', nextLong: 'long', nextDouble: 'double', hasNextInt: 'boolean' },
  String: { substring: 'String', trim: 'String', toUpperCase: 'String', toLowerCase: 'String', replace: 'String', split: 'String[]', charAt: 'char', length: 'int', isEmpty: 'boolean', contains: 'boolean', indexOf: 'int', equals: 'boolean' },
  StringBuilder: { append: 'StringBuilder', reverse: 'StringBuilder', toString: 'String', length: 'int' },
  List: { get: '$element', size: 'int', isEmpty: 'boolean', contains: 'boolean', iterator: 'Iterator' },
  Map: { get: '$value', size: 'int', keySet: 'Set', containsKey: 'boolean' },
  Random: { nextInt: 'int', nextDouble: 'double', nextBoolean: 'boolean' },
  Math: { sqrt: 'double', pow: 'double', max: 'double', min: 'double', random: 'double', abs: 'double' },
  Integer: { parseInt: 'int', valueOf: 'Integer', toString: 'String' },
  Double: { parseDouble: 'double', valueOf: 'Double' },
  Array: { length: 'int' }
};
for (const alias of ['ArrayList', 'LinkedList', 'Queue', 'Deque', 'ArrayDeque']) RETURN_TYPES[alias] = RETURN_TYPES.List;
RETURN_TYPES.HashMap = RETURN_TYPES.Map;

const STATIC_CATALOG_TYPES = new Set(['System', 'Math', 'Arrays', 'Collections', 'Integer', 'Double', 'Character']);
function membersFor(type, symbols, isStatic = false) {
  if (isArray(type)) return isStatic ? [] : MEMBER_CATALOG.Array;
  const simple = baseType(type);
  if (JAVA_PRIMITIVES.has(simple)) return [];
  if (simple === 'String' && isStatic) return MEMBER_CATALOG.StringStatic;
  const own = symbols.classes.has(simple);
  if (own) {
    const props = [...(symbols.fields.get(simple)?.values() || [])].map(f => I(f.name, f.name, `${f.type} 필드`, 'Field'));
    const funcs = [...symbols.methods.values()].flat().filter(m => m.owner === simple && (!isStatic || m.static)).map(m => I(`${m.name}(${m.params.map(p => p.type + ' ' + p.name).join(', ')})`, `${m.name}(${m.params.map((p, index) => `\${${index + 1}:${p.name}}`).join(', ')})`, `${m.type} 반환`, 'Method', m.params.length > 0));
    return [...(isStatic ? [] : props), ...funcs];
  }
  if (isStatic && !STATIC_CATALOG_TYPES.has(simple) && simple !== 'LocalDate') return [];
  const catalog = MEMBER_CATALOG[simple] || [];
  if (isStatic && simple === 'LocalDate') return catalog.filter(item => /^(now|of)\(/.test(item.label));
  if (!isStatic && simple === 'LocalDate') return catalog.filter(item => !/^(now|of)\(/.test(item.label));
  return catalog;
}
function resultType(type, member, symbols) {
  const simple = baseType(type);
  const own = symbols.methods.get(member)?.find(m => m.owner === simple);
  if (own) return own.type;
  const field = symbols.fields.get(simple)?.get(member);
  if (field) return field.type;
  let result = RETURN_TYPES[simple]?.[member];
  if (result === '$element') result = genericType(type) || 'Object';
  if (result === '$value') result = normalizeType(type).match(/<[^,>]+,([^>]+)>/)?.[1] || 'Object';
  if (result) return normalizeType(result);
  if (member === 'toString') return 'String';
  if (member === 'hashCode') return 'int';
  return '';
}
function typeOfChain(chain, symbols) {
  const tokens = chain.split(/\.(?![^()]*\))/).map(s => s.trim());
  const first = tokens.shift();
  let type, isStatic = false;
  if (first === 'this' || first === 'super') type = symbols.currentClass;
  else if (symbols.visible.has(first)) type = symbols.visible.get(first).type;
  else if (symbols.classes.has(first) || CLASS_NAMES.includes(first) || Object.hasOwn(AUTO_IMPORTS, first)) { type = first; isStatic = true; }
  else if (first === 'System') { type = 'System'; isStatic = true; }
  if (!type) return null;
  for (const token of tokens) {
    const matched = token.match(/^([A-Za-z_$][\w$]*)(?:\([^()]*\))?(?:\[[^\]]+\])?$/);
    if (!matched) return null;
    const next = resultType(type, matched[1], symbols);
    if (!next) return null;
    type = next; isStatic = false;
    if (/\[[^\]]+\]$/.test(token) && isArray(type)) type = type.replace(/\[\]$/, '');
  }
  return { type, isStatic };
}

const EXTRA_CLASSES = ['Set','HashSet','LinkedList','Queue','Deque','ArrayDeque','Iterator','Optional','BufferedReader','InputStreamReader','IOException','File','Path','Files','LocalDate','LocalDateTime','DateTimeFormatter'];
const IMPORT_PATHS = [...new Set(Object.values(AUTO_IMPORTS))];
const IMPORT_RE = /^\s*import\s+(?:static\s+)?([\w.$]*)$/;

/** Java suggestions for the caret position. Optional `beforeCaret` supports completion in the middle of a document. */
export function getJavaSuggestions(source, beforeCaret = source) {
  const caret = Math.min(beforeCaret.length, source.length);
  const prefix = source.slice(0, caret);
  const { masked, mode } = maskJava(prefix);
  if (mode !== 'code') return [];
  const line = masked.split(/\r?\n/).at(-1) || '';
  const importMatch = line.match(IMPORT_RE);
  if (importMatch) {
    const typed = importMatch[1];
    return IMPORT_PATHS.filter(path => path.toLowerCase().startsWith(typed.toLowerCase()))
      .map(path => I(path, path + ';', 'Java import', 'Module'));
  }
  const symbols = extractSymbols(source, caret);
  // Identifiers, dotted fields and simple zero/one-argument method chains.
  const memberMatch = line.match(/\b((?:[A-Za-z_$][\w$]*(?:\([^()]*\))?(?:\[[^\]]+\])?)(?:\.[A-Za-z_$][\w$]*(?:\([^()]*\))?(?:\[[^\]]+\])?)*)\.([A-Za-z_$][\w$]*)?$/);
  if (memberMatch) {
    const chain = memberMatch[1], typed = memberMatch[2] || '';
    const resolved = typeOfChain(chain, symbols);
    if (!resolved) return [];
    return membersFor(resolved.type, symbols, resolved.isStatic)
      .filter(item => item.label.toLowerCase().startsWith(typed.toLowerCase()));
  }
  const typed = line.match(/([A-Za-z_$][\w$]*)$/)?.[1] || '';
  const globalClasses = [...new Set([...CLASS_NAMES, ...EXTRA_CLASSES, ...symbols.classes.keys()])].map(name =>
    I(name, name, AUTO_IMPORTS[name] || (symbols.classes.has(name) ? '현재 파일에 선언된 클래스' : 'Java 클래스'), 'Class'));
  const globalVariables = [...symbols.visible.values()].map(v => I(v.name, v.name, `${v.type} (${v.kind === 'Parameter' ? '매개변수' : v.kind === 'Field' ? '필드' : '변수'})`, v.kind === 'Parameter' ? 'Variable' : v.kind));
  const globalMethods = [...symbols.methods.values()].flat().filter(m => !m.owner || m.owner === symbols.currentClass)
    .map(m => I(`${m.name}(${m.params.map(p => p.type + ' ' + p.name).join(', ')})`,
      `${m.name}(${m.params.map((p, idx) => `\${${idx + 1}:${p.name}}`).join(', ')})`, `${m.type} 반환`, 'Method', m.params.length > 0));
  const keywords = KEYWORDS.map(name => I(name, name, 'Java 키워드', 'Keyword'));
  const globals = [...globalVariables, ...globalMethods, ...globalClasses, ...SNIPPETS, ...keywords];
  // Stable deduplication by insertion text and label, prefer local symbols over catalog entries.
  const seen = new Set();
  return globals.filter(item => {
    const candidate = item.label.toLowerCase();
    if (typed && !candidate.startsWith(typed.toLowerCase())) return false;
    const key = item.kind + ':' + item.insertText;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

/** Automatically add well-known java.util/java.io/etc imports, without touching existing imports. */
export function autoImportTextEdit(source, className) {
  const fqcn = AUTO_IMPORTS[className];
  if (!fqcn || new RegExp(`\\bimport\\s+(?:${fqcn.replace(/\./g, '\\.')})\\s*;`).test(source)) return null;
  const pkg = fqcn.slice(0, fqcn.lastIndexOf('.'));
  if (new RegExp(`\\bimport\\s+${pkg.replace(/\./g, '\\.') }\\.\\*\\s*;`).test(source)) return null;
  if (new RegExp(`\\b(?:class|interface|enum|record)\\s+${className}\\b`).test(maskJava(source).masked)) return null;
  const lines = source.split(/\r?\n/);
  let afterLine = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:import\s+(?:static\s+)?[\w.*]+\s*;|package\s+[\w.]+\s*;)\s*$/.test(lines[i])) afterLine = i + 1;
  }
  return { afterLine, text: `import ${fqcn};\n` };
}

/** Registers Java completions exactly once at application startup. */
export function registerJavaCompletion(monaco, enabled = () => true) {
  return monaco.languages.registerCompletionItemProvider('java', {
    triggerCharacters: ['.'],
    provideCompletionItems(model, position) {
      const settings = readIdeSettings();
      const prefs = settings.completionOptions;
      if (!enabled() || !completionEnabled(settings, 'java')) return { suggestions: [] };
      const source = model.getValue();
      const beforeCaret = source.slice(0, model.getOffsetAt(position));
      const word = model.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn };
      const inImport = /^\s*import\s+/.test(model.getLineContent(position.lineNumber));
      const suggestions = getJavaSuggestions(source, beforeCaret).filter(item => {
        if (item.kind === 'Snippet' && prefs?.snippets === false) return false;
        if (item.kind === 'Keyword' && prefs?.keywords === false) return false;
        if (['Variable', 'Field', 'Parameter'].includes(item.kind) && prefs?.wordBased === false) return false;
        return true;
      }).map((item, idx) => {
        const extra = !inImport && item.kind === 'Class' ? autoImportTextEdit(source, item.label) : null;
        const edits = extra ? [{ range: { startLineNumber: extra.afterLine + 1, endLineNumber: extra.afterLine + 1,
          startColumn: 1, endColumn: 1 }, text: extra.text }] : undefined;
        // The import line may be at the top; insert on the same new line, avoiding an overlap with the edit range.
        const rangeForItem = inImport ? { ...range, startColumn: Math.max(1, position.column - (beforeCaret.split(/\r?\n/).at(-1).match(/[\w.]*$/)?.[0]?.length || 0)) } : range;
        return { label: item.label, detail: item.detail,
          kind: monaco.languages.CompletionItemKind[item.kind] || monaco.languages.CompletionItemKind.Text,
          insertText: item.insertText,
          insertTextRules: item.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          range: rangeForItem, additionalTextEdits: edits, sortText: String(idx).padStart(4, '0') };
      });
      return { suggestions };
    }
  });
}

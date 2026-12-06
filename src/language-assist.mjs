import { completionEnabled, readIdeSettings } from './shared/ide-settings.mjs';
import { monacoLanguageId } from './shared/editor-style.mjs';

const PYTHON_KEYWORDS = ['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'];
const C_KEYWORDS = ['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'int', 'long', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'unsigned', 'void', 'while'];
const CPP_KEYWORDS = [...C_KEYWORDS, 'bool', 'catch', 'class', 'constexpr', 'delete', 'false', 'friend', 'inline', 'namespace', 'new', 'nullptr', 'operator', 'override', 'private', 'protected', 'public', 'template', 'this', 'throw', 'true', 'try', 'typename', 'using', 'virtual'];
const CSHARP_KEYWORDS = ['bool', 'break', 'case', 'catch', 'class', 'const', 'continue', 'do', 'else', 'enum', 'false', 'finally', 'for', 'foreach', 'if', 'interface', 'namespace', 'new', 'null', 'private', 'protected', 'public', 'return', 'static', 'string', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'using', 'var', 'void', 'while'];
const SUGGEST_KEYWORDS = { python: PYTHON_KEYWORDS, c: C_KEYWORDS, cpp: CPP_KEYWORDS, csharp: CSHARP_KEYWORDS };
const item = (label, insertText, detail, kind, snippet = false) => ({ label, insertText, detail, kind, snippet });
const member = (name, args, detail, access = 'instance') => ({ ...item(`${name}(${args})`, args ? `${name}(\${1:${args.split(',')[0].trim()}})` : `${name}()`, detail, 'Method', Boolean(args)), access });
const sig = (label, documentation, parameters = 1) => ({ label, documentation, parameters });

const MEMBERS = {
  python: [
    member('append', 'item', 'list · 맨 뒤에 추가'), member('extend', 'items', 'list · 여러 항목 추가'), member('pop', '', 'list/dict · 꺼내기'),
    member('sort', '', 'list · 정렬'), member('reverse', '', 'list · 순서 뒤집기'), member('insert', 'index', 'list · 끼워 넣기'),
    member('remove', 'item', 'list/set · 값 삭제'), member('get', 'key', 'dict · 키로 조회'),
    member('keys', '', 'dict · 키 목록'), member('values', '', 'dict · 값 목록'), member('items', '', 'dict · 키와 값'),
    member('update', 'other', 'dict · 합치기'), member('add', 'item', 'set · 추가'), member('clear', '', 'list/dict/set · 비우기'), member('upper', '', 'str · 대문자'),
    member('lower', '', 'str · 소문자'), member('strip', '', 'str · 양쪽 공백 제거'), member('split', 'sep', 'str · 나누기'),
    member('replace', 'old', 'str · 바꾸기'), member('join', 'items', 'str · 이어 붙이기'), member('find', 'text', 'str · 위치'),
    member('startswith', 'prefix', 'str · 시작 확인'), member('endswith', 'suffix', 'str · 끝 확인'), member('isdigit', '', 'str · 숫자인지'),
    member('count', 'item', 'list/str · 개수'), member('index', 'item', 'list · 위치'), member('copy', '', 'list/dict · 복사'),
    member('title', '', 'str · 단어 첫 글자'), member('capitalize', '', 'str · 첫 글자'), member('format', 'args', 'str · 형식'), member('isalpha', '', 'str · 글자인지'),
    member('read', '', '파일 · 전체 읽기'), member('readline', '', '파일 · 한 줄'), member('write', 'text', '파일 · 쓰기'), member('close', '', 'file · 닫기')
  ],
  c: [
    member('size', '', 'vector/string · 길이'), member('length', '', 'vector/string · 길이'), member('push_back', 'value', 'vector · 뒤에 추가'), member('pop_back', '', 'vector · 마지막 삭제'),
    member('empty', '', 'vector/string · 비었는지'), member('at', 'index', 'vector/string · index 위치'), member('front', '', 'vector/string · 첫 값'), member('back', '', 'vector/string · 마지막 값'),
    member('clear', '', 'vector/string · 비우기'), member('substr', 'pos', 'string · 부분 문자열'), member('find', 'text', 'string · 찾기'), member('c_str', '', 'string · C 문자열')
  ],
  csharp: [
    member('WriteLine', 'value', 'Console · 출력 후 줄바꿈', 'static'), member('Write', 'value', 'Console · 출력', 'static'), member('ReadLine', '', 'Console · 한 줄 입력', 'static'),
    member('ToString', '', 'object · 문자열로 변환'), item('Length', 'Length', 'string · 길이', 'Property'), member('Split', 'separator', 'string · 나누기'),
    member('ToUpper', '', 'string · 대문자'), member('ToLower', '', 'string · 소문자'), member('Substring', 'start', 'string · 부분 문자열'),
    member('StartsWith', 'prefix', 'string · 시작 확인'), member('EndsWith', 'suffix', 'string · 끝 확인'), member('IndexOf', 'value', 'string · 위치'),
    member('IsNullOrEmpty', 'value', 'string · 빈 문자열 확인', 'static'),
    member('Contains', 'value', 'string/List · 포함 여부'), member('Replace', 'oldValue', 'string · 바꾸기'), member('Trim', '', 'string · 양쪽 공백 제거'),
    member('Add', 'item', 'List · 추가'), member('Remove', 'item', 'List · 삭제'), member('Insert', 'index', 'List · 끼워 넣기'), member('Clear', '', 'List · 비우기'),
    item('Count', 'Count', 'List · 개수', 'Property'),
    member('Parse', 'text', 'int/double · 문자열을 값으로', 'static'), member('TryParse', 'text', 'int/double · 변환 시도', 'static'),
    member('Abs', 'value', 'Math · 절댓값', 'static'), member('Max', 'a', 'Math · 큰 값', 'static'), member('Min', 'a', 'Math · 작은 값', 'static'),
    member('Sqrt', 'value', 'Math · 제곱근', 'static'), member('Pow', 'x', 'Math · 거듭제곱', 'static')
  ]
};
MEMBERS.cpp = MEMBERS.c;

const SNIPPETS = {
  python: [
    item('def · 함수', 'def ${1:name}(${2:args}):\n    ${0:pass}', '함수 정의', 'Snippet', true),
    item('for · 반복', 'for ${1:item} in ${2:items}:\n    ${0:pass}', 'for 반복', 'Snippet', true),
    item('if · 조건', 'if ${1:condition}:\n    ${0:pass}', '조건문', 'Snippet', true),
    item('while · 반복', 'while ${1:condition}:\n    ${0:pass}', 'while 반복', 'Snippet', true),
    item('class · 클래스', 'class ${1:Name}:\n    def __init__(self):\n        ${0:pass}', '클래스', 'Snippet', true),
    item('main · 시작점', 'if __name__ == "__main__":\n    ${0:main()}', '직접 실행할 때만', 'Snippet', true)
  ],
  c: [
    item('inc · stdio', '#include <stdio.h>', '표준 입출력', 'Snippet', true),
    item('main · 시작점', 'int main(void) {\n    ${0:return 0;}\n}', 'C 진입점', 'Snippet', true),
    item('for · 반복', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n    $0\n}', 'for 반복', 'Snippet', true),
    item('if · 조건', 'if (${1:condition}) {\n    $0\n}', '조건문', 'Snippet', true),
    item('printf · 출력', 'printf("${1:%d}\\n", ${2:value});', '형식 출력', 'Snippet', true),
    item('scf · scanf', 'scanf("${1:%d}", &${2:value});', '형식 입력', 'Snippet', true)
  ],
  cpp: [
    item('inc · iostream', '#include <iostream>', '표준 입출력', 'Snippet', true),
    item('main · 시작점', 'int main() {\n    ${0:return 0;}\n}', 'C++ 진입점', 'Snippet', true),
    item('cout · 출력', 'std::cout << ${1:value} << std::endl;', '표준 출력', 'Snippet', true),
    item('cin · 입력', 'std::cin >> ${1:value};', '표준 입력', 'Snippet', true),
    item('for · 반복', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n    $0\n}', 'for 반복', 'Snippet', true),
    item('if · 조건', 'if (${1:condition}) {\n    $0\n}', '조건문', 'Snippet', true),
    item('vec · vector', 'std::vector<${1:int}> ${2:items};', '벡터 선언', 'Snippet', true)
  ],
  csharp: [
    item('main · 시작점', 'static void Main(string[] args) {\n    $0\n}', 'C# 진입점', 'Snippet', true),
    item('cw · 출력', 'Console.WriteLine(${1:value});', '한 줄 출력', 'Snippet', true),
    item('for · 반복', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n    $0\n}', 'for 반복', 'Snippet', true),
    item('foreach · 반복', 'foreach (var ${1:item} in ${2:items}) {\n    $0\n}', 'foreach 반복', 'Snippet', true),
    item('if · 조건', 'if (${1:condition}) {\n    $0\n}', '조건문', 'Snippet', true),
    item('class · 클래스', 'class ${1:Name} {\n    $0\n}', '클래스', 'Snippet', true)
  ]
};

const SIGNATURES = {
  python: { print: [sig('print(*values)', '값을 출력합니다. 여러 값은 쉼표로 나눕니다.', 1)], range: [sig('range(stop)', '0부터 stop 미만의 정수'), sig('range(start, stop, step)', 'start부터 stop 미만', 3)], len: [sig('len(obj)', '항목 수')], input: [sig('input(prompt)', '한 줄을 입력받습니다.')], int: [sig('int(x)', '정수로 바꿉니다.')], float: [sig('float(x)', '실수로 바꿉니다.')], open: [sig('open(file, mode)', '파일을 엽니다.', 2)], sum: [sig('sum(items)', '합계')], min: [sig('min(a, b)', '더 작은 값', 2)], max: [sig('max(a, b)', '더 큰 값', 2)], sorted: [sig('sorted(items)', '정렬된 새 목록')], abs: [sig('abs(x)', '절댓값')], round: [sig('round(number, ndigits)', '반올림', 2)], enumerate: [sig('enumerate(items)', '번호와 값을 함께')], zip: [sig('zip(a, b)', '같은 위치끼리 묶습니다.', 2)], isinstance: [sig('isinstance(obj, type)', '타입 확인', 2)] },
  c: { printf: [sig('printf(format, ...)', '형식에 맞춰 출력합니다.')], scanf: [sig('scanf(format, ...)', '형식에 맞춰 입력받습니다.')], malloc: [sig('malloc(size)', '메모리를 할당합니다.')], free: [sig('free(ptr)', '메모리를 반환합니다.')], strlen: [sig('strlen(text)', '문자열 길이')], strcmp: [sig('strcmp(a, b)', '문자열을 비교합니다.', 2)], strcpy: [sig('strcpy(dest, src)', '문자열을 복사합니다.', 2)], fopen: [sig('fopen(path, mode)', '파일을 엽니다.', 2)], fclose: [sig('fclose(file)', '파일을 닫습니다.')], atoi: [sig('atoi(text)', '문자열을 정수로')] },
  cpp: { printf: [sig('printf(format, ...)', '형식에 맞춰 출력합니다.')], getline: [sig('std::getline(stream, text)', '한 줄을 읽습니다.', 2)], sort: [sig('std::sort(begin, end)', '구간을 정렬합니다.', 2)] },
  csharp: { WriteLine: [sig('Console.WriteLine(value)', '값을 출력하고 줄을 바꿉니다.')], Write: [sig('Console.Write(value)', '줄을 바꾸지 않고 출력합니다.')], ReadLine: [sig('Console.ReadLine()', '한 줄을 입력받습니다.', 0)], Parse: [sig('Parse(text)', '문자열을 값으로 바꿉니다.')], TryParse: [sig('TryParse(text, out result)', '바꾸기에 성공하면 true', 2)], Contains: [sig('Contains(value)', '포함 여부')], Split: [sig('Split(separator)', '문자열을 나눕니다.')], Replace: [sig('Replace(oldValue, newValue)', '문자열을 바꿉니다.', 2)] }
};
SIGNATURES.java = { println: [sig('println(value)', '값을 출력하고 줄을 바꿉니다.')], print: [sig('print(value)', '줄을 바꾸지 않고 출력합니다.')], printf: [sig('printf(format, value)', '형식에 맞춰 출력합니다.', 2)], parseInt: [sig('Integer.parseInt(text)', '문자열을 int로 바꿉니다.')], parseDouble: [sig('Double.parseDouble(text)', '문자열을 double로 바꿉니다.')], max: [sig('Math.max(a, b)', '더 큰 값', 2)], min: [sig('Math.min(a, b)', '더 작은 값', 2)], abs: [sig('Math.abs(value)', '절댓값')], pow: [sig('Math.pow(a, b)', '거듭제곱', 2)], sqrt: [sig('Math.sqrt(value)', '제곱근')], nextInt: [sig('nextInt()', '다음 정수를 읽습니다.', 0), sig('nextInt(bound)', '0 이상 bound 미만 난수')], nextLine: [sig('nextLine()', '한 줄을 읽습니다.', 0)], next: [sig('next()', '다음 단어를 읽습니다.', 0)], charAt: [sig('charAt(index)', '그 위치의 문자')], substring: [sig('substring(begin, end)', 'begin부터 end 전까지', 2)], equals: [sig('equals(other)', '내용이 같은지')], length: [sig('length()', '길이', 0)], size: [sig('size()', '요소 수', 0)], add: [sig('add(item)', '요소를 추가합니다.')], get: [sig('get(index)', '그 위치의 값')], put: [sig('put(key, value)', '키와 값을 저장합니다.', 2)] };

const PYTHON_BUILTINS = ['abs', 'bool', 'dict', 'enumerate', 'filter', 'float', 'input', 'int', 'isinstance', 'len', 'list', 'map', 'max', 'min', 'open', 'print', 'range', 'round', 'set', 'sorted', 'str', 'sum', 'tuple', 'type', 'zip'];
const PY_MODULES = {
  math: ['sqrt', 'floor', 'ceil', 'pow', 'fabs', 'log', 'pi'],
  random: ['randint', 'randrange', 'choice', 'random', 'shuffle', 'sample'],
  os: ['getcwd', 'listdir', 'getenv'], sys: ['argv', 'exit'], json: ['loads', 'dumps'], re: ['match', 'search', 'findall', 'sub', 'split']
};
const C_LIB = ['printf', 'scanf', 'malloc', 'free', 'calloc', 'realloc', 'strlen', 'strcmp', 'strcpy', 'strcat', 'strstr', 'puts', 'fgets', 'fputs', 'fopen', 'fclose', 'fprintf', 'atoi', 'atof', 'rand', 'srand', 'NULL', 'EOF', 'FILE'];
const CPP_STD = [['cout', '출력 스트림', 'Variable'], ['cin', '입력 스트림', 'Variable'], ['cerr', '오류 스트림', 'Variable'], ['endl', '줄바꿈', 'Constant'], ['string', '문자열', 'Class'], ['vector', '가변 배열', 'Class'], ['map', '맵', 'Class'], ['getline', '한 줄 입력', 'Function'], ['sort', '정렬', 'Function'], ['swap', '값 교환', 'Function'], ['begin', '시작', 'Function'], ['end', '끝', 'Function']];
const HEADERS = { c: ['stdio.h', 'stdlib.h', 'string.h', 'math.h', 'ctype.h', 'time.h', 'stdbool.h', 'stdint.h'], cpp: ['iostream', 'vector', 'string', 'map', 'algorithm', 'cmath', 'cstdlib', 'cstring', 'cstdio'] };
const STATIC_TYPES = { csharp: new Set(['Console', 'Math', 'Convert', 'string', 'String', 'int', 'long', 'double', 'float', 'bool', 'char', 'List', 'Dictionary']), cpp: new Set(['string', 'vector', 'map']), c: new Set() };
const RESULT = {
  python: { upper: 'str', lower: 'str', strip: 'str', replace: 'str', title: 'str', capitalize: 'str', format: 'str', join: 'str', split: 'list', keys: 'list', values: 'list' },
  csharp: { Trim: 'string', Replace: 'string', ToUpper: 'string', ToLower: 'string', Substring: 'string', ToString: 'string', Split: 'string' },
  cpp: { substr: 'string' }, c: { substr: 'string' }
};
const ATOMS = new Set(['list', 'dict', 'set', 'str', 'file', 'Console', 'string', 'List', 'vector', 'int', 'double', 'bool', 'float', 'char', 'Math', 'object', 'map']);
const FLOW = new Set(['if', 'else', 'for', 'while', 'switch', 'foreach', 'return', 'catch', 'do', 'case', 'sizeof', 'new']);
function memberType(detail) {
  const head = String(detail).split('·')[0].trim();
  const token = head === '파일' ? 'file' : head;
  return token && token.split('/').every(part => ATOMS.has(part)) ? token : '';
}
function typeMatches(entry, resolved) {
  if (!resolved) return true;
  const type = memberType(entry.detail);
  if (!type) return false;
  if (type.split('/').includes(resolved)) return true;
  return type === 'object' && !['Console', 'Math'].includes(resolved);
}
function canonicalType(type) {
  const compact = String(type || '').replace(/\s+/g, '').replace(/^std::/, '');
  if (/^string$/i.test(compact) || compact === 'String') return 'string';
  if (/^vector(?:<|$)/.test(compact)) return 'vector';
  if (/^List(?:<|$)/.test(compact)) return 'List';
  if (/^Dictionary(?:<|$)/.test(compact)) return 'Dictionary';
  if (/^map(?:<|$)/.test(compact)) return 'map';
  if (compact === 'boolean') return 'bool';
  if (/^(int|long|short|double|float|bool|char|void|var|auto)$/.test(compact)) return compact;
  return compact.replace(/<[^>]*>/g, '');
}
function maskSource(source, language) {
  let masked = '', mode = 'code', escaped = false, quote = '';
  const python = language === 'python';
  for (let index = 0; index < source.length; index++) {
    const char = source[index], next = source[index + 1];
    if (mode === 'code') {
      if (python && char === '#') { mode = 'line'; masked += ' '; continue; }
      if (!python && char === '/' && next === '/') { mode = 'line'; masked += '  '; index++; continue; }
      if (!python && char === '/' && next === '*') { mode = 'block'; masked += '  '; index++; continue; }
      if ((char === '"' || char === "'") && source.slice(index, index + 3) === char.repeat(3)) { mode = 'string'; quote = char.repeat(3); masked += quote; index += 2; continue; }
      if (char === '"' || char === "'") { mode = 'string'; quote = char; escaped = false; masked += char; continue; }
      masked += char; continue;
    }
    if (mode === 'line') { if (char === '\n') { mode = 'code'; masked += char; } else masked += ' '; continue; }
    if (mode === 'block') {
      if (char === '*' && next === '/') { masked += '  '; index++; mode = 'code'; } else masked += char === '\n' ? char : ' ';
      continue;
    }
    if (quote.length === 3 && source.slice(index, index + 3) === quote) { masked += quote; index += 2; mode = 'code'; quote = ''; continue; }
    if (quote.length === 1 && !escaped && char === quote) { masked += char; mode = 'code'; quote = ''; continue; }
    escaped = quote.length === 1 && !escaped && char === '\\';
    masked += char === '\n' ? char : ' ';
  }
  return { masked, mode };
}
function scopeData(masked) {
  const ids = new Int32Array(masked.length + 1), parents = new Map([[0, -1]]);
  let current = 0, nextId = 0;
  for (let index = 0; index < masked.length; index++) {
    ids[index] = current;
    if (masked[index] === '{') { parents.set(++nextId, current); current = nextId; }
    else if (masked[index] === '}') current = parents.get(current) ?? 0;
  }
  ids[masked.length] = current;
  return { ids, parents, scope: current };
}
function isVisible(scope, current, parents) {
  for (let cursor = current; cursor >= 0; cursor = parents.get(cursor) ?? -1) if (cursor === scope) return true;
  return false;
}
function inferPythonExpr(expr) {
  const text = String(expr || '').trim();
  if (/^(?:f|fr|rf)?["']/.test(text)) return 'str';
  if (/^(?:\[|list\()/.test(text)) return 'list';
  if (/^(?:\{|dict\()/.test(text)) return 'dict';
  if (/^set\(/.test(text)) return 'set';
  if (/^open\(/.test(text)) return 'file';
  if (/^(?:len|int|round|abs)\(/.test(text)) return 'int';
  if (/^float\(/.test(text)) return 'float';
  const call = text.match(/^([A-Za-z_]\w*)\s*\(/);
  return call && !['print', 'input', 'range', 'len'].includes(call[1]) ? call[1] : '';
}
function inferValue(expr) {
  const text = String(expr || '').trim();
  if (/^["']/.test(text)) return 'string';
  if (/^new\s+([A-Za-z_]\w*)/.test(text)) return canonicalType(text.match(/^new\s+([A-Za-z_]\w*)/)[1]);
  if (/^\d+\./.test(text)) return 'double';
  if (/^\d+/.test(text)) return 'int';
  return '';
}
function indentOf(line) { return line.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length; }
function analyzePython(masked) {
  const lines = masked.split('\n'), parents = new Map([[0, -1]]), classes = new Map(), symbols = [], functions = [], lineScopes = new Map();
  const stack = [{ indent: -1, id: 0, kind: 'module', name: '' }];
  let nextId = 1, scope = 0, nextLine = 0;
  for (const line of lines) {
    const lineStart = nextLine;
    nextLine += line.length + 1;
    const blank = !line.trim();
    if (!blank) while (stack.length > 1 && indentOf(line) <= stack.at(-1).indent) stack.pop();
    scope = stack.at(-1).id;
    lineScopes.set(lineStart, scope);
    if (blank) continue;
    const code = line.trim();
    const codeStart = lineStart + line.length - line.trimStart().length;
    const nameAt = (match, group = 1) => codeStart + match.indices[group][0];
    const classMatch = code.match(/^class\s+([A-Za-z_]\w*)(?:\(([^)]*)\))?/d);
    const defMatch = code.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/d);
    if (classMatch) {
      const id = nextId++, parent = (classMatch[2] || '').split(',')[0].trim();
      parents.set(id, scope);
      classes.set(classMatch[1], { name: classMatch[1], scope: id, parent, fields: [], methods: [] });
      symbols.push({ name: classMatch[1], type: 'class', kind: 'Class', scope, nameOffset: nameAt(classMatch) });
      stack.push({ indent: indentOf(line), id, kind: 'class', name: classMatch[1] });
    } else if (defMatch) {
      const params = defMatch[2].split(',').map(part => part.trim().split('=')[0].trim().replace(/^\*+/, '')).filter(name => /^[A-Za-z_]\w*$/.test(name));
      const owner = stack.at(-1).kind === 'class' ? stack.at(-1).name : '';
      const id = nextId++;
      parents.set(id, scope);
      symbols.push({ name: defMatch[1], type: '', kind: owner ? 'Method' : 'Function', scope, params, owner, nameOffset: nameAt(defMatch) });
      functions.push({ name: defMatch[1], params: params.map(name => ({ name, type: name === 'self' ? owner : '' })) });
      if (owner && classes.has(owner)) classes.get(owner).methods.push({ name: defMatch[1], params: params.filter(name => name !== 'self') });
      for (const param of defMatch[2].matchAll(/(?:^|,)\s*\**([A-Za-z_]\w*)(?:\s*:\s*([A-Za-z_]\w*))?/dg)) {
        const [, name, type] = param;
        symbols.push({ name, type: name === 'self' ? owner : type || '', kind: 'Parameter', scope: id, nameOffset: nameAt(defMatch, 2) + param.indices[1][0] });
      }
      stack.push({ indent: indentOf(line), id, kind: 'def', name: defMatch[1] });
    } else {
      const selfAssign = code.match(/^self\.([A-Za-z_]\w*)\s*=\s*(.*)$/d);
      const assign = code.match(/^([A-Za-z_]\w*)\s*(?::\s*([A-Za-z_]\w*))?\s*=(?!=)\s*(.*)$/d);
      const annotation = code.match(/^([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)\s*$/d);
      const loop = code.match(/^for\s+([A-Za-z_]\w*)\s+in\b/d);
      const imported = code.match(/^import\s+([A-Za-z_][\w.]*)(?:\s+as\s+([A-Za-z_]\w*))?/d);
      const from = code.match(/^from\s+([.\w]+)\s+import\s+\(?(.+)$/d);
      const cls = [...stack].reverse().find(block => block.kind === 'class');
      if (selfAssign && cls && classes.has(cls.name)) {
        const type = inferPythonExpr(selfAssign[2]);
        classes.get(cls.name).fields.push({ name: selfAssign[1], type });
        symbols.push({ name: selfAssign[1], type, kind: 'Field', scope: cls.id, owner: cls.name, nameOffset: nameAt(selfAssign) });
      } else if (assign && !FLOW.has(assign[1])) {
        const type = assign[2] || inferPythonExpr(assign[3]);
        if (stack.at(-1).kind === 'class' && classes.has(stack.at(-1).name)) {
          classes.get(stack.at(-1).name).fields.push({ name: assign[1], type });
          symbols.push({ name: assign[1], type, kind: 'Field', scope, owner: cls.name, nameOffset: nameAt(assign) });
        } else symbols.push({ name: assign[1], type, kind: 'Variable', scope, nameOffset: nameAt(assign) });
      } else if (annotation && stack.at(-1).kind === 'class' && classes.has(stack.at(-1).name)) {
        classes.get(stack.at(-1).name).fields.push({ name: annotation[1], type: annotation[2] });
        symbols.push({ name: annotation[1], type: annotation[2], kind: 'Field', scope, owner: cls.name, nameOffset: nameAt(annotation) });
      } else if (loop) symbols.push({ name: loop[1], type: '', kind: 'Variable', scope, nameOffset: nameAt(loop) });
      else if (imported) symbols.push({ name: imported[2] || imported[1].split('.')[0], type: `module:${imported[1]}`, kind: 'Module', scope,
        module: imported[1], nameOffset: nameAt(imported, imported[2] ? 2 : 1) });
      else if (from) for (const part of from[2].matchAll(/(?:^|,)\s*([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?/dg)) {
        const [, importedName, alias] = part;
        symbols.push({ name: alias || importedName, type: '', kind: 'Function', scope, module: from[1], importedName,
          nameOffset: nameAt(from, 2) + part.indices[alias ? 2 : 1][0] });
      }
    }
  }
  return { symbols, classes, parents, scope, functions, scopeAt: offset => lineScopes.get(masked.lastIndexOf('\n', offset - 1) + 1) };
}
const TYPE_KEYWORDS = new Set(['int', 'long', 'short', 'double', 'float', 'char', 'bool', 'boolean', 'string', 'String', 'void', 'var', 'auto', 'object', 'decimal', 'byte', 'sbyte', 'uint', 'ulong']);
function rejectedType(language, type) {
  const raw = String(type || '').replace(/^std::/, '').split('<')[0].trim();
  const keys = new Set(SUGGEST_KEYWORDS[language] || []);
  if (!raw || FLOW.has(raw)) return true;
  return keys.has(raw) && !TYPE_KEYWORDS.has(raw);
}
function insideParens(masked, index) {
  let depth = 0;
  for (let cursor = 0; cursor < index; cursor++) {
    if (masked[cursor] === '(') depth++;
    else if (masked[cursor] === ')') depth = Math.max(0, depth - 1);
  }
  return depth > 0;
}
function paramList(text) {
  let offset = 0;
  return text.split(',').map(part => {
    const start = offset;
    offset += part.length + 1;
    const cleaned = part.trim().replace(/^(?:const|static|out|ref|struct)\s+/, '');
    if (!cleaned || cleaned === 'void') return null;
    const match = cleaned.match(/((?:std::)?[A-Za-z_]\w*(?:\s*<[^>]+>)?)\s*[*&]*\s*([A-Za-z_]\w*)$/);
    return match ? { type: canonicalType(match[1]), name: match[2], nameOffset: start + part.lastIndexOf(match[2]) } : null;
  }).filter(Boolean);
}
function analyzeBrace(language, masked) {
  const { ids, parents, scope } = scopeData(masked);
  const classes = new Map(), symbols = [], functions = [];
  const keywords = new Set(SUGGEST_KEYWORDS[language] || []);
  const classRe = /\b(struct|class|enum|interface|record)\s+([A-Za-z_]\w*)\b([^{;]*)\{/dg;
  let match;
  while ((match = classRe.exec(masked))) {
    const open = match.index + match[0].length - 1;
    const parent = match[3].match(/:\s*(?:public|private|protected|virtual)?\s*([A-Za-z_]\w*)/)?.[1] || '';
    classes.set(match[2], { name: match[2], scope: ids[open + 1] || ids[open], parent, fields: [], methods: [] });
    symbols.push({ name: match[2], type: 'class', kind: 'Class', scope: ids[match.index], nameOffset: match.indices[2][0] });
  }
  const ownerAt = index => [...classes.values()].find(info => info.scope === ids[index])?.name || '';
  const addVar = (name, type, index, nameOffset) => {
    if (!/^[A-Za-z_]\w*$/.test(name) || keywords.has(name) || FLOW.has(name)) return;
    const owner = ownerAt(index);
    const resolved = canonicalType(type);
    const finalKind = owner ? 'Field' : 'Variable';
    symbols.push({ name, type: resolved, kind: finalKind, scope: ids[index], nameOffset, owner });
    if (finalKind === 'Field' && classes.has(owner)) classes.get(owner).fields.push({ name, type: resolved });
  };
  const funcRe = /\b((?:public|private|protected|static|virtual|override|inline|const)\s+)*([A-Za-z_][\w:]*(?:\s*<[^>()]*>)?)\s+(?:([A-Za-z_]\w*)::)?([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:const\s*)?([{;])/dg;
  while ((match = funcRe.exec(masked))) {
    const [, modifiers, type, qualifier, name, params, terminator] = match;
    if (keywords.has(name) || FLOW.has(name) || rejectedType(language, type)) continue;
    const parsed = paramList(params);
    const owner = qualifier || ownerAt(match.index);
    symbols.push({ name, type: canonicalType(type), kind: owner ? 'Method' : 'Function', scope: ids[match.index], params: parsed.map(param => param.name), owner,
      nameOffset: match.indices[4][0], prototype: terminator === ';' });
    functions.push({ name, params: parsed });
    if (owner && classes.has(owner)) classes.get(owner).methods.push({ name, params: parsed.map(param => param.name), static: /\bstatic\b/.test(modifiers || '') });
    if (terminator === '{') {
      const body = ids[match.index + match[0].length] ?? ids[match.index];
      for (const param of parsed) symbols.push({ ...param, kind: 'Parameter', scope: body, nameOffset: match.indices[5][0] + param.nameOffset });
    }
  }
  const varRe = /\b((?:std::)?[A-Za-z_]\w*(?:\s*<[^>{};]*>)?)(?:\s+|\s*[*&]+)\s*([A-Za-z_]\w*)\s*(?=[=;,)])/dg;
  while ((match = varRe.exec(masked))) {
    if (insideParens(masked, match.index) || keywords.has(match[2]) || rejectedType(language, match[1]) || /^\s*\(/.test(masked.slice(match.index + match[0].length))) continue;
    const declared = /^(?:var|auto)$/.test(canonicalType(match[1])) ? (inferValue(masked.slice(match.index + match[0].length).match(/^\s*=\s*([^;,\n]+)/)?.[1] || '') || canonicalType(match[1])) : canonicalType(match[1]);
    addVar(match[2], declared, match.index, match.indices[2][0]);
  }
  const forRe = /for\s*\(\s*(?:const\s+)?((?:std::)?[A-Za-z_]\w*(?:\s*<[^>()]+>)?)\s+([A-Za-z_]\w*)\s*=/dg;
  while ((match = forRe.exec(masked))) addVar(match[2], canonicalType(match[1]), match.index, match.indices[2][0]);
  if (language === 'csharp') {
    const eachRe = /foreach\s*\(\s*(?:var|([A-Za-z_][\w:<>]*))\s+([A-Za-z_]\w*)\s+in\b/dg;
    while ((match = eachRe.exec(masked))) addVar(match[2], match[1] ? canonicalType(match[1]) : '', match.index, match.indices[2][0]);
  }
  return { symbols, classes, parents, scope, functions, scopeAt: offset => ids[offset] };
}
function analyze(language, masked) {
  if (language === 'python') return analyzePython(masked);
  if (language === 'c' || language === 'cpp' || language === 'csharp') return analyzeBrace(language, masked);
  return { symbols: [], classes: new Map(), parents: new Map([[0, -1]]), scope: 0, functions: [] };
}
export function analyzeSourceSymbols(language, source) {
  const { masked } = maskSource(source, language);
  return { masked, ...analyze(language, masked) };
}
function classMembers(language, name, classes, seen = new Set()) {
  if (!name || seen.has(name) || !classes.has(name)) return [];
  seen.add(name);
  const info = classes.get(name);
  const methods = info.methods.filter(method => method.name !== '__init__' && !method.static).map(method => item(`${method.name}()`, method.params.length ? `${method.name}(\${1:${method.params[0]}})` : `${method.name}()`, '메서드', 'Method', method.params.length > 0));
  const fields = info.fields.map(field => item(field.name, field.name, field.type ? `${field.type} 필드` : '필드', 'Field'));
  const extras = language === 'csharp' ? [member('ToString', '', 'object · 문자열로 변환')] : [];
  return [...fields, ...methods, ...extras, ...classMembers(language, info.parent, classes, seen)];
}
function catalogMembers(language, resolved, isStatic) {
  return (MEMBERS[language] || []).filter(entry => {
    if (!typeMatches(entry, resolved)) return false;
    if (!resolved || !entry.access) return true;
    return isStatic ? entry.access !== 'instance' : entry.access !== 'static';
  });
}
function moduleMembers(moduleName) {
  return (PY_MODULES[moduleName] || []).map(name => item(name === 'pi' ? 'pi' : `${name}()`, name === 'pi' ? 'pi' : `${name}()`, `${moduleName} 모듈`, name === 'pi' ? 'Constant' : 'Function'));
}
function chainOf(line) {
  return line.match(/((?:[A-Za-z_]\w*(?:\([^()]*\))?)(?:\s*(?:\.|->)\s*[A-Za-z_]\w*(?:\([^()]*\))?)*)\s*(?:\.|->)\s*([A-Za-z_]\w*)?$/);
}
function resolveChain(language, chain, model) {
  const tokens = chain.split(/\s*(?:\.|->)\s*/).map(token => {
    const match = token.match(/^([A-Za-z_]\w*)(\([^()]*\))?((?:\[[^\]]*\])*)$/);
    return match ? { name: match[1], call: Boolean(match[2]) } : null;
  });
  if (tokens.some(token => !token)) return { empty: true };
  const first = tokens.shift();
  const visible = [...model.symbols].reverse().find(symbol => symbol.name === first.name && isVisible(symbol.scope, model.scope, model.parents));
  let type = '', isStatic = false;
  if (visible?.type?.startsWith('module:')) type = visible.type;
  else if (visible && visible.kind !== 'Class') { type = visible.type || ''; isStatic = false; }
  else if (first.name === 'self' || first.name === 'this') {
    for (let cursor = model.scope; cursor >= 0 && !type; cursor = model.parents.get(cursor) ?? -1) type = [...model.classes.values()].find(info => info.scope === cursor)?.name || '';
  } else if (model.classes.has(first.name) || STATIC_TYPES[language]?.has(first.name)) { type = canonicalType(first.name); isStatic = true; }
  else if (language === 'python' && PY_MODULES[first.name]) type = `module:${first.name}`;
  else return { unknown: true };
  if (!type) return { unknown: true };
  for (const token of tokens) {
    if (type.startsWith('module:')) return { empty: true };
    const next = RESULT[language]?.[token.name] || model.classes.get(type)?.fields.find(field => field.name === token.name)?.type || '';
    if (!next) return { empty: true };
    type = next; isStatic = false;
  }
  return { type, isStatic };
}
function symbolItem(symbol) {
  if (symbol.kind === 'Function' || symbol.kind === 'Method') {
    const params = (symbol.params || []).filter(name => name !== 'self');
    const insert = params.length ? `${symbol.name}(${params.map((name, index) => `\${${index + 1}:${name}}`).join(', ')})` : `${symbol.name}()`;
    return item(symbol.name, insert, symbol.owner ? '메서드' : '함수', symbol.kind === 'Method' ? 'Method' : 'Function', params.length > 0);
  }
  if (symbol.kind === 'Class') return item(symbol.name, symbol.name, '형식', 'Class');
  if (symbol.kind === 'Module') return item(symbol.name, symbol.name, '모듈', 'Module');
  const kind = symbol.kind === 'Parameter' ? 'Variable' : (symbol.kind || 'Variable');
  const role = symbol.kind === 'Field' ? '필드' : symbol.kind === 'Parameter' ? '매개변수' : '변수';
  return item(symbol.name, symbol.name, symbol.type ? `${symbol.type} ${role}` : role, kind);
}
function dedupe(entries) {
  const seen = new Set();
  return entries.filter(entry => seen.has(entry.label) ? false : (seen.add(entry.label), true));
}
function byPrefix(entries, typed) {
  const needle = String(typed || '').toLowerCase();
  return dedupe(entries).filter(entry => !needle || entry.label.toLowerCase().startsWith(needle) || String(entry.insertText).toLowerCase().startsWith(needle));
}
function options() { return readIdeSettings(); }
function allowed(language) {
  const settings = options();
  return completionEnabled(settings, language) ? settings.completionOptions : null;
}
function headerPrefix(language, before) {
  if (!HEADERS[language]) return null;
  const lineStart = before.lastIndexOf('\n') + 1;
  const match = /^\s*#\s*include\s*[<"]([\w.]*)$/.exec(before.slice(lineStart));
  if (!match || maskSource(before.slice(0, lineStart), language).mode !== 'code') return null;
  return match[1];
}
export function assistSuggestions(language, beforeCaret) {
  const prefs = allowed(language);
  if (!prefs) return [];
  const before = String(beforeCaret);
  const header = headerPrefix(language, before);
  if (header !== null) return byPrefix(HEADERS[language].map(name => item(name, name, '헤더', 'Module')), header);
  const { masked, mode } = maskSource(before, language);
  if (mode !== 'code') return [];
  const line = masked.split('\n').at(-1) || '';
  const importing = language === 'python' && line.match(/^\s*(?:import|from)\s+([A-Za-z_]\w*)?$/);
  if (importing) return byPrefix(Object.keys(PY_MODULES).map(name => item(name, name, '모듈', 'Module')), importing[1] || '');
  const fromImport = language === 'python' && line.match(/^\s*from\s+([A-Za-z_]\w*)\s+import\s+([A-Za-z_]\w*)?$/);
  if (fromImport) return byPrefix(moduleMembers(fromImport[1]), fromImport[2] || '');
  const std = language === 'cpp' && line.match(/std::([A-Za-z_]\w*)?$/);
  if (std) return byPrefix(CPP_STD.map(([name, detail, kind]) => item(name, name, detail, kind)), std[1] || '');
  const model = analyze(language, masked);
  const fresh = line.match(/\bnew\s+([A-Za-z_]\w*)$/);
  if (fresh && (language === 'csharp' || language === 'cpp')) {
    const builtins = language === 'csharp'
      ? [item('List<T>()', 'List<${1:T}>()', '리스트 생성', 'Constructor', true), item('Dictionary<TKey, TValue>()', 'Dictionary<${1:TKey}, ${2:TValue}>()', '사전 생성', 'Constructor', true), item('HashSet<T>()', 'HashSet<${1:T}>()', '집합 생성', 'Constructor', true)]
      : [item('vector<T>()', 'std::vector<${1:T}>()', '벡터 생성', 'Constructor', true)];
    const custom = [...model.classes.keys()].map(name => item(`${name}()`, `${name}()`, '생성자', 'Constructor'));
    return byPrefix([...custom, ...builtins], fresh[1]);
  }
  const chained = chainOf(line);
  if (chained) {
    const resolved = resolveChain(language, chained[1], model);
    const typed = chained[2] || '';
    if (resolved.unknown) return byPrefix(MEMBERS[language] || [], typed);
    if (resolved.empty || !resolved.type) return [];
    if (resolved.type.startsWith('module:')) return byPrefix(moduleMembers(resolved.type.slice(7)), typed);
    const own = model.classes.has(resolved.type) && !resolved.isStatic ? classMembers(language, resolved.type, model.classes) : [];
    return byPrefix([...own, ...catalogMembers(language, canonicalType(resolved.type), resolved.isStatic)], typed);
  }
  const typed = (line.match(/([A-Za-z_]\w*)$/) || [])[1] || '';
  const symbols = model.symbols.filter(symbol => isVisible(symbol.scope, model.scope, model.parents) && (prefs.wordBased !== false || !['Variable', 'Field', 'Parameter'].includes(symbol.kind))).map(symbolItem);
  const library = language === 'python'
    ? [...PYTHON_BUILTINS.map(name => item(name, name, '내장 함수', 'Function')), ...Object.keys(PY_MODULES).map(name => item(name, name, '모듈', 'Module'))]
    : language === 'c' || language === 'cpp'
      ? [...C_LIB.map(name => item(name, name, 'C 표준 함수', name === 'NULL' || name === 'EOF' || name === 'FILE' ? 'Constant' : 'Function')), ...(language === 'cpp' ? CPP_STD.map(([name, detail, kind]) => item(name, name, detail, kind)) : [])]
      : ['Console', 'Math', 'List', 'Dictionary', 'string', 'Convert'].map(name => item(name, name, '형식', 'Class'));
  const keywords = prefs.keywords ? (SUGGEST_KEYWORDS[language] || []).map(name => item(name, name, '키워드', 'Keyword')) : [];
  const snippets = prefs.snippets ? (SNIPPETS[language] || []) : [];
  return byPrefix([...symbols, ...library, ...snippets, ...keywords], typed);
}
export function callContext(beforeCaret, language = 'java') {
  const { masked } = maskSource(String(beforeCaret), language);
  const stack = [];
  const closes = { ')': '(', ']': '[', '}': '{' };
  for (let i = 0; i < masked.length; i++) {
    const char = masked[i];
    if (char === '(' || char === '[' || char === '{') {
      let name = null;
      if (char === '(') {
        let end = i;
        while (end > 0 && /\s/.test(masked[end - 1])) end--;
        let start = end;
        while (start > 0 && /\w/.test(masked[start - 1])) start--;
        const word = masked.slice(start, end);
        if (/^[A-Za-z_]\w*$/.test(word)) name = word;
      }
      stack.push({ char, name, argument: 0 });
    } else if (closes[char]) {
      if (stack.at(-1)?.char === closes[char]) stack.pop();
    } else if (char === ',' && stack.at(-1)?.char === '(') stack.at(-1).argument++;
  }
  const call = [...stack].reverse().find(entry => entry.char === '(' && entry.name);
  return call ? { name: call.name, argument: call.argument } : null;
}
export function signatureHelp(language, beforeCaret) {
  const prefs = allowed(language);
  if (!prefs?.parameterHints) return null;
  const context = callContext(beforeCaret, language);
  const user = context && language !== 'java' ? userSignature(language, String(beforeCaret), context.name) : null;
  const signatures = context && (user || SIGNATURES[language]?.[context.name]);
  if (!signatures?.length) return null;
  return { activeSignature: 0, activeParameter: Math.min(context.argument, Math.max(0, signatures[0].parameters - 1)),
    signatures: signatures.map(entry => ({ label: entry.label, documentation: entry.documentation, parameters: Array.from({ length: entry.parameters }, (_, index) => ({ label: String(index) })) })) };
}

const PAIRS = { '(': ')', '[': ']', '{': '}' };
const OPEN = new Set(Object.keys(PAIRS));
const CLOSE_TO_OPEN = Object.fromEntries(Object.entries(PAIRS).map(([open, close]) => [close, open]));
// Live, offline check for brackets, strings and block comments. The compiler remains authoritative.
export function syntaxDiagnostics(source, language = 'java') {
  const text = String(source ?? ''), markers = [], stack = [];
  let i = 0, line = 1, column = 1, mode = 'code', quote = '', stringAt = null, commentAt = null;
  const here = () => ({ line, column });
  const mark = (at, message) => { if (markers.length < 30) markers.push({ message, lineNumber: at.line, column: at.column, endLineNumber: at.line, endColumn: at.column + 1 }); };
  const step = char => { if (char === '\n') { line++; column = 1; } else column++; };
  while (i < text.length && markers.length < 30) {
    const char = text[i], next = text[i + 1];
    if (mode === 'code') {
      if (language !== 'python' && char === '/' && next === '/') { mode = 'line'; i += 2; column += 2; continue; }
      if (language === 'python' && char === '#') { mode = 'line'; i++; column++; continue; }
      if (language !== 'python' && char === '/' && next === '*') { mode = 'block'; commentAt = here(); i += 2; column += 2; continue; }
      if ((char === '"' || char === "'") && text.slice(i, i + 3) === char.repeat(3)) { mode = 'string'; quote = char.repeat(3); stringAt = here(); i += 3; column += 3; continue; }
      if (char === '"' || char === "'") { mode = 'string'; quote = char; stringAt = here(); i++; column++; continue; }
      if (OPEN.has(char)) stack.push({ char, ...here() });
      else if (CLOSE_TO_OPEN[char]) {
        const top = stack.at(-1);
        if (!top) mark(here(), `닫는 '${char}'에 대응하는 여는 괄호가 없습니다.`);
        else if (top.char !== CLOSE_TO_OPEN[char]) { mark(here(), `'${top.char}'를 '${char}'로 닫았습니다. '${PAIRS[top.char]}'가 필요합니다.`); stack.pop(); }
        else stack.pop();
      }
      step(char); i++; continue;
    }
    if (mode === 'line') { if (char === '\n') mode = 'code'; step(char); i++; continue; }
    if (mode === 'block') {
      if (char === '*' && next === '/') { mode = 'code'; commentAt = null; i += 2; column += 2; continue; }
      step(char); i++; continue;
    }
    if (char === '\\' && quote.length === 1 && i + 1 < text.length) { step(char); step(text[i + 1]); i += 2; continue; }
    if (quote.length === 3 && text.slice(i, i + 3) === quote) { mode = 'code'; stringAt = null; i += 3; column += 3; continue; }
    if (quote.length === 1 && char === quote) { mode = 'code'; stringAt = null; i++; column++; continue; }
    if (char === '\n' && quote.length === 1) { mark(stringAt, '문자열이 줄 끝에서 닫히지 않았습니다.'); mode = 'code'; stringAt = null; }
    step(char); i++;
  }
  if (stringAt) mark(stringAt, '문자열이 닫히지 않았습니다.');
  if (commentAt) mark(commentAt, '블록 주석이 닫히지 않았습니다.');
  for (const open of stack) mark(open, `'${open.char}'가 닫히지 않았습니다. '${PAIRS[open.char]}'가 필요합니다.`);
  return markers;
}

function userSignature(language, before, name) {
  const found = analyze(language, maskSource(before, language).masked).functions.filter(fn => fn.name === name).at(-1);
  if (!found) return null;
  const params = found.params.filter(param => param.name !== 'self' && param.name !== 'this');
  return [sig(`${name}(${params.map(param => param.type && param.type !== 'var' && param.type !== 'auto' ? `${param.type} ${param.name}` : param.name).join(', ')})`, '이 파일의 함수', params.length)];
}
function toMonaco(monaco, entries, model, position, header = null) {
  const word = model.getWordUntilPosition(position);
  const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: header === null ? word.startColumn : position.column - header.length, endColumn: header === null ? word.endColumn : position.column };
  return entries.map((entry, index) => ({ label: entry.label, detail: entry.detail, documentation: entry.detail || undefined, kind: monaco.languages.CompletionItemKind[entry.kind] || monaco.languages.CompletionItemKind.Text,
    insertText: entry.insertText, insertTextRules: entry.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range, sortText: String(index).padStart(4, '0') }));
}
const registered = new WeakSet();
export function registerLanguageAssist(monaco) {
  if (!monaco?.languages || registered.has(monaco)) return;
  registered.add(monaco);
  for (const language of ['python', 'c', 'cpp', 'csharp']) {
    const id = monacoLanguageId(language);
    const triggers = language === 'python' ? ['.'] : language === 'cpp' ? ['.', '>', ':', '<', '"'] : language === 'c' ? ['.', '>', '<', '"'] : ['.', '>'];
    monaco.languages.registerCompletionItemProvider(id, { triggerCharacters: triggers, provideCompletionItems(model, position, _context, token) {
      if (token?.isCancellationRequested) return { suggestions: [] };
      const before = model.getValue().slice(0, model.getOffsetAt(position));
      return { suggestions: toMonaco(monaco, assistSuggestions(language, before), model, position, headerPrefix(language, before)) };
    } });
    monaco.languages.registerSignatureHelpProvider?.(id, { signatureHelpTriggerCharacters: ['(', ','], provideSignatureHelp(model, position) {
      const help = signatureHelp(language, model.getValue().slice(0, model.getOffsetAt(position)));
      return help ? { value: help, dispose() {} } : null;
    } });
  }
  monaco.languages.registerSignatureHelpProvider?.('java', { signatureHelpTriggerCharacters: ['(', ','], provideSignatureHelp(model, position) {
    const help = signatureHelp('java', model.getValue().slice(0, model.getOffsetAt(position)));
    return help ? { value: help, dispose() {} } : null;
  } });
}

import { completionEnabled, readIdeSettings } from './shared/ide-settings.mjs';
import { monacoLanguageId } from './shared/editor-style.mjs';

const PYTHON_KEYWORDS = ['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'];
const C_KEYWORDS = ['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'int', 'long', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'unsigned', 'void', 'while'];
const CPP_KEYWORDS = [...C_KEYWORDS, 'bool', 'catch', 'class', 'constexpr', 'delete', 'false', 'friend', 'inline', 'namespace', 'new', 'nullptr', 'operator', 'override', 'private', 'protected', 'public', 'template', 'this', 'throw', 'true', 'try', 'typename', 'using', 'virtual'];
const CSHARP_KEYWORDS = ['bool', 'break', 'case', 'catch', 'class', 'const', 'continue', 'do', 'else', 'enum', 'false', 'finally', 'for', 'foreach', 'if', 'interface', 'namespace', 'new', 'null', 'private', 'protected', 'public', 'return', 'static', 'string', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'using', 'var', 'void', 'while'];
const SUGGEST_KEYWORDS = { python: PYTHON_KEYWORDS, c: C_KEYWORDS, cpp: CPP_KEYWORDS, csharp: CSHARP_KEYWORDS };
const item = (label, insertText, detail, kind, snippet = false) => ({ label, insertText, detail, kind, snippet });
const member = (name, args, detail) => item(`${name}(${args})`, args ? `${name}(\${1:${args.split(',')[0].trim()}})` : `${name}()`, detail, 'Method', Boolean(args));
const sig = (label, documentation, parameters = 1) => ({ label, documentation, parameters });

const MEMBERS = {
  python: [
    member('append', 'item', 'list · 맨 뒤에 추가'), member('extend', 'items', 'list · 여러 항목 추가'), member('pop', '', 'list/dict · 꺼내기'),
    member('sort', '', 'list · 정렬'), member('reverse', '', 'list · 순서 뒤집기'), member('insert', 'index', 'list · 끼워 넣기'),
    member('remove', 'item', 'list/set · 값 삭제'), member('clear', '', '비우기'), member('get', 'key', 'dict · 키로 조회'),
    member('keys', '', 'dict · 키 목록'), member('values', '', 'dict · 값 목록'), member('items', '', 'dict · 키와 값'),
    member('update', 'other', 'dict · 합치기'), member('add', 'item', 'set · 추가'), member('upper', '', 'str · 대문자'),
    member('lower', '', 'str · 소문자'), member('strip', '', 'str · 양쪽 공백 제거'), member('split', 'sep', 'str · 나누기'),
    member('replace', 'old', 'str · 바꾸기'), member('join', 'items', 'str · 이어 붙이기'), member('find', 'text', 'str · 위치'),
    member('startswith', 'prefix', 'str · 시작 확인'), member('endswith', 'suffix', 'str · 끝 확인'), member('isdigit', '', 'str · 숫자인지'),
    member('read', '', '파일 · 전체 읽기'), member('readline', '', '파일 · 한 줄'), member('write', 'text', '파일 · 쓰기'), member('close', '', '닫기')
  ],
  c: [
    member('size', '', '길이'), member('length', '', '길이'), member('push_back', 'value', 'vector · 뒤에 추가'), member('pop_back', '', 'vector · 마지막 삭제'),
    member('empty', '', '비었는지'), member('at', 'index', 'index 위치'), member('front', '', '첫 값'), member('back', '', '마지막 값'),
    member('clear', '', '비우기'), member('substr', 'pos', 'string · 부분 문자열'), member('find', 'text', 'string · 찾기'), member('c_str', '', 'string · C 문자열')
  ],
  csharp: [
    member('WriteLine', 'value', 'Console · 출력 후 줄바꿈'), member('Write', 'value', 'Console · 출력'), member('ReadLine', '', 'Console · 한 줄 입력'),
    member('ToString', '', '문자열로 변환'), item('Length', 'Length', '길이', 'Property'), member('Split', 'separator', 'string · 나누기'),
    member('Contains', 'value', '포함 여부'), member('Replace', 'oldValue', '바꾸기'), member('Trim', '', '양쪽 공백 제거'),
    member('Add', 'item', 'List · 추가'), member('Remove', 'item', 'List · 삭제'), item('Count', 'Count', '개수', 'Property'),
    member('Parse', 'text', '문자열을 값으로'), member('TryParse', 'text', '변환 시도')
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
    item('printf · 출력', 'printf("${1:%d}\\n", ${2:value});', '형식 출력', 'Snippet', true)
  ],
  cpp: [
    item('inc · iostream', '#include <iostream>', '표준 입출력', 'Snippet', true),
    item('main · 시작점', 'int main() {\n    ${0:return 0;}\n}', 'C++ 진입점', 'Snippet', true),
    item('cout · 출력', 'std::cout << ${1:value} << std::endl;', '표준 출력', 'Snippet', true),
    item('cin · 입력', 'std::cin >> ${1:value};', '표준 입력', 'Snippet', true),
    item('for · 반복', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n    $0\n}', 'for 반복', 'Snippet', true),
    item('if · 조건', 'if (${1:condition}) {\n    $0\n}', '조건문', 'Snippet', true)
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
  c: { printf: [sig('printf(format, ...)', '형식에 맞춰 출력합니다.')], scanf: [sig('scanf(format, ...)', '형식에 맞춰 입력받습니다.')], malloc: [sig('malloc(size)', '메모리를 할당합니다.')], strlen: [sig('strlen(text)', '문자열 길이')], strcmp: [sig('strcmp(a, b)', '문자열을 비교합니다.', 2)] },
  cpp: { printf: [sig('printf(format, ...)', '형식에 맞춰 출력합니다.')], getline: [sig('std::getline(stream, text)', '한 줄을 읽습니다.', 2)] },
  csharp: { WriteLine: [sig('Console.WriteLine(value)', '값을 출력하고 줄을 바꿉니다.')], Write: [sig('Console.Write(value)', '줄을 바꾸지 않고 출력합니다.')], ReadLine: [sig('Console.ReadLine()', '한 줄을 입력받습니다.', 0)], Parse: [sig('Parse(text)', '문자열을 값으로 바꿉니다.')], TryParse: [sig('TryParse(text, out result)', '바꾸기에 성공하면 true', 2)], Contains: [sig('Contains(value)', '포함 여부')], Split: [sig('Split(separator)', '문자열을 나눕니다.')], Replace: [sig('Replace(oldValue, newValue)', '문자열을 바꿉니다.', 2)] }
};
SIGNATURES.java = { println: [sig('println(value)', '값을 출력하고 줄을 바꿉니다.')], print: [sig('print(value)', '줄을 바꾸지 않고 출력합니다.')], printf: [sig('printf(format, value)', '형식에 맞춰 출력합니다.', 2)], parseInt: [sig('Integer.parseInt(text)', '문자열을 int로 바꿉니다.')], parseDouble: [sig('Double.parseDouble(text)', '문자열을 double로 바꿉니다.')], max: [sig('Math.max(a, b)', '더 큰 값', 2)], min: [sig('Math.min(a, b)', '더 작은 값', 2)], abs: [sig('Math.abs(value)', '절댓값')], pow: [sig('Math.pow(a, b)', '거듭제곱', 2)], sqrt: [sig('Math.sqrt(value)', '제곱근')], nextInt: [sig('nextInt()', '다음 정수를 읽습니다.', 0), sig('nextInt(bound)', '0 이상 bound 미만 난수')], nextLine: [sig('nextLine()', '한 줄을 읽습니다.', 0)], next: [sig('next()', '다음 단어를 읽습니다.', 0)], charAt: [sig('charAt(index)', '그 위치의 문자')], substring: [sig('substring(begin, end)', 'begin부터 end 전까지', 2)], equals: [sig('equals(other)', '내용이 같은지')], length: [sig('length()', '길이', 0)], size: [sig('size()', '요소 수', 0)], add: [sig('add(item)', '요소를 추가합니다.')], get: [sig('get(index)', '그 위치의 값')], put: [sig('put(key, value)', '키와 값을 저장합니다.', 2)] };

function options() { return readIdeSettings(); }
function allowed(language) {
  const settings = options();
  return completionEnabled(settings, language) ? settings.completionOptions : null;
}
export function assistSuggestions(language, beforeCaret) {
  const prefs = allowed(language);
  if (!prefs) return [];
  const line = String(beforeCaret).split(/\r?\n/).at(-1) || '';
  const dotted = line.match(/(?:\.|->)\s*([A-Za-z_]\w*)?$/);
  if (dotted) {
    const typed = (dotted[1] || '').toLowerCase();
    return (MEMBERS[language] || []).filter(entry => entry.label.toLowerCase().startsWith(typed));
  }
  const typed = (line.match(/([A-Za-z_]\w*)$/)?.[1] || '').toLowerCase();
  const keywords = prefs.keywords ? (SUGGEST_KEYWORDS[language] || []).map(name => item(name, name, '키워드', 'Keyword')) : [];
  const snippets = prefs.snippets ? (SNIPPETS[language] || []) : [];
  return [...snippets, ...keywords].filter(entry => entry.label.toLowerCase().startsWith(typed) || entry.insertText.toLowerCase().startsWith(typed));
}
export function callContext(beforeCaret) {
  const before = String(beforeCaret);
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const char = before[i];
    if (char === ')') depth++;
    else if (char === '(') {
      if (depth) { depth--; continue; }
      const name = before.slice(0, i).match(/([A-Za-z_]\w*)$/)?.[1];
      if (!name) return null;
      let argument = 0, nested = 0;
      for (let j = i + 1; j < before.length; j++) {
        const next = before[j];
        if (next === '(') nested++;
        else if (next === ')') nested = Math.max(0, nested - 1);
        else if (next === ',' && !nested) argument++;
      }
      return { name, argument };
    }
  }
  return null;
}
export function signatureHelp(language, beforeCaret) {
  const prefs = allowed(language);
  if (!prefs?.parameterHints) return null;
  const context = callContext(beforeCaret);
  const signatures = context && SIGNATURES[language]?.[context.name];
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

function toMonaco(monaco, entries, model, position) {
  const word = model.getWordUntilPosition(position);
  const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
  return entries.map((entry, index) => ({ label: entry.label, detail: entry.detail, kind: monaco.languages.CompletionItemKind[entry.kind] || monaco.languages.CompletionItemKind.Text,
    insertText: entry.insertText, insertTextRules: entry.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range, sortText: String(index).padStart(4, '0') }));
}
const registered = new WeakSet();
export function registerLanguageAssist(monaco) {
  if (!monaco?.languages || registered.has(monaco)) return;
  registered.add(monaco);
  for (const language of ['python', 'c', 'cpp', 'csharp']) {
    const id = monacoLanguageId(language);
    monaco.languages.registerCompletionItemProvider(id, { triggerCharacters: ['.', '>'], provideCompletionItems(model, position) {
      const before = model.getValue().slice(0, model.getOffsetAt(position));
      return { suggestions: toMonaco(monaco, assistSuggestions(language, before), model, position) };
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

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
    I('isEmpty()', 'isEmpty()', '빈 문자열 여부'),
    I('startsWith(prefix)', 'startsWith(${1:prefix})', '접두사 확인', 'Method', true),
    I('endsWith(suffix)', 'endsWith(${1:suffix})', '접미사 확인', 'Method', true),
    I('isBlank()', 'isBlank()', '공백만 있는지'),
    I('strip()', 'strip()', '앞뒤 공백 제거'),
    I('repeat(count)', 'repeat(${1:count})', '문자열 반복', 'Method', true),
    I('lastIndexOf(text)', 'lastIndexOf(${1:text})', '마지막 등장 위치', 'Method', true),
    I('compareTo(other)', 'compareTo(${1:other})', '사전식 비교', 'Method', true),
    I('toString()', 'toString()', '문자열 그대로')
  ],
  StringBuilder: [
    I('append(value)', 'append(${1:value})', '문자열 추가', 'Method', true),
    I('toString()', 'toString()', '문자열 반환'),
    I('length()', 'length()', '길이 반환'),
    I('reverse()', 'reverse()', '문자열 뒤집기'),
    I('insert(offset, value)', 'insert(${1:offset}, ${2:value})', '중간에 삽입', 'Method', true),
    I('delete(start, end)', 'delete(${1:start}, ${2:end})', '구간 삭제', 'Method', true),
    I('charAt(index)', 'charAt(${1:index})', '문자 가져오기', 'Method', true),
    I('setLength(length)', 'setLength(${1:length})', '길이 설정', 'Method', true)
  ],
  List: [
    I('add(item)', 'add(${1:item})', '요소 추가', 'Method', true),
    I('get(index)', 'get(${1:index})', '요소 가져오기', 'Method', true),
    I('set(index, item)', 'set(${1:index}, ${2:item})', '요소 변경', 'Method', true),
    I('remove(index)', 'remove(${1:index})', '요소 제거', 'Method', true),
    I('size()', 'size()', '요소 수'),
    I('isEmpty()', 'isEmpty()', '비어있는지 확인'),
    I('contains(item)', 'contains(${1:item})', '포함 여부', 'Method', true),
    I('indexOf(item)', 'indexOf(${1:item})', '처음 위치', 'Method', true),
    I('addAll(items)', 'addAll(${1:items})', '여러 요소 추가', 'Method', true),
    I('clear()', 'clear()', '모든 요소 삭제')
  ],
  Map: [
    I('put(key, value)', 'put(${1:key}, ${2:value})', '키와 값 저장', 'Method', true),
    I('get(key)', 'get(${1:key})', '키로 값 조회', 'Method', true),
    I('containsKey(key)', 'containsKey(${1:key})', '키 존재 여부', 'Method', true),
    I('remove(key)', 'remove(${1:key})', '키 삭제', 'Method', true),
    I('size()', 'size()', '요소 수'),
    I('keySet()', 'keySet()', '모든 키 반환'),
    I('values()', 'values()', '모든 값'),
    I('entrySet()', 'entrySet()', '키와 값 쌍'),
    I('containsValue(value)', 'containsValue(${1:value})', '값 존재 여부', 'Method', true),
    I('isEmpty()', 'isEmpty()', '비었는지 확인'),
    I('clear()', 'clear()', '모두 삭제')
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
  I('sysout · System.out.println', 'System.out.println(${1:value});', '표준 출력문', 'Snippet', true),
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
  DateTimeFormatter: 'java.time.format.DateTimeFormatter',
  JFrame: 'javax.swing.JFrame', JDialog: 'javax.swing.JDialog', JPanel: 'javax.swing.JPanel',
  JButton: 'javax.swing.JButton', JLabel: 'javax.swing.JLabel', JTextField: 'javax.swing.JTextField',
  JTextArea: 'javax.swing.JTextArea', JPasswordField: 'javax.swing.JPasswordField',
  JCheckBox: 'javax.swing.JCheckBox', JComboBox: 'javax.swing.JComboBox', JTable: 'javax.swing.JTable',
  JScrollPane: 'javax.swing.JScrollPane', JOptionPane: 'javax.swing.JOptionPane',
  BorderLayout: 'java.awt.BorderLayout', FlowLayout: 'java.awt.FlowLayout', GridLayout: 'java.awt.GridLayout',
  Color: 'java.awt.Color'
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
  LocalDate: [I('now()', 'now()', '오늘 날짜'), I('of(year, month, day)', 'of(${1:year}, ${2:month}, ${3:day})', '날짜 생성', 'Method', true), I('getYear()', 'getYear()', '연도'), I('getMonthValue()', 'getMonthValue()', '월'), I('getDayOfMonth()', 'getDayOfMonth()', '일'), I('plusDays(days)', 'plusDays(${1:days})', '날짜 더하기', 'Method', true)],
  Boolean: [I('parseBoolean(String s)', 'parseBoolean(${1:text})', '문자열을 boolean으로', 'Method', true), I('TRUE', 'TRUE', '참', 'Constant'), I('FALSE', 'FALSE', '거짓', 'Constant')],
  Files: [I('readString(Path path)', 'readString(${1:path})', '파일 전체를 문자열로', 'Method', true), I('readAllLines(Path path)', 'readAllLines(${1:path})', '한 줄씩 읽기', 'Method', true), I('writeString(Path path, String text)', 'writeString(${1:path}, ${2:text})', '문자열 쓰기', 'Method', true), I('exists(Path path)', 'exists(${1:path})', '파일 존재', 'Method', true)],
  Path: [I('getFileName()', 'getFileName()', '파일 이름'), I('getParent()', 'getParent()', '상위 경로'), I('resolve(other)', 'resolve(${1:other})', '경로 연결', 'Method', true), I('toAbsolutePath()', 'toAbsolutePath()', '절대 경로'), I('toString()', 'toString()', '경로 문자열')],
  InputStreamReader: [I('read()', 'read()', '문자 읽기'), I('close()', 'close()', '닫기')],
  Exception: [I('getMessage()', 'getMessage()', '예외 메시지'), I('printStackTrace()', 'printStackTrace()', '스택 출력')],
  LocalDateTime: [I('now()', 'now()', '현재 시각'), I('of(year, month, day, hour, minute)', 'of(${1:year}, ${2:month}, ${3:day}, ${4:hour}, ${5:minute})', '시각 생성', 'Method', true), I('toLocalDate()', 'toLocalDate()', '날짜만'), I('getHour()', 'getHour()', '시'), I('plusDays(days)', 'plusDays(${1:days})', '날짜 더하기', 'Method', true)],
  DateTimeFormatter: [I('ofPattern(pattern)', 'ofPattern("${1:yyyy-MM-dd}")', '형식 만들기', 'Method', true)]
});
MEMBER_CATALOG.HashSet = MEMBER_CATALOG.Set;
MEMBER_CATALOG.LinkedList = MEMBER_CATALOG.List;
MEMBER_CATALOG.Queue = [
  I('offer(item)', 'offer(${1:item})', '큐에 넣기', 'Method', true), I('poll()', 'poll()', '앞에서 꺼내기'), I('peek()', 'peek()', '앞에서 보기'),
  I('add(item)', 'add(${1:item})', '큐에 넣기', 'Method', true), I('remove()', 'remove()', '앞에서 제거'), I('size()', 'size()', '요소 수'), I('isEmpty()', 'isEmpty()', '비었는지 확인'), I('clear()', 'clear()', '모두 삭제')
];
MEMBER_CATALOG.Deque = [
  I('addFirst(item)', 'addFirst(${1:item})', '앞에 추가', 'Method', true), I('addLast(item)', 'addLast(${1:item})', '뒤에 추가', 'Method', true),
  I('removeFirst()', 'removeFirst()', '앞에서 제거'), I('removeLast()', 'removeLast()', '뒤에서 제거'),
  I('getFirst()', 'getFirst()', '첫 요소'), I('getLast()', 'getLast()', '마지막 요소'), I('poll()', 'poll()', '앞에서 꺼내기'), I('peek()', 'peek()', '앞에서 보기'),
  I('size()', 'size()', '요소 수'), I('isEmpty()', 'isEmpty()', '비었는지 확인')
];
MEMBER_CATALOG.ArrayDeque = MEMBER_CATALOG.Deque;

// Classroom Swing. Shared so JFrame, a subclass (`setVisible(true)`), and `frame.set…` all see the same methods.
const SWING_COMPONENT = [
  I('setVisible(boolean visible)', 'setVisible(${1:true})', '화면에 표시하거나 숨김', 'Method', true),
  I('setSize(int width, int height)', 'setSize(${1:width}, ${2:height})', '너비와 높이', 'Method', true),
  I('setLocation(int x, int y)', 'setLocation(${1:x}, ${2:y})', '위치', 'Method', true),
  I('setBounds(int x, int y, int width, int height)', 'setBounds(${1:x}, ${2:y}, ${3:width}, ${4:height})', '위치와 크기', 'Method', true),
  I('setEnabled(boolean enabled)', 'setEnabled(${1:true})', '사용 가능 여부', 'Method', true),
  I('setBackground(Color c)', 'setBackground(${1:color})', '배경색', 'Method', true),
  I('setForeground(Color c)', 'setForeground(${1:color})', '글자색', 'Method', true),
  I('getWidth()', 'getWidth()', '너비'),
  I('getHeight()', 'getHeight()', '높이'),
  I('setName(String name)', 'setName(${1:name})', '컴포넌트 이름', 'Method', true),
  I('getName()', 'getName()', '컴포넌트 이름')
];
const SWING_CONTAINER = [
  I('add(Component comp)', 'add(${1:component})', '컴포넌트 추가', 'Method', true),
  I('add(Component comp, Object constraints)', 'add(${1:component}, ${2:constraints})', '배치와 함께 추가', 'Method', true),
  I('setLayout(LayoutManager mgr)', 'setLayout(${1:layout})', '배치 관리자', 'Method', true),
  I('removeAll()', 'removeAll()', '자식 모두 제거')
];
const SWING_WINDOW = [
  I('pack()', 'pack()', '내용에 맞게 크기 조절'),
  I('dispose()', 'dispose()', '창을 닫고 자원을 해제'),
  I('setLocationRelativeTo(Component c)', 'setLocationRelativeTo(${1:null})', '기준 컴포넌트 가운데로', 'Method', true)
];
const TEXT_COMPONENT = [
  I('getText()', 'getText()', '텍스트'),
  I('setText(String text)', 'setText(${1:text})', '텍스트 설정', 'Method', true),
  I('setEditable(boolean editable)', 'setEditable(${1:true})', '편집 가능 여부', 'Method', true)
];
const JFRAME_CONSTANTS = [
  I('EXIT_ON_CLOSE', 'EXIT_ON_CLOSE', '닫으면 프로그램 종료', 'Constant'),
  I('DISPOSE_ON_CLOSE', 'DISPOSE_ON_CLOSE', '닫으면 창만 해제', 'Constant'),
  I('HIDE_ON_CLOSE', 'HIDE_ON_CLOSE', '닫으면 숨김', 'Constant'),
  I('DO_NOTHING_ON_CLOSE', 'DO_NOTHING_ON_CLOSE', '닫기 버튼을 무시', 'Constant')
];
const swing = (...groups) => groups.flat();
MEMBER_CATALOG.Component = SWING_COMPONENT;
MEMBER_CATALOG.JComponent = swing(SWING_COMPONENT);
MEMBER_CATALOG.Container = swing(SWING_COMPONENT, SWING_CONTAINER);
MEMBER_CATALOG.Window = swing(SWING_COMPONENT, SWING_CONTAINER, SWING_WINDOW);
MEMBER_CATALOG.JFrame = swing(SWING_COMPONENT, SWING_CONTAINER, SWING_WINDOW, JFRAME_CONSTANTS, [
  I('setTitle(String title)', 'setTitle(${1:title})', '제목', 'Method', true),
  I('setDefaultCloseOperation(int operation)', 'setDefaultCloseOperation(${1:EXIT_ON_CLOSE})', '닫기 동작', 'Method', true),
  I('setResizable(boolean resizable)', 'setResizable(${1:true})', '크기 변경 가능 여부', 'Method', true),
  I('getContentPane()', 'getContentPane()', '콘텐츠 영역'),
  I('setContentPane(Container pane)', 'setContentPane(${1:pane})', '콘텐츠 영역 교체', 'Method', true),
  I('setJMenuBar(JMenuBar menuBar)', 'setJMenuBar(${1:menuBar})', '메뉴 막대', 'Method', true)
]);
MEMBER_CATALOG.JDialog = MEMBER_CATALOG.JFrame;
MEMBER_CATALOG.JPanel = MEMBER_CATALOG.Container;
MEMBER_CATALOG.JScrollPane = swing(SWING_COMPONENT, SWING_CONTAINER);
MEMBER_CATALOG.JButton = swing(SWING_COMPONENT, [
  I('setText(String text)', 'setText(${1:text})', '버튼 글자', 'Method', true),
  I('getText()', 'getText()', '버튼 글자'),
  I('addActionListener(ActionListener l)', 'addActionListener(${1:listener})', '클릭 동작', 'Method', true),
  I('doClick()', 'doClick()', '클릭 실행')
]);
MEMBER_CATALOG.JLabel = swing(SWING_COMPONENT, [
  I('setText(String text)', 'setText(${1:text})', '글자', 'Method', true),
  I('getText()', 'getText()', '글자')
]);
MEMBER_CATALOG.JTextField = swing(SWING_COMPONENT, TEXT_COMPONENT, [
  I('addActionListener(ActionListener l)', 'addActionListener(${1:listener})', '엔터 동작', 'Method', true),
  I('setColumns(int columns)', 'setColumns(${1:columns})', '칸 수', 'Method', true)
]);
MEMBER_CATALOG.JTextArea = swing(SWING_COMPONENT, TEXT_COMPONENT, [
  I('append(String text)', 'append(${1:text})', '뒤에 이어 붙이기', 'Method', true),
  I('setLineWrap(boolean wrap)', 'setLineWrap(${1:true})', '줄 바꿈', 'Method', true)
]);
MEMBER_CATALOG.JPasswordField = MEMBER_CATALOG.JTextField;
MEMBER_CATALOG.JCheckBox = swing(SWING_COMPONENT, [
  I('isSelected()', 'isSelected()', '선택 여부'),
  I('setSelected(boolean selected)', 'setSelected(${1:true})', '선택 상태', 'Method', true),
  I('setText(String text)', 'setText(${1:text})', '글자', 'Method', true),
  I('getText()', 'getText()', '글자')
]);
MEMBER_CATALOG.JComboBox = swing(SWING_COMPONENT, [
  I('addItem(Object item)', 'addItem(${1:item})', '항목 추가', 'Method', true),
  I('getSelectedItem()', 'getSelectedItem()', '선택된 항목'),
  I('setSelectedItem(Object item)', 'setSelectedItem(${1:item})', '항목 선택', 'Method', true),
  I('getSelectedIndex()', 'getSelectedIndex()', '선택 번호')
]);
MEMBER_CATALOG.JTable = swing(SWING_COMPONENT, [
  I('getModel()', 'getModel()', '표 모델'),
  I('setModel(TableModel model)', 'setModel(${1:model})', '표 모델 설정', 'Method', true),
  I('getSelectedRow()', 'getSelectedRow()', '선택한 행')
]);
const SWING_STATIC = {
  JFrame: JFRAME_CONSTANTS,
  JDialog: JFRAME_CONSTANTS,
  JOptionPane: [
    I('showMessageDialog(Component parent, Object message)', 'showMessageDialog(${1:null}, ${2:message})', '알림 창', 'Method', true),
    I('showConfirmDialog(Component parent, Object message)', 'showConfirmDialog(${1:null}, ${2:message})', '예/아니오 창', 'Method', true),
    I('showInputDialog(Object message)', 'showInputDialog(${1:message})', '입력 창', 'Method', true)
  ],
  BorderLayout: ['NORTH', 'SOUTH', 'EAST', 'WEST', 'CENTER'].map(name => I(name, name, 'BorderLayout 위치', 'Constant'))
};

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
    if (parameterText[i] === ',' && !angle) { parts.push([start, parameterText.slice(start, i)]); start = i + 1; }
  }
  parts.push([start, parameterText.slice(start)]);
  return parts.map(([offset, part]) => {
    const cleaned = part.trim().replace(/\bfinal\s+/g, '').replace(/\.\.\./g, '[]');
    const m = cleaned.match(new RegExp(`^(${TYPE_TEXT})\\s+(${IDENT})$`));
    return m ? { type: normalizeType(m[1]), name: m[2], nameOffset: offset + part.lastIndexOf(m[2]) } : null;
  }).filter(Boolean);
}
export function extractSymbols(source, caret) {
  const { masked } = maskJava(source);
  const { ids, parents } = scopeData(masked);
  const activeScope = ids[Math.min(caret, masked.length)];
  const classes = new Map(), variables = new Map(), methods = new Map(), fields = new Map(), constructors = new Map();
  const classRe = /\b(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)\b([^\{;]*)\{/dg;
  let m;
  while ((m = classRe.exec(masked))) {
    const open = m.index + m[0].length - 1;
    const parent = m[3].match(/\bextends\s+([A-Za-z_$][\w$]*)/)?.[1] || '';
    classes.set(m[2], { name: m[2], kind: m[1], scope: ids[open + 1], position: m.index, open, parent, nameOffset: m.indices[2][0] });
  }
  const scopeClass = scope => [...classes.values()].find(c => c.scope === scope)?.name;
  // Parse method signatures, but ignore constructor calls and control-flow keywords.
  const methodRe = new RegExp(`\\b((?:(?:public|protected|private|static|final|synchronized|abstract|native|default)\\s+)*)((?:${TYPE_TEXT})|void)\\s+(${IDENT})\\s*\\(([^(){};]*)\\)\\s*(?:throws\\s+[\\w$.,\\s]+)?\\s*([{;])`, 'dg');
  const paramRanges = [];
  while ((m = methodRe.exec(masked))) {
    const [all, modifiers, returnType, name, params, terminator] = m;
    if (FORBIDDEN_TYPES.has(baseType(returnType)) && returnType !== 'void') continue;
    const declScope = ids[m.index];
    const method = { name, type: normalizeType(returnType), static: /\bstatic\b/.test(modifiers), owner: scopeClass(declScope), params: splitParams(params),
      scope: declScope, nameOffset: m.indices[3][0] };
    if (!methods.has(name)) methods.set(name, []);
    methods.get(name).push(method);
    if (terminator !== '{') continue;
    const open = m.index + all.length - 1;
    const begin = m.index + all.indexOf('(') + 1;
    paramRanges.push([begin, begin + params.length]);
    for (const p of method.params) variables.set(`${p.name}@${open}`, { ...p, nameOffset: begin + p.nameOffset, kind: 'Parameter', scope: ids[open + 1], position: open });
  }
  const ctorRe = /\b(?:(?:public|protected|private)\s+)?([A-Z][\w$]*)\s*\(([^(){};]*)\)\s*(?:throws\s+[\w$.,\s]+)?\s*\{/g;
  while ((m = ctorRe.exec(masked))) {
    const name = m[1], type = classes.get(name);
    if (!type) continue;
    const brace = m.index + m[0].length - 1;
    const params = splitParams(m[2]);
    const begin = m.index + m[0].indexOf('(') + 1;
    paramRanges.push([begin, begin + m[2].length]);
    if (type.open === brace) {
      if (type.kind !== 'record') continue;
      if (!fields.has(name)) fields.set(name, new Map());
      for (const p of params) {
        const entry = { type: p.type, name: p.name, scope: type.scope, position: brace, kind: 'Field', owner: name, nameOffset: begin + p.nameOffset };
        fields.get(name).set(p.name, entry);
        if (brace <= caret) variables.set(`${p.name}@record@${begin}`, entry);
      }
      continue;
    }
    if (/\bnew\s*$/.test(masked.slice(Math.max(0, m.index - 16), m.index))) continue;
    if (!constructors.has(name)) constructors.set(name, []);
    constructors.get(name).push({ params });
    for (const p of params) variables.set(`${p.name}@${brace}`, { ...p, nameOffset: begin + p.nameOffset, kind: 'Parameter', scope: ids[brace + 1], position: brace });
  }
  // Explicitly typed variables; includes method locals, fields, loop counters and arrays.
  const variableRe = new RegExp(`\\b(${TYPE_TEXT})\\s+(${IDENT})\\s*(?=[=;,:\\[\\)]|$)`, 'dg');
  while ((m = variableRe.exec(masked))) {
    const type = normalizeType(m[1]), name = m[2];
    if (FORBIDDEN_TYPES.has(baseType(type))) continue;
    if (paramRanges.some(([start, end]) => m.index >= start && m.index < end)) continue;
    if (JAVA_PRIMITIVES.has(name)) continue;
    const after = masked.slice(m.index + m[0].length);
    if (/^\s*\(/.test(after)) continue;
    const scope = ids[m.index];
    const owner = scopeClass(scope);
    const entry = { type, name, scope, position: m.index, kind: 'Variable', owner, nameOffset: m.indices[2][0] };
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
              { type, name: trailing[1], scope, position, kind: entry.kind, owner, nameOffset: position + trailing[0].indexOf(trailing[1]) });
          }
        }
      }
    }
  }
  // `var` inference for common classroom expressions, without claiming compiler-grade typing.
  const inferred = /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/dg;
  while ((m = inferred.exec(source))) {
    if (m.index > caret || maskJava(source.slice(0, m.index)).mode !== 'code') continue;
    const initializer = m[2].trim();
    const type = initializer.match(/^new\s+([\w$.]+(?:<[^>]+>)?(?:\[[^\]]*\])?)/)?.[1]?.replace(/\[[^\]]*\]/g, '[]')
      || (/^"/.test(initializer) ? 'String' : null)
      || (/^\d+L\b/i.test(initializer) ? 'long' : /^\d+(?:\.\d+)?[dDfF]?\b/.test(initializer) ? (initializer.includes('.') ? 'double' : 'int') : null);
    if (type) variables.set(`${m[1]}@${m.index}`, { type: normalizeType(type), name: m[1], kind: 'Variable', scope: ids[m.index], position: m.index,
      nameOffset: m.indices[1][0] });
  }
  const visible = new Map();
  for (const variable of [...variables.values()].sort((a, b) => a.position - b.position)) {
    if (inScope(variable.scope, activeScope, parents)) visible.set(variable.name, variable);
  }
  const currentClass = [...classes.values()].filter(c => inScope(c.scope, activeScope, parents)).at(-1)?.name;
  return { visible, variables, fields, methods, classes, constructors, currentClass, masked, activeScope, parents, ids };
}

const RETURN_TYPES = {
  System: { out: 'PrintStream', err: 'PrintStream', in: 'InputStream', currentTimeMillis: 'long', nanoTime: 'long' },
  PrintStream: { printf: 'PrintStream', append: 'PrintStream' },
  Scanner: { next: 'String', nextLine: 'String', nextInt: 'int', nextLong: 'long', nextDouble: 'double', hasNextInt: 'boolean' },
  String: { substring: 'String', trim: 'String', toUpperCase: 'String', toLowerCase: 'String', replace: 'String', split: 'String[]', charAt: 'char', length: 'int', isEmpty: 'boolean', isBlank: 'boolean', contains: 'boolean', indexOf: 'int', lastIndexOf: 'int', equals: 'boolean', startsWith: 'boolean', endsWith: 'boolean', strip: 'String', repeat: 'String', compareTo: 'int', toString: 'String' },
  StringBuilder: { append: 'StringBuilder', reverse: 'StringBuilder', insert: 'StringBuilder', delete: 'StringBuilder', toString: 'String', length: 'int', charAt: 'char' },
  List: { get: '$element', size: 'int', isEmpty: 'boolean', contains: 'boolean', iterator: 'Iterator', indexOf: 'int' },
  Map: { get: '$value', size: 'int', keySet: 'Set', containsKey: 'boolean' },
  Random: { nextInt: 'int', nextDouble: 'double', nextBoolean: 'boolean' },
  Math: { sqrt: 'double', pow: 'double', max: 'double', min: 'double', random: 'double', abs: 'double' },
  Integer: { parseInt: 'int', valueOf: 'Integer', toString: 'String' },
  Double: { parseDouble: 'double', valueOf: 'Double' },
  Array: { length: 'int' }
};
for (const alias of ['ArrayList', 'LinkedList']) RETURN_TYPES[alias] = RETURN_TYPES.List;
RETURN_TYPES.HashMap = RETURN_TYPES.Map;
RETURN_TYPES.Queue = { poll: '$element', peek: '$element', remove: '$element', size: 'int', isEmpty: 'boolean', offer: 'boolean' };
RETURN_TYPES.Deque = { poll: '$element', peek: '$element', getFirst: '$element', getLast: '$element', removeFirst: '$element', removeLast: '$element', size: 'int', isEmpty: 'boolean' };
RETURN_TYPES.ArrayDeque = RETURN_TYPES.Deque;
RETURN_TYPES.Optional = { get: '$element', orElse: '$element', isPresent: 'boolean', isEmpty: 'boolean' };
RETURN_TYPES.Files = { readString: 'String', readAllLines: 'List', writeString: 'Path', exists: 'boolean' };
RETURN_TYPES.Path = { getFileName: 'Path', getParent: 'Path', resolve: 'Path', toAbsolutePath: 'Path', toString: 'String' };
RETURN_TYPES.Exception = { getMessage: 'String', toString: 'String' };
RETURN_TYPES.LocalDateTime = { now: 'LocalDateTime', toLocalDate: 'LocalDate', plusDays: 'LocalDateTime', getHour: 'int' };

const STATIC_CATALOG_TYPES = new Set(['System', 'Math', 'Arrays', 'Collections', 'Integer', 'Double', 'Character', 'Boolean', 'Files', 'DateTimeFormatter']);
const STATIC_FACTORY = { LocalDate: /^(now|of)\(/, LocalDateTime: /^(now|of)\(/ };
const INSTANCE_CATALOG = {
  Integer: [I('intValue()', 'intValue()', 'int 값'), I('toString()', 'toString()', '문자열로 변환')],
  Double: [I('doubleValue()', 'doubleValue()', 'double 값'), I('toString()', 'toString()', '문자열로 변환')],
  Character: [I('charValue()', 'charValue()', 'char 값'), I('toString()', 'toString()', '문자열로 변환')],
  Boolean: [I('booleanValue()', 'booleanValue()', 'boolean 값'), I('toString()', 'toString()', '문자열로 변환')]
};
const OBJECT_METHODS = [
  I('equals(Object obj)', 'equals(${1:other})', '같은지 비교', 'Method', true),
  I('hashCode()', 'hashCode()', '해시 코드'),
  I('toString()', 'toString()', '문자열로 표현')
];
const methodItem = method => {
  const params = method.params.map(p => `${p.type} ${p.name}`).join(', ');
  const insert = method.params.map((p, index) => `\${${index + 1}:${p.name}}`).join(', ');
  return I(`${method.name}(${params})`, `${method.name}(${insert})`, `${method.type} 반환`, 'Method', method.params.length > 0);
};
const dedupe = items => {
  const seen = new Set();
  return items.filter(item => seen.has(item.label) ? false : (seen.add(item.label), true));
};
const withObject = items => {
  const names = new Set(items.map(item => item.label.split('(')[0]));
  return [...items, ...OBJECT_METHODS.filter(item => !names.has(item.label.split('(')[0]))];
};
function walkTypes(simple, symbols) {
  const names = [];
  const seen = new Set();
  for (let name = simple; name && !seen.has(name); name = symbols.classes.get(name)?.parent) {
    seen.add(name);
    names.push(name);
  }
  return names;
}
function catalogMembers(simple, isStatic) {
  if (!simple || JAVA_PRIMITIVES.has(simple)) return [];
  if (simple === 'String' && isStatic) return MEMBER_CATALOG.StringStatic;
  if (STATIC_CATALOG_TYPES.has(simple)) return isStatic ? (MEMBER_CATALOG[simple] || []) : (INSTANCE_CATALOG[simple] || []);
  if (STATIC_FACTORY[simple]) return (MEMBER_CATALOG[simple] || []).filter(item => isStatic === STATIC_FACTORY[simple].test(item.label));
  if (isStatic) return SWING_STATIC[simple] || [];
  return withObject(MEMBER_CATALOG[simple] || []);
}
function classMembers(simple, symbols, isStatic, seen = new Set()) {
  if (!simple || seen.has(simple)) return [];
  seen.add(simple);
  if (!symbols.classes.has(simple)) return catalogMembers(simple, isStatic);
  const items = [];
  if (!isStatic) for (const field of symbols.fields.get(simple)?.values() || []) items.push(I(field.name, field.name, `${field.type} 필드`, 'Field'));
  for (const group of symbols.methods.values()) for (const method of group) {
    if (method.owner === simple && (!isStatic || method.static)) items.push(methodItem(method));
  }
  const parent = symbols.classes.get(simple)?.parent;
  if (parent) items.push(...classMembers(parent, symbols, isStatic, seen));
  return dedupe(items);
}
function membersFor(type, symbols, isStatic = false) {
  if (isArray(type)) return isStatic ? [] : MEMBER_CATALOG.Array;
  const simple = baseType(type);
  if (symbols.classes.has(simple)) {
    const items = classMembers(simple, symbols, isStatic);
    return isStatic ? items : withObject(items);
  }
  return catalogMembers(simple, isStatic);
}
function resultType(type, member, symbols) {
  const simple = baseType(type);
  const own = walkTypes(simple, symbols).map(owner => symbols.methods.get(member)?.find(method => method.owner === owner)).find(Boolean);
  if (own) return own.type;
  const field = walkTypes(simple, symbols).map(owner => symbols.fields.get(owner)?.get(member)).find(Boolean);
  if (field) return field.type;
  let result = RETURN_TYPES[simple]?.[member];
  if (result === '$element') result = genericType(type) || 'Object';
  if (result === '$value') result = normalizeType(type).match(/<[^,>]+,([^>]+)>/)?.[1] || 'Object';
  if (result) return normalizeType(result);
  if (member === 'toString') return 'String';
  if (member === 'hashCode') return 'int';
  if (member === 'getMessage') return 'String';
  return '';
}
function tokenParts(token) {
  const matched = String(token).match(/^([A-Za-z_$][\w$]*)(\([^()]*\))?((?:\[[^\]]+\])*)$/);
  if (!matched) return null;
  return { name: matched[1], call: Boolean(matched[2]), indexes: (matched[3].match(/\[/g) || []).length };
}
function stripIndexes(type, indexes) {
  let next = normalizeType(type);
  for (let i = 0; i < indexes; i++) {
    if (!isArray(next)) return '';
    next = next.replace(/\[\]$/, '');
  }
  return next;
}
function typeOfChain(chain, symbols) {
  const tokens = chain.split(/\.(?![^()]*\))/).map(part => part.trim()).filter(Boolean);
  const first = tokenParts(tokens.shift() || '');
  if (!first) return null;
  let type = '', isStatic = false;
  if ((first.name === 'this' || first.name === 'super') && !first.call) {
    const current = symbols.classes.get(symbols.currentClass);
    type = first.name === 'super' ? (current?.parent || '') : (symbols.currentClass || '');
  } else if (!first.call && symbols.visible.has(first.name)) type = symbols.visible.get(first.name).type;
  else if (first.call) {
    const method = walkTypes(symbols.currentClass, symbols).map(owner => (symbols.methods.get(first.name) || []).find(item => item.owner === owner)).find(Boolean)
      || (symbols.methods.get(first.name) || []).find(item => !item.owner);
    type = method?.type || '';
  } else if (symbols.classes.has(first.name) || CLASS_NAMES.includes(first.name) || Object.hasOwn(AUTO_IMPORTS, first.name)) {
    type = first.name; isStatic = true;
  }
  type = stripIndexes(type, first.indexes);
  if (!type) return null;
  for (const raw of tokens) {
    const part = tokenParts(raw);
    if (!part) return null;
    const next = stripIndexes(resultType(type, part.name, symbols), part.indexes);
    if (!next) return null;
    type = next; isStatic = false;
  }
  return { type, isStatic };
}

const EXTRA_CLASSES = ['Set','HashSet','LinkedList','Queue','Deque','ArrayDeque','Iterator','Optional','BufferedReader','InputStreamReader','IOException','File','Path','Files','LocalDate','LocalDateTime','DateTimeFormatter','JFrame','JDialog','JPanel','JButton','JLabel','JTextField','JTextArea','JPasswordField','JCheckBox','JComboBox','JTable','JScrollPane','JOptionPane','BorderLayout','FlowLayout','GridLayout','Color'];
const IMPORT_PATHS = [...new Set(Object.values(AUTO_IMPORTS))];
const IMPORT_RE = /^\s*import\s+(?:static\s+)?([\w.$]*)$/;
const MEMBER_RE = /\b((?:[A-Za-z_$][\w$]*(?:\([^()]*\))?(?:\[[^\]]+\])*)(?:\.[A-Za-z_$][\w$]*(?:\([^()]*\))?(?:\[[^\]]+\])*)*)\.([A-Za-z_$][\w$]*)?$/;
const ctorItem = (className, paramsLabel, insertParams, detail) => ({
  ...I(`${className}(${paramsLabel})`, `${className}(${insertParams})`, detail, 'Constructor', insertParams.includes('${')),
  importClass: className
});
const CONSTRUCTORS = [
  ctorItem('Scanner', 'InputStream source', '${1:System.in}', '입력 스캐너'),
  ctorItem('Random', '', '', '난수 생성기'),
  ctorItem('ArrayList', '', '', '가변 리스트'),
  ctorItem('HashMap', '', '', '해시 맵'),
  ctorItem('HashSet', '', '', '해시 집합'),
  ctorItem('LinkedList', '', '', '연결 리스트'),
  ctorItem('ArrayDeque', '', '', '덱'),
  ctorItem('StringBuilder', '', '', '가변 문자열'),
  ctorItem('StringBuilder', 'String text', '${1:text}', '초기 문자열이 있는 빌더'),
  ctorItem('File', 'String path', '${1:path}', '파일 경로'),
  ctorItem('BufferedReader', 'Reader reader', '${1:reader}', '한 줄씩 읽기'),
  ctorItem('InputStreamReader', 'InputStream in', '${1:System.in}', '바이트를 문자로'),
  ctorItem('Exception', 'String message', '${1:message}', '예외'),
  ctorItem('IOException', 'String message', '${1:message}', '입출력 예외'),
  ctorItem('JFrame', '', '', '창'),
  ctorItem('JFrame', 'String title', '${1:title}', '제목이 있는 창'),
  ctorItem('JDialog', '', '', '대화 상자'),
  ctorItem('JPanel', '', '', '패널'),
  ctorItem('JButton', 'String text', '${1:text}', '버튼'),
  ctorItem('JLabel', 'String text', '${1:text}', '글자'),
  ctorItem('JTextField', '', '', '한 줄 입력'),
  ctorItem('JTextField', 'int columns', '${1:10}', '칸 수가 있는 입력'),
  ctorItem('JTextArea', '', '', '여러 줄 입력'),
  ctorItem('JPasswordField', '', '', '비밀번호 입력'),
  ctorItem('JCheckBox', 'String text', '${1:text}', '체크 상자'),
  ctorItem('JComboBox', '', '', '선택 목록'),
  ctorItem('JTable', '', '', '표'),
  ctorItem('JScrollPane', 'Component view', '${1:view}', '스크롤'),
  ctorItem('BorderLayout', '', '', '동서남북 배치'),
  ctorItem('FlowLayout', '', '', '흐름 배치'),
  ctorItem('GridLayout', 'int rows, int cols', '${1:rows}, ${2:cols}', '격자 배치')
];
function classItems(symbols) {
  return [...new Set([...CLASS_NAMES, ...EXTRA_CLASSES, ...symbols.classes.keys()])].map(name =>
    I(name, name, AUTO_IMPORTS[name] || (symbols.classes.has(name) ? '현재 파일에 선언된 클래스' : 'Java 클래스'), 'Class'));
}
function constructorItems(symbols) {
  const custom = new Set(symbols.classes.keys());
  const items = CONSTRUCTORS.filter(item => !custom.has(item.importClass));
  for (const [name, ctors] of symbols.constructors || []) {
    for (const ctor of ctors) {
      const params = ctor.params || [];
      const label = `${name}(${params.map(p => `${p.type} ${p.name}`).join(', ')})`;
      const insert = params.map((p, index) => `\${${index + 1}:${p.name}}`).join(', ');
      items.push({ ...I(label, `${name}(${insert})`, '생성자', 'Constructor', params.length > 0), importClass: AUTO_IMPORTS[name] ? name : '' });
    }
  }
  for (const name of symbols.classes.keys()) {
    if (symbols.constructors.has(name)) continue;
    items.push({ ...I(`${name}()`, `${name}()`, '기본 생성자', 'Constructor'), importClass: '' });
  }
  return items;
}
function filterPrefix(items, typed) {
  const seen = new Set();
  return items.filter(item => {
    if (typed && !item.label.toLowerCase().startsWith(typed.toLowerCase())) return false;
    const key = item.kind + ':' + item.label;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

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
  // Identifiers, dotted fields, array elements and simple method chains.
  const memberMatch = line.match(MEMBER_RE);
  if (memberMatch) {
    const chain = memberMatch[1], typed = memberMatch[2] || '';
    const resolved = typeOfChain(chain, symbols);
    if (!resolved) return [];
    return membersFor(resolved.type, symbols, resolved.isStatic)
      .filter(item => item.label.toLowerCase().startsWith(typed.toLowerCase()));
  }
  const fresh = line.match(/\bnew\s+([A-Za-z_$][\w$]*)$/);
  if (fresh) return filterPrefix([...constructorItems(symbols), ...classItems(symbols)], fresh[1]);
  const typed = line.match(/([A-Za-z_$][\w$]*)$/)?.[1] || '';
  const globalVariables = [...symbols.visible.values()].map(v => I(v.name, v.name, `${v.type} (${v.kind === 'Parameter' ? '매개변수' : v.kind === 'Field' ? '필드' : '변수'})`, v.kind === 'Parameter' ? 'Variable' : v.kind));
  const globalMethods = [...symbols.methods.values()].flat().filter(m => !m.owner || m.owner === symbols.currentClass).map(methodItem);
  // `class App extends JFrame { setVisible(true); }` has no receiver. Dot completion already walks the parent.
  const inherited = symbols.currentClass ? classMembers(symbols.currentClass, symbols, false) : [];
  const keywords = KEYWORDS.map(name => I(name, name, 'Java 키워드', 'Keyword'));
  return filterPrefix([...globalVariables, ...globalMethods, ...inherited, ...classItems(symbols), ...SNIPPETS, ...keywords], typed);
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
        const importName = item.importClass || (item.kind === 'Class' ? item.label : '');
        const extra = !inImport && importName ? autoImportTextEdit(source, importName) : null;
        const edits = extra ? [{ range: { startLineNumber: extra.afterLine + 1, endLineNumber: extra.afterLine + 1,
          startColumn: 1, endColumn: 1 }, text: extra.text }] : undefined;
        // The import line may be at the top; insert on the same new line, avoiding an overlap with the edit range.
        const rangeForItem = inImport ? { ...range, startColumn: Math.max(1, position.column - (beforeCaret.split(/\r?\n/).at(-1).match(/[\w.]*$/)?.[0]?.length || 0)) } : range;
        return { label: item.label, detail: item.detail, documentation: item.detail || undefined,
          kind: monaco.languages.CompletionItemKind[item.kind] || monaco.languages.CompletionItemKind.Text,
          insertText: item.insertText,
          insertTextRules: item.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
          range: rangeForItem, additionalTextEdits: edits, sortText: String(idx).padStart(4, '0') };
      });
      return { suggestions };
    }
  });
}

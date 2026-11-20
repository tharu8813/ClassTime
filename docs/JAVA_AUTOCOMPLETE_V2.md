# ClassTime Java 자동완성 v2 (오프라인)

## 해결한 문제

- `Scanner sc`처럼 선언한 변수 `sc` 자체가 추천 목록에 나타나지 않던 문제
- 매개변수/지역 변수/필드/직접 만든 메서드·클래스 누락
- `sc.`, `name.`, `numbers.`, `student.getName().` 등에서 타입에 맞는 후보 부족
- 일부 객체 인스턴스 메서드를 클래스의 정적 메서드로 잘못 추천
- `List<String>`와 `String[]` 같은 간단한 제네릭/배열 타입 분석 부족
- `int a, b`처럼 하나의 선언문에 여러 변수 사용 시 누락
- 주석/문자열 속 가짜 식별자 추천, 이미 끝난 블록의 변수 오추천
- Java 기본 패키지 import 편의 기능 부재

## 실제 구현

- 현재 열린 파일에서 선언된 변수/매개변수/클래스/필드/메서드를 자동으로 수집
- 중괄호 블록 범위 기준으로 지역 변수 노출 제한
- 스캐너, 문자열, 컬렉션, 배열, 사용자 정의 클래스 및 일부 연쇄 호출의 추천
- `var`의 `new`/문자열/숫자 리터럴 기반 간단한 타입 추론
- 기본 `java.util`, `java.io`, `java.time` 클래스 자동 import 및 import 경로 제안
- 기존 Monaco의 `Ctrl+Space`, `.` 자동 호출, Tab, 스니펫 등 유지
- 외부 서버/CDN/API/계정 없이 동작. 코드 실행 및 채점 로직 변경 없음

## 중요: 정식 Java IntelliSense 아님

코드 패턴을 분석하는 경량 분석기다. **완전한 Java 컴파일러 기반 의미 분석은 하지 않는다.**
정확한 오버로드/상속/인터페이스/제네릭 다중 중첩, 여러 파일 참조, 모든 JDK 클래스, 메서드 인수 타입 검사,
제어흐름 분석, 리팩터링/정의로 이동, 오류 밑줄 등의 고급 기능은 별도의 **JDT Language Server**를
프로그램 안에 오프라인으로 함께 배포하여 연결해야 한다. 현재 JDT LS는 포함되어 있지 않다.

## 패치 적용

1. ClassTime 프로그램 종료.
2. 패치의 `src/java-completion.mjs`와 `tests/java-completion.test.cjs`를 기존 프로젝트에 덮어쓰기.
3. 명령 프롬프트 / PowerShell에서 `npm.cmd test`, `npm.cmd start`.
4. 학생 모드에서 `Scanner sc = new Scanner(System.in);` 작성 후 `sc` 또는 `sc.`를 타이핑해 확인.
5. `Scanner` 자동 import는 클래스 이름 후보를 **추천 메뉴에서 선택**할 때 동작한다. 단순 직접 입력만으로는 import를 자동 생성하지 않는다.

## 검증

- Node.js 22 환경에서 프로젝트 전체 자동화 테스트 37개 통과.
- 실제 Windows/Electron GUI 상호작용, 설치 프로그램 배포 검증은 사용자의 PC에서 추가 확인 필요.

# ClassTime v0.1 Starter

오프라인 우선 Windows 코딩 교육 IDE의 **기능 검증용 초기 소스**입니다. 완성된 설치 프로그램이 아닙니다.

## 구현된 소스 범위

- 선생님 모드: 제목/문제/시작코드/공개 테스트 작성, `.classtime` JSON 수업 파일 생성
- 학생 모드: `.classtime` 파일 열기, 문제 읽기, Monaco Java 코드 편집, 코드 실행(F5), 입력/출력 보기
- Java 로컬 컴파일/실행, 테스트 자동 채점, 편집한 코드 자동 저장
- 학생 이름별 로컬 진행 상태 저장, 전체 재채점 후 `.classresult` 내보내기
- 선생님 모드에서 `.classresult` 불러와 결과/코드 보기
- 학생 앱 실행 중 인터넷 요청 차단, 외부 CDN 불사용

**현재 구현되지 않은 것:** Java 지능형 자동완성(JDT LS), 저장된 진도 파일 수동 내보내기, 오류 위치 정밀 표시, 코드 디버거, OS 수준 실행 격리, 정식 설치 패키지 제공, end-to-end GUI 검증, 결과 위·변조 방지.

## 개발 PC에서 실행

**개발 환경:** Node.js 22 이상, Java JDK 17 이상, npm 필요. 설치 단계에는 인터넷이 필요할 수 있습니다. 최종 학생용 배포판에는 의존성 및 JDK를 모두 포함하도록 설계합니다.

```powershell
npm install
npm test
npm start
```

`npm start`는 Vite를 로컬에서 빌드한 뒤 Electron 창을 엽니다. 서버나 회원가입이 필요하지 않습니다.

테스트용 수업 파일: `samples/Java_1교시.classtime`

## 학생용 완전 오프라인 설치 패키지를 만들려면

1. 개발 PC에서 `npm install`을 마칩니다.
2. 라이선스 조건을 확인한 재배포 가능 JDK의 **전체 폴더**를 `vendor/jdk/`에 복사합니다. Windows라면 `vendor/jdk/bin/java.exe`, `vendor/jdk/bin/javac.exe`가 있어야 합니다.
3. Windows 개발 PC에서 `npm run dist:win`을 실행합니다.
4. 만들어진 설치 파일을 네트워크가 끊긴 PC에서 테스트해야 완전 오프라인이라고 검증할 수 있습니다.

현재 코드에는 JDK 바이너리가 포함되지 않습니다. `dist:win`은 JDK 누락 시 중단하게 만들었습니다. `node_modules`와 외부 의존성도 zip에 들어있지 않습니다.

## 파일

- `.classtime`: 선생님 수업 JSON, 스키마 v1, 코드·테스트 포함
- `.classprogress`: 자동 저장되는 진도 JSON, Electron 사용자 데이터 폴더의 progress 디렉터리
- `.classresult`: 학생 코드와 채점 결과 JSON, 학생이 경로를 지정해 내보내기

기본적으로 출력 비교는 줄 끝 CRLF/공백에 조금 관대하며, 테스트 1개당 실행 제한 5초와 출력 상한 64KiB가 적용됩니다.

## 중요한 보안 주의

**이 소스를 학교 실습실에 그대로 배포하지 마세요.** 현재 실행기는 임시 폴더에서 별도 Java 프로세스를 실행하지만, 학생 코드가 시스템 파일·네트워크·하위 프로세스 등에 접근하는 것을 운영체제 수준에서 차단하지 못합니다. 5초 제한과 JVM 힙 제한은 샌드박스가 아닙니다. 실제 배포 전 Windows 격리 실행 설계 및 테스트가 반드시 필요합니다.

오프라인 파일에는 테스트와 점수가 노출되므로 고신뢰 시험 채점·부정행위 방지 용도로 사용하지 마세요.

상세 요구사항은 [docs/PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md)를 참조하세요.


## 2026-11-21 실행 오류 수정 안내

- Monaco 0.56+에서 변경된 지원 모듈 경로(`monaco-editor/editor`, Java 등록, editor worker)를 사용합니다.
- 개발 모드의 Java 컴파일러(`javac`)와 실행기(`java`)가 서로 다른 JDK에서 선택되지 않도록 같은 JDK의 `bin` 디렉터리를 우선 사용합니다.
- Java 테스트가 실패하면 종료 코드뿐 아니라 stderr/stdout도 테스트 결과에 출력합니다.
- PowerShell에서 `npm.ps1` 실행이 차단되면 `npm.cmd install`, `npm.cmd test`, `npm.cmd start`를 사용하세요.
- 기존 소스 폴더에 `src/main.js`, `core/java-runner.cjs`, `tests/java-runner.test.cjs` 3개 파일만 덮어써도 됩니다. 이 경우 이미 설치된 `node_modules`를 그대로 사용하세요.
- `npm audit fix --force`는 Electron/Vite 의존성의 주요 버전을 변경할 수 있으니 무턱대고 실행하지 마세요.

## 2026-11-21 기본 Java 자동완성 패치

- `src/java-completion.mjs`는 **완전 오프라인**에서 동작하는 기본 자동완성 목록을 등록합니다.
- `Sys` → `System`, `System.out.println`; `System.out.pr` → `print`/`println`/`printf`; `Math.sq` → `sqrt`.
- `Scanner sc` 및 `String name`과 같은 단순한 변수 선언을 찾아 관련 메서드 후보를 제안합니다.
- `sout`, `main`, `fori`, `if`, `while` 등 코드 조각(snippet)을 지원합니다.
- Ctrl+Space로 제안 요청, Tab으로 수락하도록 에디터 설정을 추가했습니다.
- 이 기능은 가벼운 **규칙 기반 자동완성**입니다. 모든 Java API, import 자동 삽입, 프로젝트 타입 분석, 실시간 컴파일 오류 진단 등 VS Code급 Java IntelliSense는 제공하지 않습니다. 향후 JDT Language Server 연동이 필요합니다.
- 코드 저장·실행·채점 로직은 변경하지 않았습니다.


## 2026-11-21 Java 자동완성 v2 보강

기존 `Scanner sc`에서 `sc` 자체가 제안되지 않던 현상을 수정했습니다. 변수·매개변수·필드·직접 만든 메서드,
기초 타입 추론과 연쇄 호출, 범위 제한, 자동 import 등을 추가했습니다. 테스트 37개가 통과했습니다.
자세한 지원 범위 및 한계는 [docs/JAVA_AUTOCOMPLETE_V2.md](docs/JAVA_AUTOCOMPLETE_V2.md)를 참고하세요.
**JDT LS 기반 전체 Java IntelliSense는 아직 구현되지 않았습니다.**

## 2026-11 patch: Korean grading and offline JDT LS bridge

- Windows Korean CP949 stdout/UTF-8 mismatches are corrected in
  `core/java-runner.cjs` with explicit Java output encodings and a CP949 fallback.
- The local JDT LS integration is **optional**: if JDT LS and Java 25+ aren't
  provided, the app keeps the built-in Java completion provider.
- See `docs/KOREAN_OUTPUT_ENCODING_FIX.md` and `docs/JDTLS_OFFLINE.md`.

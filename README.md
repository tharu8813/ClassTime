# ClassTime 0.2 | 두 개의 오프라인 코딩 교육 앱

ClassTime v0.2는 **학생용 ClassTime Student**와 **선생님용 ClassTime Teacher**를 별도의 실행 진입점으로 분리한 리워크입니다. 같은 오프라인 파일 규격으로 수업을 주고받지만, 선생님 앱에는 코드 실행 기능을 노출하지 않고 학생 앱에는 수업 제작 기능을 노출하지 않습니다.

> **상태: 개발용 미리보기.** 전체 GUI 흐름과 오프라인 Windows 설치 파일은 아직 검증하지 않았습니다. 다중 언어의 컴파일러·SDK 바이너리는 이 소스에 포함되어 있지 않습니다(앱 설정 › 실행 환경에서 설치). Windows에서 Java·Python·C# 학생 코드는 AppContainer 격리 안에서 실행되지만, C/C++는 아직 격리되지 않습니다.

v1.0 명세에 따른 단계별 개발을 시작했습니다. 교사용 **워크스페이스** 탭에서 수업·문제 계층을 생성하고 자동 저장·재열기·이력 복원을 사용할 수 있습니다. 새 `.classworkspace`는 로컬 작업 DB이며 기존 수업 제작·학생 배포와의 연결은 후속 단계입니다. 감사 결과와 완료/남은 범위는 [docs/REWORK_PROGRESS.md](docs/REWORK_PROGRESS.md)에 기록합니다.

## 제공 기능

| 앱 | 기능 |
|---|---|
| Student | 수업 열기, 자동 진도 복구, Monaco 편집기, F5 실행, Ctrl+Enter 채점, Ctrl+S 저장, 문제 이동, 힌트, 결과 `.classresult` 내보내기 |
| Teacher | 혼합 언어 수업 제작, 문제별 언어 선택, 테스트 케이스 편집, 기존 `.classtime` 수정, 제출 파일 일괄 열기, CSV 내보내기 |
| 공통 | 오프라인 파일 규격 v2, v1 Java 수업 호환, UTF-8 기반 출력 비교 및 Windows 한글 대응, 인터넷 호출 차단 |

지원 언어: **Java, Python, C, C++, C#**. Java는 기본 코드 자동완성과 선택적 로컬 JDT LS를 지원합니다. Python/C/C++/C#은 Monaco 문법 하이라이트와 기본 편집 기능을 제공하며 고급 언어 서버 통합은 후속 작업입니다.

## 개발 환경 실행 (Windows PowerShell)

Node.js와 npm을 설치한 뒤 프로젝트 폴더에서:

```powershell
npm.cmd install
npm.cmd test
npm.cmd run start:student
```

선생님 앱:

```powershell
npm.cmd run start:teacher
```

**최초 npm 설치에는 인터넷이 필요할 수 있지만, 실제 앱의 수업 진행/채점/제출에는 인터넷이 필요하지 않습니다.** 앱이 인터넷을 쓰는 경우는 하나뿐입니다. **앱 설정 › 실행 환경**에서 사용자가 "내려받기"를 누를 때이며, 이때도 고정된 공식 주소에서 해시를 검증하며 받습니다. 같은 화면에서 이 PC에 이미 있는 JDK·Python·.NET SDK를 ClassTime 전용 폴더로 복사해 쓸 수도 있습니다(인터넷 불필요, 시스템 설정 변경 없음). 자세한 내용은 [docs/RUNTIME_DESIGN.md](docs/RUNTIME_DESIGN.md)를 참고하세요.

| 언어 | 개발용 실행 도구 |
|---|---|
| Java | JDK (`java`, `javac`) |
| Python | Python 3 (`python` on Windows, `python3` on Linux) |
| C | GCC (`gcc`) |
| C++ | G++ (`g++`) |
| C# | .NET 8 SDK (`dotnet`) |

JDT LS는 `vendor/jdtls`와 Java 25+가 있어야 사용할 수 있습니다. 없어도 기본 Java 자동완성이 실행됩니다.

## 수업 및 제출 흐름

1. 선생님 앱에서 수업을 만들고 문제별로 언어·시작 코드·채점 테스트를 설정해 `.classtime`을 저장합니다.
2. 학생에게 USB/공유 폴더/파일 전송 등으로 수업 파일을 제공합니다.
3. 학생은 Student를 열고 이름을 입력한 뒤 `.classtime`을 엽니다. 지난 진도는 같은 수업 ID와 이름으로 자동 복구됩니다.
4. 각 문제에서 코드를 작성하고 실행/채점한 뒤 `.classresult`를 저장합니다.
5. 선생님은 여러 결과 파일을 선택해 채점 현황과 코드를 보고 CSV를 내보냅니다.

예제 수업: `samples/Java_1교시.classtime` (v1), `samples/ClassTime_5_languages.classtime` (v2).

## VS Code 디버깅

**[docs/VSCODE_DEBUGGING.md](docs/VSCODE_DEBUGGING.md)**에 시작 방법과 브레이크포인트 안내가 있습니다.

```powershell
npm.cmd run debug:student
# 또는
npm.cmd run debug:teacher
```

그다음 VS Code `실행 및 디버그`에서 `ClassTime: Main + Renderer 동시 연결`을 선택하세요. 메인 프로세스는 `localhost:9229`, Renderer는 `localhost:9222`에 연결합니다. `.vscode/tasks.json`에는 UI 빌드, 전체 테스트, 앱 디버깅 시작 작업을 넣었습니다. Electron 창에 개발자 도구도 함께 열립니다.

## Windows 설치 패키지

```powershell
npm.cmd run dist:teacher
npm.cmd run dist:student
```

학생용 패키징은 `vendor/jdk`, `vendor/python`, `vendor/mingw`, `vendor/dotnet`의 주요 실행 바이너리가 없으면 중단합니다. **바이너리 존재 확인은 완전한 오프라인 동작을 보증하지 않습니다.** SDK 전체·표준 라이브러리·런타임·라이선스 포함 여부, C# SDK의 오프라인 복원, JDT LS 버전 및 실행을 새 Windows VM에서 검증해야 합니다. 교사용은 컴파일러 번들 없이 패키징합니다.

출력 폴더: `release/student`, `release/teacher`.

## 구조

```
core/course-v2.cjs       공통 수업·제출 규격과 v1 호환
core/multi-runner.cjs    Java/Python/C/C++/C# 실행·채점
src/student.js           학생용 UI
src/teacher.js           선생님용 UI
src/shared/              공유 UI 유틸
src/workspace.css        공통 디자인 시스템
electron/role.cjs        두 앱의 역할 식별
electron/main.cjs        파일 I/O, 실행기, IPC 제한
config/electron-builder.cjs  역할별 독립 배포 설정
.vscode/                  VS Code 디버그·테스트 구성
```

## 중요한 안전 한계

- **Windows에서 Java·Python·C#은 격리 실행됩니다.** 실행마다 권한이 없는 AppContainer와 Job Object(메모리·프로세스 수·시간 제한)를 만들고, 작업 폴더와 툴체인 읽기만 허용하며, 네트워크와 앱의 환경 변수는 넘기지 않습니다. **C/C++와 Windows 외 OS는 아직 격리되지 않습니다.** 신뢰할 수 없는 코드를 그 환경에서 실행하지 마세요.
- 앱 자체의 HTTP(S) 연결을 차단하지만 **학생이 실행한 프로그램의 네트워크 접근까지 막는 것은 아닙니다.**
- `.classtime`에 포함된 비공개 테스트는 학생도 읽을 수 있고 `.classresult`는 변조 가능합니다. 부정행위 방지가 필요한 공식 시험용으로 사용하면 안 됩니다.
- JDT LS 고급 자동완성은 Java에만 선택적으로 연결됩니다. 다른 언어의 실시간 컴파일 진단/디버거는 후속 구현 범위입니다.
- 현재 통합 테스트는 OS 환경에 설치된 도구만 검증합니다. .NET SDK가 없는 환경에서는 C# 실행 테스트가 건너뛰어집니다.

기존 v0.1 파일은 삭제하거나 변경하지 않고, v2 수업을 추가 저장하는 방식으로 운영할 수 있습니다.

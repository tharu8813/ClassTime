# ClassTime | 오프라인 코딩 교육 앱

**ClassTime Editor**에서 수업을 만들고 배포하며 **ClassTime Student**에서 코드를 작성하고 제출합니다. 수업에는 `.classworkspace`, 제출에는 `.classresult`를 사용합니다.

> **상태: 개발용 미리보기.** 전체 GUI 흐름과 오프라인 Windows 설치 파일은 아직 검증하지 않았습니다. 다중 언어의 컴파일러·SDK 바이너리는 이 소스에 포함되어 있지 않습니다(앱 설정 › 실행 환경에서 설치). Windows에서 Java·Python·C# 학생 코드는 AppContainer 격리 안에서 실행되지만, C/C++는 아직 격리되지 않습니다.

교사용 **워크스페이스**에 수업·문제·공식 성적·저장 이력을 보관합니다. 학생용 배포본에는 공개 테스트를 담고 원본과 같은 워크스페이스 UUID를 기록합니다. 개발 진행은 [docs/REWORK_PROGRESS.md](docs/REWORK_PROGRESS.md)에 기록합니다.

## 제공 기능

| 앱 | 기능 |
|---|---|
| Student | 수업 열기, 자동 진도 복구, Monaco 편집기, F5 실행, Ctrl+Enter 채점, Ctrl+S 저장, 문제 이동, 힌트, 결과 `.classresult` 내보내기 |
| Teacher | 수업 제작·배포, 테스트 케이스 편집, 이전 수업 이관, 제출 일괄 등록·재채점, CSV 성적표 내보내기 |
| 공통 | 오프라인 수업·제출, 이전 수업 파일 가져오기, UTF-8 기반 출력 비교 및 Windows 한글 대응 |

초기 지원 언어는 **Java, Python, C#**입니다. Java는 기본 코드 자동완성과 선택적 로컬 JDT LS를 지원합니다. Python·C#은 Monaco 문법 하이라이트와 기본 편집 기능을 제공하며 고급 언어 서버 통합은 후속 작업입니다.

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

1. 교사 앱에서 `.classworkspace` 작업 원본에 문제·시작 코드·채점 기준을 설계합니다. **학생용 수업 배포**로 학생용 `.classworkspace` 파일을 저장해 전달합니다.
2. 학생 앱에서 **수업 가져오기**로 파일을 엽니다. 로그인 없이 코드를 작성하고 정답을 확인하며, 진도는 이 PC에 자동 저장됩니다.
3. 학생이 **제출 파일 저장**을 선택할 때 이름·반·번호를 확인하고 `.classresult`를 저장합니다.
4. 교사는 수업 작업 원본을 열고 **공식 성적 › 제출 파일 가져오기**로 해당 워크스페이스의 `.classresult`를 등록합니다. 공식 성적을 재채점하고 필요에 따라 CSV 성적표를 저장할 수 있습니다.

이전 `.classtime` 수업의 예시는 `samples/`에서 볼 수 있습니다. 학생 앱에서 가져오거나 교사 앱에서 이관할 수 있습니다.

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
- 학생용 `.classworkspace`에는 교사의 비공개 테스트가 빠집니다. 공식 성적은 학생 제출에 기록된 점수 대신 교사 원본 테스트로 계산합니다. 파일에 적힌 제출자 정보는 학생이 입력한 값입니다.
- JDT LS 고급 자동완성은 Java에만 선택적으로 연결됩니다. 다른 언어의 실시간 컴파일 진단/디버거는 후속 구현 범위입니다.
- 현재 통합 테스트는 OS 환경에 설치된 도구만 검증합니다. .NET SDK가 없는 환경에서는 C# 실행 테스트가 건너뛰어집니다.

# ClassTime 실행 런타임 재설계 — 대화형 실행 세션 + 격리 툴체인 관리자

**문서 상태:** 설계 초안 (2026-12-02)
**대상:** ClassTime Student / ClassTime Editor 공통 코어
**관련 문서:** `REWORK.MD`(v1.0 명세, 저장소에 없음) §3, §6, §13.1 · [REWORK_PROGRESS.md](archive/v1.0/REWORK_PROGRESS.md)

---

## 0. 요약

| 목표 | 현재 | 바꿀 구조 |
|---|---|---|
| 상용 IDE와 같은 실행 경험 | 실행마다 임시 폴더 생성 → 컴파일 → 표준 입력 일괄 전달 → 종료 후 출력 표시 | **실행 세션(RunSession)**: 영구 빌드 폴더, 증분 빌드, 실시간 출력, 대화형 표준 입력, 중지, 진단 마커 |
| 주력 언어 | v1.0 학생 앱은 Java만 격리 실행. Python/C#은 v0.2 경로(격리 없음) | **1등급: Java · Python · C#**, 2등급: C · C++ — 모두 같은 세션·격리 엔진 사용 |
| 런타임 준비 | 개발자가 `vendor/`에 수동 배치, PC에 설치된 도구를 PATH에서 탐색 | **툴체인 관리자(ToolchainManager)**: 감지 → 비슷한 버전 추천 → 앱 안에서 설치/가져오기 → 검증 → 앱 전용 저장소에 격리 |

핵심 원칙 세 가지:

1. **실행과 채점을 분리한다.** 실행은 대화형으로, 채점은 지금처럼 일괄·재현 가능 방식으로 처리한다. 두 경로는 같은 빌드 결과와 같은 툴체인을 공유한다.
2. **시스템을 건드리지 않는다.** PATH, 레지스트리, `JAVA_HOME`, 파일 연결, py 런처 등록을 하지 않는다. 앱 전용 폴더 하나에 설치하고, 그 폴더를 지우면 완전히 제거된다.
3. **네트워크는 "설치" 버튼에만 허용한다.** 학습·실행·채점은 계속 완전 오프라인으로 동작한다. 인터넷이 없는 학교 PC를 위해 USB로 옮길 수 있는 오프라인 팩을 제공한다.

---

## 1. 언어 등급

| 등급 | 언어 | 제공 범위 |
|---|---|---|
| **1등급** | Java, Python, C# | 대화형 실행 세션, 증분 빌드, 진단 → 편집기 마커, 격리 실행, 콘솔·메서드 채점, 앱 내 자동 설치, (후속) 언어 서버·디버거 |
| 2등급 | C, C++ | 대화형 실행 세션, 진단 마커, 격리 실행, 콘솔 채점, 앱 내 설치. 언어 서버·디버거는 계획하지 않음 |

`core/course-v2.cjs`의 `LANGUAGES`에 `tier` 필드를 추가하고, UI는 2등급 언어에 "기본 지원" 배지를 표시한다.

> 현재 차이: v1.0 학생 앱(`electron/learning-ipc.cjs`)은 `runJava/judgeJava`만 사용한다. Python/C#은 v0.2 `core/multi-runner.cjs`에만 있고 격리되지 않는다. 이 설계는 두 경로를 하나의 엔진으로 합치고, `multi-runner.cjs`는 v0.2 호환용 얇은 어댑터로 축소한다.

---

## 2. 전체 구조

```
Renderer (Monaco + 콘솔 패널)
   │  run:start / run:input / run:eof / run:stop      (invoke)
   │  run:event  {runId, seq, type, data}               (main → renderer 이벤트)
   ▼
Main process
   ├─ RunSessionManager ──┬─ BuildCache        (영구 빌드 폴더, 소스 해시, 증분 빌드)
   │                      ├─ LanguageAdapter   (java / python / csharp / c / cpp)
   │                      └─ ProcessHost       (격리 도우미 실행, 파이프 중계, 제한)
   ├─ JudgeEngine         (일괄 채점: BuildCache + LanguageAdapter + ProcessHost 재사용)
   └─ ToolchainManager ───┬─ Catalog           (고정 버전·URL·SHA-256 목록)
                          ├─ Detector          (PC에 설치된 런타임 감지)
                          ├─ Installer         (다운로드·시스템 복사·오프라인 팩 → 검증 → 등록)
                          └─ Store             (%LOCALAPPDATA%\ClassTime\toolchains)
   ▼
ClassTimeSandbox.exe (AppContainer + Job Object)
   └─ 학생 프로그램 (stdin/stdout/stderr 파이프 상속)
```

새 모듈 배치:

```
core/runtime/
  run-session.cjs         RunSession 상태 기계, 이벤트 버퍼링
  build-cache.cjs         문제별 영구 빌드 폴더, 해시 기반 증분 빌드
  process-host.cjs        windows-sandbox.cjs 확장(대화형 모드)
  diagnostics.cjs         컴파일러 출력 → {file, line, column, severity, message}
  adapters/java.cjs  python.cjs  csharp.cjs  c.cjs  cpp.cjs
  shims/                  출력 즉시 표시용 런처 소스(Java/C) — §3.4
core/toolchain/
  catalog.json  catalog.cjs  detector.cjs  installer.cjs  store.cjs  pack.cjs
```

---

## 3. 대화형 실행 세션 (RunSession)

### 3.1 상태 기계

```
idle ──start──▶ building ──ok──▶ running ──exit/kill──▶ finished
                   │                │
                   └──fail──▶ build-failed (진단 표시)
running 중 start ⇒ 기존 세션 stop 후 새 세션 시작 (IDE의 "다시 실행"과 동일)
```

- 학생 1명당 실행 세션은 동시에 1개(현재 `execution` 단일 슬롯 유지). 채점 중에는 실행 세션을 시작하지 않는다.
- 문제·프로필·수업을 전환하면 실행 중인 세션을 먼저 중지한다. 현재 `requireIdle()` 정책과 같다.

### 3.2 IPC 계약

| 채널 | 방향 | 내용 |
|---|---|---|
| `run:start` | invoke | `{problemId, config: {mainClass?, args?: string[], stdinFile?: boolean}}` → `{runId}` |
| `run:input` | invoke | `{runId, text}` — 콘솔에서 Enter를 누를 때마다 `text + "\n"` 전송 |
| `run:eof` | invoke | `{runId}` — Ctrl+Z / Ctrl+D 입력 시 stdin 닫기 |
| `run:stop` | invoke | `{runId}` — Job Object 전체 종료 |
| `run:event` | main → renderer | `{runId, seq, type, data}` |

`run:event`의 `type`: `build-start`, `build-output`, `diagnostics`, `started`, `stdout`, `stderr`, `exit`(`{exitCode, reason: 'normal'|'stopped'|'cpu-limit'|'memory-limit'|'idle-timeout'|'output-limit'}`).

- 출력은 16ms 단위로 묶어 보낸다. `seq`로 순서를 보장하고 중복을 걸러낸다.
- preload에 `onRunEvent(callback)`을 추가한다. 기존 `onJavaDiagnostics`와 같은 방식이다.
- 런타임 이벤트에 오는 `runId`가 현재 세션과 다르면 렌더러에서 버린다. 이전 실행의 늦은 출력이 섞이지 않게 하기 위해서이다.

### 3.3 실행 제한: 벽시계 시간 대신 CPU 시간

대화형 프로그램은 입력을 기다리는 동안 시간이 흐르므로 현재의 "5초 벽시계 제한"을 쓸 수 없다.

| 제한 | 대화형 실행 | 채점 (변경 없음) |
|---|---|---|
| CPU 시간 | 10초 (문제 설정으로 조정) — Job Object `JOB_OBJECT_LIMIT_JOB_TIME` | 문제 `timeLimitMs` (벽시계) |
| 유휴 시간 | 출력·입력이 없는 상태 30분 → 자동 종료 | 해당 없음 |
| 메모리 | 문제 `memoryMb` + 런타임 여유분 (현재 방식) | 동일 |
| 프로세스 수 | 16 (현재 값) | 동일 |
| 출력 | 화면 버퍼 1MiB 링 버퍼. 초과분은 앞에서부터 잘라내고 "출력 일부 생략" 표시. 1초당 4MiB 이상 계속 출력하면 `output-limit`으로 종료 | 64KiB (현재 값) |

`native/ClassTimeSandbox.cs` 변경:
- 요청 JSON에 `mode: "interactive" | "batch"`와 `cpuTimeMs`를 추가한다. interactive 모드에서는 `limits.basic.flags |= 0x4`로 설정하고, `jobTime = cpuTimeMs × 10000`(100ns 단위)를 넣는다. 벽시계 마감은 유휴 시간 감시로 바꾼다.
- 종료 이유(`JOB_OBJECT_MSG_END_OF_JOB_TIME`, 메모리 초과)를 구분해 `status.json`에 기록한다. 메모리 초과는 Job 알림 포트로 받거나 종료 코드로 추정한다.
- stdin/stdout/stderr 전달은 **이미 지원된다.** 도우미가 자신의 표준 핸들(Node가 만든 파이프)을 자식에게 그대로 상속하기 때문이다. Node 쪽에서 `stdin.end()`를 바로 호출하지 않고 열어 두기만 하면 대화형 실행이 된다.

### 3.4 "입력 대기 전에 프롬프트가 보이는" 문제 (버퍼링)

stdout이 파이프로 연결되면 대부분의 런타임이 출력을 블록 단위로 모은다. 그러면 `print("이름: ")` 다음에 입력을 기다리는 프로그램에서 프롬프트가 화면에 나타나지 않는다. 상용 IDE의 콘솔처럼 보이게 하려면 언어별 처리가 필요하다.

| 언어 | 처리 |
|---|---|
| Python | `-u`(버퍼링 없음) + `-I -X utf8 -B`. `input()`은 원래 출력을 먼저 비운다. |
| Java | 내부 런처 `classtime.internal.Launcher`를 메인으로 실행한다. 런처는 ① `System.in`을 감싸 `read()` 직전에 `System.out/err.flush()`를 호출하고 ② 30ms마다 출력을 비우는 데몬 스레드를 띄운 뒤 ③ 학생의 `main(String[])`을 리플렉션으로 호출한다. `classtime.internal` 패키지는 이미 학생 코드에서 금지되어 있다(`java-engine.cjs`). 런처는 `MethodCheck`와 같은 방식으로 컴파일한다. |
| C# | .NET의 `Console.Out`은 기본적으로 `AutoFlush = true`이므로 추가 처리가 필요 없다. 기존 `Utf8Console` 모듈 초기화기를 유지한다. |
| C / C++ | `-include classtime_console.h`로 `__attribute__((constructor))` 함수를 주입해 `setvbuf(stdout, NULL, _IONBF, 0)`을 호출한다. Windows CRT는 `_IOLBF`를 지원하지 않으므로 `_IONBF`를 쓴다. |

채점에는 이 런처나 shim을 쓰지 않는다. 채점 결과가 바뀌지 않게 하기 위해서이다. 단, Java는 메인 클래스를 찾는 방식이 같아야 하므로 런처의 "메인 찾기" 로직을 채점용 실행과 공유한다.

### 3.5 영구 빌드 폴더와 증분 빌드 (BuildCache)

```
%LOCALAPPDATA%\ClassTime\builds\<profileId>\<problemId>\
  src\          학습 DB의 현재 코드를 실행 직전에 내보낸 사본 (DB가 원본)
  out\          컴파일 결과물 (.class / .dll / .exe / __pycache__ 없음)
  build.json    {sourceHash, toolchainId, settingsHash, ok, diagnostics}
```

- 학습 DB(SQLite)가 계속 원본이다. 빌드 폴더는 언제든 지워도 되는 캐시이다.
- `sourceHash + toolchainId + settingsHash`가 같으면 컴파일을 건너뛰고 바로 실행한다. 다시 실행할 때 상용 IDE처럼 즉시 시작된다.
- Java: `javac`를 바뀐 파일 기준으로 다시 실행하지 않고, 해시가 다르면 문제 단위로 전체를 다시 컴파일한다. 문제당 파일 수가 적어서 충분하다.
- 빌드 폴더는 실행할 때마다 AppContainer SID에 쓰기 권한을 주고, 끝나면 회수한다. 현재 임시 폴더에 쓰는 방식과 같다.
- 프로필 삭제나 수업 제거 시 함께 삭제한다. 앱 설정의 "저장 공간"에 캐시 크기와 "비우기" 버튼을 둔다.

### 3.6 언어 어댑터 계약

```js
// core/runtime/adapters/<lang>.cjs
module.exports = {
  id: 'python', tier: 1,
  requires: { toolchain: 'python', version: '>=3.10' },
  sourceLayout(problem) {},                 // 파일 목록 → src\ 배치 규칙
  async build(ctx) {},                      // → {ok, diagnostics[], output}
  launch(ctx, { interactive, mainClass, args }) {}, // → {binary, args, env}
  parseDiagnostics(stderr) {},              // 컴파일러별 정규식
  judgeHarness: { console: true, method: true }
};
```

| 언어 | 빌드 | 실행 | 진단 형식 |
|---|---|---|---|
| Java | `javac --release N -proc:none -encoding UTF-8` | `java -Xmx… -cp out classtime.internal.Launcher <Main>` | `File.java:12: error: …` |
| Python | `python -I -X utf8 -m py_compile`로 문법만 검사 (선택) | `python -I -u -X utf8 -B src\main.py` | `File "main.py", line 3` + `SyntaxError` / 런타임 트레이스백 |
| C# | **Roslyn `csc.dll` 직접 호출** (아래 참고) | `dotnet exec --runtimeconfig out\app.runtimeconfig.json out\app.dll` | `Program.cs(3,5): error CS1002: …` |
| C | `gcc -std=c17 -O0 -g -include classtime_console.h` | `out\program.exe` | `main.c:3:5: error: …` |
| C++ | `g++ -std=c++17 …` | 동일 | 동일 |

**C# 빌드 결정:** 현재는 `dotnet build`(MSBuild)를 쓴다. 이 방식은 학생 PC에서 3~6초가 걸리고, AppContainer 안에서는 MSBuild 노드 재사용·명명된 파이프 때문에 불안정할 수 있다. SDK에 포함된 `sdk\<ver>\Roslyn\bincore\csc.dll`을 `dotnet`으로 직접 실행하고, `packs\Microsoft.NETCore.App.Ref\<ver>\ref\net<N>\*.dll`을 참조로 넘긴 뒤 `runtimeconfig.json`을 직접 쓰면 보통 1초대로 줄어든다. 교사가 NuGet 패키지가 필요한 문제를 만드는 경우만 MSBuild 경로를 쓴다(v1.0에서는 지원하지 않음).

> **.NET 버전:** 코드가 `net8.0`으로 고정되어 있다(`core/multi-runner.cjs:95`). .NET 8 LTS는 2026년 11월에 지원이 끝났으므로 기본값을 **.NET 10 LTS**로 올리고, 대상 프레임워크는 설치된 툴체인에서 읽어 온다.

### 3.7 학생 화면 변경

- 하단 패널 **콘솔** 탭을 터미널 형태로 바꾼다. 출력 영역 끝에 입력 줄을 두고, Enter를 누르면 `run:input`을 보내며 입력한 내용을 그대로 표시한다. 기존 "표준 입력" 텍스트 영역은 **실행 구성 → 입력 파일에서 읽기** 옵션으로 옮긴다. 테스트 데이터를 반복해서 넣을 때 쓴다.
- stderr는 빨간색으로 표시한다. 진단은 Monaco 마커와 **진단** 탭에 표시하고, 클릭하면 해당 줄로 이동한다.
- 툴바/단축키: `F5` 실행, `Ctrl+F5` 다시 빌드 후 실행, `Shift+F5` 중지, `Ctrl+Enter` 채점(기존). 상태 표시줄에 `빌드 중… / 실행 중 (입력 대기) / 종료 코드 0 · 0.42초 CPU`를 표시한다.
- **실행 구성:** Java는 메인 클래스 선택(여러 파일 문제), 모든 언어에서 프로그램 인자와 입력 파일 옵션을 제공한다. 교사가 문제 설정에서 기본값을 정하고, 학생 개인 설정으로는 바꿀 수 없는 항목을 표시한다(Q31 정책 분리).

### 3.8 터미널 모드 (후속, 선택)

파이프 방식은 `isatty() == false`이고 ANSI 색상과 Ctrl+C 신호가 없다. 완전한 터미널이 필요하면 2단계로 도우미가 **ConPTY**(`CreatePseudoConsole` + `PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE`)를 만들어 자식에 연결하고, 렌더러는 xterm.js로 그린다. ConPTY와 AppContainer를 함께 쓰는 조합은 검증된 사례가 적으므로 **기술 검증(스파이크)을 먼저 한다.** 채점은 항상 파이프 방식을 유지한다.

---

## 4. 툴체인 관리자 (ToolchainManager)

### 4.1 사용자 흐름

```
수업 열기 → 문제의 언어가 필요로 하는 툴체인 확인
  ├─ 앱 저장소에 준비됨 ─────────────────────────────▶ 바로 사용
  └─ 없음 → "Python 실행 환경이 필요합니다" 대화상자
        PC 감지 결과: Python 3.12.7 (C:\Users\...\Python312)
        추천: Python 3.12.x (ClassTime 전용, 약 45MB)
        [PC의 Python 복사해서 쓰기 (인터넷 불필요)]
        [공식 배포본 내려받기 (인터넷 필요)]
        [오프라인 팩 파일에서 설치…]
        → 진행률 → 검증(해시 + 'Hello' 실행) → 완료
```

앱 설정 → **실행 환경** 페이지에서 언어별 카드로 상태, 버전, 출처, 디스크 사용량, [설치] [가져오기] [검사] [제거] [기본값으로 지정]을 제공한다. 교사 앱도 같은 관리자를 쓴다. 미리보기와 재채점에서 코드를 실행하기 때문이다.

### 4.2 "현재 PC와 비슷한 버전" 고르기 (Detector + Catalog)

**Detector**는 시스템을 읽기만 하고 바꾸지 않는다.

| 언어 | 감지 위치 |
|---|---|
| Java | `PATH`의 `java/javac`, `JAVA_HOME`, 레지스트리 `HKLM\SOFTWARE\JavaSoft\JDK`, `HKLM\SOFTWARE\Eclipse Adoptium`, `…\Microsoft\JDK`, 각 JDK의 `release` 파일 |
| Python | `py -0p`, 레지스트리 `HKCU/HKLM\SOFTWARE\Python\PythonCore\*\InstallPath`, `PATH`(`WindowsApps` 스텁 제외) |
| C# | `dotnet --list-sdks`, `%ProgramFiles%\dotnet\sdk\*` |
| C/C++ | `PATH`의 `gcc/g++`, 흔히 쓰는 MSYS2·WinLibs 경로 |

감지 결과는 `{language, version, vendor, root, arch, complete}`이다. `complete`는 필수 파일을 검사한 결과이다(예: JDK에 `javac.exe`가 있는지, Python에 `Lib\encodings`가 있는지).

**추천 규칙:**
1. PC에 설치된 버전이 있으면 **같은 메이저.마이너 계열**을 카탈로그에서 고른다(Java 21 → Temurin 21, Python 3.12 → 3.12 최신 패치, .NET SDK 8 → 카탈로그에 8이 없으면 10으로 올리고 사유 표시).
2. 문제가 요구하는 버전(`requires`, 예: Java `--release 17`)을 만족해야 한다.
3. 둘 다 없으면 카탈로그 기본값(LTS)을 쓴다: **Java 25 (Temurin), Python 3.13, .NET 10 SDK, WinLibs GCC 최신 안정판.**

**Catalog** (`core/toolchain/catalog.json`)는 앱과 함께 배포되는 **고정 목록**이다. 임의 URL은 받지 않는다. 기존 `config/java-runtime.json` 형식을 확장한다.

```json
{
  "id": "python-3.13.x-win-x64",
  "language": "python", "version": "3.13.x", "tier": 1,
  "source": { "kind": "nuget", "url": "https://api.nuget.org/v3-flatcontainer/python/3.13.x/python.3.13.x.nupkg",
              "sha256": "…", "size": 0, "subdir": "tools" },
  "license": "PSF-2.0",
  "layout": ["python.exe", "Lib/encodings/__init__.py"],
  "smoke": { "code": "print('ok')", "expect": "ok" }
}
```

| 언어 | 공식 출처 (설치 프로그램 없이 압축 해제만으로 동작) |
|---|---|
| Java | Eclipse Temurin JDK ZIP (현재 `fetch-java-runtime.cjs` 방식 그대로) |
| Python | python.org가 CI용으로 배포하는 NuGet `python` 패키지(`tools\` 폴더 = 전체 표준 라이브러리, pip·venv 포함). 대안: embeddable ZIP(더 작지만 pip/venv 없음) |
| C# | Microsoft .NET SDK Windows x64 ZIP (xcopy 배포 지원) |
| C/C++ | WinLibs MinGW-w64 (UCRT) 단독 ZIP |

URL은 위 출처의 정확한 파일 주소로 고정하고, SHA-256은 빌드할 때 검증해서 카탈로그에 기록한다. 카탈로그 갱신은 앱 업데이트로만 한다.

> **알려진 제약 — Python `turtle`/`tkinter`:** NuGet 패키지와 embeddable ZIP에는 Tcl/Tk가 없다. 수업에서 `turtle`을 쓰면 "PC의 Python 복사" 경로(전체 설치본에는 Tk가 있음)를 쓰거나, 후속 단계에서 Tcl/Tk를 별도 카탈로그 항목으로 추가해야 한다. 이는 GUI 창을 AppContainer에서 띄우는 문제와 함께 다룰 **열린 결정 사항**이다(§7).

### 4.3 설치 경로 4가지 (Installer)

| 우선순위 | 경로 | 인터넷 | 설명 |
|---|---|---|---|
| 1 | **번들** | 불필요 | 설치 파일 `resources\toolchains\`에 포함된 항목. 첫 실행 때 저장소에 등록만 하고 복사하지 않는다(읽기 전용 위치). |
| 2 | **PC에서 가져오기** | 불필요 | 감지한 설치본을 저장소로 **복사**한다(현재 `sandboxJdk`의 복사 방식 확장). 원본은 바꾸지 않는다. 링크·정션은 건너뛴다. 복사 후 `layout` 검사와 smoke 실행을 한다. |
| 3 | **오프라인 팩** (`.ctpack`) | 불필요 | 앱 설정 › 실행 환경에서 만든 파일. 공식 배포본은 원본 압축 파일을 넣어 앱 카탈로그 해시로 확인하고, PC에서 복사한 실행 환경은 tar.gz + 파일별 SHA-256(출처 확인 불가 → 따로 확인). 팩 하나는 4GiB 미만. 자세한 내용은 아래 "R6 구현 메모". |
| 4 | **공식 배포본 다운로드** | 필요 | 카탈로그 URL만 사용. 이어받기 지원. 크기 상한은 카탈로그 `size`의 1.1배. SHA-256이 다르면 폐기한다. |

모든 경로의 공통 단계:

```
staging 폴더(같은 볼륨) ─▶ 압축 해제(경로 검사: 절대경로·'..'·':'·링크 금지)
 ─▶ layout 검사 ─▶ 사후 처리(언어별) ─▶ 격리 실행으로 smoke 테스트
 ─▶ toolchain.json 기록 ─▶ 원자적 rename ─▶ 쓰기 권한 제거 ─▶ .ready 생성
```

- 중간에 실패하거나 앱이 종료되면 staging 폴더만 남는다. 다음 실행 때 지운다(`.ready`가 없는 폴더는 무시하고 삭제).
- 같은 항목을 동시에 설치하지 않도록 `building` 맵(현재 `sandboxJdk` 패턴)과 파일 잠금을 쓴다.
- 다운로드는 **Main 프로세스의 Installer에서만**, 사용자가 버튼을 눌렀을 때만, 카탈로그 호스트 허용 목록으로만 한다. 앱의 기존 HTTP(S) 차단 정책은 그대로 두고, Installer 전용 `net.request` 세션에만 예외를 둔다. 학습·실행·채점 중에는 네트워크를 쓰지 않는다. README의 "인터넷 호출 차단" 문구는 "설치 화면에서 사용자가 요청한 경우만 예외"로 고친다.

### 4.4 격리 — "ClassTime 안에서만 쓰는" 런타임

**저장소 위치와 구조**

```
%LOCALAPPDATA%\ClassTime\toolchains\        (Student·Editor 공유 — 같은 JDK를 두 번 받지 않음)
  java\temurin-25.0.5.1-x64-<hash8>\   toolchain.json  .ready  bin\ lib\ …
  python\cpython-3.13.x-x64-<hash8>\
  csharp\dotnet-sdk-10.0.x-x64-<hash8>\
  c\winlibs-gcc-xx-ucrt-<hash8>\         (C와 C++가 같은 항목을 공유)
  active.json                           언어별 기본 툴체인 ID
  locks\  staging\
```

- 관리자 권한이 필요 없다. Program Files, PATH, 레지스트리, 환경 변수, 파일 연결, 시작 메뉴를 전혀 건드리지 않는다.
- 설치가 끝나면 폴더 ACL에서 현재 사용자의 쓰기 권한을 없애고 읽기/실행만 남긴다. 학생 프로그램이나 다른 프로그램이 컴파일러를 바꿔치기하지 못하게 하기 위해서이다. 제거할 때만 소유자 권한으로 ACL을 되돌린 뒤 삭제한다.
- 실행할 때마다 AppContainer SID에 읽기/실행 권한을 임시로 부여하고 회수한다(현재 JDK 처리와 동일).
- 무결성: 앱이 시작할 때 `toolchain.json`의 파일 수와 총 크기를 빠르게 검사한다. 앱 설정의 [검사] 버튼과 오프라인 팩 가져오기 후에는 전체 SHA-256을 검사한다.

**실행 환경 변수 (도우미가 만드는 환경 블록)** — 시스템 환경을 물려받지 않고 화이트리스트로 새로 만든다.

| 공통 | `SystemRoot`, `WINDIR`, `PATH=<툴체인 bin>;%SystemRoot%\System32`, `TEMP/TMP/USERPROFILE/LOCALAPPDATA/APPDATA/HOME=<작업 폴더>` (현재 방식) |
|---|---|
| Java | `JAVA_HOME=<jdk>`. `JAVA_TOOL_OPTIONS` 등 주입 변수는 제거(현재 방식) |
| Python | `PYTHONNOUSERSITE=1`, `PYTHONUTF8=1`, `PYTHONIOENCODING=utf-8`, `PYTHONDONTWRITEBYTECODE=1`. 실행 인자 `-I`로 사용자 site-packages와 `PYTHONPATH`를 무시. PC에서 가져올 때 `Lib\site-packages`의 사용자 패키지는 복사하지 않음. (`._pth`는 쓰지 않음 — R1 구현 메모 참고) |
| C# | `DOTNET_ROOT=<sdk>`, `DOTNET_MULTILEVEL_LOOKUP=0`(시스템 .NET 무시), `DOTNET_CLI_HOME=<작업 폴더>`, `NUGET_PACKAGES=<작업 폴더>\nuget`, `DOTNET_CLI_TELEMETRY_OPTOUT=1`, `DOTNET_NOLOGO=1`, `DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1`. NuGet 소스는 `<clear/>` |
| C/C++ | `PATH`에 MinGW `bin`만 추가(런타임 DLL 탐색용). 링크 시 `-static-libgcc -static-libstdc++`로 DLL 의존을 줄임 |

**도우미 일반화** (`native/ClassTimeSandbox.cs`):
- 현재 요청 JSON의 `jdk`(단일 경로)를 `toolchains: [{root, access: "rx"}]` 목록으로 바꾼다. `MapDrive`/`Alias`/`Grant`를 목록 전체에 적용한다.
- `binary`는 **툴체인 루트 중 하나 또는 작업 폴더 안**에 있어야 한다. C/C++ 결과물(`out\program.exe`)은 작업 폴더에 있기 때문이다. 그 밖의 경로는 거부한다.
- 환경 블록은 Node가 만든 `env` 객체를 받지 않는다. 언어 ID를 받아 도우미 안의 고정 규칙으로 만든다. 요청 파일을 조작해 환경을 주입하는 공격을 막기 위해서이다.

> 한계(정직한 고지): "ClassTime에서만 사용 가능"은 **시스템에 노출하지 않고 등록하지 않는다**는 뜻이다. 같은 Windows 사용자가 탐색기에서 `java.exe`를 직접 실행하는 것까지 막지는 않는다(DRM이 아님). 목적은 시스템 오염 방지, 버전 고정, 학생 코드 격리이다.

### 4.5 교사 → 학생 배포 시나리오 (인터넷 없는 컴퓨터실)

1. 교사 PC(인터넷 가능)에서 Editor → 실행 환경 → Java/Python/C# 설치.
2. **[실행 환경 팩 만들기]** → 필요한 언어를 선택해 `ClassTime-Runtime-2026-12.ctpack`을 만든다(카탈로그 ID·해시 포함).
3. USB나 공유 폴더로 학생 PC에 복사 → Student에서 `.ctpack`을 열면 검증 후 등록된다.
4. 수업 파일(`.classtime`) manifest에 `requiredToolchains: [{language, version}]`를 기록한다. Student가 수업을 열 때 없는 항목만 안내한다.

학교 전산 담당자를 위해 명령줄 설치도 제공한다: `ClassTime Student.exe --install-runtime <팩 경로>` (조용히 설치, 종료 코드로 결과 보고).

### 4.6 기존 코드 연결

| 현재 | 변경 |
|---|---|
| `electron/main.cjs` `getToolchains()` — `vendor\` 또는 사용자가 고른 JDK, 없으면 PATH 탐색 | `ToolchainManager.resolve(language, requirement)` → `{id, root, version}`. **PATH 탐색은 기본적으로 쓰지 않는다**(재현성). 개발 모드에서만 `--allow-system-toolchains`로 허용 |
| `core/windows-sandbox.cjs` `sandboxJdk()` — 실행할 때 JDK를 캐시로 복사 | 저장소의 툴체인을 바로 사용하므로 필요 없다. "PC에서 가져오기"의 복사 로직으로 옮긴다 |
| `scripts/fetch-java-runtime.cjs`, `config/java-runtime.json` | 카탈로그 항목 하나가 된다. 개발·패키징 스크립트는 같은 Installer를 호출한다 |
| `toolchains:select-jdk` | "PC에서 가져오기 → 폴더 직접 선택"으로 통합 |
| `scripts/package-windows.cjs`의 vendor 바이너리 검사 | 번들 여부를 선택할 수 있게 바꾼다. 번들하지 않는 "가벼운 설치본"과, Java만 번들하는 기본본을 둔다 |

---

## 5. 채점 엔진 통합

- `judge`는 문제 언어에 맞는 채점기를 선택한다. Java는 기존 Java 채점기를 사용한다. Python·C#은 대화형 실행과 같은 `BuildCache` 빌드 단계와 AppContainer 도우미의 일괄 실행을 사용한다. 채점 폴더는 매번 임시로 만든다.
- 콘솔 테스트는 Java·Python·C#에서 지원한다. 문제에 지정한 출력 비교 규칙을 적용한다. C/C++의 통합은 후속 R5에서 진행한다.
- 메서드 테스트: Java는 기존 방식을 유지한다. **Python**은 모듈을 불러와 함수를 호출하고, **C#**은 컴파일한 어셈블리를 불러와 리플렉션으로 메서드를 호출한다. Python·C#은 JSON 인수를 받아 반환값이나 예외 유형을 보고한다.
- 고급 테스트: Java는 JUnit(기존), Python은 표준 라이브러리 `unittest`(추가 설치 없음). C#은 v1.0에서 지원하지 않는다(xUnit은 NuGet이 필요해 오프라인 배포가 복잡함).
- 교사 재채점은 제출에 기록된 `toolchainId`와 같은 툴체인을 우선 사용한다. 없으면 같은 메이저 버전으로 재채점하고 검증 기록에 "실행 환경 다름"을 남긴다(기존 Phase 8 "실행 환경 불일치" 처리와 연결).

---

## 6. 단계별 구현 계획

| 단계 | 내용 | 완료 기준 |
|---|---|---|
| **R1. 툴체인 저장소·카탈로그·감지** | `core/toolchain/*`, 실행 환경 설정 화면, Java/Python/C# 카탈로그, PC에서 가져오기, 다운로드 설치, 검증, 제거 | 깨끗한 Windows VM에서 Java·Python·C#을 앱 안에서 설치하고 smoke 테스트 통과. PATH와 레지스트리 변화 없음(설치 전후 스냅샷 비교) |
| **R2. 도우미 일반화** | 다중 툴체인 루트, 언어별 환경 블록, interactive 모드(CPU 시간 제한, 유휴 시간 감시, 종료 이유) | Python·C# 프로그램이 AppContainer에서 실행되고 네트워크·작업 폴더 밖 파일 접근이 실패함 |
| **R3. 실행 세션** | `RunSession`, `BuildCache`, IPC 스트리밍, 콘솔 UI, 버퍼링 shim, 진단 마커 | `이름을 입력하세요:` 프롬프트가 입력 전에 보이고 입력에 바로 응답함(3개 언어). 입력 대기 10분 동안 종료되지 않음. 무한 루프는 CPU 10초에 종료됨. 같은 코드로 다시 실행하면 컴파일을 건너뜀 |
| **R4. 채점 통합** | `judge(language)`, Python·C# 메서드 테스트, Python unittest | 기존 Java 채점 테스트 전부 통과 + 새 언어 테스트 |
| **R5. C/C++** | WinLibs 카탈로그, 어댑터 | 2등급 범위 충족 |
| **R6. 오프라인 팩** | `.ctpack` 만들기·가져오기, 수업 파일의 `requiredToolchains`, 명령줄 설치 | 인터넷 차단 VM에서 팩만으로 설치 후 수업 진행 |
| R7 (후속) | ConPTY 터미널 모드, 디버거(Java JDWP, Python debugpy, C# netcoredbg), Python/C# 언어 서버 | 별도 설계 |

R1·R2를 먼저 하는 이유: 실행 세션(R3)은 "어떤 런타임을 어디서 어떻게 격리해서 실행하는가"가 정해져야 만들 수 있고, 현재 Python·C#은 격리 경로가 없다.

### 테스트 전략

- 단위: 카탈로그 스키마, 버전 추천 규칙, 압축 경로 검사(`..`, 절대경로, 링크, 압축 폭탄), 진단 파서(언어별 실제 컴파일러 출력 샘플), RunSession 상태 전이, 출력 링 버퍼.
- 통합(가짜 툴체인): 저장소 원자적 설치, 설치 중단 후 복구, 동시 설치 경합, 쓰기 권한 제거와 제거 시 복구.
- 통합(실제 툴체인, Windows CI): 언어마다 "프롬프트 → 입력 → 응답" 대화 시나리오를 스크립트로 검사. 입력을 보내기 **전에** 프롬프트 이벤트가 도착하는지 확인하는 것이 핵심이다. CPU 제한, 유휴 제한, 중지, 출력 폭주도 검사한다.
- 수용: 깨끗한 Windows 10/11 VM(인터넷 있음/없음)에서 설치 → 수업 → 실행 → 채점 → 제출 전체 흐름.

---

## R1 구현 메모 (2026-12-02)

**구현 위치:** `core/toolchain/{catalog.json, catalog.cjs, layout.cjs, detector.cjs, store.cjs, installer.cjs, manager.cjs}`, `electron/toolchain-ipc.cjs`, `src/shared/runtime-settings.mjs`(앱 설정 › 실행 환경), `tests/toolchain.test.cjs`.

**동작 범위**
- 카탈로그: Temurin JDK 17/21/25, CPython 3.12~3.15(NuGet `python` 패키지), .NET SDK 10.0.404. URL·크기·SHA-256/512는 Adoptium API·NuGet catalog·.NET release-metadata에서 확인한 값이다.
- 감지: JAVA_HOME, 레지스트리(JavaSoft/Adoptium/Microsoft/Azul/Corretto, PythonCore), `py -0p`, PATH(WindowsApps 스텁 제외), 흔한 설치 폴더. 실행 파일은 실행하지 않고 `release`·`patchlevel.h`·`dotnet.runtimeconfig.json`으로 버전을 읽는다. JRE는 "컴파일러 없음"으로 표시한다.
- 설치: 내려받기(허용 호스트 리디렉션만, 이어받기, 크기·해시 검증, `tar.exe`로 경로 검사 후 압축 해제), PC에서 복사(Java `src.zip`/`jmods`, Python 사용자 패키지·`Scripts`·캐시 제외, .NET은 해당 SDK·런타임·참조 팩·apphost 팩만), 격리 환경 변수로 smoke 실행(Java 컴파일·실행, Python 표준 라이브러리, .NET SDK 목록·Roslyn `csc`). 이후 원자적 등록과 쓰기 보호를 적용한다.
- 해석 순서: 저장소에서 선택한 항목 → 저장소의 최신 정상 항목 → 설치 파일 번들 JDK → (이전 호환) 사용자가 지정한 외부 JDK → vendor 폴더. PATH는 보지 않는다.
- 툴체인 없이 `java`/`javac` 경로만 있을 때(개발 모드·테스트의 PATH 탐색) JDK 홈은 `core/runtime/java-home.cjs` `resolveJavaHome()`이 찾는다. 실제 경로의 두 단계 위에 `bin/<실행 파일>`이 있으면 그대로 쓰고, 없으면(Oracle `Common Files\Oracle\Java\javapath` 런처 심) JVM에 `-XshowSettings:properties`로 `java.home`을 묻고, 그다음 `JAVA_HOME`, vendor JDK 순으로 찾는다. Java 엔진·런타임 어댑터·Eclipse 어댑터·채점 환경 지문이 이 함수를 쓴다.
- 기존 "외부 JDK 선택"은 선택한 JDK를 저장소로 **복사**해 사용한다. 원본 JDK를 지우거나 업데이트해도 수업이 깨지지 않는다. 학생·교사 화면의 버튼은 "실행 환경 관리"로 바꾸었다.

**설계와 달라진 점**
- 쓰기 보호: `icacls /deny`는 거부 항목에 `SYNCHRONIZE`를 항상 추가해 **읽기까지 막는다.** .NET `FileSystemAccessRule`은 거부 규칙에서 이 권한을 빼므로 PowerShell로 ACL을 쓴다(쓰기·추가·특성 변경·삭제만 거부, 상속). 해제는 `icacls /remove:d`를 쓴다.
- Python `._pth`: 쓰지 않는다. `._pth`나 `-I`(`-P` 포함)를 쓰면 스크립트 폴더가 `sys.path`에 들어가지 않아 여러 파일로 된 문제(`import helper`)가 깨진다. **R3에서 Python 실행 인자를 `-I` 대신 `-E -s`와 작업 폴더 경로 지정으로 바꿔야 한다.** smoke 테스트는 단일 명령이라 `-I`를 유지한다.
- 오프라인 팩(`.ctpack`)과 C/C++(WinLibs)는 각각 R6·R5에서 한다.

**검증**
- 단위·통합 테스트 12개(전체 186개 중 180개 통과, 6개는 기존 환경 조건으로 건너뜀).
- 이 개발 PC에서 실제로 확인: Python 3.14.10 내려받기 설치, PC의 Python 3.15.2·JDK 21·.NET SDK 10.0.403 복사 설치, 각 smoke 테스트·전체 무결성 검사 통과, 설치 폴더 쓰기 시도 `EPERM` 차단, 제거 후 흔적 없음. 실제 Electron 화면에서 내려받기 → 해시 확인 → 압축 해제 → 실행 확인 → 등록 → "사용 중" 표시까지 확인했다.
- 아직 검증하지 않음: 깨끗한 Windows VM, 인터넷 없는 PC, 관리자가 아닌 학교 계정, JDK·.NET 내려받기 설치(대용량이라 이 PC에서는 Python만 실제로 내려받음).

## R2 구현 메모 (2026-12-02)

**구현 위치:** `native/ClassTimeSandbox.cs`, `core/windows-sandbox.cjs`(`runInSandbox`, 새 `spawnInSandbox`), 새 `core/sandboxed-runner.cjs`(Python·C# 빌드·실행·채점), `core/multi-runner.cjs`·`core/java-engine.cjs` 연결, `tests/sandboxed-runner.test.cjs`.

- **도우미 요청 형식:** `language`(java·python·csharp·native), `roots[]`(이전 `jdk`도 계속 받음), `mode`(batch·interactive), `cpuTimeMs`. 실행 파일은 툴체인 루트 또는 작업 폴더 안에 있어야 하고, 루트와 작업 폴더는 서로 겹치면 안 된다. 환경 변수는 도우미가 언어별 고정 규칙으로 만들고 요청에서 받지 않는다.
- **제한과 결과:** CPU 시간은 Job Object 사용량(사용자+커널)을 50ms마다 확인해 넘으면 종료한다. 결과에 `cpuLimited`, `memoryLimited`(최대 메모리 97% 이상에서 비정상 종료), `cpuMs`, `peakMemoryMb`를 추가했다. 입력을 기다리는 동안에는 CPU 시간이 늘지 않는다.
- **대화형 실행:** 학생 프로그램이 도우미의 파이프를 그대로 물려받으므로, `spawnInSandbox`가 stdin·stdout·stderr를 실시간으로 넘겨준다. 이 PC에서 "프롬프트 표시 → 입력 → 응답"이 두 번 오가는 흐름과 CPU 제한·중지 구분을 확인했다. R3의 RunSession이 이 API를 쓴다.
- **실행마다 권한을 바꾸지 않음:** 저장소에 설치할 때 `ALL APPLICATION PACKAGES` 읽기/실행 권한을 한 번 준다. 도우미는 이 권한이 이미 있는 폴더(저장소, Program Files)에는 실행마다 권한을 추가하지 않는다. R1에서 설치한 항목은 이 권한이 없으므로 실행할 때마다 권한을 추가했다가 회수한다. 동작은 하지만 느리므로, 다시 설치하거나 검사할 때 권한을 다시 쓰도록 하는 작업이 남아 있다. 저장소의 JDK는 캐시로 복사하지 않고 그대로 쓴다.
- **Python:** `-E -s -B -X utf8`로 실행한다. `-I`를 쓰지 않아 스크립트 폴더가 `sys.path`에 들어가므로 여러 파일 문제가 가능하다.
- **C#:** SDK의 Roslyn `csc.dll`을 격리 안에서 직접 실행한다. `-noconfig -nostdlib+`와 참조 팩(`-lib`)을 쓰고, SDK와 같은 암시적 using(`GlobalUsings.cs`)과 UTF-8 콘솔 초기화를 넣는다. 컴파일과 "Hello" 실행을 합쳐 이 PC에서 약 0.7초가 걸렸다(이전 `dotnet build`는 3~6초). 컴파일 메시지의 임시 드라이브 경로는 `Program.cs(1,23)` 형태로 정리한다.
- **앱 연결:** 앱이 격리를 요구할 때(`requireIsolation`) Python·C#은 항상 격리 실행된다. 툴체인이 없으면 "앱 설정 › 실행 환경"으로 안내하고, 시스템 PATH의 Python·dotnet으로 대신 실행하지 않는다. C/C++는 R5까지 기존 방식으로 실행한다.
- **검증:** 새 테스트 8개(Python·C#의 외부 파일 읽기·쓰기 차단, 네트워크 차단, 환경 비밀 차단, 작업 폴더 쓰기, 한글 입출력, 채점, 시간 초과, 저장소 JDK 그대로 사용, 대화형 입출력·CPU 제한·중지, 허용 범위 밖 실행 파일 거부). 전체 194개 중 188개 통과, 실패 0개, 6개 건너뜀. Program Files의 .NET 폴더에는 AppContainer 권한이 남지 않았다.

## R3 구현 메모 (2026-12-02)

**구현 위치:**
- 실행 세션: `core/runtime/run-session.cjs`
- 빌드 캐시: `core/runtime/build-cache.cjs`
- 진단 파서: `core/runtime/diagnostics.cjs`
- Java 런처: `core/runtime/java-launcher.cjs`
- IPC: `electron/run-ipc.cjs`(`run:start`·`run:input`·`run:eof`·`run:stop`, 이벤트 `run:event`). 학생 앱은 `learning-ipc.cjs`, 교사 편집기는 `workspace-ipc.cjs`에 연결했다.
- 터미널 콘솔: `src/shared/run-console.mjs`
- 편집기 진단: `code-workbench.mjs`의 `showDiagnostics`·`reveal`
- 테스트: `tests/run-session.test.cjs`

**동작**
- **상태 기계 (§3.1):**
  - 진행: 빌드 → 실행 → 종료. 빌드 오류면 실행하지 않고 진단만 보낸다.
  - 실행 세션은 한 번에 하나다. 다시 실행하면 이전 세션을 먼저 중지한다.
  - 정답 확인을 시작하거나 수업·프로필을 바꾸면 실행 중인 세션을 중지한다. 정답 확인 중에는 새 세션을 시작하지 않는다.
- **IPC (§3.2):**
  - 렌더러는 `problemId`와 실행 구성(인자, 메인 클래스, 입력 파일, 다시 빌드)만 보낸다. 코드와 언어는 주 프로세스가 학습 DB나 워크스페이스에서 읽는다.
  - 출력은 16ms 단위로 묶어 보낸다. 이벤트에는 `seq`가 붙고, 다른 `runId`의 늦은 출력은 버린다. `run:start` 응답보다 먼저 온 이벤트는 렌더러가 잠시 보관했다가 처리한다.
- **제한 (§3.3):**
  - CPU 10초(입력 대기는 포함하지 않음), 30분 동안 입력·출력이 없으면 중지, 출력이 초당 4MiB를 넘으면 중지한다.
  - 화면 버퍼는 1MiB이고, 넘으면 앞부분을 잘라내고 "일부 생략"을 표시한다.
  - 종료 이유: `normal`·`stopped`·`cpu-limit`·`memory-limit`·`idle-timeout`·`output-limit`·`build-failed`·`error`
- **프롬프트 즉시 표시 (§3.4):**
  - Java: 런처 `classtime.internal.Launcher`가 `System.in`을 읽기 직전과 30ms마다, 그리고 종료할 때 출력을 비운다. 처리되지 않은 예외는 런처 프레임을 빼고 JVM과 같은 형식으로 보여 준다.
  - Python: `-u`
  - C#: 기본 AutoFlush
  - 채점은 런처를 쓰지 않는다.
- **빌드 캐시 (§3.5):**
  - 위치: `<userData>/builds/<프로필>/<문제>/`. `build.json`은 격리 밖에 두고, `work/`가 프로그램의 작업 폴더이다.
  - 문제 파일을 실행 때마다 작업 폴더에 쓰고, 학생이 만든 데이터 파일은 남긴다.
  - 키: 소스 + 툴체인 + Java 버전 + JAR 해시. 키가 같으면 컴파일을 건너뛴다. "다시 빌드 후 실행"(Ctrl+F5)으로 강제할 수 있다.
  - 프로필을 삭제하면 그 프로필의 빌드 폴더도 지운다.
- **빌드:**
  - Java: `javac -proc:none -g`(+런처)
  - Python: 문법 검사만 하고 파일은 쓰지 않는다. SyntaxError만 보여 준다.
  - C#: R2의 Roslyn `csc.dll` 직접 호출
  - 모두 R2 격리(AppContainer) 안에서 실행한다.
- **진단:**
  - 빌드 시점: javac `File.java:N: error`, csc `File.cs(N,M): error CSxxxx`, Python SyntaxError(열 위치 포함)
  - 실행 시점: Python 트레이스백의 학생 파일 프레임, Java·C# 스택의 첫 학생 파일 줄
  - 편집기 빨간 줄, 진단 탭 목록(누르면 해당 줄로 이동), 상태 표시줄에 표시한다. 패키지 경로(`app/Main.java`)도 유지한다.
- **화면 (§3.7):**
  - 콘솔 탭을 터미널로 바꾸었다. 입력 줄에서 Enter로 한 줄을 보내고, Ctrl+Z/Ctrl+D로 입력을 끝내며, ↑/↓로 이전 입력을 다시 쓴다. stderr는 빨간색으로 표시한다.
  - 실행 구성: 프로그램 인자, Java 메인 클래스, "입력 파일에서 읽기". 이전의 표준 입력 칸을 대신한다.
  - 학생 앱(Java·Python·C# 문제)과 교사 편집기 모두 같은 콘솔을 쓴다. 학생 미리보기 창과 외부 IDE 문제는 이전 방식을 유지한다.

**완료 기준 검증(이 PC, 실제 격리 실행)**
- 3개 언어 모두 "이름을 입력하세요:"가 입력 **전에** 도착하고, 입력하면 바로 응답한다.
  - 자동 테스트: 프롬프트 이벤트가 오기 전에는 입력을 보내지 않는다.
  - 실제 학생 앱: 실행 후 프롬프트까지 Java 0.8초, Python 0.3초, C# 1.2초(처음 빌드 포함).
- 무한 반복은 CPU 제한으로 끝난다. 테스트는 시간을 줄이려고 2초로 설정해 확인했다. 앱 기본값은 10초이다.
- 입력을 기다리는 동안에는 종료되지 않는다. CPU 제한(2초)보다 긴 4초를 기다려 확인했다. **10분 대기는 직접 확인하지 않았다.** 입력 대기는 CPU를 쓰지 않으므로 이 제한에 걸리지 않고, 유휴 제한(30분)은 가짜 프로세스로 확인했다.
- 같은 코드로 다시 실행하면 빌드를 건너뛴다(`started.cached = true`).
- 그 밖에 확인한 것:
  - 컴파일 오류 진단, Java 예외 줄 표시, EOF, 중지
  - 출력 폭주·유휴 시간·입력 파일·이전 세션 출력 무시(가짜 프로세스)
  - 교사 편집기에서 입력을 여러 번 보낸 뒤 Ctrl+Z로 합계 출력
- 전체 테스트 257개 중 251개 통과, 실패 0개, 6개 건너뜀.

**설계와 달라진 점·남은 것**
- 빌드 폴더는 `%LOCALAPPDATA%` 대신 앱 데이터 폴더(`userData/builds`)에 둔다. 프로필·학습 기록과 같은 곳에서 함께 지워지게 하기 위해서이다. 앱 설정의 "저장 공간"에 크기 표시와 비우기 버튼을 넣는 일은 남았다(`createBuildCache().size()`·`remove()`는 있음).
- "입력 대기" 상태는 표시하지 않는다. 파이프로는 프로그램이 입력을 기다리는지 알 수 없다. 상태 표시줄에는 "실행 중"을 표시한다.
- C·C++ 격리 실행은 후속 R5에서 한다. R4에서는 Java·Python·C#을 채점에 연결했다.
- CPU 제한을 문제 설정으로 바꾸는 화면은 아직 없다(IPC에는 값이 있음).

## R4 구현 메모 (2026-12-02)

- 교사 워크스페이스에서 Java·Python·C# 문제를 만들 수 있다. 세 언어의 콘솔 테스트, Python 함수와 C# 공개 정적·인스턴스 메서드 테스트, Java JUnit과 Python 표준 `unittest`를 제공한다.
- 학생 [정답 확인], 교사 [정답 확인], 학생 미리보기, 제출 공식 재채점이 공통 채점 진입점을 쓴다. 모두 같은 채점 테스트 전체를 쓴다(테스트 공개/비공개 구분은 2026-12에 없앴다).
- Python 함수 테스트에서는 `main` 또는 `package.solution`처럼 모듈 이름을 입력한다. C# 메서드 테스트에서 인스턴스를 만들려면 인수 없는 공개 생성자가 필요하다. 메서드 테스트만 있는 C# 코드는 `Main` 없이도 빌드할 수 있다.
- Python·C#은 테스트마다 준비된 소스와 빌드 결과를 새 작업 폴더에 복사한다. 프로그램이 만든 파일이나 수정한 소스는 이후 테스트에 남지 않는다. 실행 환경 오류는 채점 불가로 처리해 확인 기회를 돌려준다.
- 학생 확인 기록에서 실행 환경 버전을 읽어, 교사 재채점 시 동일한 툴체인을 우선 사용한다. 대체 툴체인은 같은 주 버전에서 고르며, 환경이 달라졌으면 검증 이력에 표시한다.
- 검증: UI 빌드, 교사 문제·테스트 생성, 배포 파일의 비공개 테스트 제외, 재채점 환경 선택을 확인했다. 실제 Python 3.14·.NET 10의 별도 테스트 실행에서 여러 파일, 한글 입출력, 함수·메서드, 예외 및 `unittest` 채점을 확인했다. (처음 구현한 작업 환경에서는 AppContainer 도우미와 Electron이 시작되지 않아, 아래 검증을 다른 PC에서 이어서 했다.)
- **실제 격리 실행 검증(이 개발 PC, 2026-12-02):** `tests/runtime-judge-real.test.cjs`가 PC의 Python·.NET SDK·JDK를 임시 ClassTime 저장소로 복사해, AppContainer 도우미 안에서 `judge`를 실행한다.
  - Python: 여러 파일 콘솔·한글 입출력, 함수 반환값(리스트)·기대 예외, 공개 통과·비공개 실패 `unittest`, 오답, 무한 반복 시간 초과(학생 책임), 문법 오류(빌드 단계, 학생 책임)
  - C#: 콘솔·한글, 정적·인스턴스 메서드(배열 반환), 기대 예외, 오답, `Main` 없는 메서드 문제, 컴파일 오류(CS0103)
  - Java 콘솔과 `runProblem` 일괄 실행
  - 학생 확인 → `.classresult` → 교사 재채점: Python·C# 모두 비공개 테스트까지 10점, 격리 실행 기록
  - 실제 학생 앱: Python(콘솔·함수·unittest 10점), C#(의도한 오답 0점, `반환값 [4,5,10] (기대: [4,5,9])` 표시), Java(10점), 확인 횟수 차감
  - 실제 교사 앱: Python 문제의 함수·unittest 테스트 입력란, [정답 확인](공개 테스트) 통과
- **결과 표시 개선:** 학생·교사 결과를 `src/shared/check-result.mjs`로 통일했다. 테스트마다 종류(콘솔·함수·메서드·JUnit·unittest)와 인수를 표시하고, 통과한 테스트는 한 줄, 실패한 테스트만 이유를 보여 준다. 같은 빌드 오류는 한 번만 보여 준다. 메서드·함수 테스트가 틀리면 실제 반환값(또는 발생한 예외)과 기대값을 함께 보여 준다.

---

## R5 구현 메모 (2026-12-02)

**구현 위치:**
- 툴체인: `core/toolchain/catalog.json`·`catalog.cjs`, 검사 `layout.cjs`, 감지 `detector.cjs`, 가져오기·실행 확인 `installer.cjs`
- 빌드·실행: `core/runtime/build-cache.cjs`, 진단 `diagnostics.cjs`, 채점 `judge.cjs`
- 이전(v0.2) 경로: `core/multi-runner.cjs`
- 실행 도우미: `native/ClassTimeSandbox.cs`
- 화면: 교사 `src/teacher-workspace.mjs`, 학생 `src/student-workspace.mjs`, 비정상 종료 문구 `src/shared/check-result.mjs`
- 테스트: `tests/native-runtime.test.cjs`

**툴체인**
- GCC 하나(키 `c`)로 C와 C++를 모두 빌드한다. 앱 설정 › 실행 환경에 "C/C++ · GCC (MinGW-w64)" 카드가 생긴다.
- 카탈로그: WinLibs GCC 16.2.0 (MinGW-w64 UCRT, POSIX 스레드, LLVM 없음, 276MB). 주소·크기·SHA-256은 GitHub 릴리스 API에서 확인했다.
- 감지 위치: PATH의 `…\bin\gcc.exe`, `C:\mingw64`, `C:\winlibs\mingw64`, MSYS2(`ucrt64`, `mingw64`), TDM-GCC, Code::Blocks·Dev-C++의 MinGW. 실행하지 않고 `bin`의 gcc·g++·as·ld와 `lib/gcc/<대상>/<버전>`으로 확인한다.
- 실행 확인: C·C++ 인사 프로그램을 정적 링크로 빌드해 실행한다.
- 가져오기: GCC 자체의 문서(`share/doc`·`man`·`info`·`locale`)는 복사하지 않는다.

**빌드·실행**
- 빌드 명령: `-std=c17`/`-std=c++17 -O0 -g -Wall -finput-charset=UTF-8 -fexec-charset=UTF-8 -static`. 문제 폴더의 헤더(`#include "util.h"`)를 쓸 수 있다.
- 정적 링크라 실행에 GCC 런타임 DLL이 필요 없다. 프로그램은 `native` 환경(PATH에 System32만)으로 격리 실행한다.
- 대화형 실행: `-include classtime_console.h`가 stdout·stderr를 버퍼 없이 쓴다(§3.4). Windows CRT에는 줄 버퍼가 없어, 이것이 없으면 `printf("이름: ")`가 `scanf`가 끝날 때까지 보이지 않는다. 채점 빌드에는 넣지 않는다(빌드 캐시 키에 포함).
- 진단: `main.c:3:5: error:`·`fatal error`·`warning` → 편집기 빨간 줄과 진단 탭
- 비정상 종료: Windows 예외 코드를 학생이 알아볼 수 있게 표시한다(`0xC0000005` 잘못된 메모리 접근, `0xC00000FD` 스택 오버플로, `0xC0000094` 0으로 나눔 등).
- 채점: C·C++는 콘솔 테스트만 지원한다(2등급). 메서드 테스트는 교사 화면에서 숨기고, 스키마에서도 막는다.
- 이전(v0.2) 다섯 언어 실습 화면의 C·C++ 실행·채점도 앱이 격리를 요구하면 같은 격리 경로로 실행한다. 이제 Windows에서는 다섯 언어 모두 격리 실행된다.

**발견해 고친 것**
- **AppContainer 임시 폴더:** GCC(cc1·as·ld)는 `TEMP` 대신 Windows `GetTempPath()`를 쓴다. AppContainer에서는 이것이 `%LOCALAPPDATA%\Packages\<컨테이너>\AC\Temp`를 돌려주는데, 격리 환경의 LOCALAPPDATA는 작업 폴더이므로 그 폴더가 없어 빌드가 실패했다. 도우미가 실행 동안 그 폴더를 작업 폴더 안에 만들고 끝나면 지운다.
- **경로 길이:** 위 폴더를 실제 경로로 만들면, 빌드 폴더가 깊을 때(교사 워크스페이스 + UUID 2개) Windows 경로 길이 제한(260자)을 넘었다. 도우미는 작업 폴더의 임시 드라이브 문자로 만들고, 빌드 캐시는 긴 ID를 16자 해시로 줄인다.

**검증(이 PC)**
- GCC 설치: 앱의 설치 기능으로 내려받기 → 해시 확인 → 압축 해제 → C·C++ 실행 확인 → 등록까지 했다(시험용 저장소 `CLASSTIME_TOOLCHAINS`. 사용자의 실제 저장소는 건드리지 않음. 설치 후 968MB).
- 자동 테스트(`CLASSTIME_TEST_GCC`로 GCC 지정. 없으면 건너뜀):
  - C·C++ 대화형 실행: "이름을 입력하세요:"가 입력 전에 도착, 입력에 바로 응답(여러 파일 + 헤더), 다시 실행 시 빌드 생략, CPU 제한, 컴파일 오류·경고 진단
  - C 채점: 통과·오답(부분 점수), 잘못된 메모리 접근(`0xC0000005`), 시간 초과, 컴파일 오류(학생 책임)
  - 격리: 작업 폴더 밖 파일 읽기·쓰기 차단, 작업 폴더 쓰기 허용
  - 이전(v0.2) C++ 실행·채점의 격리
  - 다른 언어의 실행 세션 테스트도 모두 통과(도우미 변경의 회귀 없음)
- 실제 학생 앱: 실행 환경에 "GCC 16.2.0 사용 중", C 대화형 실행(첫 빌드 포함 0.48초에 프롬프트), C 10점·C++ 10점, 포인터 오류 문제에서 "비정상 종료: 잘못된 메모리 접근 · 0xC0000005"
- 실제 교사 앱: [+ C 문제 추가]·[+ C++ 문제 추가], C/C++ 문제는 [+ 콘솔 테스트]만 표시, 시작 코드 실행
- 전체 테스트 269개 중 263개 통과, 실패 0개, 6개 건너뜀(격리 이전의 C/C++ 테스트로, PATH에 GCC가 있을 때만 실행)

**남은 것**
- 실제 GCC 내려받기 설치는 시험용 저장소에서만 했다. 앱 설정 화면의 [내려받기] 버튼으로는 해 보지 않았다(같은 설치 기능을 씀).
- 32비트 MinGW(오래된 Dev-C++ 등)는 감지는 하지만 확인하지 않았다.
- C/C++ 언어 서버(clangd)와 디버거는 R7 범위이다.

## R6 구현 메모 (2026-12-02)

**구현 위치:**
- 팩 만들기·열기·설치: `core/toolchain/pack.cjs`
- 설치 기능 재사용: `core/toolchain/installer.cjs`(`installArchive`, `installContent`)
- 관리자: `core/toolchain/manager.cjs`(`createPack`, `inspectPack`, `installPack`)
- IPC: `electron/toolchain-ipc.cjs`(`toolchain:pack-create`·`pack-open`·`pack-install`)
- 명령줄: `electron/main.cjs`(`--install-runtime`)
- 필요한 실행 환경: `core/package-engine.cjs`(`requiredToolchains`), 배포 `electron/workspace-ipc.cjs`, 학생 안내 `src/student-workspace.mjs`
- 화면: `src/shared/runtime-settings.mjs`
- 테스트: `tests/runtime-pack.test.cjs`

**팩 형식(.ctpack) — 설계에서 바뀐 점**
- 설계(§4.3)는 "tar.gz + 파일별 SHA-256"이었다. 구현은 **공식 배포본을 원본 압축 파일 그대로 넣는다.**
- 이유: 팩은 학생 PC에서 실행될 프로그램을 옮긴다. 받는 PC가 팩이 스스로 밝힌 내용만 믿으면, 바꿔치기한 팩이 악성 코드 경로가 된다.
- 구성: Windows 기본 `tar.exe`로 만드는 일반 tar
  - `ctpack.json`: 목록
  - `archives/<카탈로그 ID>.zip`: 공식 배포본 원본
  - `folders/<ID>.tar.gz`와 `folders/<ID>.sha256`: PC에서 복사한 실행 환경과 모든 파일의 해시
- **공식 배포본:** 받는 PC는 팩 목록이 아니라 **이 앱에 들어 있는 카탈로그의 크기·SHA-256**과 비교하고, 내려받기 설치와 같은 경로(압축 해제 → 검사 → 실행 확인 → 등록)로 설치한다. 카탈로그에 없는 버전은 설치하지 않는다(앱 버전을 맞추라고 안내).
- **PC에서 복사한 실행 환경:** 목록 → 파일 목록 → 모든 파일의 해시로 손상과 누락·추가를 검사하지만 **출처는 확인할 수 없다.**
  - 앱: 주 프로세스가 직접 확인 창을 띄운다(확인된 항목만 / 모두 / 취소). 화면 쪽에서 이 확인을 건너뛸 수 없다.
  - 명령줄: `--allow-unverified`가 없으면 설치하지 않는다.
- 팩을 만들 때 공식 배포본 원본이 캐시에 없으면(설치 후 지움) 다시 내려받는다. 받지 못하면 폴더 항목으로 넣고 그 사실을 알린다.
- 크기: 팩 하나는 4GiB 미만(USB FAT32 한계). 넘으면 언어를 나누어 만들라고 안내한다.
- 팩 안의 항목 이름은 정해진 형식만 허용한다. 압축 경로 검사(절대 경로·`..`·`:`)는 바깥 tar와 안쪽 tar.gz 모두에 적용한다.

**화면과 명령줄**
- 앱 설정 › 실행 환경 › **실행 환경 팩**
  - [실행 환경 팩 만들기…]: 설치된 항목을 체크해서 고른다.
  - [팩에서 설치…]: 항목마다 "공식 배포본 확인" 또는 "출처 확인 불가"를 표시하고, 설치 결과(설치함·이미 있음·건너뜀·실패)를 보여 준다.
  - 이미 같은 버전이 있으면 건너뛴다. 그 언어에 쓰던 실행 환경이 없었으면 설치한 것을 사용한다.
- 명령줄: `ClassTime Student.exe --install-runtime <팩> [--allow-unverified]`
  - 창 없이 설치하고, 결과를 저장소의 `install-runtime.log`에 남긴다.
  - 종료 코드: 0 성공(이미 있음 포함), 1 실패, 2 인수·팩 오류, 3 출처 확인 불가 항목을 건너뜀
- 수업 파일: 교사가 학생용으로 배포할 때 문제 언어(C·C++는 GCC 하나, 외부 IDE 문제 제외)와 교사 PC의 버전을 `requiredToolchains`로 기록한다.
- 학생: 수업을 열었을 때 없는 실행 환경이 있으면 속성 뷰와 상태 표시줄에 "실행 환경이 필요합니다"와 [실행 환경 관리]를 보여 준다. 이 기록이 없는 이전 수업 파일은 문제 언어로 판단한다.

**검증(이 PC)**
- 공식 배포본 경로(GCC 16.2.0):
  - 교사 역할: 저장소의 GCC로 팩을 만들었다(원본 276MB를 다시 내려받아 그대로 넣음, 9초).
  - 학생 역할: **네트워크를 쓰면 실패하도록 막은** 새 저장소에 설치했다. "공식 배포본 확인", 10초, C·C++ 실행 확인과 전체 검사 통과.
- 폴더 경로(자동 테스트): 이 PC의 Python을 가져와 팩으로 만들고, 네트워크 없이 새 저장소에 설치했다.
  - 확인 없이는 건너뛰고, 확인하면 설치되며 전체 검사를 통과한다. 다시 설치하면 "이미 있음"이다.
  - 압축 파일의 1바이트를 바꾼 팩은 "손상"으로 거부된다.
- 공식 배포 항목은 앱 카탈로그와 해시가 같을 때만 설치 함수로 넘어간다(가짜 설치기로 확인). 예상하지 못한 파일이 든 팩, 형식이 틀린 목록은 거부한다.
- 실제 Electron 명령줄: 설치(종료 코드 0, 로그 기록), 없는 파일(2), 다시 설치("이미 있음", 0)
- 실제 학생 앱(실행 환경이 하나도 없는 저장소):
  - C/C++ 수업을 열면 "GCC(C/C++) 필요" 안내와 상태 표시줄 경고가 나오고, 실행 환경 화면에 팩 영역이 보인다.
  - 명령줄로 팩을 설치한 뒤 다시 열면 안내가 사라지고 C 문제 [정답 확인]이 10점이다.
- 전체 테스트 272개 중 266개 통과, 실패 0개, 6개 건너뜀(격리 이전의 C/C++ 테스트).

**남은 것**
- **완료 기준 "인터넷 차단 VM":** VM은 이 PC에 없다. 위 검증은 설치 단계의 네트워크를 코드에서 막은 것이고, 앱은 원래 설치 외 네트워크를 쓰지 않는다. 깨끗한 VM과 관리자가 아닌 학교 계정에서의 확인은 남았다.
- **앱 화면의 팩 버튼:** [팩에서 설치…]와 [실행 환경 팩 만들기…]는 Windows 파일 창을 써서 자동으로 누를 수 없었다. 같은 설치 함수를 명령줄로 확인했고, 팩 영역 표시까지 확인했다.
- **설치 파일:** 패키징된 설치 파일(`ClassTime Student.exe`)의 명령줄은 확인하지 않았다(개발용 Electron으로 확인함).
- **팩 크기:** 네 언어를 모두 넣은 팩은 4GiB에 가까울 수 있다(GCC 276MB, JDK 약 200MB, .NET SDK 약 250MB, Python은 복사본 크기에 따름).

## 7. 열린 결정 사항

1. **기본 번들 범위:** 설치 파일에 Java만 넣을지(약 +200MB), 아무것도 넣지 않고 첫 실행 때 설치할지. → 권장: 학생용은 Java만 번들, 나머지는 첫 사용 시 설치 또는 팩.
2. **Python GUI(`turtle`/`tkinter`) 지원 여부:** 지원하려면 Tcl/Tk 확보 방식과 AppContainer에서의 창 표시를 검증해야 한다.
3. **학생이 pip 패키지를 쓸 수 있는가:** 권장하지 않음. 교사가 수업 팩에 wheel을 포함하고 오프라인으로 설치하는 방식을 후속으로 검토한다.
4. **ConPTY 터미널 모드(R7)를 v1.0에 넣을지:** 파이프 + shim 방식으로 교육 목적에는 충분하다고 판단한다.
5. **툴체인 저장소 공유:** Student와 Editor가 한 저장소를 공유하는 안(권장)과 앱별로 따로 두는 안. 공유 시 한쪽이 제거하는 경우를 참조 카운트로 처리해야 한다.

### 레거시 C# 빌드 프로세스 수명 (2026-12-10)

`core/multi-runner.cjs`의 호환용 임시 프로젝트 MSBuild 경로에는 `--disable-build-servers`, `-p:UseSharedCompilation=false`, `-nr:false`를 명시한다. Windows CI에서 동일 30초 컴파일 timeout이 반복되고 job 정리 시 VBCSCompiler 프로세스가 남은 것을 관찰했다. 빌드 서버/파이프 재사용이 원인일 가능성을 줄이기 위한 변경이며 원인 확정은 아니다. 기존 컴파일 30초, 실행 5초, 오프라인 NuGet 설정 및 실제 코드 실행·채점 검증은 유지한다. 현대 격리 컴파일러 및 VS 프로젝트 경로는 변경하지 않는다.

### Visual Studio 프로젝트의 MSBuild 18.9 리소스 규칙 (2026-12-22)

MSBuild 18.9부터는 `.resx`의 `<data>`에 `type` 속성이 하나라도 있으면 파일이 인터넷 영역으로 판정될 때 빌드를 거부한다(MSB3821). WinForms 디자이너가 만드는 `System.Drawing.Size` 같은 일반 리소스도 막혀 Visual Studio 18.13 CI 러너에서 공식 WinForms 채점이 실패했다. 이 PC의 18.11에서는 재현되지 않으며, 러너에서 영역이 왜 인터넷으로 판정되는지는 확인하지 못했다. ClassTime은 빌드 전에 `validateBuildXml`(`core/external-ide/build-security.cjs`)로 모든 `.resx`를 더 엄격한 허용 목록(표준 형식·신뢰된 프레임워크 어셈블리만, `ResXFileRef`·직렬화 객체 거부)으로 검사한다. 그래서 MSBuild를 실행할 때만 `MSBUILDDISABLEFEATURESFROMVERSION=18.9`를 넣어 18.9 이전 규칙을 쓴다. 격리 실행은 `native/ClassTimeSandbox.cs`의 `EnvironmentBlock`이 실행 파일 이름이 `MSBuild.exe`일 때만, 격리하지 않는 경로는 `buildEnvironment(dir, env, { binary })`가 넣는다. 이 값은 18.9에 들어온 다른 MSBuild 변경도 함께 끈다. 2026-12-22 사용자 승인으로 적용했다. 회귀: `tests/external-build-security.test.cjs`, `tests/official-security.test.cjs`의 WinForms 디자이너 리소스 공식 채점.

같은 러너에서 빌드 다음 단계도 같은 원인으로 실패했다. 빌드 폴더가 인터넷 영역이면 .NET Framework가 WinForms 화면 채점 도우미(`core/external-ide/gui-harness.cjs`의 `ClassTimeGui`)의 `Assembly.LoadFrom`을 거부한다(`FileLoadException` 0x80131515). 학교 PC 정책으로 임시 폴더가 인터넷 영역이 되는 경우에도 채점되도록 도우미는 `Assembly.UnsafeLoadFrom`을 쓴다. 불러오는 파일은 ClassTime이 방금 빌드한 학생 실행 파일이고 도우미도 같은 Low Integrity 격리 안에서 실행되므로, 실행 파일을 직접 실행하는 것보다 위험이 커지지 않는다. 최신 .NET에서 도는 `core/runtime/CSharpMethodCheck.cs`에는 영역 검사가 없어 바꾸지 않았다. 2026-12-22 사용자 승인으로 적용했다. 회귀: `tests/gui-harness-zone.test.cjs`(실행 파일에 `Zone.Identifier` ZoneId=3을 붙여 인터넷 영역을 재현).

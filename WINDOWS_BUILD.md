# ClassTime Windows 빌드 가이드

이 문서는 ClassTime 소스코드에서 학생용 **ClassTime Student** 및 교사용 **ClassTime Editor**를 직접 빌드하고, 배포용 Windows 설치 파일(`Setup.exe`)을 생성하는 방법을 안내합니다.

> [!NOTE]
> 아래 명령은 Windows x64의 PowerShell을 기준으로 작성되었습니다. 모든 명령은 저장소 최상위 폴더(`package.json`이 있는 위치)에서 실행합니다. 설치 파일만 필요한 경우 [GitHub Releases](https://github.com/tharu8813/ClassTime/releases/latest)에서 다운로드할 수 있습니다.

## 1. 빌드 환경 준비

| 항목 | 요구 사항 | 다운로드 |
| --- | --- | --- |
| 운영체제 | Windows 10 또는 11, x64 | — |
| Node.js | 22.x 권장 (CI 기준), x64 | [Node.js](https://nodejs.org/) |
| Git | 소스코드 다운로드 및 갱신용 | [Git for Windows](https://git-scm.com/download/win) |
| Inno Setup | 7 또는 6 | [Inno Setup](https://jrsoftware.org/isdl.php) |
| .NET Framework | Windows의 64비트 .NET Framework 4.x C# 컴파일러 | Windows 기본 구성 요소 |

최초 빌드에는 npm 패키지, Electron, 내장 JDK 등을 다운로드하기 위한 인터넷 연결이 필요합니다. 두 앱을 모두 빌드할 경우 디스크 여유 공간을 충분히 확보하세요(10GB 이상 권장, 추가 런타임에 따라 증가).

Node.js를 설치한 후 PowerShell을 새로 열고 환경을 확인합니다.

```powershell
node --version
npm.cmd --version
git --version
node -p "process.platform + ' ' + process.arch"
```

마지막 명령의 결과가 `win32 x64`인지 확인하세요.

- Java JDK는 프로젝트의 다운로드 스크립트로 준비합니다. 별도로 시스템 Java를 설치할 필요는 없습니다.
- Ollama, AI 서비스 계정 및 API 키는 앱을 빌드하는 데 필요하지 않습니다.
- `npm.cmd`를 사용하는 이유는 PowerShell의 스크립트 실행 정책으로 인한 `npm.ps1` 실행 오류를 피하기 위해서입니다.

## 2. 소스코드 다운로드

처음 빌드하는 경우:

```powershell
git clone https://github.com/tharu8813/ClassTime.git
cd ClassTime
```

이미 Git으로 내려받은 저장소가 있다면 해당 폴더를 열고 최신 소스코드를 가져옵니다.

```powershell
git status
git pull --ff-only origin main
```

> [!IMPORTANT]
> 수정 중인 소스가 있다면 먼저 변경사항을 보관하세요. GitHub에서 ZIP으로 내려받은 폴더에는 `git pull`을 사용할 수 없습니다. 최신 ZIP을 별도로 다운로드하거나 Git으로 복제하세요.

## 3. 빠른 빌드

빌드 환경을 모두 준비했다면 다음 세 명령으로 학생용 및 교사용 설치 파일을 생성할 수 있습니다.

```powershell
npm.cmd ci
npm.cmd run fetch:java
npm.cmd run dist:windows
```

각 명령이 성공적으로 종료된 후 다음 명령을 실행하세요. 이전 단계에서 오류가 발생했다면 먼저 해당 오류를 해결해야 합니다.

| 명령 | 설명 |
| --- | --- |
| `npm.cmd ci` | `package-lock.json` 기준으로 의존성 설치 |
| `npm.cmd run fetch:java` | 고정된 Temurin JDK 다운로드, SHA-256 검증 및 준비 |
| `npm.cmd run dist:windows` | 격리 실행 도우미, UI, Electron 앱 및 Inno Setup 설치 파일 빌드 |

## 4. 개별 빌드 및 개발 실행

### 개발 환경에서 실행

의존성과 내장 JDK를 준비한 후 실행합니다. 아래 명령은 설치 파일을 생성하지 않습니다.

```powershell
# 학생용
npm.cmd run start:student

# 교사용
npm.cmd run start:teacher
```

### UI 또는 실행 격리 도우미만 빌드

```powershell
# UI 빌드 및 결과 검사
npm.cmd run build:ui

# Windows 실행 격리 도우미 빌드
npm.cmd run build:sandbox
```

UI 빌드 결과는 `dist/`, 격리 실행 도우미는 `native-bin/ClassTimeSandbox.exe`에 생성됩니다.

### 설치 파일 개별 생성

```powershell
# 학생용 설치 파일만 생성
npm.cmd run dist:student

# 교사용 설치 파일만 생성
npm.cmd run dist:teacher

# 학생용과 교사용 모두 생성
npm.cmd run dist:windows
```

패키징 스크립트는 실행 역할별로 앱을 빌드합니다. 역할 표식이 패키지에 포함되므로 실행 파일의 이름만 바꾸어 교사용 또는 학생용으로 전환할 수 없습니다. 역할별 빌드를 동시에 실행하지 말고 두 앱이 필요하면 `dist:windows`를 사용하세요.

## 5. 빌드 결과 확인

설치 파일은 다음 위치에 생성됩니다.

```text
release/
├── student/
│   └── win-unpacked/
│       └── ClassTime Student.exe
├── teacher/
│   └── win-unpacked/
│       └── ClassTime Editor.exe
└── windows/
    ├── ClassTime-Student-<version>-x64-Setup.exe
    └── ClassTime-Teacher-<version>-x64-Setup.exe
```

`<version>`은 `package.json`의 버전입니다. 예를 들어 버전이 `1.0.2`이면 `ClassTime-Student-1.0.2-x64-Setup.exe`와 `ClassTime-Teacher-1.0.2-x64-Setup.exe`가 생성됩니다.

```powershell
Get-ChildItem .\release\windows\*-Setup.exe
```

- `win-unpacked`: 설치하지 않고 실행해 볼 수 있는 앱 폴더입니다. 실행 파일만 떼어 이동하지 말고 전체 폴더를 유지해야 합니다.
- `windows`: 일반 사용자에게 배포할 설치 파일입니다.

기본 설치 경로는 다음과 같습니다.

| 프로그램 | 기본 설치 경로 |
| --- | --- |
| ClassTime Student | `%LOCALAPPDATA%\Programs\ClassTime\Student` |
| ClassTime Editor | `%LOCALAPPDATA%\Programs\ClassTime\Editor` |

두 프로그램은 서로 다른 설치 경로와 AppId를 사용하며 동일한 PC에 설치할 수 있습니다.

## 6. 테스트 및 배포 전 확인

배포 전에 다음 명령을 실행합니다.

```powershell
npm.cmd test
npm.cmd run build:ui
npm.cmd run dist:windows
```

Windows 전용 테스트와 일부 실제 언어 런타임 테스트는 환경에 따라 건너뛸 수 있습니다. 테스트가 실패하거나 건너뛰어진 경우 원인을 확인하세요. GitHub Actions는 Windows와 Ubuntu에서 테스트 및 UI 빌드를 실행하지만, 배포용 Inno Setup 설치 파일 생성까지 보장하지는 않습니다.

배포 전 실제 Windows 환경에서 확인할 항목:

- [ ] 학생용 및 교사용 설치 파일이 모두 생성되고 정상 설치되는지 확인
- [ ] 두 앱을 동시에 설치해도 충돌하지 않는지 확인
- [ ] 수업 파일 열기, 코드 작성·실행·채점 및 결과 제출·등록 확인
- [ ] Java와 사용하려는 추가 언어 런타임의 설치 및 실행 확인
- [ ] AI 연결 및 로컬 모델 다운로드·실행 확인(해당 기능을 사용하는 경우)
- [ ] 기존 버전에서 업데이트한 후 사용자 설정, 수업 파일, AI 모델이 보존되는지 확인
- [ ] 앱 안 업데이트(지금 업데이트·종료 시 업데이트)에서 상단 단계 표시 후 ClassTime이 닫혀도 Inno Setup 설치 진행 창이 다른 앱 위에 보이고(다른 창을 띄워 둔 상태로 확인), 재실행 설정을 끈 경우 완료 메시지가 뜨는지 확인(설치 기록: 사용자 데이터 폴더의 `app-update-install.log`)
- [ ] 프로그램 재실행 및 제거 동작 확인

내장 JDK는 `fetch:java`로 준비됩니다. `vendor/`의 다른 런타임은 해당 파일이 준비되어 있을 때 패키징 설정에 따라 포함되며, `fetch:java`가 Python·GCC·.NET·JDT LS를 모두 다운로드하는 것은 아닙니다. 추가 실행 환경은 앱의 실행 환경 관리 기능과 [런타임 설계 문서](docs/RUNTIME_DESIGN.md)를 참고하세요.

### 기존 설치가 있는 PC에서 후보 확인

설치 프로그램의 `/DIR`은 설치 경로를 지정한다. AppId, HKCU 파일 연결 및 시작 메뉴 등록은 같은 Windows 계정에서 기존 제품과 공유한다. 설치본은 별도 데이터 경로와 디버깅 스위치를 제한하므로 깨끗한 Windows 계정이나 VM에서 설치·업그레이드·재실행·제거를 검증한다. 합성 수업·워크스페이스 파일로 오프라인 사용을 확인한다. 기존 형식의 `.classtime`을 열 때 새 형식 사본에는 원본과 다른 파일명을 지정한다. [F3d 후보 검증 기록](docs/roadmaps/MULTI_TEACHER_F3D_WINDOWS_QA.md)을 참고한다.

### 설치 파일 해시 확인

릴리스에 업로드할 파일의 SHA-256을 확인하려면 다음 명령을 실행합니다.

```powershell
Get-ChildItem .\release\windows\*-Setup.exe |
    Get-FileHash -Algorithm SHA256 |
    Format-List Algorithm, Hash, Path
```

배포 시 생성된 파일명과 버전을 확인하고 실제 배포하는 파일의 해시를 기록하세요. 자동 업데이트는 다운로드한 설치 파일의 SHA-256을 검증하므로, 배포 후 파일을 임의로 교체하지 않는 것이 좋습니다. 코드 서명은 별도 절차이며 SHA-256 확인만으로 서명된 설치 파일이 되는 것은 아닙니다.

[GitHub Actions](https://github.com/tharu8813/ClassTime/actions) · [GitHub Releases](https://github.com/tharu8813/ClassTime/releases)

## 7. 자주 발생하는 오류

### Inno Setup의 ISCC.exe를 찾을 수 없습니다

Inno Setup 7 또는 6이 설치되어 있는지 확인하세요. 기본 위치가 아닌 곳에 설치했다면 다음과 같이 실제 컴파일러 경로를 지정합니다.

```powershell
# 예시: Inno Setup 7
$env:INNO_SETUP_COMPILER = 'C:\Program Files (x86)\Inno Setup 7\ISCC.exe'
Test-Path $env:INNO_SETUP_COMPILER
npm.cmd run dist:windows
```

`Test-Path`가 `False`라면 실제 설치 위치로 수정하세요. 환경 변수는 현재 PowerShell 세션에 적용됩니다.

### npm.ps1을 실행할 수 없다는 오류

PowerShell 실행 정책을 변경할 필요 없이 `npm` 대신 `npm.cmd`를 사용하세요.

```powershell
npm.cmd ci
```

### npm 패키지 설치 오류 또는 취약점 경고

Node.js 버전과 네트워크 연결을 먼저 확인하고 `npm.cmd ci`를 다시 실행하세요.

```powershell
npm.cmd audit
```

`deprecated` 및 취약점 경고 자체가 빌드 실패를 뜻하지는 않습니다. 실제 오류와 보안 영향은 확인해야 하며, 호환성을 깨뜨릴 수 있는 `npm audit fix --force`를 무작정 실행하지 마세요.

### 내장 JDK가 누락되었거나 SHA-256이 일치하지 않습니다

```powershell
npm.cmd run fetch:java
```

다운로드가 중단되었거나 ZIP이 손상되었다면 `.runtime-download/`에 있는 해당 캐시 ZIP을 확인하고 제거한 뒤 재시도하세요. 해시 검증을 우회하거나 설정의 해시를 임의로 바꾸지 마세요. 이미 다른 버전의 JDK가 `vendor/jdk/`에 있다면 해당 폴더를 별도로 보관한 뒤 다시 준비하세요.

### Windows 실행 격리 도우미 빌드 실패

Windows의 64비트 C# 컴파일러를 확인합니다.

```powershell
Test-Path "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
npm.cmd run build:sandbox
```

컴파일러가 없다면 Windows의 .NET Framework 구성 요소를 확인하세요. 학생 코드의 격리 기능을 비활성화하여 빌드 오류를 우회하지 마세요.

### 빌드 중 파일이 사용 중이거나 삭제되지 않습니다

실행 중인 ClassTime 및 개발용 Electron 프로세스를 정상 종료한 뒤 다시 빌드하세요. 사용 중인 다른 프로그램이나 외부 Ollama를 강제로 종료할 필요는 없습니다.

이전 빌드 결과로 문제가 발생하는 경우 저장소 최상위 폴더에서 생성물만 정리한 뒤 다시 빌드할 수 있습니다.

```powershell
# 먼저 필요한 설치 파일을 별도로 백업하세요.
Remove-Item -LiteralPath .\release, .\dist, .\native-bin -Recurse -Force -ErrorAction SilentlyContinue
npm.cmd ci
npm.cmd run fetch:java
npm.cmd run dist:windows
```

사용자 데이터, 수업 파일, 로컬 AI 모델 저장소 및 설치된 런타임은 삭제하지 마세요.

## 8. 관련 문서

- [ClassTime README](README.md)
- [VS Code 디버깅 안내](docs/VSCODE_DEBUGGING.md)
- [실행 환경 설계](docs/RUNTIME_DESIGN.md)
- [AI 도우미 안내](docs/AI_ASSIST.md)
- [AI 및 업데이트 개발 기록](docs/AI_UPDATE_ROADMAP.md)
- [파일 형식](docs/FILE_FORMAT.md)
- [제3자 라이선스 고지](THIRD_PARTY_NOTICES.md)
- [MIT 라이선스](LICENSE)

## 9. 비공개 교육용 설치본 후보 (Phase 9C, 승인 및 실제 검증 필요)

일반 `dist:student` / `dist:teacher` / `dist:windows`는 기본 오프라인 빌드를 유지한다. 개발 환경변수는 설치본에 주입하지 않는다. #95의 비공개 운영 정책에 따라 실제 서버와 계정 설정은 승인 후에만 사용하며, 이 절차 자체는 원격 배포 또는 학생 사용 승인이 아니다.

별도 승인된 비공개 후보를 만들 때만 저장소 밖 절대 경로에 JSON을 준비한다. 아래 주소와 키는 **테스트 예시**이며 실제 값이 아니다. 실제 빌드 전 #118에서 서버 버전/권한/DB/백업을 검증하고 승인된 주소 및 Supabase 공개 키로 교체한다. Secret, service_role 키, 운영자 ID, 메일 API 키 및 토큰은 입력 금지. JSON에는 다음 다섯 항목(프로필과 네 엔드포인트)만 허용한다.

```json
{
  "profile": "private-classroom",
  "endpoints": {
    "apiBaseUrl": "https://api.example.test",
    "supabaseUrl": "https://auth.example.test",
    "webAccountUrl": "https://account.example.test",
    "publishableKey": "sb_publishable_testfixture"
  }
}
```

```powershell
# 실제 승인된 로컬 설정 파일 경로로 변경
$profile = 'C:\\ClassTime-QA\\private-profile.json'
node scripts/package-windows.cjs all --private-config $profile
node scripts/verify-package-security.cjs all --private-config $profile
Get-ChildItem .\\release\\private-windows\\*-Setup.exe | Get-FileHash -Algorithm SHA256
Get-ChildItem .\\release\\private-windows\\*-Setup.exe | Get-AuthenticodeSignature | Select-Object Path, Status
```

- 빌드 시 고정 프로필 `electron/build-cloud.json`을 ASAR 안에 넣고 실제 ASAR의 프로필·값, 역할 및 Electron fuse를 확인한다. 일반 빌드에서는 주소/키가 비어 있어야 한다. 프로필은 빌드 종료 시 삭제한다. 이전 비정상 종료로 남은 marker가 있으면 빌드를 중단한다. 빌드가 완전히 끝났는지 확인 후 생성 marker만 정리한다. 소스에 값을 커밋하지 않는다.
- 비공개 후보의 unpacked 앱은 `release/private/<role>/win-unpacked`, 설치 파일은 `release/private-windows/ClassTime-{Student|Teacher}-Private-<version>-x64-Setup.exe`에 생성된다. 일반 설치본과 섞어 업로드하지 않는다. 공개 GitHub Releases에 비공개 후보를 등록하지 않는다.
- 비공개 설치본은 공개 GitHub 업데이트를 조회/다운로드/설치하지 않는다. 일반 오프라인 설치본의 stable/beta 업데이트 동작은 유지한다. 비공개 업데이트는 승인된 수동 설치본 교체로만 준비하며 별도의 자동 업데이트 배포 채널은 구현하지 않았다.
- 역할별 기존 AppId, 설치 경로와 사용자 데이터 위치는 유지한다. 별도 병행 설치가 아니므로 실제 운영 PC에서 시험하지 않는다. 테스트 환경에서 일반판 → 비공개 후보 및 비공개 후보 → 다음 승인 후보의 수동 설치 후 데이터, safeStorage 세션(동일 승인 Auth 환경에서만), 학습/제출 큐와 파일 연결을 확인한다. 다른 Auth 환경의 기존 세션 재사용을 가정하지 않는다. 기존 일반판으로 돌아가려면 백업과 승인된 복구 절차를 사용한다.
- 실제 설치 파일 생성, Authenticode 서명 상태와 서명자 검토, 설치/업그레이드/제거, Windows GUI, 두 PC/원격 검증은 로컬 담당자가 증적을 남겨야 한다. SHA-256은 파일 일치 확인이며 코드 서명이나 서버 승인 자체를 보장하지 않는다. ASAR 검사 범위는 역할·프로필·필수 파일·fuse이며 모든 종속성의 비밀값 검사를 대체하지 않는다.


## GitHub 호스팅 러너 설치 리허설

[Windows installer review](.github/workflows/windows-installer-review.yml)는 임시 Windows
러너에서 PR의 정확한 HEAD로 오프라인 Student와 Editor를 빌드한다. 설치 파일과
`candidate.json`은 CI artifact에 보관한다. 시나리오는 신규 설치·실행·재실행, 내장
Java 기동, 고정 SHA-256으로 검증한 2.0.0에서 업그레이드, 사용자 프로필의 합성 파일 보존,
레지스트리 파일 연결 및 제거를 검사한다. 창 핸들 검사는 Windows 화면 내용을 검증하지 않는다.
Monaco, 앱 내부 Java 채점, 설정 UI의 저장·복원 및 수업 표시 내용은 별도의 격리 화면 검증이 필요하다.


STEP 16 최종 통합 검토 브랜치 `chore/step16-final-integration`도 같은 저장소의 main 대상 Draft PR에서 기존 Windows installer review를 실행한다. 기존 codex 통합 후보의 허용 조건은 유지한다. 설치·업그레이드·연결·제거 및 패키지 검사이며 운영 배포가 아니다. 신규 CI 결과를 확인하기 전 검증 완료로 간주하지 않는다.

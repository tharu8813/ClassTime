# 온라인 교사·학생 프로그램 개발 실행

설치 파일을 만들지 않고, 실제 서버에 연결된 교사(Editor)·학생(Student) 프로그램을 개발 모드로 실행합니다. UI/UX를 화면에서 바로 확인하고 고칠 때 씁니다.

## 0. 기본 개발 위치

[AGENTS.md 8장](../AGENTS.md#8-git과-pr)에 따라 사용자 PC의 기존 `ClassTime-main` 폴더, `main` 브랜치에서 한 에이전트씩 순차 개발합니다. 작업마다 새 worktree·브랜치·PR을 만들지 않습니다. 시작 전 `git status --short --branch`, `git branch --show-current`, `git worktree list`로 경로 및 기존 변경을 확인하고 보존합니다. UI를 함께 확인한 후 검증된 변경만 로컬 main에 커밋할 수 있으며 원격 푸시·배포는 별도 승인입니다.

## 1. 한 번만 준비

1. 의존성 설치: `npm.cmd ci`
2. 서버 설정 파일을 **저장소 밖** `%USERPROFILE%\.classtime\dev-online.json`에 둡니다. 비공개 설치본을 만들 때 쓰는 프로필 JSON(`profile: "private-classroom"`, 공개 주소 3개와 publishable 키)과 형식이 같습니다. 다른 위치를 쓰려면 환경 변수 `CLASSTIME_DEV_PROFILE`에 경로를 지정합니다. 비밀 키(`sb_secret_…`, service_role)는 거부합니다.

## 2. 실행

| 명령 | 내용 |
|---|---|
| `npm.cmd run dev:online` | 교사·학생 프로그램을 함께 실행 |
| `npm.cmd run dev:online:teacher` | 교사 프로그램만 실행 |
| `npm.cmd run dev:online:student` | 학생 프로그램만 실행 |
| `node scripts/dev-online.cjs both --watch --fresh` | 빈 데이터 폴더로 처음 사용자 화면부터 확인 |

- 종료: 실행한 터미널에서 `Ctrl+C`, 또는 두 창을 모두 닫습니다.
- UI 반영: `src/`(화면·스타일)를 저장하면 UI를 다시 빌드하고, 열린 파일을 저장한 뒤 두 창을 새로 고칩니다.
- `electron/`·`core/`(메인 프로세스·엔진)를 바꾸면 `Ctrl+C` 후 다시 실행합니다.
- VS Code 실행·디버그의 "ClassTime: 학생 앱 / 교사 앱"도 같은 설정 파일로 같은 서버에 연결합니다. 설정 파일이 없으면 로그인 없이 오프라인으로 실행하고, 형식이 잘못되면 실행을 멈추고 오류를 보여 줍니다.
- VS Code 실행은 데이터 폴더(`dev-data\student-vscode`, `dev-data\teacher-vscode`)와 디버그 포트가 따로라서 `dev:online`과 동시에 실행할 수 있습니다. 로그인도 따로 한 번 해야 합니다.

## 3. 데이터 분리

| 프로그램 | 데이터 폴더 |
|---|---|
| 설치된 교사·학생 프로그램 | `%APPDATA%\ClassTime Teacher`, `%APPDATA%\ClassTime Student` (건드리지 않음) |
| 개발용 교사 | `%USERPROFILE%\.classtime\dev-data\teacher` |
| 개발용 학생 | `%USERPROFILE%\.classtime\dev-data\student` |
| VS Code 실행 교사·학생 | `%USERPROFILE%\.classtime\dev-data\teacher-vscode`, `...\student-vscode` |

`CLASSTIME_DEV_DATA`로 상위 폴더를 바꿀 수 있습니다. 로그인 세션·설정·진도는 폴더마다 따로 저장되므로 설치본과 개발용을 동시에 실행해도 섞이지 않습니다. 학생 프로그램의 중복 실행 잠금도 폴더별로 걸립니다.

## 4. 주의

- 연결된 서버는 현재 비공개 운영 중인 dev 환경입니다. 화면 확인에는 합성 수업·시험 계정을 쓰고, 실제 학생 자료를 만들거나 지우지 않습니다.
- `dev:online`은 로컬 디버그 포트(학생 9224, 교사 9225, `127.0.0.1` 전용)를 열어 새로 고침에 씁니다. VS Code 실행은 9222/9223을 씁니다. 설치본에는 적용되지 않습니다.
- 서버에 아직 배포되지 않은 기능(예: 실시간 학습 현황)은 "아직 적용되지 않았습니다"로 표시됩니다. DB 마이그레이션·Worker 배포는 별도 승인 후 진행합니다.

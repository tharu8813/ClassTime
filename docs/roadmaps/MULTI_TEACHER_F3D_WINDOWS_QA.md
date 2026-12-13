# ClassTime 2.0 F3d Windows 후보 검증

2026-12-12 KST. 이슈 [#201](https://github.com/tharu8813/ClassTime/issues/201), 후보 [Draft #262](https://github.com/tharu8813/ClassTime/pull/262). 후보 설치 파일에 들어간 제품 코드의 Git 기준은 **d0728f52a481250ac67953c498dc2429a6d52ae5**이며 제품 버전은 **2.0.1**이다. 후속 커밋은 테스트 픽스처와 검증 문서를 갱신한다. 비교한 main은 **0b7b4144**다. DEVFLOW_STOP 유지. 배포 준비 판정은 **보류**다.

## Windows 후보 및 오프라인 호환성

| 검증 | 증거 |
|---|---|
| 빌드 | Windows 11 Home x64, Node 26.13.1, Electron 45.4.1, 휴대용 Inno Setup 6.7.3. 고정 Temurin JDK 25.0.5.1+2를 `npm.cmd run fetch:java`로 검증했다. `npm.cmd run dist:windows`에서 네이티브 AppContainer 도우미, Vite 제품 UI 및 양쪽 Inno Setup 생성 성공. |
| 패키지 검사 | `node scripts/verify-package-security.cjs all`에서 Student/Editor의 역할 표시, 오프라인 프로필, 필수 파일 및 Electron fuse 통과. ASAR, JDK/Javac, JUnit, 실행 격리 도우미, 라이선스가 포함됐다. Python, MinGW, .NET SDK, JDT LS 폴더에는 안내 README만 포함됐다. |
| Student 개발 앱 | 실제 Electron에서 격리한 새 프로필로 시작하고 합성 `.classtime` 파일의 초기 설정, Monaco, Java 출력 및 정답 확인을 검증했다. 동일 프로필 재실행에서 파일 로그인 및 설정 저장소 복원을 확인했다. Cloud Auth 미로그인으로 실행했다. 기존 파일 형식은 v2.0.0 샘플로 별도 확인했다. |
| Editor 개발 앱 | 실제 Electron의 시작 화면에서 합성 `.classworkspace` 파일을 열고 Monaco, Java 실행·채점, 종료 후 다시 열기 및 내보내기 폴더 설정 복원을 확인했다. 파일 선택 결과에 시험 파일 경로를 제공했다. 두 개발 앱에서 제품 JavaScript 오류는 확인되지 않았으며 Electron safeStorage 동기 메서드의 폐기 예정 경고가 있었다. |
| 설정/연결 매트릭스 | 두 역할 모두 API 미구성·잘못된 주소·유효하지만 닫힌 루프백 포트에서 미로그인 시작 성공. 미구성 Student의 수강 및 학습 IPC는 `not_configured`를 반환했다. 설정된 API의 서비스 등록과 미로그인 권한 차단, 다른 초기화 예외의 전파는 회귀 테스트에서 확인했다. |
| 설치 및 패키지 실행 | 미실행. `/DIR`은 설치 폴더만 바꾸고 기존 AppId의 제거 등록, HKCU 파일 연결, 시작 메뉴를 건드린다. 설치본은 개발용 프로필 인수를 적용하지 않으며 `--user-data-dir`를 차단한다. 현재 계정에는 기존 2.0.0 설치 및 프로필이 있으며, 이 Windows Home 환경에서 사용할 수 있는 별도 Windows 프로필 또는 Sandbox가 없었다. 이전 2.0.0 실행 기록은 별도 근거로 보존한다. |
| 미검증 | 격리 Windows에서 설치, 설치본 오류·오프라인 파일·Monaco·실행과 채점·재시작·설정 복원, 이전 버전 업그레이드 및 제거. 연결형 패키지 후보도 미검증. |

| 설치 파일 (`release/windows/`) | 바이트 | SHA-256 | Authenticode |
|---|---:|---|---|
| ClassTime-Student-2.0.1-x64-Setup.exe | 244442288 | `E2357020A64DC4F221B7CA2A5A82B861B5281F9616DF93AAA2CFBEF0245330BE` | 서명 없음 |
| ClassTime-Teacher-2.0.1-x64-Setup.exe | 244464043 | `F62BE998ECB00517B07ADF0AA9E51C8A6C9B0A5B98B9DE30C275F557810D1938` | 서명 없음 |


## 전체 및 조건부 검증

- 최초 수정 승계 직후의 Windows 전체 `npm.cmd test`는 1,267 통과, 실패 0, 건너뜀 18이었다. 이전 기록은 1,265 통과, 실패 0, 건너뜀 19였다. 아래 표는 이전 로그의 19개를 각각 대조한 결과다.
- 선택 런타임을 추가한 Windows 전체 재실행은 1,279 통과, 실패 2, 건너뜀 5였다. 전역 JDT LS 지정으로 미설치 조건의 테스트가 실패했고 전역 지정 없이 재실행해 통과했다. 퀴즈 UI 모의 DOM에 상태 버튼 교체 동작을 추가하고 재실행해 통과했다. 최신 표준 전체 테스트는 Draft PR 체크에서 추적한다.
- Windows 변경 범위 회귀 106개와 후속 퀴즈·IDE·Student 회귀 44개가 각각 실패 없이 통과했다. 범위가 일부 겹친다. 별도로 LSP 기본 동작과 Windows AppContainer 12개가 통과했다.
- Windows 개발 Student에서 `v2.0.0`의 샘플(스키마 2) 복사본을 실행 인수로 열었다. 원본 Git blob 해시 일치와 변환 사본 생성 후 실제 Java·Python·C·C++·C# 실행 및 채점을 확인했다. Python·MinGW·.NET SDK는 격리 프로필에 기존 런타임 사본을 준비했다. Student 온라인 합성 로그인 뒤 수강 목록과 공지 조회도 실제 Electron IPC 및 루프백 HTTP로 확인했다.
- `npm.cmd run agent:check`, 스택과 #261 기준 Skills sync 및 `git diff --check` 결과는 아래에 기록한다. `agent:check`는 32개 통과, 기존 중복 설명과 DB 스냅샷 관련 경고 4건, 실패 0이었다. 변경 전 누적 Skills sync의 두 경고는 Worker API 검토와 배포 절차였다. Windows 문서 및 배포·테스트 Skill을 검증 결과에 맞춰 갱신하여 누적 배포 경고를 해소했다. Worker API 경고는 선행 스택의 검토 전용 라우트에 해당해 현재 배포 API 문서와 베이스라인을 유지했다. 최종 누적 sync는 1경고·0실패, #261 대비 sync는 0경고·0실패다.

| 이전 건너뜀 | 당시 조건 | 후속 결과 |
|---|---|---|
| Python 실행 및 채점 | `python3` 미탐지 | 세션 PATH를 지정해 통과 |
| C 실행 및 채점 | `gcc` 미탐지 | 세션 PATH를 지정해 통과 |
| C++ 실행 및 채점 | `g++` 미탐지 | 세션 PATH를 지정해 통과 |
| Linux 프로젝트의 Windows 경로 충돌 거부 | Linux 전용 | Ubuntu ClassTime CI에서 실행 |
| Phase 5 LocalDB WinForms 동시 채점·제출·재채점 | `CLASSTIME_DB_TEST_ENGINE=mssql` 및 격리 LocalDB 필요 | [일회용 Windows CI](https://github.com/tharu8813/ClassTime/actions/runs/48833252070) 통과 |
| Phase 5 MySQL Swing 동시 JDBC 채점·제출 재채점 | Linux Xvfb·격리 MySQL·Swing opt-in 필요 | [일회용 Linux CI](https://github.com/tharu8813/ClassTime/actions/runs/48833252070) 통과 |
| JDT LS 다중 파일 진단 및 문제 전환 | JDT LS와 JDK 25 이상 필요 | 설치된 JDT LS와 내장 JDK 지정 후 통과 |
| JDT LS Scanner 및 문제 전환 문법 오류 | 같은 조건 | 설치된 JDT LS와 내장 JDK 지정 후 통과 |
| Python 한글 출력과 채점 | `python3` 미탐지 | 세션 PATH를 지정해 통과 |
| C 컴파일 실행 및 캐시 재사용 | `gcc` 미탐지 | 세션 PATH를 지정해 통과 |
| C++ 컴파일 실행 | `g++` 미탐지 | 세션 PATH를 지정해 통과 |
| C 컴파일 오류와 종료 코드 | `gcc` 미탐지 | 세션 PATH를 지정해 통과 |
| C 대화형 입력·캐시·CPU 제한·진단 | 완전한 MinGW 미탐지 | `CLASSTIME_TEST_GCC` 지정 후 통과 |
| C++ 대화형 입력·캐시·CPU 제한·진단 | 완전한 MinGW 미탐지 | 같은 조건으로 통과 |
| C 채점·격리·잘못된 메모리 접근·시간 제한 | 완전한 MinGW 미탐지 | 같은 조건으로 통과 |
| C++ 0.2 호환 실행·채점 | 완전한 MinGW 미탐지 | 같은 조건으로 통과 |
| 전용 SQL Server 제한 DML·로그인 제거 | 전용 인스턴스 관리자 opt-in 필요 | 미실행. Phase 5 LocalDB와 별도 경로 |
| 전용 MySQL 임시 DB 권한·로그인 제거 | 전용 인스턴스 관리자 opt-in 필요 | 미실행. Phase 5 MySQL과 별도 경로 |
| 내장 Temurin 25의 Java 8 소스 호환 실행 | Windows 도우미와 내장 JDK 필요 | JDK 준비 후 전체 테스트에서 통과 |

환경 보완 명령은 `node --test --test-concurrency=1 tests/code-five-languages.test.cjs tests/multi-runner.test.cjs tests/native-runtime.test.cjs` (19 통과), `node --test tests/java-lsp.test.cjs` (7 통과)다. Phase 5는 소스 변경이 유지되는 당시 후보에서 수동 실행했다. 전용 DB 테스트를 위해 기존 서버 설정이나 자격 증명을 변경하지 않았다.


## 다중 교사 검증 범위

| 범위 | 확인한 결과 및 공백 |
|---|---|
| Windows 개발 Electron + 합성 HTTP API | 격리 프로필에서 실제 Editor 두 개를 띄웠다. 검색·초대 발송·목록·수락 및 거절, 독립 교사 계정 전환과 이전 계정의 강의 숨김, 공동 관리 강의 열기, 동기화 충돌 비교 표시, 연결 중단 안내·복구, 소유자 철회 완료 알림과 공동 교사 홈 복귀·저장·재접근 거부를 확인했다. 철회 확인 인수·버튼·기본 취소는 네이티브 대화상자 호출 경계에서 확인하고 테스트에서 응답만 대체했다. OS 대화상자의 화면과 실제 클릭은 미확인이다. |
| 일회용 실제 DB 및 Worker | [#257](https://github.com/tharu8813/ClassTime/pull/257)의 `40dc0bed`에서 로컬 workerd, Supabase Auth/PostgREST/Postgres, 로컬 R2 바인딩, 캐시 없는 재전송 및 세션 철회 통과. 실제 Windows에서 이 스택을 실행할 Docker와 WSL 배포판이 없다. |
| 연결된 Electron 앱 | [#260의 일회용 CI](https://github.com/tharu8813/ClassTime/actions/runs/48812124244)에서 Linux Electron의 실제 Editor 둘과 Student의 main·preload·renderer·IPC가 통과했다. 학생과 미승인 계정 차단, 계정 전환, 초대 수락·거절, 공동 열기·성적표 읽기, 복제·백업 차단, 재연결, revision 충돌, 철회 후 다음 저장·열기·성적표 차단을 확인했다. 동일 제품 코드 `d0728f52`에서 [Worker DB integration 재실행](https://github.com/tharu8813/ClassTime/actions/runs/48834701381) 성공. 작업은 일회용 스택에서 수행했다. |
| 교사 신청 웹 | [#258](https://github.com/tharu8813/ClassTime/pull/258) `7657c6da`에서 실제 Chromium·계정 페이지·일회용 Auth/API로 로그인, 신청, 대기, 승인 반영, 로그아웃 통과. 원격 Pages/Worker 및 실제 인증 메일은 미검증. |
| 관리자 웹 | [#259](https://github.com/tharu8813/ClassTime/pull/259) `c385992e`의 격리 Chromium에서 비관리자 차단, 틀린/만료 코드 거부, 추가 인증, 신청 조회, 승인·거절 및 로그아웃 통과. 정지·철회와 감사 기록은 API/DB에서 확인했다. 교사 전체 명단과 상태 관리 UI는 미완료. |
| 보안 | 온라인 서비스 생성 여부만 바뀌었다. API 설정 오류는 기존 안전 설정으로 전환해 기록한다. 두 종류의 Student IPC 모두 최상위 Student 창 검사 후 동작한다. 클라우드 인증·세션·RLS와 패키지 프로필 가드는 기존 정책을 유지한다. 공동 관리 IPC는 개발 Editor·격리 프로필·루프백 Auth/API에만 마운트된다. 패키징된 Editor에서 공동 관리 활성화는 별도 승격 작업이다. |
| 열린 기능 및 위험 | 공동 교사의 실제 공식 채점 변경·소유자 백업 및 복원·복구 후 권한 비교, Windows 연결형 GUI 전체 경로, 충돌 화면에서 검토 정책으로 차단되는 별도 사본 옵션의 표시, 계정 교체 중 진행 요청과 보조 창, 화면 키보드 탐색은 별도 확인이 필요하다. 활성 권한 철회는 검증 주기에 따라 반영되며, 이전에 끝난 쓰기나 OS에서 복사한 파일을 회수할 수 없다. |

## 전환, 복구 및 배포 순서

1. 승격할 SQL을 신규 마이그레이션으로 정리하고 파일별 의존성, EXECUTE, RLS 및 역할 정책을 검토한다. 기존 아카이브를 대조하고 기존 승인 교사, 강의, 학생 참여, 제출·성적, 감사 이력 및 객체 ID를 보존한다. 기존 공유나 교사 role을 자동 승인하지 않는다.
2. 별도 승인 후 암호화한 논리 DB 백업, R2 객체 목록과 해시 및 복구 지점을 확보한다. 일회용 복구본에 한해 새 마이그레이션을 먼저 리허설하고 전후 집계, 참조, 객체 해시와 권한 행렬을 비교한다. 메일 예산은 Worker와 Auth SMTP 사용량을 합산한다.
3. 모든 게이트 통과와 사용자 승인 후 PR을 아래 순서로 통합한다. 승인된 유지보수 창에서 백업·쓰기 및 메일 제어, DB 마이그레이션과 운영자 권한 확인, Worker 배포와 합성 계정 점검, 관리자·계정 Pages, 검증한 비공개 Editor/Student 후보 순으로 진행한다. 실제 릴리스는 배포 승인과 설치/서명 근거가 확보된 후 진행한다.
4. 접근 증가, 권한 불일치, 행·객체 참조 차이, 복구 지연 또는 메일 예산 오류가 발생하면 전환을 중단한다. 추가 쓰기와 발송을 보류하고 전환 이후 데이터를 비교한 뒤 이전 Worker/Pages와 호환되는 DB/R2 복구 지점을 선택한다. 복구본에서 기존 교사와 학생 접근, 세션 철회, RLS·RPC, 업무 데이터와 객체 해시를 다시 확인한다. 대기 메일은 자동 재전송하지 않는다.

main 병합 및 전환 작업은 별도 승인이 필요하다. 원격 DB·데이터 이전, 실제 메일, 운영 R2, Workers·Pages, DNS·키, Release 발행은 실행하지 않았다. 참고 기준은 [승격 조건](../backend/MULTI_TEACHER_PROMOTION_GATES.md), [백업·복구](../backend/PRIVATE_CLASSROOM_BACKUP_RECOVERY.md), [Windows 빌드](../../WINDOWS_BUILD.md)다.

## Stacked PR 의존성

GitHub 조회에서 #202–#262 61개가 모두 열린 Draft이고 각 PR의 유효한 base는 직전 PR의 head 브랜치다. #202는 main 기반이다. #262의 제품 커밋을 이미 누적 검증했으며 `git merge-tree --write-tree origin/main d0728f5`가 후보와 동일한 tree를 반환했다. #256의 base tip만 직접 조상이 아니다. #255 `b0a9090`과 #256 `acffd18`의 패치는 동일하며 둘의 가상 병합은 충돌 없이 #256의 tree에 일치했다. 다른 동일 패치는 확인 범위에서 세지 않았다. #185 Pages 자동 배포 및 #200 합성 R2 복구 PR은 이 스택 밖이다.

승인 이후에만 **#202 → #203 → … → #261 → #262** 순서를 적용한다. 각 선행 PR의 병합 뒤 다음 PR의 base와 diff를 확인하고 해당 HEAD의 필수 CI를 다시 검증한다. #255→#256 구간은 중복 변경이 다시 포함되지 않는지 점검한다. GitHub의 `MERGEABLE` 표시는 Git 충돌 판정이며 승격 또는 병합 승인과는 별개다.

CI 약어는 CT(ClassTime CI), RT(Runtime contracts), W(Worker API), DB(Worker DB integration), Replay(Cloud database replay), Account(Web account pages), Admin(Web admin pages)다. 아래는 보고서 작성 시점에 조회한 head별 자동 체크다. 실제 브라우저·DB·앱 통합 범위는 위 표에 명시했다. #262의 문서 포함 최종 HEAD와 CI는 [현재 PR 체크](https://github.com/tharu8813/ClassTime/pull/262/checks)에서 확인한다.

| PR | 담당 변경 | 부모 브랜치 | HEAD | CI | GitHub |
|---:|---|---|---|---|---|
| [#202](https://github.com/tharu8813/ClassTime/pull/202) | docs: define approved multi-teacher classroom transition | main | e52e98d7 | CT ✓, RT ✓ | MERGEABLE |
| [#203](https://github.com/tharu8813/ClassTime/pull/203) | test: review multi-teacher approval and invitation DB foundation | docs/approved-multi-teacher-transition | 0917c384 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#204](https://github.com/tharu8813/ClassTime/pull/204) | test: review teacher approval lifecycle and admin verification | feat/multi-teacher-db-foundation-review | e81d77f6 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#205](https://github.com/tharu8813/ClassTime/pull/205) | test: review course invitations and scoped collaboration permissions | feat/multi-teacher-approval-lifecycle-review | 6abeb56b | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#206](https://github.com/tharu8813/ClassTime/pull/206) | feat: add admin email challenge cryptographic primitives | feat/multi-teacher-course-collaboration-review | 9564a725 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#207](https://github.com/tharu8813/ClassTime/pull/207) | test: review durable admin email challenge lifecycle | feat/admin-email-challenge-crypto | 74169364 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#208](https://github.com/tharu8813/ClassTime/pull/208) | feat: add verified admin email challenge application service | feat/admin-email-challenge-lifecycle-review | 8364f00d | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#209](https://github.com/tharu8813/ClassTime/pull/209) | feat: review admin challenge RPC and gated mail adapters | feat/admin-email-challenge-service | 43ceca84 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#210](https://github.com/tharu8813/ClassTime/pull/210) | feat: review teacher approval and collaboration RPC adapters | feat/admin-email-challenge-adapters | b9cec436 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#211](https://github.com/tharu8813/ClassTime/pull/211) | feat: implement isolated multi-teacher HTTP routes | feat/multi-teacher-rpc-adapters | b4dbfef4 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#212](https://github.com/tharu8813/ClassTime/pull/212) | test: rehearse existing workspace RPC multi-teacher cutover | feat/multi-teacher-http-review | a91e58cc | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#213](https://github.com/tharu8813/ClassTime/pull/213) | test: rehearse publication grading and storage multi-teacher cutover | feat/multi-teacher-workspace-cutover-review | 4f9fa321 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#214](https://github.com/tharu8813/ClassTime/pull/214) | test: rehearse live-session scoped Worker teacher authorization | feat/multi-teacher-publication-storage-cutover-review | ca849dd4 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#215](https://github.com/tharu8813/ClassTime/pull/215) | test: wire workspace routes to scoped teacher authorization in review mode | feat/multi-teacher-worker-gate-review | 0c23c75b | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#216](https://github.com/tharu8813/ClassTime/pull/216) | test: wire publication and grading routes to review teacher scopes | feat/multi-teacher-workspace-route-review | ccacf029 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#217](https://github.com/tharu8813/ClassTime/pull/217) | test: review mixed storage and announcement access | feat/multi-teacher-publication-grading-route-review | 6fb1ea75 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#218](https://github.com/tharu8813/ClassTime/pull/218) | test: require current email proof on existing administrator review routes | feat/multi-teacher-mixed-access-review | 8374d8cd | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#219](https://github.com/tharu8813/ClassTime/pull/219) | test: harden admin credential invalidation before migration | feat/multi-teacher-admin-proof-review | 8d258da5 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#220](https://github.com/tharu8813/ClassTime/pull/220) | test: rehearse shared Worker email dispatch budget | feat/multi-teacher-admin-invalidation-review | a968fa53 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#221](https://github.com/tharu8813/ClassTime/pull/221) | test: preserve email attempts on pre-provider deferral | feat/multi-teacher-shared-email-budget-review | 38285c46 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#222](https://github.com/tharu8813/ClassTime/pull/222) | review: quarantine ambiguous email leases and preserve unspent attempts | feat/multi-teacher-email-deferral-review | 38e871f1 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#223](https://github.com/tharu8813/ClassTime/pull/223) | feat: connect review outbox Worker to recovery lease RPC | feat/multi-teacher-email-recovery-review | cd112358 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#224](https://github.com/tharu8813/ClassTime/pull/224) | review: deduplicate outbox bounce and complaint events atomically | feat/multi-teacher-email-recovery-worker-review | 664026fd | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#225](https://github.com/tharu8813/ClassTime/pull/225) | review: correlate admin OTP delivery and revoke bounced proofs | feat/multi-teacher-email-webhook-review | e7b5e060 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#226](https://github.com/tharu8813/ClassTime/pull/226) | review: connect signed Resend webhook to atomic bounce processor | feat/multi-teacher-admin-bounce-review | 724e20e9 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#227](https://github.com/tharu8813/ClassTime/pull/227) | test: rehearse shared email contention across independent PostgreSQL sessions | feat/multi-teacher-webhook-worker-review | c8cf4384 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#228](https://github.com/tharu8813/ClassTime/pull/228) | test: verify concurrent teacher approval and classroom collaboration | feat/multi-teacher-concurrency-review | d5fbcb8b | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#229](https://github.com/tharu8813/ClassTime/pull/229) | review: prevent cross-channel provider ID collisions and race OTP bounce | feat/multi-teacher-collaboration-concurrency-review | 87ecc9e6 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#230](https://github.com/tharu8813/ClassTime/pull/230) | review: rehearse populated legacy account migration and preflight blockers | feat/multi-teacher-provider-integrity-review | c7b36ca2 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#231](https://github.com/tharu8813/ClassTime/pull/231) | review: propose separately authorized legacy owner teacher bootstrap | feat/multi-teacher-migration-preflight-review | edae43d8 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#232](https://github.com/tharu8813/ClassTime/pull/232) | test: preserve populated legacy learning and grading records through teacher cutover | feat/multi-teacher-bootstrap-review | f6133789 | CT ✓, Replay ✓, RT ✓, DB ✓ | MERGEABLE |
| [#233](https://github.com/tharu8813/ClassTime/pull/233) | feat(review): teacher application account page and approval state preview | feat/multi-teacher-learning-migration-review | df683323 | CT ✓, RT ✓, Account ✓ | MERGEABLE |
| [#234](https://github.com/tharu8813/ClassTime/pull/234) | feat(review): teacher account HTTP adapter and async application state | feat/multi-teacher-account-web-review | 4e60ba9c | CT ✓, RT ✓, Account ✓ | MERGEABLE |
| [#235](https://github.com/tharu8813/ClassTime/pull/235) | feat(review): isolated teacher administration and email proof preview | feat/multi-teacher-account-api-review | e09d7d6d | CT ✓, RT ✓ | MERGEABLE |
| [#236](https://github.com/tharu8813/ClassTime/pull/236) | feat(review): administrator auth controller, teacher HTTP contracts and admin CI | feat/multi-teacher-admin-web-review | 6af67db2 | CT ✓, RT ✓, Admin ✓ | MERGEABLE |
| [#237](https://github.com/tharu8813/ClassTime/pull/237) | feat(review): Editor collaboration permissions and invitation transport | feat/multi-teacher-admin-api-review | d871dbbe | CT ✓, RT ✓ | MERGEABLE |
| [#238](https://github.com/tharu8813/ClassTime/pull/238) | feat(review): Editor invitation dialogs and account-bound IPC registration candidate | feat/multi-teacher-editor-review | f8afc342 | CT ✓, RT ✓ | MERGEABLE |
| [#239](https://github.com/tharu8813/ClassTime/pull/239) | feat(review): bind collaboration IPC to desktop login generation | feat/multi-teacher-editor-invitation-review | b47bb114 | CT ✓, RT ✓ | MERGEABLE |
| [#240](https://github.com/tharu8813/ClassTime/pull/240) | fix(review): preserve explicit legacy owner approval in teacher status DTO | feat/multi-teacher-session-bound-review | a00d6ed5 | CT ✓, Replay ✓, RT ✓, Account ✓, W ✓, DB ✓ | MERGEABLE |
| [#241](https://github.com/tharu8813/ClassTime/pull/241) | feat(review): owner-scoped approved teacher discovery API | feat/multi-teacher-legacy-status-review | a24d89b8 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#242](https://github.com/tharu8813/ClassTime/pull/242) | feat(review): owner-scoped course collaborator roster and management | feat/multi-teacher-discovery-review | afd97ac8 | CT ✓, Replay ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#243](https://github.com/tharu8813/ClassTime/pull/243) | feat(review): connect teacher account page to local authenticated API | feat/multi-teacher-course-roster-review | 277ca4d3 | CT ✓, RT ✓, Account ✓ | MERGEABLE |
| [#244](https://github.com/tharu8813/ClassTime/pull/244) | feat(review): local administrator authentication and additional-proof approval flow | feat/multi-teacher-account-local-integration-review | 872de32b | CT ✓, RT ✓, Admin ✓ | MERGEABLE |
| [#245](https://github.com/tharu8813/ClassTime/pull/245) | feat(review): teacher picker and immutable per-window collaboration session | feat/multi-teacher-admin-local-integration-review | 49d9d161 | CT ✓, RT ✓ | MERGEABLE |
| [#246](https://github.com/tharu8813/ClassTime/pull/246) | fix(review): isolate workspace list cache and UI across login generations | feat/multi-teacher-editor-session-picker-review | d70e537b | CT ✓, RT ✓ | MERGEABLE |
| [#247](https://github.com/tharu8813/ClassTime/pull/247) | fix(review): bind binary transfers and retry paths to login generation | feat/multi-teacher-list-isolation-review | 47a60638 | CT ✓, RT ✓ | MERGEABLE |
| [#248](https://github.com/tharu8813/ClassTime/pull/248) | fix(review): bind workspace workflows and queue claims to login generation | feat/multi-teacher-binary-session-isolation-review | 33777bf5 | CT ✓, RT ✓ | MERGEABLE |
| [#249](https://github.com/tharu8813/ClassTime/pull/249) | fix(review): authorize managed file entry and isolate recent workspace history | feat/multi-teacher-workflow-session-isolation-review | d8a47206 | CT ✓, RT ✓ | MERGEABLE |
| [#250](https://github.com/tharu8813/ClassTime/pull/250) | feat(review): isolate and mount local Electron collaboration IPC bootstrap | feat/multi-teacher-managed-file-entry-review | 7130cd23 | CT ✓, RT ✓ | MERGEABLE |
| [#251](https://github.com/tharu8813/ClassTime/pull/251) | feat(review): bind Editor collaboration manager to local IPC session lifecycle | feat/multi-teacher-electron-local-bootstrap-review | a97c5899 | CT ✓, RT ✓ | MERGEABLE |
| [#252](https://github.com/tharu8813/ClassTime/pull/252) | fix(review): invalidate active Editor on withdrawn permission or login transition | feat/multi-teacher-editor-manager-binding-review | 98a1641d | CT ✓, RT ✓ | MERGEABLE |
| [#253](https://github.com/tharu8813/ClassTime/pull/253) | fix(review): protect workspace backup, recovery, clone and export boundaries | feat/multi-teacher-active-editor-revocation-review | 78339e58 | CT ✓, RT ✓ | MERGEABLE |
| [#254](https://github.com/tharu8813/ClassTime/pull/254) | test(review): compose multi-actor teacher lifecycle across Worker routes | feat/multi-teacher-portable-access-review | 1b2c5126 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#255](https://github.com/tharu8813/ClassTime/pull/255) | test(review): exercise multi-teacher lifecycle against disposable Auth and PostgREST | feat/multi-teacher-lifecycle-integration-review | b0a9090d | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#256](https://github.com/tharu8813/ClassTime/pull/256) | test(review): connect disposable SQL lifecycle to local R2 binding | feat/multi-teacher-disposable-db-integration-review | 22103c65 | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#257](https://github.com/tharu8813/ClassTime/pull/257) | test(review): exercise multi-teacher lifecycle in local workerd runtime | feat/multi-teacher-local-r2-integration-review | 40dc0bed | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#258](https://github.com/tharu8813/ClassTime/pull/258) | test(review): exercise teacher approval application in isolated Chromium | feat/multi-teacher-workerd-integration-review | 7657c6da | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#259](https://github.com/tharu8813/ClassTime/pull/259) | test(review): exercise administrator approval in isolated Chromium | feat/multi-teacher-browser-application-review | c385992e | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#260](https://github.com/tharu8813/ClassTime/pull/260) | test(review): exercise ClassTime Editor collaboration in disposable CI | feat/multi-teacher-admin-browser-review | f87b9d8d | CT ✓, RT ✓, W ✓, DB ✓ | MERGEABLE |
| [#261](https://github.com/tharu8813/ClassTime/pull/261) | docs(review): record multi-teacher promotion and rollback gates | feat/multi-teacher-desktop-application-review | d06c526b | CT ✓, RT ✓ | MERGEABLE |
| [#262](https://github.com/tharu8813/ClassTime/pull/262) | Student 오프라인·이전 수업 파일, Editor 협업 UI, Windows 검증 | docs/multi-teacher-promotion-preflight | 876b2ac7 | PR 체크 참조. 제품 DB CI ✓ | MERGEABLE |

# ClassTime 2차 UI/UX Phase 8 — 통합 검증 기록 (초기 기준선)

- 상태: **진행 중 / 출시 승인 아님**
- 기준 커밋: [056c04d](https://github.com/tharu8813/ClassTime/commit/056c04d177317a88e3294e439e4b20dda7c56e24), package.json 1.1.0
- 2026-12-06 KST. 2차 Phase 1~7 변경 전 기준선; 실제 변경의 최신 HEAD마다 다시 기록한다.
- 최초 및 재조회 시 열린 PR 없음. `ui-v2/phase-1-design-system`, `ui/phase3-editor-authoring-v2`는 기준선과 동일한 SHA였음. 다른 브랜치의 진행 여부는 미확정.
- 이전 UI/UX PR #50, #52, #53, #51은 이미 main에 병합된 1차 작업이며 새 PR로 계산하지 않는다. 시스템 PR #54~59 및 정리 #60의 변경을 보존한다.
- main 및 타 단계 브랜치는 수정/병합하지 않는다. 사용자의 명시적인 main 병합 지시 필요.

## 기준선 증거

| 항목 | 결과 |
|---|---|
| [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47646497159) | Ubuntu npm test/UI build 성공; Windows 3개 shard 및 summary 성공; Windows shard 1 UI build 성공 |
| [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47646497027) | 성공 |
| DB 통합 workflow | 이 기준 SHA의 push run에서 확인되지 않음; 검증 별도 |
| Windows 패키징/설치 | 미실행 (build:ui는 설치 프로그램 빌드 아님) |
| 실제 GUI, 성능, 시각 검증 | 미실행 |
| 새 Phase PR 간 비교 | 대상 PR 없음; 충돌 여부 미확정 |

기존 CI는 Windows 3개 shard, 파일별 직렬 실행, Linux 동시성 2를 사용한다. Windows 기본 shard는 CLASSTIME_CI_NO_LOCAL_DB=1이며 DB 통합 workflow가 별도다. tests/offline-workflow.test.cjs는 교사 배포→학생 학습→서명 제출→교사 검증·재채점→복원 IPC 시나리오를 포함하지만 Windows/JDK 조건에 따라 skip될 수 있고 실제 GUI는 아니다. tests/design-foundation.test.cjs는 18개 CSS import의 고정 순서와 파일 목록을 검증하므로 CSS 모듈 추가 시 명시적인 의도 검토가 필요하다. 테스트 삭제·완화 금지.

## 단계별 계약 / 충돌 후보 (위험 예측, 실제 버그 아님)

| Phase | 보존 및 확인 | 주요 경계 |
|---|---|---|
| 1 | CSS cascade, 공통 토큰/모달, 알림, 키보드·모션 | workspace.css, styles, shared/dom, ide-settings |
| 2 | 집중 모드, 복습 읽기 전용, 횟수/점수, 파일 생성과 전달 구분 | student-workspace, shared/ide-shell, check-result, AI/제출 |
| 3 | 문제별 관련 설정, 저장·배포 검증, 필수 컨트롤, 추후 채점 | teacher-workspace, teacher.js, 공통 IDE, gradebook |
| 4 | 오류 위치 이동, C#·Java 자동완성/정리, 실제 파일 이동·참조, 권한 | ide-shell, code-workbench, run-console, project-tree, 학생/교사 |
| 5 | Skill/도구 정책, 대화 범위, 권한·취소, 요청 중 상태 | ai-*, ide-shell, 학생/교사, AI IPC |
| 6 | 첫 실행 마법사, 최근 파일, 시작 전 패널 숨김, 실행 환경 | student/teacher 진입점, app-settings, startup-wizard, ide-settings |
| 7 | 공식 점수, 선택/검색/페이지, 재채점, 제출/복원/CSV | teacher-gradebook, teacher.js, student-submission-summary, gradebook IPC |

PR 번호/HEAD/기준 SHA/변경 파일/삭제 파일/공통 파일/검증 근거/완료 선언을 각 단계마다 기록한다. 이름이 겹치면 실제 diff hunk와 호출 계약을 비교하고, 이름이 겹치지 않아도 CSS selector, IPC payload, settings key, 상태 전환의 의미 충돌을 확인한다. 개별 PR CI와 통합 SHA CI는 별개다. 진행 중 브랜치 임의 수정·병합 금지.

## 회귀 검증 매트릭스 (전부 아직 미실행)

- 환경: 1366×768, 1920×1080, 2560×1440 × Windows 100/125/150/200% × light/dark/contrast × student/teacher = 72 조합. 실제 모니터 배율과 OS work area, logical DIP, devicePixelRatio, 앱 창 최소 크기 및 최대화 상태를 각각 기록한다. 실제 Windows 배율은 Chromium emulation으로 대체하지 않는다.
- 각 환경의 시작 화면, 마법사, 설정, 작업 공간, 모달, 패널, 콘솔, 성적 목록에서 잘림·가로 스크롤·접근 불가 작업·대비·포커스 검사. 특히 BrowserWindow 최소 960×640 DIP이므로 1366×768 / 150~200%에서 work area보다 큰 위험 (실측 필요). 학생 미리보기 최소 960×640, 제출 검토 최소 900×600도 별도 검증.
- 접근성: Tab/Shift+Tab, Enter/Esc, 키보드 메뉴 및 드래그 대체, 모달 진입/포커스 복원, Windows Narrator/NVDA 실제 읽기, 한국어 IME 조합 도중 Enter·단축키·AI 전송 방지, OS 및 앱 모션 감소. 색만으로 상태 전달 금지.
- 전체 동선: 새 classworkspace → 수업/문제/테스트 → 배포 검증 → classtime → 학생 인증/환경 안내 → 문제 실행/오답/정답/복습/추가·연습 확인 → classresult 생성 → 교사 가져오기·승인·재채점 → 공식 점수/CSV/복원. 실제 파일 전달 여부와 생성은 구별. 이전 버전 fixture 및 기존 점수/횟수/권한 보존.
- 언어: Java, Python, C, C++, C# 각각 생성/편집/실행/중지/오류 이동/채점/제출; C# .NET Framework 콘솔/WinForms, Java Swing, 외부 IDE, MySQL/MSSQL, 객관식·빈칸·단답·이론·추후 채점, 기타 지원 문제 유형은 최신 schema와 대조해 추가. 환경 실패는 학생 점수/횟수 차감 금지 계약 확인.
- AI: 학생/교사 연결 성공·실패, 모델 목록, 컨텍스트/교사 추가 요청, @ 도구 선택/승인, 주석/강조/메모, 응답 중지, 문제 변경 중 늦은 응답, 연결 끊김, 오프라인 안내; 실제 provider 테스트는 테스트 계정/키를 사용하고 증거에 비밀값 금지.
- 복구: 저장 실패(읽기 전용/디스크 오류), 저장 중 종료, 강제 종료 후 재열기, 외부 파일 변경/충돌, 업데이트 실패, 런타임 누락. 원본 및 백업 보호, 재시도 동선 확인.

## QA 실행 도구

- `node scripts/qa-phase8-overlap.cjs <기준 SHA> <Phase1 ref> <Phase2 ref> ...` : 로컬에 ref를 fetch한 후 읽기 전용 비교. 각 merge-base와 head를 기록하며 변경/삭제/rename 양쪽 경로의 중복을 탐지. 충돌 판정이나 병합은 하지 않는다.
- 실제 Windows 개발 환경에서 `npm ci`, `npm run build:ui`, `node scripts/qa-phase8-capture.cjs <아직 없는 출력 폴더>` 실행. 기존 개발 전용 --capture 및 격리 userData/Documents/toolchain 경로 재사용. 앱을 열어둔 채 실행하지 말고 전용 테스트 PC/VM에서 실행. 두 역할 PNG, 로그, report.json 생성. 최초 실행 화면 캡처에 한정; 자동화 성공은 시각 승인 아님. PNG 헤더 검사만 수행(픽셀 비교 아님). 실패 시 임시 QA 프로필 유지. 기존 sandbox 복구 등 호스트 공용 경로 영향은 전용 VM으로 제한.
- 기존 Node 테스트는 삭제하지 않는다. 변경 범위 테스트 먼저, 모든 단계 통합 시 npm test (전체), npm run build:ui, Windows npm run dist:windows 및 설치·실행 검증. DB/GUI 관련 변경 시 해당 기존 workflow도 검증한다.
- 캡처를 재현 가능한 실제 Windows 환경에서 확보한 뒤 SHA/OS/DPI/테마/fixture별 승인 baseline과 비교. UI 변경으로 인한 차이는 검토하며 무조건 이미지 재승인하지 않는다. 스크린리더와 실제 IME는 수동 증거를 별도로 기록한다.

## 성능 측정 계획 (측정값 없음)

같은 PC/전원 설정/런타임에서 동일 fixture로 기준 SHA와 통합 SHA를 비교. 시작 cold/warm 각 5회, 나머지 20회 이상, p50/p95/최댓값·실패 수. 시작은 프로세스 시작→조작 가능한 화면, 문제 전환은 클릭→편집기 준비, 입력은 키 입력→프레임 표시, 성적은 100/1000/5000명 합성 자료로 초기 로딩/필터/IPC 크기, AI는 패널 열기·긴 대화 렌더/스크롤/취소. 캡처 스크립트의 elapsedProcessMs는 5초 대기와 종료까지 포함하므로 시작 시간으로 사용하지 않는다. 제안 게이트: 동일 조건에서 p95 20% 이상 악화 시 원인 조사(실측 후 기준 확정).

## 발견사항 및 종료 기준

| 우선순위 | 항목 | 상태 |
|---|---|---|
| P0 | 실제 데이터 손실, 공식 점수/횟수 오류, 권한 위반, 실행 불가 | 검사 예정; 확인된 결함으로 집계하지 않음 |
| P1 | Windows 고배율 최소 창 크기, CSS cascade/공통 상태 충돌 | 정적 위험; 실측/diff 필요 |
| P1 | 기존 CI에 Electron GUI 및 설치 빌드 검증 없음 | CI 정의 확인; 별도 검증 필요 |
| P2 | 화면 일관성/성능/접근성 | 측정 및 사용자 동선 검증 필요 |

최종 검증 전 완료 표시 금지. P0/P1 결함 해결 및 회귀 확인, P2 잔여 위험 명시, 최종 SHA와 PR/변경 파일, 실제 화면 및 테스트 결과 첨부. 미실행 항목은 PASS로 기록하지 않는다. 초기 작업에서는 GitHub 연결을 통한 정적 검토만 수행했으며 실행 환경에서 GitHub clone DNS 실패, Windows GUI 및 실제 빌드 불가. 추가 QA 스크립트의 실제 실행 및 시각 baseline 확정은 아직 하지 않았다.

## 후속 스냅샷 — 2차 브랜치 초기 변경 확인

초기 PR 미생성 상태 이후 7개 브랜치의 pinned head를 기준 SHA와 비교했다. 모두 기준선에서 분기. 진행 중이므로 이후 재조회 필요.

| Phase | HEAD | 변경 파일 수 | PR (마지막 조회) |
|---|---|---:|---|
| 1 | 233b435 | 11 | #63 open |
| 2 | 717adb1 | 5 | 아직 조회되지 않음 |
| 3 | 1e41780 | 5 | #62 draft |
| 4 | 92af0bc | 10 | #61 draft |
| 5 | ba6e83e | 7 | #64 draft |
| 6 | da65cac | 1 | 아직 조회되지 않음 |
| 7 | 056c04d | 0 | 아직 조회되지 않음 |

총 39개 변경 경로, 같은 경로를 수정한 단계는 0건 (해당 SHA의 compare API 결과에 한정). 삭제 파일 0건. 의미 충돌은 여전히 미검증. Phase 1 공통 dom/CSS ↔ Phase 3/6 모달·설정, Phase 2 학생 상태 ↔ Phase 4 실행/IDE, Phase 4 콘솔 포커스 ↔ Phase 5 AI/IME, Phase 2 제출 요약 ↔ 향후 Phase 7 성적·제출을 우선 검사한다. #61/#62의 일부 주요 소스 패치를 확인: 실행 중 클래스 보존 및 IME 보호, 교사 문제 유형별 탭/저장 상태 갱신. 실제 GUI와 통합 테스트는 미수행. #62에서 이전 저장의 warning이 새 편집 발생 시 대기 상태로 대체되므로 백업 경고 전달이 유지되는지 검증 필요 (버그 확정 아님).

PR CI 조회 결과 (해당 SHA):
- #63: Runtime contracts [completed/success] (run 47648950070); ClassTime CI [in_progress/pending] (run 47648950038)
- #62: ClassTime CI [in_progress/pending] (run 47648884878); Runtime contracts [completed/success] (run 47648884829)
- #61: ClassTime CI [in_progress/pending] (run 47648845216); Runtime contracts [completed/success] (run 47648845214)
- #64: ClassTime CI [in_progress/pending] (run 47648951615); Runtime contracts [completed/success] (run 47648951616)

QA 스크립트 2개는 작성 시 V8 구문 파싱만 확인했다. Node/Git 실제 동작 및 Electron 실행은 미검증. 다른 단계 PR의 CI 반복 실행을 피하기 위해 Phase 8 브랜치만 준비하고 이 시점에는 PR을 열지 않았다.

## 2차 교차 검증 — 전체 7개 PR 생성 후

기준 main은 여전히 056c04d. 아래는 고정 HEAD 기준이며 계속 변경되는 PR의 최신 상태와 다를 수 있다. 58개 변경 경로(중복 포함), 고유 55개, 중복 3개. 조회 당시 각 PR의 main 상대 mergeable=true; 상호 병합 성공은 보장하지 않음.

| Phase | PR | HEAD | 경로 수 | CI 스냅샷 |
|---|---|---|---:|---|
| 1 | [#63](https://github.com/tharu8813/ClassTime/pull/63) | 233b435 | 11 | [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47648950070): success; [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47648950038): success |
| 2 | [#65](https://github.com/tharu8813/ClassTime/pull/65) | dc8c3d5 | 6 | [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47649060473): success; [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47649060521): cancelled |
| 3 | [#62](https://github.com/tharu8813/ClassTime/pull/62) | 1e41780 | 5 | [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47648884829): success; [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47648884878): failure |
| 4 | [#61](https://github.com/tharu8813/ClassTime/pull/61) | 92af0bc | 10 | [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47648845214): success; [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47648845216): failure |
| 5 | [#64](https://github.com/tharu8813/ClassTime/pull/64) | d530ad0 | 7 | [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47649122470): success; [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47649122319): in_progress |
| 6 | [#67](https://github.com/tharu8813/ClassTime/pull/67) | 605dc2d | 9 | [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47649261729): in_progress; [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47649261762): success |
| 7 | [#66](https://github.com/tharu8813/ClassTime/pull/66) | ab8b0c0 | 10 | [Runtime contracts](https://github.com/tharu8813/ClassTime/actions/runs/47649097751): success; [ClassTime CI](https://github.com/tharu8813/ClassTime/actions/runs/47649097816): cancelled |

### 중복 변경 경로

- src/styles/settings-and-base.css (#63/#67): #63은 토큰 기반 padding/focus/icon 규칙, #67은 파일 끝에 설정 검색/런타임 CSS 추가. 비교한 diff의 수정 라인은 다르지만 GUI에서 토큰·좁은 창과 검색창의 결합 검증 필요.
- src/shared/student-submission-summary.mjs (#65/#66): #65는 평가 전용 집계, #66은 제한된 detail 포매터. API 의미 충돌 및 호출부 연동 필요.
- tests/student-submission-summary.test.cjs (#65/#66): 같은 파일 끝에 별도 테스트를 추가. 양쪽 테스트를 유지하고 합성 통합 케이스 추가 필요. 실제 git merge 미실행.

### P1-QA-001 제출 확인창의 긴 detail로 제출 파일 생성 차단 (함수 재현)

재현 기준: #65 dc8c3d5, #66 ab8b0c0, 기준 main의 electron/native-dialogs.cjs. GitHub에서 파일 원문을 받아 V8에서 순수 함수 및 #65 호출부의 detail 생성 표현식을 실행하고 Electron 대화상자만 mock 처리했다. 실제 GUI 아님. 200개 합성 문제, 앞 20개 assessmentMode='assessment', 나머지 180개 미완료, title='아주 긴 문제 이름'.repeat(20), lesson.title='수업', progress={}, saveState={tone:'err',message:'저장 실패'}.

- #65 detail 길이 42,435자. 기존 native confirm은 4,000자 초과를 거절: '확인 창에 표시할 내용이 올바르지 않습니다.' 기존 main부터 존재한 무제한 detail 위험이 아직 남아 있음.
- #66 포매터를 #65 summary와 조합하면 3,627자이지만 평가 전용 20 집계 및 저장 실패 경고 누락. #66 helper는 #65 학생 호출부에 아직 연결되지 않은 상태.
- 요구 계약: total=passed+deferred+assessment+incomplete; 4,000자 이하, 생략 수 안내, 저장 경고 보존, 파일 생성과 수신 구분, 기존 native dialog 검증 완화 금지.
- 조치: [#65 리뷰 전달](https://github.com/tharu8813/ClassTime/pull/65#issuecomment-7457420220), [#66 리뷰 전달](https://github.com/tharu8813/ClassTime/pull/66#issuecomment-7457420606). 담당 단계 간 수정 요청; 해당 브랜치 직접 수정/병합 없음. 해결 후 pinned HEAD에서 재현 및 통합 회귀 재검증 필요.

별도 CI rerun/새 PR/병합 없음. 실제 checkout은 DNS 제한으로 여전히 불가. 72개 Windows GUI 환경 및 실제 성능, 설치 빌드 검증은 미실행. 위 함수 재현은 전체 테스트와 구분한다.

### CI 실패 원인 및 후속 HEAD 재검증

- #62 1e41780: Ubuntu 및 Windows shard 3에서 teacher-workspace.test.cjs 1건 실패, teacher-workspace.mjs:912 statusNode.dataset.tone (테스트 DOM에 dataset 없음). 후속 663e142의 setAttribute('data-tone', ...) 수정 확인; 후속 CI는 아직 검증하지 않음.
- #61 92af0bc: Ubuntu 7건 및 Windows 3 shards 합계 7건 실패. code-workbench.mjs:217 editor.getModel이 기존 mock에 없고, 일부 후속 UI children 오류. 후속 6af228d의 select 경로 getModel?.() 수정 확인; 기존 assertion 유지 및 후속 CI 확인 필요.
- #65 958b1b1: P1-QA-001 대응으로 포매터 및 호출부 연결/평가 집계/저장 경고/전달 안내 반영 확인. 실제 커밋 원문 함수와 mock native confirm으로 0, 1, 200, 5000개 문제 × 일반/긴 저장 경고 = 8건 통과. 200개 재현 케이스 3436자, 최대 3735자. 전체 GUI와 통합 CI는 별도.
- #66 6d87d0a에는 이전 포매터 정의가 여전히 존재함. #65 수정이 통합 과정에서 덮이지 않도록 두 PR의 중복 모듈과 테스트를 최종 통합할 때 재검증. P1-QA-001은 #65 함수 수준 수정 확인, 통합 완료 전까지 미종결.

CI 로그 근거: #62 [Ubuntu job](https://github.com/tharu8813/ClassTime/actions/runs/47648884878/job/146080113453), [Windows shard 3](https://github.com/tharu8813/ClassTime/actions/runs/47648884878/job/146080113664); #61 [Ubuntu job](https://github.com/tharu8813/ClassTime/actions/runs/47648845216/job/146079996705), Windows 각 shard. 기존 실패를 무조건 재실행하지 않았으며 담당 세션 수정 확인 후 새 HEAD CI를 확인한다.

## 3차 검증 — 7개 개별 PR CI 성공 및 병합 충돌 대비

기준 main: 056c04d. 고정 HEAD 기준 Runtime contracts와 ClassTime CI가 모두 성공했다(각각 7/7). 최종 통합 CI 및 GUI의 성공을 의미하지 않는다.

| Phase | PR | HEAD | 파일 수 | ClassTime CI | Runtime contracts |
|---|---|---|---:|---|---|
| 1 | #63 | 793352e | 16 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649642194) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649642111) |
| 2 | #65 | 958b1b1 | 6 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649710867) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649710855) |
| 3 | #62 | 663e142 | 7 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649678754) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649678648) |
| 4 | #61 | 6af228d | 12 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649684258) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649684153) |
| 5 | #64 | 1dab6d7 | 8 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649778677) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649778684) |
| 6 | #67 | 9f7e3cd | 10 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649733643) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649733620) |
| 7 | #66 | 6d87d0a | 10 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649596677) | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47649596643) |

69개 변경 경로, 고유 65개, 중복 4개. 추가 중복 src/shared/context-menu.mjs (#63/#61): 동일 keydown 위치에 두 PR이 서로 다른 IME 가드를 추가. 통합 시 Phase 1의 restorePopupFocus, menuitem tabIndex=-1, focusout 닫기와 Phase 4의 defaultPrevented/isComposing/keyCode===229 가드 및 열기 가드를 모두 보존. 중복 가드 및 제거 중 focusout 재진입을 검증한다. settings-and-base.css (#63/#67)는 다른 위치의 변경이며 공통 토큰 및 검색 CSS를 보존한다. 제출 summary 및 test (#65/#66)는 동일 파일에 포매터/테스트 추가로 충돌 가능성 높음. #65의 평가 집계 및 저장 경고 포매터가 더 포괄적이고, #66 추가 테스트는 함께 유지해야 한다.

### 읽기 전용 병합 사전 검사

`node scripts/qa-phase8-merge-preview.cjs <base SHA> <ref1> <ref2> ...` (먼저 필요한 ref를 로컬에 fetch). 동일 기준점에서 변경한 중복 UTF-8 텍스트 파일에 대해 Git merge-file 3-way 검사를 수행하고 text-clean/conflict/manual을 JSON으로 출력한다. 임시 파일만 사용하며 ref, 인덱스, 워크트리, 다른 세션 브랜치에 쓰지 않는다. 삭제/바이너리/다른 기준점은 manual로 분류한다. 전체 트리, 이름 변경, 모드 및 의미 충돌을 해결하지 않으며 text-clean은 출시 승인 근거가 아니다.

로컬 Git 임시 저장소에서 clean/conflict/delete의 분류와 HEAD 및 worktree 불변성을 확인했다. 동일한 fixture 재현용 테스트: `node --test scripts/qa-phase8-merge-preview.test.cjs` (opt-in, 기존 전체 CI에 추가하지 않음). 실제 저장소 Git checkout은 DNS 제한으로 실패했으므로 실제 7개 ref의 Git merge-file 실행 결과로 오인하면 안 된다. 위 4개 중복 경로 판단은 GitHub diff 검토에 근거한다.

main 또는 작업 중인 PR을 병합하지 않았고, CI 재실행 및 신규 PR 생성도 하지 않았다. 실제 Windows GUI/배율/성능/설치 빌드는 미검증이다.

## 4차 검증 — 실제 공통 계약 조합 및 CI 재실패

기준 main 056c04d 유지. 아래는 조회 시점의 고정 HEAD이며 이후 변경은 별도로 확인한다.

| Phase | PR | HEAD | 파일 수 | ClassTime CI | Runtime contracts |
|---|---|---|---:|---|---|
| 1 | #63 | f2fea85 | 18 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47652197690) | PASS |
| 2 | #65 | 185a1b4 | 6 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47652130862) | PASS |
| 3 | #62 | e21c77f | 8 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47652131115) | PASS |
| 4 | #61 | 7b896b2 | 12 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47652084997) | PASS |
| 5 | #64 | 62732b3 | 8 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47652196810) | PASS |
| 6 | #67 | 85344aa | 11 | [FAIL](https://github.com/tharu8813/ClassTime/actions/runs/47652142229) | PASS |
| 7 | #66 | b4a3666 | 11 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47652180643) | PASS |

74개 경로(중복 포함), 고유 70개, 중복 4개. #65가 이후 ad5b65a로 이동했으며 해당 HEAD의 Runtime contracts 성공, ClassTime CI [취소](https://github.com/tharu8813/ClassTime/actions/runs/47653074717). 따라서 위 6/7은 초기 고정 스냅샷 결과이며 최신 #65를 PASS로 승계하지 않는다.

### P1-QA-001 재확인

#65 185a1b4 및 ad5b65a 모두 #66 b4a3666과 다음 두 Git blob SHA 및 내용 일치:
- src/shared/student-submission-summary.mjs: d4d60c6a444d9fae04f7a4e0e16dae139e802a27
- tests/student-submission-summary.test.cjs: ab7b121c241c5384fec425aac82fffb0cf458704

두 단계의 충돌 위험 해소 확인. 단 최종 통합 이후 post-integration gate 재실행 전에는 출시 승인하지 않음.

### P1-QA-002 공통 우클릭 메뉴의 의미 충돌 사전 검증

#63 f2fea85의 context-menu.mjs에 #61 7b896b2의 keydown/open 가드를 정확한 원문 행으로 조합한 메모리 후보. Phase 1의 실제 restorePopupFocus 함수와 tests/context-menu.test.cjs의 focus DOM fixture를 사용. 코드 조합 외 실제 저장소 병합, 파일 쓰기, Electron 실행 없음. 16개 assertion 통과: IME 조합/229/이미 처리된 이벤트에서 메뉴 열기 방지(3), 키보드 열기/탭 인덱스(2), IME 탐색/Esc 보호(2), End 탐색(1), 처리된 Esc 무시(1), Esc 닫기/포커스 복원(2), 외부 포커스 닫기/유지(2), 중복 실행 및 제거 방지/리스너 정리(3). 실제 Windows IME 및 스크린리더는 미검증. 최종 통합 때 동일한 의미로 조합하고 기존 테스트 보존.

추가 opt-in gate: `node --test scripts/qa-phase8-cross-phase.test.cjs` 는 **전체 변경이 통합된 후보 checkout**에서만 실행한다. QA 기준선에는 해당 제품 함수가 없으므로 실행하면 실패할 수 있다. 공통 메뉴 16개 assertion 및 제출 8개 native mock 검사를 재현. 파일 자체 구문 파싱 확인; 실제 통합 checkout에서 Node 테스트 전체 실행은 미수행. 기존 CI나 성공 조건을 수정하지 않음.

### Phase 6 CI 실패 원인

- Ubuntu/Windows shard 1: tests/app-settings-ui.test.cjs:167, true !== false (미저장 확인/닫기 흐름).
- Ubuntu/Windows shard 3: tests/toolchain.test.cjs:256의 progress payload 기존 deepEqual에 itemLanguage:null 추가로 불일치. 단일 언어 계약과 pack 작업 식별자/개별 언어 분리의 의미를 조율해야 함.
- Windows shard 3: Roslyn event completion timeout. 제품 변경과 독립된 타임아웃 가능성 있으나 원인 확정 전 재실행 남발 금지.
- 담당 [#67 검토 댓글](https://github.com/tharu8813/ClassTime/pull/67#issuecomment-7457907692) 등록. 로그: [Ubuntu](https://github.com/tharu8813/ClassTime/actions/runs/47652142229/job/146090396734), [Windows 1](https://github.com/tharu8813/ClassTime/actions/runs/47652142229/job/146090396753), [Windows 3](https://github.com/tharu8813/ClassTime/actions/runs/47652142229/job/146090396497).

다른 PR/브랜치 및 main 수정/병합 없음. QA 문서/opt-in 테스트만 갱신. GUI 72개 환경, 설치 빌드 및 전체 통합 CI는 미실행.

## 5차 검증 — pinned 실제 Node 테스트 실행 경로 및 GUI 재사용

고정 main 056c04d 기준, 82개 경로(중복 포함), 고유 77개, 중복 5개. 신규 중복 tests/context-menu.test.cjs: Phase 1 포커스 복원 테스트와 Phase 4 트리 메뉴 Home/End/IME 테스트 모두 보존 필요.

| Phase | PR | HEAD | 변경 수 | ClassTime CI (조회 시점) |
|---|---|---|---:|---|
| 1 | #63 | 56e93fc | 21 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653241620) |
| 2 | #65 | 1a9eabc | 6 | [FAIL 표시 / job 상태 불일치](https://github.com/tharu8813/ClassTime/actions/runs/47653105075) |
| 3 | #62 | 8c4fc87 | 9 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653348252) |
| 4 | #61 | cedcfed | 16 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653183072) |
| 5 | #64 | e96132d | 8 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653320245) |
| 6 | #67 | 3d17d71 | 11 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653100839) |
| 7 | #66 | 35e58ef | 11 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653160241) |

Runtime contracts 7/7 성공. #65 run API는 completed/failure였으나 job 조회는 Ubuntu/Windows 1,3 성공, Windows 2 진행 중, 통합 job 미표시. 원인 확정 불가, 재조회 필요. #67 이전 실패는 해당 최신 HEAD CI 성공 확인. 제출 summary 및 테스트 #65/#66의 blob SHA 일치는 계속 유지.

Phase 1의 [Shared design smoke](https://github.com/tharu8813/ClassTime/actions/runs/47653241741) 성공: 1366×768/1920×1080 × CDP 4개 배율 × 3개 테마 × 3개 UI 글자 크기 = 72개의 **공통 fixture** 조합 및 실제 Chromium 입력 dispatch. 전체 Student/Editor, 실제 Windows OS 배율, 2560×1440, IME, 스크린리더를 검증한 것은 아니다. 중복 GUI 도구를 만들지 않고 통합 이후 해당 도구를 재사용한다.

### 전용 pinned QA 실행

QA 브랜치 push에만 제한된 workflow .github/workflows/phase8-pinned-qa.yml 및 scripts/qa-phase8-pinned-check.cjs 추가. 설치 및 전체 CI 없이 Ubuntu Node 22에서 고정 SHA를 fetch해 임시 디렉터리에서 baseline shared 모듈/네이티브 확인 코드를 추출하고 관련 Phase 1/2/4/6/7 파일의 제한된 조합을 검사. 실제 Git merge-file 출력, CSS 병합 가능성, 제출 모듈/테스트 동일성, 공통 메뉴 Phase 1/4 양측 기존 테스트 및 신규 cross-phase 테스트를 실행하도록 설계. Phase 4 메뉴가 두 가드 외 변경되면 실패 처리. 기존 PR, main 또는 실제 통합 브랜치를 병합하지 않는다. SHA 고정으로 이후 변경은 포함되지 않는다. 스크립트 문법 파싱만 확인했으며 workflow 결과는 별도로 기록해야 한다.

직접 clone은 재시도해도 DNS 실패. 실제 전체 통합, Windows 앱/설치, OS 배율 및 성능은 여전히 미실행. 기존 전체 CI 설정은 변경하지 않음.

### pinned QA 실제 실행 결과 (062d7e2)

[run 47654561582](https://github.com/tharu8813/ClassTime/actions/runs/47654561582), [job 146097891202](https://github.com/tharu8813/ClassTime/actions/runs/47654561582/job/146097891202): 전체 steps 성공. Ubuntu Node 22에서 실제 commit fetch, merge-preview fixture 1/1, pinned subset 17/17, 합계 18/18 PASS, 0 FAIL, 0 SKIP.

| 파일 | git merge-file 결과 |
|---|---|
| src/shared/context-menu.mjs | conflict, 1 hunk |
| src/styles/settings-and-base.css | text-clean |
| src/shared/student-submission-summary.mjs | text-clean |
| tests/student-submission-summary.test.cjs | text-clean |
| tests/context-menu.test.cjs | conflict, 1 hunk |

실제 충돌을 임시 후보에서만 해결: Phase 1 메뉴 본체와 Phase 4 IME/open 가드를 합치고 양쪽 기존 테스트 파일을 독립 실행(공통 테스트 중복은 의도적). 17개 중 Phase 1 메뉴 6, Phase 4 메뉴 6, 제출 3, Phase 8 cross-phase 2. QA 도구 자체 fixture 1개 별도. CSS는 text merge 검사까지만 수행. 제품 원격 브랜치 변경/병합 없음. 완전한 통합 앱이 아니며 Phase 3/5 및 다른 기능은 이번 실행 범위에서 제외.

Phase 1 GUI smoke 로그에서 72 simulated viewport/theme/text-size combinations; context menu keyboard PASS 확인 ([job 146093783877](https://github.com/tharu8813/ClassTime/actions/runs/47653241741/job/146093783877)). 전체 프로그램의 72 OS 배율 조합과 구분.

#65 1a9eabc 재조회: Runtime contracts completed/success; ClassTime CI completed/success. Job 상태: Windows tests (2/3) completed/success; tests-and-build (ubuntu-latest) completed/success; Windows tests (3/3) completed/success; Windows tests (1/3) completed/success; tests-and-build (windows-latest) completed/success. 최초 failure 표시는 상태 불일치로 원인 확정하지 않음. 이후 #65 제외 다른 여섯 PR의 head 변경을 확인했으므로 5차 pinned 결과는 해당 SHA에만 유효하며 새 HEAD로 승계하지 않는다.

실제 전체 통합 테스트, Windows 앱 설치/실기/OS DPI/성능은 미실행. 문서만 갱신하므로 pinned QA 재실행 트리거하지 않음.

## 6차 검증 — 전 변경 경로의 일회성 통합 스냅샷

main 056c04d 유지. 아래 고정 HEAD의 ClassTime CI 및 Runtime contracts 각각 7/7 성공. 84개 경로(중복 포함), 고유 77개, 중복 7개. 추가 중복: command-palette.mjs, ide-shell.test.cjs (#63/#61). 삭제 없음.

| Phase | PR | HEAD | 파일 수 | ClassTime CI |
|---|---|---|---:|---|
| 1 | #63 | 75faead | 23 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47654424785) |
| 2 | #65 | 1a9eabc | 6 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47653105075) |
| 3 | #62 | 64adb5b | 9 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47654435884) |
| 4 | #61 | 396cab3 | 16 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47654491455) |
| 5 | #64 | fb7dff9 | 8 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47654466459) |
| 6 | #67 | 14fc2af | 11 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47654361690) |
| 7 | #66 | f7352d7 | 11 | [PASS](https://github.com/tharu8813/ClassTime/actions/runs/47654563365) |

명령 팔레트: #63 구현에 #61 선택 보존/활성 항목 탐색/preventScroll 포커스 복원 개선이 포함되어 있고 닫기 버튼/ARIA 갱신 추가. #63 구현을 통합 후보로 사용하고 양쪽 테스트를 보존하는 방안 검증. #63의 새 닫기 버튼으로 변경된 기존 Tab assertion은 그대로 유지하고 #61의 append-only 테스트를 추가. 공통 메뉴 또한 이전 검증과 동일한 blob 기준의 가드 조합을 사용. 모든 명시 해결은 base/양쪽 blob SHA가 정확히 일치할 때만 적용. 새로운 충돌, 삭제, 파일 모드 등은 실패 처리.

새 전용 workflow .github/workflows/phase8-snapshot-qa.yml, scripts/qa-phase8-snapshot-check.cjs: Git archive로 baseline 전체 소스를 runner 임시 디렉터리에 추출한 후 7개 커밋의 모든 변경 경로를 overlay. 동일 blob, text-clean, 명시 해결을 구분하여 manifest 출력. Git merge/commit/ref write/push 없음. 타 브랜치 및 main 미수정. 변경된 테스트 파일과 cross-phase 테스트만 실행하고 UI 빌드(의존성 설치 1회) 실행하도록 구성. 전체 npm test, Windows GUI, installer는 아직 범위 밖. 이전 pinned subset CI를 반복하지 않도록 경로 필터 분리. 이 단계는 작업 중인 브랜치를 실제 병합하지 않는 진단이며 최종 통합 SHA/승인 아님. 작성 시 스크립트 구문 확인, CI 결과는 별도 기록한다.

첫 snapshot workflow [47655817599](https://github.com/tharu8813/ClassTime/actions/runs/47655817599)는 job 생성 없이 즉시 failure. job-level env의 runner.temp 표현식이 허용되지 않는 것으로 판단하여 runner step에서 RUNNER_TEMP를 GITHUB_ENV에 기록하도록 수정(afa6734). 새 [47655878447](https://github.com/tharu8813/ClassTime/actions/runs/47655878447)은 정상 워크플로 이름으로 등록. 최종 결과는 별도 기록. 최초 실패는 제품 테스트 실패가 아니다. 이후 #63/#62/#64/#67의 새 HEAD도 관측되어 위 pinned 기준과 구분한다.

### 6차 통합 스냅샷 실제 CI 결과

[run 47655878447](https://github.com/tharu8813/ClassTime/actions/runs/47655878447), [job 146102030135](https://github.com/tharu8813/ClassTime/actions/runs/47655878447/job/146102030135): completed/success, 모든 step 성공. 고정 7개 커밋의 77개 고유 경로 반영, 7개 중복 경로 중 4개 명시 해결(총 8개 conflict hunk), 1개 text-clean, 2개 동일 blob. command-palette 5 hunk, context-menu 1, context-menu.test 1, ide-shell.test 1. 변경 테스트 및 cross-phase 26개 파일, Node 190 tests / 190 PASS / 0 FAIL / 0 SKIP. npm ci 1회, build:ui 성공(Vite 16.27s). 전체 npm test 또는 Windows 통합 CI가 아님. 임시 트리의 성공으로 실제 원격 병합/릴리스 승인하지 않는다.

측정 참고: 실제 SQLite 101명/501건 직접 핸들러 샘플 18.30/18.05/17.84ms, V8 직렬화 중앙값 0.562ms, JSON 250061B, V8 216649B. 1000명/5000건/20문제 mock DOM 및 mock IPC 초기 22.76ms, 탭 19.41ms, 검색 32.59ms, JSON 9653040B, 초기 node 512개. 실 Electron 전송/페인트 및 동일 환경 baseline 비교가 아니므로 앱 성능 개선 확정 금지.

다른 세션의 후속 커밋은 위 성공과 별도. 다음 통합 단계는 최신 확정 HEAD 재검사, 실제 원격 통합 승인 후 전체 CI/Windows 앱 및 접근성 검증. main 및 다른 단계 브랜치 변경 없음.

## 7차 검증 — Windows 통합 실행 경로 및 stale command 보호

main 056c04d 유지. 초기 조회 고정 HEAD: P1 d91e6ee, P2 1a9eabc, P3 670c294, P4 3122d29, P5 4e5f23b, P6 f345230, P7 72b4d03. 93개 경로(중복 포함), 고유 86, 중복 7. 초기 CI P1~5 성공, P6 실패, P7 진행 중; Runtime contracts 7/7 성공. P6 run 47655714746 Ubuntu/Windows 1: student-ui.test.cjs:100 업데이트 종료/저장 경고 테스트의 app-update.mjs:92 button.removeAttribute is not a function. [#67 전달](https://github.com/tharu8813/ClassTime/pull/67#issuecomment-7458382991). 후속 P6 787f58e에서 optional chaining 수정 확인, CI run 47656525850 당시 진행 중. 실제 Windows 스냅샷은 P6만 787f58e로 교체 고정(경로 수 동일). 이후 다른 브랜치 변경은 포함하지 않음.

Phase 1 palette tooltip opt-out과 Phase 4의 commandRevision, stale click, 지연 실행 취소, defaultPrevented를 모두 보존하는 명시적 해결 규칙을 추가. 이전 Phase 1 aria-disabled/active clearing, 닫기 버튼, focus restoration 유지. 두 Phase 테스트도 보존. 새 blob SHA 고정, 예기치 않은 변경은 중단.

기존 snapshot workflow를 이번 실행에 한해 Windows 단일 runner로 갱신. 변경 파일 및 cross-phase 테스트(Windows 직렬), 기존 Phase 7 gradebook Electron 테스트 포함, build:ui, Phase 1 기존 shared Electron smoke, 실제 Student/Editor fresh-profile capture 및 evidence artifact. 새 스모크 중복 구현 대신 기존 capture 사용; UI loaded + saved marker, renderer error/crash 및 page load error를 실패로 간주. Capture는 최초 프레임 증거이지 화면 육안 판정/OS DPI 검증/성능 측정 아님. 기존 제품 main/debug/보안/테스트 정책 변경 없음. Windows runner 테스트 완료 상태는 별도 기록.

실제 source checkout은 임시 스냅샷만, 다른 PR 및 main 병합/수정 없음. 스크립트 구문 파싱 완료, 실제 CI 결과 미확정.

Windows snapshot 실행 [47656744567](https://github.com/tharu8813/ClassTime/actions/runs/47656744567), job 146104824940. 조회 시점 snapshot-windows in_progress/pending. 완료 step: Set up job=success, Run actions/checkout@v4=success, Run actions/setup-node@v4=success, Set snapshot directory=success, Fetch exact commits=success. Phase 7의 72b4d03 개별 CI 47656000335는 후속 조회에서 cancelled이며 PASS 아님. 이 시점 Windows 결과/PNG/실기 승인 없음. 문서 갱신은 CI 재실행을 트리거하지 않는다.

## 8차 검증 — Windows 회귀 결과 및 CSS 교차 변경

7차 [Windows run 47656744567](https://github.com/tharu8813/ClassTime/actions/runs/47656744567): 실제 Git snapshot 86개 경로/7 overlaps/4 reviewed resolutions, 28 test files, 202 tests / 201 PASS / 1 FAIL / 0 SKIP. 실패 #47 gradebook-electron smoke: Expected first student row not present. #66의 기존 72b4d03 fixture에서 서명 배지를 포함한 textContent 비교 문제; 담당 후속 ec6b5a4는 direct text node와 학년/반/번호를 확인하도록 수정했고 개별 ClassTime CI [47656542899](https://github.com/tharu8813/ClassTime/actions/runs/47656542899) 성공. 기존 Windows build/shared smoke/startup capture는 실패 때문에 skipped, evidence 업로드 step 성공이 실제 PNG 존재를 의미하지 않음.

8차 고정 HEAD (main 056c04d 유지): P1 2ac984d / P2 1a9eabc / P3 e361d56 / P4 72db11e / P5 2f89848 / P6 787f58e / P7 ec6b5a4. 각 ClassTime CI 및 Runtime contracts 7/7 성공 확인. 97개 변경 경로, 고유 88개, 중복 9개. 신규 중복 commands.css, ide-frame.css. Phase 1의 디자인 토큰/hover 및 focus 색을 보존하고 Phase 4의 메뉴 최대 크기/스크롤/줄바꿈/forced-colors 및 좁은 화면 대응을 합치는 명시 규칙 추가. commands.css의 460px 규칙 뒤 440px 토큰 규칙 적용. Phase 4 ide-shell 테스트 append-only 추가 확인. 모든 명시 해결은 exact blob guard 사용. 제품/PR 브랜치 직접 수정 없음.

Windows CI는 기존 workflow 재사용. 변경 테스트 실패 시에도 의존성 설치에 성공했다면 UI 빌드 및 독립 GUI 진단을 실행하도록 조건 수정; 테스트 실패 자체는 계속 실패 상태이며 release gate 완화 없음. 빌드 실패 시 GUI는 실행하지 않음. 기존 테스트 삭제/skip 추가 없음. 이후 실제 결과 별도 기록.

### Phase 7 개별 실제 Electron 검증 증거

수정된 ec6b5a4의 Windows shard 2 [job 146104219801](https://github.com/tharu8813/ClassTime/actions/runs/47656542899/job/146104219801) 실제 로그에서 test 180 PASS 확인. 숨겨진 Electron BrowserWindow, 실제 Chromium DOM, SQLite IPC, Monaco 미개방. 101명/501건에서 첫 IPC 88.7ms, 초기 렌더 558.3ms, 초기 조회부터 프레임까지 647ms, 첫 탭 전환 72.2ms, 조회 실패 후 재시도부터 프레임까지 1933.3ms. 초기 카드 0, 첫 페이지 50, 학생 필터 5, 복원 5, 선택 복원 true, 오래된 데이터 숨김 true, queryCalls 3, viewport/rootScrollWidth 1008/1008 (높이 655). 단일 runner/단일 smoke 측정이므로 실제 사용자 PC의 성능이나 기존 대비 개선율로 해석하지 않는다. 이번 통합 결과와 별도 증거.

8차 Windows snapshot [run 47657451860](https://github.com/tharu8813/ClassTime/actions/runs/47657451860) / job 146107051891: 조회 시점 snapshot-windows in_progress/pending. 완료 step: Set up job=success, Run actions/checkout@v4=success, Run actions/setup-node@v4=success, Set snapshot directory=success, Fetch exact commits=success, Assemble full disposable source tree=success. 아직 최종 통합 실행/화면 증거를 성공으로 간주하지 않는다. 문서만 갱신하여 중복 실행 방지.

## 최종 병합 준비 (2026-12-06)

사용자 확인: 각 Phase 작업 완료, main 병합 준비만 요청. main 056c04d177317a88e3294e439e4b20dda7c56e24 고정, 원래 7개 PR은 그대로 유지. 통합 후보의 Git commit은 main을 first parent, 7개 Phase 최종 HEAD를 추가 parent로 사용해 전체 작업 이력을 보존한다. 별도 Draft PR을 main 대상으로 열며 사용자 승인 없이 병합하거나 기존 PR을 닫지 않는다.

### 직전 Windows 통합 근거

[47657451860](https://github.com/tharu8813/ClassTime/actions/runs/47657451860) completed/success: 88개 고유 변경 경로, 9개 중복, 6개 명시 해결, 28 테스트 파일, 204/204 PASS/0 FAIL/0 SKIP. build:ui Vite 17.08s. Shared design smoke 216 CDP viewport/theme/text-size/accent 조합, context menu/palette/tooltip keyboard PASS. 실제 Student/Editor fresh-profile 캡처 정상 종료 및 [artifact 15991038153](https://github.com/tharu8813/ClassTime/actions/runs/47657451860/artifacts/15991038153) 업로드 확인(121414 bytes). 캡처 이미지 자체 육안 검토는 미수행. 실제 성적 관리 IPC 51.4ms, 렌더 569.8ms, 최초 frame 621.3ms, 탭 42.6ms, 복구 1933.1ms, 101명/501건, 숨겨진 Electron 창 한 번 측정. 설치본 전체/OS DPI/스크린리더/실 공급자/전 언어 실기 검증과 구분.

### 최종 고정 입력

- Phase 1 [#63](https://github.com/tharu8813/ClassTime/pull/63): `e4983c39dcbe628835c0f503cfccca9ac260dff0`
- Phase 2 [#65](https://github.com/tharu8813/ClassTime/pull/65): `1a9eabc04e1262b6c7a2fb378177720728ebd430`
- Phase 3 [#62](https://github.com/tharu8813/ClassTime/pull/62): `e361d56d50d31cf3c4d37750e0848fcddb43d75f`
- Phase 4 [#61](https://github.com/tharu8813/ClassTime/pull/61): `957955ac134776dad21e2b05a44b8c3f392bd0b0`
- Phase 5 [#64](https://github.com/tharu8813/ClassTime/pull/64): `25d2034177b7882b691b463eb401b67d37ee9174`
- Phase 6 [#67](https://github.com/tharu8813/ClassTime/pull/67): `787f58ee1c5a18fd0d903417c232dd343afa044c`
- Phase 7 [#66](https://github.com/tharu8813/ClassTime/pull/66): `7cf17d9567cc0a66fdda7a5e2eb1f5ba3e4faaed`

101개 변경 경로(중복 포함), 91개 고유, 10개 중복. 83개 경로는 단독 또는 동일 blob으로 직접 채택, 8개 경로는 명시적 조합:
- command-palette/context-menu: 직전 검증한 source blob과 동일, stale command/IME/ARIA/포커스 보존.
- commands.css/ide-frame.css: Phase 1 최종 스타일에 Phase 4의 크기/스크롤/forced-colors 적용.
- settings-and-base.css: Phase 6 patch가 baseline을 정확히 재현하는지 확인 후 Phase 1에 적용.
- context-menu.test.cjs/ide-shell.test.cjs: Phase 1 테스트와 Phase 4 append-only 테스트 보존.
- teacher-workspace.mjs: Phase 4 patch가 baseline을 정확히 재현하는지 확인 후 Phase 3에 적용, projectRefactorConfirmation import 및 확인창 helper 유지.
- 제출 summary/test: 동일 blob 직접 채택.
- Phase 8 교차 테스트를 tests/ui-v2-cross-phase.test.cjs로 추가해 일반 CI에서 실행하고 이 문서를 포함한다. 임시 QA workflow 및 스크립트는 QA 브랜치에만 보존.

병합 전: 통합 PR의 전체 ClassTime CI(Windows 3 shards + Ubuntu), Runtime contracts, Shared design smoke, 필요한 DB/설치본 검증 및 main/heads 불변 재확인. 실제 Windows 전체 배율, 보조기술, 모든 언어와 AI 실기 시나리오는 수동 미검증으로 표시. 승인 후 merge commit 방식 권장(원래 PR 이력 보존), squash/rebase를 사용하지 않음. 병합 후 main CI 확인, 기존 PR 병합 상태 확인; 필요하면 기존 브랜치 정리는 사용자 승인 후. 문제 발생 시 전체 통합 merge commit revert를 우선 고려하고 강제 push 금지.

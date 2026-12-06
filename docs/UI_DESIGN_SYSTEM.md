# ClassTime 공통 디자인 시스템 (Phase 1 초기 구현)

기준: [UI/UX 평가](UI_UX_REVIEW_2026-12-06.md). 학생/교사 UI는 동일한 디자인 토큰과 컴포넌트를 사용하되 업무 흐름은 역할별로 유지한다.

## CSS 구조

`src/workspace.css`는 공통 진입점이다. `src/styles/`의 18개 모듈을 기존 순서로 가져온다. 동일한 선택자가 뒤에서 재정의되는 경우가 있으므로 임의로 import 순서를 바꾸지 않는다. 기존 CSS의 재배치 단계에서는 원본을 그대로 복원할 수 있는지와 각 분할점의 중괄호 균형을 확인했다.

| 모듈 | 역할 |
|---|---|
| `tokens-themes.css` | 테마와 디자인 토큰 |
| `settings-and-base.css` | 설정, 시작 마법사, 공통 기본 요소 |
| `ide-frame.css` | IDE 외곽, 메뉴, 패널 |
| `editor.css` | 편집기, 문제 설명 |
| `components.css` | 버튼, 목록, 폼, 카드, 토스트, 대화상자 |
| `gradebook.css` | 성적 관리 |
| `pages-and-layout.css` | 시작/문서 페이지, 레이아웃 |
| `commands.css` | 명령 팔레트 |
| `runtime-and-window.css` | DB·실행 콘솔, Windows 창 |
| `motion.css` | 모션 정책 |
| `authoring-and-quiz.css` | 문제 작성과 퀴즈 |
| `clio-and-updates.css` | 클리오 AI 및 업데이트 |
| `workflow-polish.css` | 기존 UX 보완 규칙 |
| `student-and-authoring.css` | 학생 채점, 교사 작성 화면 |
| `project-explorer.css` | 프로젝트 탐색기 |
| `execution.css` | 실행 강조와 오류 위치 링크 |
| `student-learning-layout.css` | Phase 2 학생 집중 모드, 반응형 패널 및 복습 배너 |
| `teacher-workflow.css` | Phase 3 교사 개요, 배포 준비 상태 및 성적 관리 |

## 공통 규격

- 색상은 기존 `--bg`, `--text`, `--accent`, `--ok`, `--warn`, `--err` 등 의미 기반 토큰을 사용한다. 성공 버튼과 메뉴에도 공통 토큰을 적용했다.
- 여백: 4/8/12/16/24/32px의 `--space-*` 규격. 새 컴포넌트는 우선 토큰을 사용한다.
- 버튼: `action()`, `iconButton()`을 우선 사용한다. 기본/primary/subtle/green/danger 계열을 유지한다. 기본 크기는 32px, compact는 26px. 아이콘만 있는 버튼은 접근 가능한 이름을 제공한다.
- 글자: `--font-ui`, `--font-label`, `--font-control`, `--font-caption`, `--font-section`, `--font-heading`, `--font-reading`. 설정의 화면 글자 크기는 작게/기본/크게이며 코드 글자 크기와 별개로 저장된다. 아직 모든 전용 UI의 고정 px 글자 크기를 전환하지 않았다.
- 알림: `toast(message, type)` (info/success/warning/error), `createToastHost()`. 오류는 alert, 나머지는 status. 확인은 기존 `confirmAction()` IPC 사용. 별도 custom dialog를 전부 교체하지 않는다.
- 메뉴: 기존 우클릭 `bindContextMenu()`, IDE 메뉴와 공통 메뉴 패딩·모서리·그림자·글꼴을 공유한다. Monaco의 자체 메뉴는 유지한다.
- 용어: 학생 점수 반영 작업은 '정답 확인'으로 표현한다. 추후 채점 문제에서는 해당 메뉴 명령을 비활성화한다. 다른 명령 및 모든 문구를 아우르는 상태 사전은 후속 작업이다.
- 모션: 기존 Windows 접근성 및 앱 모션 감소 설정을 유지한다. AI 반복 강조의 전체 정리는 후속 단계에서 진행한다.

## 검증

새 CSS import 순서/모듈 누락 검증, 설정 정규화 및 저장·적용 회귀 테스트, 기존 퀴즈 CSS 테스트 경로 수정. 실제 Windows 실행, 빌드 및 전체 테스트는 이 변경 작성 환경에서 수행하지 못했다. CI 및 실제 GUI 검증 전에는 Phase 1 전체를 완료로 표시하지 않는다.

## Phase 1 후속 구현

- 공통 `createDialog`, `closeDialog`, `removeDialog`를 추가하고 학생 인증, NuGet, 새 파일, 교사 문제/수업/워크스페이스, 앱 설정, 시작 마법사에 적용했다. 각 기능의 요청 중 취소 방지 및 promise 완료 가드는 유지한다.
- 공통 상태 tone: info(진행), ok(성공), warn(주의/중지), err(실패), 기본(중립). 기존 CSS 이름과 호환되는 별칭을 제공한다. 콘솔과 IDE 상태 표시줄을 연결하고 저장 실패에 의미 색상을 부여한다.
- 공통 UI 스타일의 고정 글자 크기를 디자인 토큰 및 조절 변수에 추가 연결했다. 코드/터미널/Monaco 전용 규칙은 가능한 한 별도로 유지한다. 실제 Windows에서 글자 확대 시 잘림 여부는 미검증이다.
- 고대비 상태 색상 및 공통 팝업 backdrop 토큰을 추가했다.
- 새 공통 헬퍼 회귀 테스트를 추가했다. 전체 CI 및 GUI 검증, 나머지 특수 팝업의 마이그레이션, 모든 문구 통합은 여전히 남아 있다.

### CI 통합 보완

- main의 외부 C# 콘솔 실시간 입력 지원 및 입력 대기 문구 삭제를 보존하면서 상태 색상 규격을 통합했다.
- CI #47578077113의 Windows C# 실행/채점 및 Roslyn 정의 이동 시간 초과에 대응하여 Windows 테스트 파일을 순차 실행한다. Linux 병렬도 2, 실제 학생 실행 시간 제한 및 기존 테스트의 검증 조건은 변경하지 않았다. 수정 후 CI에서 효과를 재확인해야 한다.

### Phase 2 main 통합

Phase 2의 학생 집중 모드, 복습 배너, 문제 유형별 패널/명령 가용성 및 제출 검토를 보존했다. 새 학생 레이아웃 CSS는 기존 cascade 맨 뒤에 독립 모듈로 추가했다. Phase 1 상태 색상과 공통 알림 호스트를 최신 IDE 및 학생 워크스페이스에 다시 적용했다. 통합 커밋의 CI 재검증이 필요하다.

## 2차 Phase 1 공통 규격 (2026-12-06)

기존 CSS import 순서, 클래스, 테마 ID 및 네이티브 dialog 계약 유지. 기준 main: `056c04d1`. 학생/교사 전용 흐름 및 AI 로직은 다른 단계 담당이다.

| 요소 | 규격 |
|---|---|
| 색상 | --bg 계열은 표면, --text 계열은 글자, --control-border는 입력/보조 버튼의 식별 가능한 경계, --focus는 키보드 표시, --accent-text는 강조색 위 글자 |
| 상태 | info/link=안내·진행, ok=완료, warn=주의, err=실패. 토스트는 아이콘과 명시적 한국어 상태 이름을 함께 출력. 배지/콘솔에서도 글자 또는 아이콘을 생략하지 않는다. |
| 간격 | 4/8/12/16/24/32px 기본, 2/6/10/14px 보조. 고정 px는 아이콘, IDE 창 제약, 코드 등 별도 의미가 있을 때 유지 |
| 글자 | 기본 13px, 보조 12px, micro 10px(숫자/키 힌트에 한정), 제목 22px. UI 크게 설정에서 컨트롤 최소 높이도 +2px |
| 버튼 | 기본 32px, compact 26px, primary=대표 작업, subtle=보조/아이콘, green=성공, danger=위험. 아이콘 단독은 iconButton과 접근 가능한 이름, 16px 아이콘 |
| 폼 | control-border, radius, focus-width 사용. 네이티브 체크박스/라디오 동작 유지. 유효성 오류는 aria-invalid 및 설명 문구를 함께 제공 |
| 메뉴 | menu-padding/radius/item-height/shadow, 활성 표면은 bg-active, 키보드 포커스는 focus. 네이티브 title 툴팁과 Monaco 자체 메뉴는 유지 |
| 팝업 | 기존 native showModal/cancel/close 계약 유지. 호출자가 ESC 취소와 진행 중 차단 정책을 관리하며, closeDialog/removeDialog로 트리거에 복귀. 비활성/분리된 트리거 및 다른 활성 모달로부터 포커스를 빼앗지 않는다 |
| 시각 효과 | 일반 표면은 테두리 한 겹, 팝업에만 그림자. 선택 항목은 배경/굵기/표식 중 필요한 표현만 사용 |
| 모션 | 100/140/200ms. 지속적인 IDE 패널 재렌더 애니메이션 제거. OS 모션 감소는 1ms/지연 0/스크롤 자동(이벤트 호환), 앱 모션 감소는 기존 none 정책 유지. AI/채점별 특수 효과는 담당 단계에서 검토 |

### 검증 및 남은 문제

- 공통 CSS 명암비 계산 및 설계 계약 정적 회귀 테스트를 추가한다. 일반 텍스트/버튼 채움은 4.5:1, 컨트롤 테두리와 기본 포커스는 3:1을 목표로 한다. 색 혼합/실제 렌더링/모든 특수 상태는 별도 검증 대상이다.
- 기존 공통 DOM 테스트에 포커스 복원 제외 조건을 추가한다. ESC, Tab, Shift+Tab은 기존 native dialog 및 context-menu 구현을 유지하고 실제 Electron에서 검증해야 한다.
- 실제 Windows 100/125/150/200% 배율, 1366×768/1920×1080, 라이트/다크/고대비 × 기본/녹색/주황색, UI 작게/기본/크게, 한글 IME, 스크린리더, 팝업 중첩 및 모션 감소는 수동 검증 미완료. 실제 실행/빌드/전체 CI는 PR 확인 필요. 특수 AI/학생/교사 화면 고정값, 커스텀 툴팁, 모든 팝업 및 상태 표현의 마이그레이션은 미완료로 남긴다.

### 2차 Phase 1 후속: 공통 키보드 및 팝업 세부 규격

- 마크다운 코드/미리보기 탭은 선택된 탭만 Tab 순서에 포함하며 방향키/Home/End로 전환한다. 탭패널은 해당 탭 이름을 사용한다. 조합 입력 및 수정키 조합을 가로채지 않는다.
- 마크다운 언어 메뉴와 공통 우클릭 메뉴는 메뉴 항목을 일반 Tab 순서에서 제외하고 방향키/Home/End로 탐색한다. ESC 및 Tab은 메뉴를 닫고 트리거로 돌아간다. 포커스가 외부로 이동하면 메뉴만 닫는다. 네이티브 상위 모달에 ESC가 전달되지 않게 한다.
- 팝업 포커스 복귀 조건을 restorePopupFocus로 공유한다. aria-disabled, hidden, inert 및 다른 활성 모달을 고려한다.
- 명령 팔레트와 마크다운 언어 메뉴의 배경/테두리/그림자/포커스를 공통 토큰으로 통합한다. 명령 실행 로직은 변경하지 않는다.
- 정적 명암비 검증을 깊은 표면, 호버 표면, 채워진 버튼 포커스까지 477개 조건으로 확장했다. 직접 RGB 계산 477/477 통과. 실제 렌더링과 운영체제 배율은 여전히 미검증이다.
- 마크다운 및 우클릭 메뉴 키보드 이벤트 회귀 테스트 추가. 실제 Electron·Windows UI 및 IME 검증은 별도 필요하다.

### 2차 Phase 1 후속: 상태 표면, 스크롤바, 모달 알림

- 상태 행의 색 혼합은 일반 8%, 호버 12%로 제한하고 고대비는 0%로 유지한다. 선택된 상태 행은 bg-active 하나만 사용하며 상태 아이콘 및 측면 표식은 보존한다. 상태/선택 색이 중첩되는 기존 방식에서 보조 글자 대비가 저하되는 문제를 개선한다. 상태 문구 및 아이콘은 호출자가 계속 제공한다.
- 스크롤바와 설정 스위치에 테마별 토큰 적용. 고대비 오류 색상은 활성 표면에서도 4.5:1 이상을 확보하도록 밝게 조정했다.
- 활성 네이티브 모달 안에서 발생하는 토스트는 모달 내부의 재사용 가능한 호스트에 표시한다. 글로벌 호스트와 ID 중복을 만들지 않는다. 실제 Electron top layer 표시는 GUI 확인이 필요하다.
- 백업 암호 팝업을 공통 dialog 헬퍼로 전환하고 오류 설명과 aria-invalid, 오류 입력란 포커스를 연결한다. 기존 암호 길이/복원/취소/필드 초기화 정책은 변경하지 않는다.
- 정적 검증: 활성 표면, 상태 색 혼합, 스크롤바, 스위치까지 828개 명암비 조건 직접 계산 통과. 새 DOM 및 백업 팝업 회귀 테스트 추가. 이전 커밋 793352e의 전체 ClassTime CI 및 Runtime contracts 통과 확인. 이번 변경의 전체 CI 및 실제 Windows GUI는 별도 검증 필요.

### 2차 Phase 1 후속: 실제 렌더러 스모크 검증

- 공통 focus 복원은 fieldset으로 비활성화된 컨트롤과 CSS로 숨겨져 렌더링 영역이 없는 컨트롤도 제외한다.
- `npx --no-install electron scripts/check-design-system-gui.cjs`: 실제 Electron 렌더러에서 공통 CSS 전체 cascade를 불러오는 독립 스모크 테스트. 별도의 ClassTime 실행/채점/DB/AI 환경을 사용하지 않는다.
- Windows 전용 독립 PR CI `Shared design smoke`를 추가한다. 1366×768 및 1920×1080 기준의 100/125/150/200% 모의 논리 뷰포트와 DPR, 다크/라이트/고대비, UI 작게/기본/크게의 72개 조합을 검사한다. 버튼·입력 높이, 수평 넘침, 프로필 모달 경계 및 포커스 복귀, 모달 알림 호스트, 모션 감소, 선택 배경 및 컨트롤 테두리를 확인한다. CDP 키 입력 이벤트로 공통 우클릭 메뉴의 방향키와 ESC를 확인한다.
- 운영체제 자체 디스플레이 배율, 실제 학생/교사 워크스페이스 전체, 화면 판독기, IME 및 모달 알림의 시각적 겹침까지 검증하는 것은 아니다. CI 실행 결과는 별도 확인한다. 기존 무거운 통합 테스트의 구성은 변경하지 않았다.
- 이전 커밋 f2fea85의 ClassTime CI 및 Runtime contracts 성공 확인.

### 2차 Phase 1 후속: 명령 팔레트 세부 접근성

- 검색 범위 및 명령 상태 갱신 시 이전 선택 명령이 아직 유효하면 유지한다. 검색어 변경 시에는 첫 실행 가능 명령을 선택한다. 실시간 비활성 상태 및 빈 결과/종료 시 aria-activedescendant 정리, aria-disabled 동기화, 실행 직전 검증 유지.
- 닫기 버튼(접근성 이름 및 Tab 순서 포함), Tab/Shift+Tab 순환 및 ESC 이벤트 격리, 공통 포커스 복귀 사용. 키보드 조합 입력 처리 유지.
- 좁은 높이의 팔레트 최대 높이와 여백을 조정하고 고대비에서 비활성 명령은 취소선으로 구분한다. 기존 명령 검색/실행 기능과 데이터는 유지한다.
- 실제 Electron 72개 모의 해상도/테마/글자 크기 조합에 팔레트 위치 및 포커스 검증을 추가하고 CDP 키 입력으로 비활성 항목 건너뛰기, Tab 닫기 버튼, ESC 복귀를 확인하도록 확장한다.
- 이전 56e93fc의 ClassTime CI, Runtime contracts, Shared design smoke 성공 확인. 이번 변경의 CI 및 전체 앱 수동 QA는 미완료.

### 2차 Phase 1 후속: 아이콘 버튼의 키보드 툴팁

- 공통 iconButton 및 Markdown 도구 버튼에 키보드 포커스 기반 시각 툴팁을 추가한다. 포인터의 native title은 유지한다. 이미 제공되는 aria-label/aria-keyshortcuts를 중복 낭독하지 않도록 시각 툴팁은 aria-hidden이며 포커스를 갖지 않는다.
- manual popover top layer로 툴바 overflow 및 native dialog 내부 잘림을 피하고, 화면 경계에 맞게 위치를 계산한다. ESC는 표시된 툴팁만 닫으며 blur/포인터/스크롤/크기 변경/버튼 제거 시 정리한다. 팔레트 닫기 버튼은 기존 ESC 즉시 종료 계약을 위해 키보드 툴팁을 생략한다(접근 가능한 이름 및 native title 유지). Popover 미지원 환경에서는 native title만 유지한다.
- 글자, 배경, 테두리, 모서리, 간격, 그림자는 공통 디자인 토큰을 사용한다. 위치 단위 테스트 및 실제 Electron 키보드/제거 회귀 테스트를 추가한다. 모든 특수 컴포넌트의 개별 title 및 Monaco 자체 툴팁은 이 변경의 적용 대상이 아니다.
- 이전 75faead의 ClassTime CI, Runtime contracts 및 72개 조합 Shared design smoke 성공 확인. 최신 CI 및 실제 Windows DPI/IME/스크린리더 수동 검증 필요.

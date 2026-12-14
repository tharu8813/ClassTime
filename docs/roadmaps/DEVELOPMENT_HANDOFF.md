# ClassTime 2.0 개발 인수인계 가이드

> **2026-12-14 최신 개발 방식:** [AGENTS.md 8장](../../AGENTS.md#8-git과-pr)이 모든 이전 인수인계 및 Phase별 Git 규칙보다 우선한다. 사용자 PC에서는 기존 `ClassTime-main`의 `main`에서 한 에이전트씩 수정·실행·검증·로컬 커밋을 이어가며 매 작업마다 브랜치·worktree·PR을 만들지 않는다. ChatGPT/GitHub 원격 개발만 별도 브랜치와 PR을 기본으로 한다. 원격 푸시·병합·배포는 별도 승인 대상이다. 실제 작업 경로, 브랜치, HEAD, 미커밋 및 미푸시 상태를 인수인계하고 기존 작업은 보존한다.

## 2026-12-14 백업 동결 v2 인수인계

- 후속 원격 검토: 기존 관리형 읽기 전용 역할의 카탈로그 권한과 빈 api/private 스키마를 확인했다. [동결 문서](../backend/BACKUP_WRITE_FREEZE.md)의 호스팅 조회 결과를 참고한다. 빈 스키마 카운터 수집 및 승인 ID/백업 폴더/부분 증거 일치 수정 후보를 별도 브랜치에 보존했다. 실행 차단과 기존 승인 상태는 유지한다. 원격 읽기 전용 역할의 접속·전체 덤프, 관리자 및 관리형 서비스 격리는 여전히 미검증이다.
- 2026-12-14 Claude Code 인수: #386의 run-final-backup.ps1이 원격 편집 중 `$'` 치환으로 꼬리 중복·정규식 절단되어 PowerShell 구문 오류였다. 기준 파일에 의도한 변경만 다시 적용해 복구했다(38f1ced0). 동결 기준 v3(잔여 위험 분리, 별도 상태·수용 경로)를 `fix/backup-v3-accepted-risk`에 구현했다. 실제 동결·신규 백업·위험 수용은 별도 승인 전 미실행. 비공개 설치본(2.0.1, 미서명)은 로컬 생성만 했다.

- `fix/backup-freeze-evidence`는 #384 위의 작업이다. 87ba5af0은 기존 작업 보존, 86095069는 v2 판정기·회귀 검사다. [기준 및 실행 조건](../backend/BACKUP_WRITE_FREEZE.md)을 먼저 확인한다. 이전 백업은 PRELIMINARY_ONLY 그대로다.
- 실제 dev 변경 없음. 로컬 격리 PG17에서 기존 freeze.sql 이후 postgres로 명시적 READ WRITE가 성공했다. 시험 삽입 1건 롤백, 잔여 0, 해제 후 읽기 전용 off, 일회용 컨테이너 정리 완료. **운영 실행 금지**. 기존 덤프 연결은 쓰기 가능하며 완전한 예약 로그·관리형 서비스 증거도 없다. 17개 관련 테스트의 정상 v2 사례는 합성 입력이다.
- 다음 담당자는 지원되는 읽기 전용 백업 경로와 기존 쓰기 연결 격리 가능성을 먼저 확인한다. 직접·풀러 경로를 모두 막고 동결 전 구간의 예약·백그라운드 로그 수집 수단을 확보한 뒤 같은 환경의 Auth·PostgREST 및 서비스 복구를 검증한다. 실측 증거로 실행기와 연결하기 전에는 중단 조건을 제거하지 않는다. 원격 변경·신규 백업·복원은 별도 승인이다.
- 이후 지정 교사 비공개 운영을 우선한다. 관리자 승인형 다중 교사 및 공동 강의 관리는 최종 목표로 유지한다.

> **로컬 UI/UX 개발:** 교사·학생 프로그램을 설치본 없이 실제 서버에 연결해 실행하는 방법은 [DEV_ONLINE.md](../DEV_ONLINE.md) (`npm.cmd run dev:online`).

> **2026-12-14 갱신:** 서버 구축 중심 개발을 끝내고 데스크톱 UI/UX 개선·최종 안정화 단계로 전환했다. 최신 순서와 환경 구분은 [UI/UX 전환 기록](UI_UX_STABILIZATION_PLAN.md), 전환 직후 문제와 운영 경계는 [비공개 배포 인수인계](PRIVATE_RELEASE_HANDOFF.md)를 먼저 읽는다. 아래 2~6장은 2026-12-10 기록이다.

기준일: 2026-12-10. [전환 전 인수인계 기록](https://github.com/tharu8813/ClassTime/blob/b4196a55f879b8788a5571f6ef0011113274cb1a/docs/roadmaps/DEVELOPMENT_HANDOFF.md).

## 1. 작업 시작 전
[AGENTS.md](../../AGENTS.md), [비공개 운영 정책](../backend/PRIVATE_CLASSROOM_POLICY.md), [현재 개발 현황](CURRENT_DEVELOPMENT_STATUS.md), [로드맵](CLASSTIME_2_DEVELOPMENT.md), [#95](https://github.com/tharu8813/ClassTime/issues/95) 확인. 최신 main, 열린 PR과 CI, 관련 이슈 댓글, 로컬 에이전트 담당 범위를 재조회한다. 이 문서는 구현/배포 승인이나 과거 PR을 재실행하라는 지시가 아니다.

## 2. 현재 통합 순서
- 조회 기준 main 97403685. #150~#157 및 #174~#181 병합 확인. #182는 이전 head CI 통과 후 최신 main 재검증, #183은 기존 ID 계약 테스트 수정 후 재검증. 필수 CI 및 리뷰 조건 충족 전 병합 금지.
- #140: 단일 교사 및 강의/수업/문제, 학생 참여 승인 및 계정 동기화. 기존 모델을 먼저 확인하며 구현 범위를 최소화한다.
- #105/#118: 이메일 및 계정·원격 dev 검증. 현재 Webhook POST 404. 원격 설정/배포·실메일은 별도 승인.
- #143: [Windows 실제 GUI 체크리스트](PRIVATE_CLASSROOM_WINDOWS_QA.md)의 W01~W08/C01~C12, 네트워크 단절, 다중 PC, 보안·데이터 보호 및 오프라인 회귀. 실제 로컬/원격 실행 증적 확보 전 완료 금지. #144: 홈페이지/사용자 안내/개인정보. #145: 설치본과 엔드포인트. #107: 최종 검증.
- #101/#106/#108은 장기 보류. 기존 코드·설계 보존.

## 3. 작업 분담 및 안전한 보존
- GitHub 세션: 원격 소스/문서/PR/CI 검토, 별도 브랜치 변경 및 리뷰. 로컬 실행을 했다고 주장하지 않는다.
- 로컬 세션(현재 기준): 기존 `ClassTime-main`의 `main`에서 순차 UI/UX·기능 개발 및 테스트·로컬 커밋을 진행한다. Worktree는 사용자와 합의한 격리 검증/병렬 작업에만 쓰고 기존 보존 작업은 삭제하지 않는다.
- 사용자 전달 보고에는 루트/각 worktree 변경과 34개 도달 불가 커밋을 로컬 bundle/patch/ref로 보존했다고 기록되어 있다. 실제 로컬 상태와 복구 가능 여부는 로컬에서 재확인한다. 보존 브랜치 `chore/preserve-local-work-20261210`는 병합 금지. 기존 복구 기록 [LOCAL_WORK_RECOVERY_2026-12-09.md](LOCAL_WORK_RECOVERY_2026-12-09.md) 참조.
- 원격 에이전트의 main 직접 커밋·푸시, force push 및 타 세션 변경 삭제 금지. 사용자 PC의 검증된 로컬 main 커밋은 허용한다. 적용된 마이그레이션 수정 금지. 학생 데이터 및 실제 비밀값 저장소 업로드 금지.
- 모든 원격 서비스 쓰기는 [권한 문서](../AGENT_PERMISSIONS.md)에 따른 별도 승인. 공개 prod 구축/결제 활성화는 현재 범위 밖.

## 4. 검증 명령
- Windows: `npm.cmd test`, `npm.cmd run build:ui`, `npm.cmd run agent:check`, `npm.cmd run agent:sync`.
- Worker: `npm.cmd test --prefix workers/api`. 계정 웹: `npm.cmd run check --prefix web/account`, `npm.cmd test --prefix web/account`.
- 기존 Windows 격리 데스크톱 DACL 제한, Docker/WSL2 및 GCC 부재에 따른 검증 제약은 전환 전 인수인계 기록 참조. 보안이나 테스트를 약화하지 않는다.
- GitHub Actions 실제 결과와 실행하지 못한 항목을 구분해 보고한다. 작업 완료 보고는 AGENTS.md 10장 형식.

## 5. 다음 세션 전달 기준
기존 Phase 프롬프트는 역사적 구현 기록이다. #95와 #140의 현재 승인 범위를 우선하고, 신규 대규모 기능·공개 서비스 개발을 재개하지 않는다. 착수 전 실제 작업 경로·브랜치·HEAD·미커밋·미푸시 상태 및 작업 범위를 확인하고 같은 로컬 main에서 순차 안정화를 진행한다. 기존 원격 PR이나 로컬 보존 작업은 중복 개발하거나 무단 통합하지 않는다. 인수인계 양식은 [AGENT_COLLABORATION.md](../AGENT_COLLABORATION.md) 8장을 사용한다.

## 6. 다중 교사 스택 재개 (보류된 기존 원격 후보에만 해당)

아래 절차는 별도로 승인된 #201 후보 검증에만 적용하며 일상 로컬 UI/UX 개발 규칙이 아니다.

다중 교사 검증은 [#201](https://github.com/tharu8813/ClassTime/issues/201)의 Draft PR 스택에서 진행한다. 새 체크아웃은 항상 담당 단계의 실제 선행 PR HEAD를 기준으로 만들고 해당 브랜치를 base로 지정한다. [현재 개발 현황](CURRENT_DEVELOPMENT_STATUS.md)의 커밋별 통과 범위와 [권한 승격 조건](../backend/MULTI_TEACHER_PROMOTION_GATES.md)을 확인한다.

개발 환경에서 Docker를 사용할 수 없으면 프로그램 및 단위 검증과 실제 Auth/DB 통합 결과를 구분한다. 실제 통합은 일회용 CI를 사용한다. 사용자 프로필, 학습 데이터, 서비스 키, 운영 환경은 검증에 사용하지 않는다. 남은 Editor 게이트 통과와 별도 승인 전 main 병합이나 외부 서비스 변경을 진행하지 않는다.

F3d 후속 작업은 [#262](https://github.com/tharu8813/ClassTime/pull/262)와 [Windows 후보 보고서](MULTI_TEACHER_F3D_WINDOWS_QA.md)를 기준으로 한다. 기존 설치가 있는 계정의 파일 연결과 제거 등록을 보존해야 하므로 별도 Windows 환경에서 실제 설치·업그레이드·제거를 검증한다. 일회용 CI의 Linux Electron·Auth·DB·Worker 근거와 Windows 개발 앱의 합성 API 근거를 각각 유지한다.

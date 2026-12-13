# ClassTime 2.0 GitHub 기반 개발 인수인계 가이드

> 2026-12-13 [다중 교사 출시 후보 검토](RELEASE_CANDIDATE_20261213.md)가 아래 과거 기록보다 우선한다. 운영 전환은 보류한다.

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
- 로컬 세션: 로컬 변경 및 worktree 정리, 백업 복구 검증, Windows GUI/설치 테스트. 동시 작업 시 경로와 브랜치 중복 금지.
- 사용자 전달 보고에는 루트/각 worktree 변경과 34개 도달 불가 커밋을 로컬 bundle/patch/ref로 보존했다고 기록되어 있다. 실제 로컬 상태와 복구 가능 여부는 로컬에서 재확인한다. 보존 브랜치 `chore/preserve-local-work-20261210`는 병합 금지. 기존 복구 기록 [LOCAL_WORK_RECOVERY_2026-12-09.md](LOCAL_WORK_RECOVERY_2026-12-09.md) 참조.
- main 직접 커밋 금지, force push 및 타 세션 변경 삭제 금지. 적용된 마이그레이션 수정 금지. 학생 데이터 및 실제 비밀값 저장소 업로드 금지.
- 모든 원격 서비스 쓰기는 [권한 문서](../AGENT_PERMISSIONS.md)에 따른 별도 승인. 공개 prod 구축/결제 활성화는 현재 범위 밖.

## 4. 검증 명령
- Windows: `npm.cmd test`, `npm.cmd run build:ui`, `npm.cmd run agent:check`, `npm.cmd run agent:sync`.
- Worker: `npm.cmd test --prefix workers/api`. 계정 웹: `npm.cmd run check --prefix web/account`, `npm.cmd test --prefix web/account`.
- 기존 Windows 격리 데스크톱 DACL 제한, Docker/WSL2 및 GCC 부재에 따른 검증 제약은 전환 전 인수인계 기록 참조. 보안이나 테스트를 약화하지 않는다.
- GitHub Actions 실제 결과와 실행하지 못한 항목을 구분해 보고한다. 작업 완료 보고는 AGENTS.md 10장 형식.

## 5. 다음 세션 전달 기준
기존 Phase 프롬프트는 역사적 구현 기록이다. #95와 #140의 현재 승인 범위를 우선하고, 신규 대규모 기능·공개 서비스 개발을 재개하지 않는다. 착수 전 브랜치/작업 범위를 명시하고 순차 안정화를 진행한다.

## 6. 다중 교사 스택 재개

다중 교사 검증은 [#201](https://github.com/tharu8813/ClassTime/issues/201)의 Draft PR 스택에서 진행한다. 새 체크아웃은 항상 담당 단계의 실제 선행 PR HEAD를 기준으로 만들고 해당 브랜치를 base로 지정한다. [현재 개발 현황](CURRENT_DEVELOPMENT_STATUS.md)의 커밋별 통과 범위와 [권한 승격 조건](../backend/MULTI_TEACHER_PROMOTION_GATES.md)을 확인한다.

개발 환경에서 Docker를 사용할 수 없으면 프로그램 및 단위 검증과 실제 Auth/DB 통합 결과를 구분한다. 실제 통합은 일회용 CI를 사용한다. 사용자 프로필, 학습 데이터, 서비스 키, 운영 환경은 검증에 사용하지 않는다. 남은 Editor 게이트 통과와 별도 승인 전 main 병합이나 외부 서비스 변경을 진행하지 않는다.

F3d 후속 작업은 [#262](https://github.com/tharu8813/ClassTime/pull/262)와 [Windows 후보 보고서](MULTI_TEACHER_F3D_WINDOWS_QA.md)를 기준으로 한다. 기존 설치가 있는 계정의 파일 연결과 제거 등록을 보존해야 하므로 별도 Windows 환경에서 실제 설치·업그레이드·제거를 검증한다. 일회용 CI의 Linux Electron·Auth·DB·Worker 근거와 Windows 개발 앱의 합성 API 근거를 각각 유지한다.

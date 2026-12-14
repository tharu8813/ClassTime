# ClassTime 2.0 현재 개발 현황 (GitHub 기준)

기준일: 2026-12-10. 조회한 main 기준 커밋: `97403685` (이 문서 수정 전). [전환 전 기록](https://github.com/tharu8813/ClassTime/blob/b4196a55f879b8788a5571f6ef0011113274cb1a/docs/roadmaps/CURRENT_DEVELOPMENT_STATUS.md).

현재 목표는 [단일 교사·비공개 운영 정책](../backend/PRIVATE_CLASSROOM_POLICY.md)이며 [#95](https://github.com/tharu8813/ClassTime/issues/95)가 진행 관리 기준이다. 공개 출시 및 상용 기능은 보류한다.

## 1. 확인한 상태

| 영역 | 상태 | 근거 |
|---|---|---|
| Phase 1~6E | 기존 dev 원격 검증 기록 | [6E 기록](../backend/REMOTE_DEPLOYMENT_PHASE_6E.md), 18/18 API E2E. 현재 전체 설치본·GUI 재검증 필요 |
| 7A 이메일 | main 병합, 원격 미검증 | #151, #138 종료; #105/#118로 원격 검증 이관 |
| 7B 계정·개인정보 | main 병합, 원격 미검증 | #152, #139 종료; #105/#118 추적 |
| 8B 온라인 학습 안정화 | main 병합, GUI/원격 회귀 필요 | #153, #141 종료; #143 추적 |
| 9B 홈페이지·법률 초안 | main 병합, 정책 변경 필요 | #150, #144 유지 |
| 8C 관리자 | main 병합 | #154; #142, 원격 검증 필요 |
| 8A 정책 | main 병합 | #155/#157 및 후속 권한·게시 개선; 원격 적용/검증 필요; #140 |
| 도메인·메일 통합 | main 병합 | #156, 원격 배포 및 실동작 검증 필요 |
| 단일 교사·강의 참여 | 구현 통합 진행 | #165~#175 게시/권한/UI 개선; 실제 승인 계정 및 원격 DB 검증 대기 |
| 학생 학습·제출 안정화 | #176~#181 main 병합 | 데이터 보존, 제출 원본, 저장 경합, 복구, 재전송 경합 |
| 온라인 제출 내구성·기존 ID 호환 | PR 검증 대기 | #182 이전 head CI 통과, 최신 main 통합 재검증; #183 계약 테스트 수정 후 재검증 |
| GUI/설치본/제한적 배포 | 검증 대기 | #143, #145, #107 |
| 구독·기관·공개 prod | 장기 보류 | #106, #101, #108; 기존 자료 보존 |

#181 병합 전 head의 ClassTime CI 및 Runtime contracts 성공. PR CI 성공은 원격 배포 또는 실동작 확인을 뜻하지 않는다. 최신 head 및 체크는 착수 시 재조회한다.

## 2. 외부 서비스 (사용자 설정·응답 보고, 원격 재조회 아님)

- 공식 홈페이지 class-time.app, 계정 account-dev.class-time.app, API api-dev.class-time.app 설정. 기존 pages.dev/workers.dev 유지.
- 두 API 주소의 GET /v1/health HTTP 200 및 바인딩 7개 존재 확인(사용자 curl). DB 연결/메일 실제 키 유효성까지 확인된 것은 아니다.
- mail.class-time.app, notify.class-time.app 인증 및 support@class-time.app 수신, Custom SMTP·Auth 이메일 템플릿 8종 설정 보고. 기존 가입·비밀번호 재설정, 새 계정 도메인 비밀번호 재설정 및 변경 보안 메일 수신 보고.
- 이메일 환경변수/Secret 및 Webhook 등록 보고. POST /v1/webhooks/resend는 HTTP 404로, main과 배포 코드 일치 및 실제 서명·메일·DB 반영 검증 필요. 신규 도메인 가입, 이메일 변경 및 데스크톱 로그인 검증도 남음.
- 별도 prod 생성, 원격 DB 변경/배포/자동 이메일 발송 활성화는 승인 전 금지. 자세한 현재 검증 목록은 #118. 이전 50개 마이그레이션 확인 기록은 전환 전 원문에 보존하며 현재 원격 적용 수를 추정하지 않는다.

## 3. Git 및 다음 작업
- 로컬 조사/백업은 별도 에이전트 보고 기준. 보존 브랜치 `chore/preserve-local-work-20261210`(a954ebd)는 archive 전용, 병합 금지. 로컬 정리 완료 여부는 미확인.
- 열린 이슈 및 완료 조건은 착수 시 재조회한다. 세부 작업은 #95 및 [인수인계](DEVELOPMENT_HANDOFF.md).
- #182/#183 통합 → [Windows 검증 체크리스트](PRIVATE_CLASSROOM_WINDOWS_QA.md) 실행 → 승인된 계정·메일/원격/두 PC/백업 검증 → 문서·설치본 → 승인된 비공개 사용.

## 4. 통합 진행 갱신 (2026-12-10)

조회 기준 main `876e2db311aa51fdad074030c3f9586573949265`. 이전 절은 역사적 기록이다.

| PR | 상태 | 증거/남은 조건 |
|---|---|---|
| #182/#183 | 병합 | 제출 의도 내구성 및 기존 ID 호환, 실제 GUI/두 PC 필요 |
| #186 | 병합 | 비공개 설치본 프로필, 실제 Windows 빌드/설치/업그레이드 미검증 |
| #188/#189 | 병합 | CLI disposable replay 및 Worker–DB 운영자 일치, 원격 미적용 |
| #190 | 병합 | 레거시 C# 빌드 격리, 간헐 timeout 원인 미확정 |
| #191 | 병합 | 무료 체험 Worker 차단, main CI 3종 성공 |
| #192 | Draft, CI 4종 성공 | 인증 다운로드 캐시 보안, 사용자 리뷰/병합 대기 |
| #185 | Draft 유지 | 홈페이지 병합 시 자동 Pages 배포, 별도 승인 필요 |

현재 원격 재조회/배포/실제 사용자 변경 없음. manifest에는 pending 4개. [원격 전환 게이트](../backend/PRIVATE_CLASSROOM_REMOTE_READINESS.md) 및 [Windows QA](PRIVATE_CLASSROOM_WINDOWS_QA.md) 우선. DEVFLOW_STOP 유지. 다음은 #192 리뷰·병합 승인, 최신 CI, 오프라인 실제 앱 QA, 읽기 전용 원격 사전 점검 및 백업/복구 증거 검토. 이후 별도 원격 적용 승인 요청.


## 5. 최종 코드 통합 완료 (2026-12-10)

기준 main `23577a07808760937d547c30d9abd623876c384c`, push CI 3종 성공. #192~195 모두 병합: 다운로드 HTTP no-store, 전환 게이트 정리, join/withdraw cache hit 현재 상태 재검증. #185 홈페이지 자동 Pages 배포는 승인 전 보류. #95/#118/#143 인수인계 댓글 갱신. #101/#106/#108 장기 보류 유지.

다음 단계는 [DB·R2 백업 및 복구](../backend/PRIVATE_CLASSROOM_BACKUP_RECOVERY.md), 실제 Windows QA, 사용자 승인된 DB/owner 전환과 별도 Worker 배포, 합성 계정 E2E, 개인정보/학교/보호자 절차, 비공개 설치본 검증. 코드 통합/CI 성공이 실제 원격 운영 준비 완료를 의미하지 않는다. 실제 플랜·백업 목록/복구 테스트 및 Windows GUI 아직 미확인. DEVFLOW_STOP 유지.


## 6. 후속 사용자 결정: 다중 교사 및 운영자 콘솔

기준 main 0b7b4144bcb25a2755a73152eda2163970170270, #199 병합 및 main CI 2종 성공. #200 head 0238a43 R2 합성 복원 5/5 및 전체 CI 성공, draft 병합 대기. #201은 [관리자 승인형 다중 교사 전환](../backend/MULTI_TEACHER_CLASSROOM_DESIGN.md): 설계 단계. 기존 단일 교사 제한은 전환 전 유지, 구독·결제·기관·공개 운영 보류. 실제 서비스 관리자 로그인/이메일 확인, 교사 승인/초대/공유 구현 및 검증은 미완료. #185 Pages 자동 배포는 승인 전 HOLD. DEVFLOW_STOP.

## 7. 다중 교사 로컬 개발 인수인계 (2026-12-11)

| 단계 | PR | 확인 범위 |
|---|---|---|
| F3c-2c | [#257](https://github.com/tharu8813/ClassTime/pull/257) | `40dc0be` CI 4/4. 일회용 workerd, Auth/DB, R2, 캐시 및 세션 철회 검증 |
| F3c-2d-1 | [#258](https://github.com/tharu8813/ClassTime/pull/258) | `7657c6d` CI 4/4. 실제 교사 웹 신청·승인 반영·로그아웃 |
| F3c-2d-2 | [#259](https://github.com/tharu8813/ClassTime/pull/259) | `c385992` CI 4/4. 관리자 검토 페이지의 OTP·승인·거절과 API/DB의 정지·철회·감사 검증 |
| F3c-2d-3 | [#260](https://github.com/tharu8813/ClassTime/pull/260) | 실제 Editor 두 프로필과 Student 연결 테스트 통과 (f87b9d8, Worker DB integration). 클릭 흐름·채점 변경·복구 및 Windows 설치본은 별도 검증 |

[#201](https://github.com/tharu8813/ClassTime/issues/201)의 검토 스택은 #202에서 시작해 각 선행 PR을 base로 이어진다. #255의 `b0a9090`과 #256의 `acffd18`은 동일 동작을 검증한다. `22103c6`과 `b0a9090`의 로컬 merge-tree는 충돌 없이 `22103c6`의 tree와 일치했다. #185와 #200은 별도로 추적한다.

관리자 교사 목록·상태 관리 UI, 실제 Editor의 화면 클릭 흐름, 채점 변경, 백업·복원, Windows 설치본은 별도 검증 대상으로 남아 있다. 운영 전환에는 권한 마이그레이션 승격, 기존 강의·학생·성적 보존, 논리 DB 및 R2 복구, 메일 예산 검토가 필요하다. [다중 교사 승격 조건](../backend/MULTI_TEACHER_PROMOTION_GATES.md) 참조. DEVFLOW_STOP 유지.

## 8. F3d Windows 배포 후보 (2026-12-12)

[#262](https://github.com/tharu8813/ClassTime/pull/262)는 #261의 브랜치를 기반으로 한다. API 미구성 Student 시작과 구버전 수업 파일의 실행 인수 열기를 복구하고, Editor 동기화 충돌 및 권한 철회 피드백을 보완했다. [F3d Windows 검증](MULTI_TEACHER_F3D_WINDOWS_QA.md)에 후보 커밋·설치 파일 무결성, Windows 및 일회용 CI 검증, #202–#262 의존성 및 보류 조건을 기록한다. DEVFLOW_STOP 유지.


### STEP 16 통합 검토 후속

#361 (9d8bd446) 통합 Draft PR의 8개 워크플로 및 12개 작업 통과, #362 (6b8d4bf) 후속 관리자 환경 권한 보호의 5개 워크플로 통과. 공식 완료 기준 21단계의 세부 원본은 미확인으로 15/21 유지. 오프라인 증거 완전성 점검 후보를 추가하되 승인이나 배포를 자동화하지 않는다. 기존 Phase 계획은 역사적 기록이며 현재 목표의 STEP 17~21이라고 가정하지 않는다. [STEP 16 운영 검토](../backend/STEP16_OPERATIONS.md) 참조.


### STEP 16 최종 통합 검토 후보 (2026-12-13)

#362~365의 개별 CI는 각각 5/5, 2/2, 6/6, 5/5 성공했다. #365 c5adb76은 #361 이후 30개 커밋, 16개 파일 변경이며 기존 main 0b7b4144의 모든 커밋을 포함한다. 새 통합 Draft 후보 chore/step16-final-integration에 누적 이력을 유지한다. 신규 HEAD 전체 CI 및 Windows 설치본 검증은 미확인이다. 기존 PR은 닫거나 병합하지 않는다. 후속 개발은 실제 차단 이슈 또는 승인된 전환 준비로 제한하고, 운영 권한/데이터/메일/배포/병합 승인은 별도로 둔다. [운영 전환 조건](../backend/STEP16_OPERATIONS.md). 기존 15/21 유지, DEVFLOW_STOP.

## 6. 비공개 dev 전환과 UI/UX 단계 전환 (2026-12-14)

조회 기준 main `4a5be5ac`(#390 병합). 이전 절은 역사적 기록이다.

| 항목 | 상태 | 근거·남은 조건 |
|---|---|---|
| 원격 DB | 마이그레이션 54개 | 2026-12-14 Supabase MCP 읽기 조회. #388 마이그레이션은 미적용 |
| 비공개 전환 | dev 환경에서 완료, 최종 배포 보류 | [제한 승인 기록](../backend/PRIVATE_CLASSROOM_LIMITED_CUTOVER_APPROVAL.md), [비공개 배포 인수인계](PRIVATE_RELEASE_HANDOFF.md) |
| 백업·복원 | 격리 복원 PASS, 쓰기 동결 FAIL | 엄격한 플래그 유지: `WriteFreezeVerified=false`, `FullDeploymentAuthorized=false`. [백업 검증 상태](../backend/BACKUP_VERIFICATION_STATUS.md) |
| 실제 프로그램 | 서버 연결·교사/학생 로그인 확인 | 사용자 확인. 학생 온라인 학습 충돌 창·버튼 지연 남음 |
| #389 업데이트 진행 창 | 최신 main 통합, CI 재실행 | 실제 Windows 업데이트 시험 필요 |
| #388 실시간 모니터링 | 최신 main 통합, CI 재실행 | 실제 GUI·서버 통합 검증, 원격 마이그레이션·Worker 배포 별도 승인 |

다음 단계: [UI/UX 전환 기록](UI_UX_STABILIZATION_PLAN.md).

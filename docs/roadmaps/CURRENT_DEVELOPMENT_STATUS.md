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

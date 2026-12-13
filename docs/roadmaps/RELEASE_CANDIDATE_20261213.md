# 2026-12-13 비공개 교육용 후보 검토 안내

DEVFLOW_STOP · canRestore=false · deploymentAuthorized=false

## 변경 사항

- main fb8c9f17에 #366 이력이 있다. 열린 #256~360은 모두 이 커밋의 조상이며 #255의 마지막 패치는 이미 반영됐다. #200은 #367에 포함됐다. #185와 복구용 브랜치는 제외한다.
- 관리자 추가 인증은 비동기 저장소 응답 뒤에 자격 유효기간을 다시 확인한다. 기존 권한과 세션 식별자 정책은 유지한다.
- #367의 합성 R2 리허설과 #368의 이메일 사용량 검토 SQL을 포함한다. [이메일 운영 안내](../backend/EMAIL_OPERATIONS_GUIDE.md)의 검토 경로는 운영 발송에 연결하지 않는다.
- [독립 보안 검토](RELEASE_SECURITY_REVIEW.md)와 [STEP 16 전환 조건](../backend/STEP16_OPERATIONS.md)을 함께 확인한다. 기존 공식 기록은 15/21이다.

## 설치 후보 사용 범위

Windows x64 오프라인 빌드는 [교사 안내](../user-guide/teacher-guide.md)와 [학생 안내](../user-guide/student-guide.md)의 파일 기반 절차만 검토한다. Editor에서 합성 수업 파일을 배포하고 Student에서 열어 실행과 정답 확인 후 제출 파일을 만든다. Editor에서 제출 파일을 다시 채점한다. 개인 자료는 사용하지 않는다.

공동 교사 기능은 오프라인 설치본과 기존 비공개(`private-classroom`) 설치본에서 비활성 상태다. 개발용 격리 프로필에서 UI 빌드 후 `node scripts/review-desktop-cloud.cjs`로 로컬 모의 서버를 사용한다. 교사·학생 로그인, 역할별 기능 노출, 승인 전 접근 거부, 승인 후 열기, 연결 중단과 재연결을 확인한다. 실제 공동 교사 초대부터 철회까지는 [일회용 통합 작업](../../.github/workflows/worker-db-integration.yml)의 `multi-teacher.integration.test.ts`가 관리자·교사·공동 교사·학생 E2E로 검증한다. 이 테스트는 배포용과 같은 `createOnlineCandidate` 조합을 쓴다.

### 온라인 다중 교사 설치 후보 (2026-12-14 목표)

`private-multi-teacher-v1` 프로필 설치본은 공동 교사 화면을 등록한다. 다만 서버가 온라인 프로필을 알리지 않으면 인증 요청을 보내지 않는다. CI의 [설치본 검토](../../.github/workflows/windows-installer-review.yml)는 연결할 수 없는 `.invalid` 고정값으로 두 역할 설치본을 만들고, 패키지 보안을 검사한 뒤 산출물로 올린다. 실제 개발 서버용 설치본은 Worker 온라인 진입점 배포 승인 뒤에 만든다. 활성화 순서와 비밀값은 [온라인 전환 절차](../backend/ONLINE_RELEASE_RUNBOOK.md)의 "온라인 다중 교사 설치 후보" 절을 따른다.

| 출시 후보 체크리스트 | 상태 |
|---|---|
| #369 CI (Ubuntu·Windows 3 shard·worker-api·integration·typecheck·replay) | PR 갱신 후 재확인 |
| 설치본 온라인 프로필 검증·전송 검사·Editor 등록 조건 단위 테스트 | 로컬 통과 |
| Worker 온라인 진입점 실패 시 닫힘·CORS 분리 단위 테스트, 타입 검사 | 로컬 통과 |
| 관리자·교사·공동 교사·학생 일회용 E2E | CI `integration`에서 실행 |
| 온라인 설치 후보 빌드·패키지 보안 검사 | CI `install`에서 실행 |
| 원격 SQL 적용, 비밀값 등록, Worker·Pages 배포, 메일 발송, 계정 승계, R2 변경, main 병합 | **승인 대기 (미실행)** |

## 승인 전 유지할 상태

| 대상 | 승인 전 확인 | 영향·비용과 중단 시 조치 |
|---|---|---|
| 개발 Supabase, Auth | 기존 교사·학생 매핑, 일관 백업과 격리 복원, 권한 전환 검토 | 데이터와 접근권 변경 위험. 저장 비용 미확인. 쓰기 중단 후 기존 권한 유지, 복원은 별도 승인 |
| 개발 Worker, R2 | 모든 쓰기 주체와 작업 원장 대조, 이전 버전 확보 | 요청·저장 비용 미확인. 신규 쓰기 중단, 호환성이 확인된 이전 버전으로 복귀. 객체 삭제 금지 |
| Resend | 사용량 수집 신뢰 경계와 발송 도메인, 외부 SMTP 합산 확인 | 무료 한도 초과 위험. 발송 중단 후 불확실한 작업 대조. 자동 재전송 금지 |
| main, Pages, 설치본 | 후보 HEAD의 CI와 설치 증거, 대상별 배포 승인 | 자동 배포와 파일 연결 변경 위험. 배포 중단 후 직전 승인본 유지. 사용자 데이터 보존 |

위 조치의 실행도 별도 승인 대상이다. 공개 출시, 기관 관리, 구독과 결제는 보류한다.

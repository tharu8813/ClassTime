# 백업 검증 상태와 2026-12-13 백업 후속 조사

[오프라인 복원 증거](OFFLINE_RESTORE_EVIDENCE.md)의 실제 VM 실행 결과에 남은 문제를 조사했다. 원격 조회는 사용자가 승인한 읽기 전용(Supabase SQL SELECT, R2 목록, R2 분석 GraphQL)뿐이며, 원격 데이터·계정·권한은 바꾸지 않았다. 계정 식별 정보와 객체 키는 기록하지 않는다.

## 1. 상태 산정

`node scripts/backup-verification-status.cjs <evidence.json>`이 10개 항목을 서로 독립적으로 PASS·FAIL·NOT_RUN·INSUFFICIENT_EVIDENCE로 판정하고, 실패 원인을 CODE·DATA·ENVIRONMENT·EVIDENCE·APPROVAL로 구분한다. 입력은 guest.py의 `CT` 집계 줄과 작은 JSON 기록뿐이다.

| 항목 | 근거 |
|---|---|
| 파일 무결성 | 매니페스트 누락·불일치 0, 목록 밖 파일은 매니페스트와 요약뿐, R2 해시 검증 |
| PostgreSQL 데이터 복원 | 재덤프 COPY 행 지문 동일 |
| 스키마·권한 동등성 | TOC 동일, 권한 SQL 차이 0, 앱 역할 통계 초기화 권한 0 |
| R2 객체 정합성 | 네 하위 항목으로 보고: 객체 바이트 무결성, 현재·보존 참조 정합성, 레지스트리 전체 동등성, 예외의 서비스 영향. 레지스트리 차이는 원본 버킷에도 없고 참조가 없다는 기록과 **사용자의 예외 승인**이 있을 때만 전체 PASS |
| 계정·인증, API 기능, 최신 마이그레이션 | **이 백업을 복원한 데이터**에서 통과해야 PASS. 합성 스택 통과는 INSUFFICIENT_EVIDENCE |
| 쓰기 동결·시점 일관성 | [쓰기 동결 절차](BACKUP_WRITE_FREEZE.md)의 모든 단계 기록 |
| 전체 복구 가능성 | 위 모두 PASS |
| 운영 배포 승인 | 항상 별도 승인. 복원 증거에서 산정하지 않음 |

`RestoreVerified`에는 동결 확인이 필요하다. `CanRestore`는 여기에 최신 마이그레이션과 전체 복구 가능성까지 요구한다. `DeploymentAuthorized`는 언제나 false다.

## 2. 2026-12-13 백업의 현재 판정

| 항목 | 상태 | 원인 |
|---|---|---|
| 파일 무결성 | PASS | |
| PostgreSQL 데이터 복원 | PASS(120개 테이블) | |
| 스키마·권한 동등성 | FAIL | CODE: 3장. 수정 완료, VM 재실행 필요 |
| R2 객체 정합성 | INSUFFICIENT_EVIDENCE | APPROVAL: 객체 무결성 PASS, 참조 정합성 PASS, 레지스트리 동등성 FAIL(34행), 예외 영향 PASS(4장). 예외 승인 전 |
| 계정·인증 / API 기능 | NOT_RUN | ENVIRONMENT: 복원 데이터에서 실행하지 않음 |
| 최신 마이그레이션 호환성 | NOT_RUN | ENVIRONMENT |
| 쓰기 동결·시점 일관성 | INSUFFICIENT_EVIDENCE | EVIDENCE |
| 전체 복구 가능성 / 운영 배포 | NOT_RUN | EVIDENCE / APPROVAL |

승인 상태: `WriteFreezeVerified=false`, `RestoreVerified=false`, `CanRestore=false`, `DeploymentAuthorized=false`, `BackupStatus=PRELIMINARY_ONLY`. 실행 증거 파일은 Git에 넣지 않았다.

## 3. pg_stat_statements 권한 차이

원인은 복원 순서가 아니라 `pg_init_privs`의 부여자 출처다. guest.py는 일반 `initdb` 뒤 `pg_restore`가 확장을 부트스트랩 슈퍼유저(`supabase_admin`)로 만든다. 그 뒤 멤버 소유자를 `postgres`로 바꿔도 `pg_init_privs`는 `supabase_admin`을 계속 가리킨다. 관리형 원본은 `postgres` 기준으로 기록되어 있다(원격 카탈로그 조회로 확인). pg_dump는 권한을 `pg_init_privs` 대비 차이로 쓰므로 SQL 문장만 달라졌다.

고정 digest Supabase 이미지에서 그대로 재현했다. 기존 방식은 원본에만 3개, 복원본에만 7개로 실제 실행과 같았고, 실효 권한(aclexplode 기준)은 동일했다. guest.py는 소유자 재지정과 같은 트랜잭션에서, 소유자를 바꾼 확장 멤버의 `pg_init_privs`만 부트스트랩 역할에서 현재 소유자로 바꾼다. 그 결과 차이는 0/0이 되었다. 감사는 이제 권한 SQL 완전 일치(`a == b`)를 요구하고, anon·authenticated·service_role·authenticator의 통계 초기화 실행 권한과 `pg_read_all_stats`·`pg_monitor` 보유를 모두 0으로 요구한다. 원본도 이 조건을 만족한다.

카탈로그 직접 수정의 위험과 범위:
- `pg_init_privs` 갱신은 슈퍼유저만 할 수 있는 시스템 카탈로그 DML이다. 잘못된 `aclitem`을 쓰면 이후 덤프가 실패하거나 권한이 틀어질 수 있다.
- 그래서 다음으로 범위를 좁혔다.
  - 격리 VM의 일회용 복원본에만 적용한다.
  - 대상은 소유자를 바꾼 세 확장의 멤버뿐이다.
  - 역할 이름은 정규식으로 검사한다.
  - 결과는 `aclitem[]` 형변환으로 검증한다.
  - 소유자 재지정과 같은 트랜잭션에서 실행한다.
- 원격 DB에는 적용하지 않는다. 실효 권한은 바뀌지 않고, 덤프 비교용 출처 정보만 원본과 같아진다.

공식 지원 방식 검토:
- Supabase가 지원하는 복원 경로는 새로 만든 Supabase 프로젝트(또는 같은 이미지로 띄운 Supabase 스택)에 `pg_dump`/`pg_restore`로 넣는 것이다.
- 이때 확장과 `pg_init_privs`는 플랫폼 부트스트랩이 원본과 같은 방식으로 만든다. 그러면 이 정렬 단계가 필요 없다.
- 오프라인 VM은 일반 `initdb`로 시작하므로 그 부트스트랩을 재현할 수 없다. 정렬 단계는 이 차이만 흉내 낸다.
- 실제 복구 리허설은 새 프로젝트 경로로 하는 것이 맞다. 이는 원격 리소스 생성이므로 별도 승인 대상이다.

남는 위험(원본과 동일, 변경하지 않음): `PUBLIC`이 통계 뷰를 조회할 수 있고, anon·authenticated는 `extensions` 스키마 USAGE를 갖는다. `pg_read_all_stats`가 없으면 자기 역할의 쿼리 문장만 보이며, `extensions`는 PostgREST 노출 스키마가 아니다. 운영 권한 변경은 별도 결정 사항이다.

## 4. R2 객체 34개

- 원격 현재 상태도 백업과 같다. DB `ready` 486개, R2 452개, R2에만 있는 객체 0. 따라서 백업 시점 차이가 아니다.
- 34개는 모두 2026-12-08 15:19~15:25 UTC에 생성된 테스트 워크스페이스 8개의 전체 객체다(워크스페이스 파일 18, 테스트 8, 첨부 8).
- 8개 워크스페이스는 모두 삭제되어 휴지통에 있고(보존 기한 2027-01-07), 수업·문제·노드·테스트·수강·제출·게시·버전·백업·의존성이 0이다. 휴지통에서 복원해도 이 객체를 참조하는 행이 없다.
- R2 분석상 2026-12-08~14 기간의 삭제는 2026-12-08 15시(UTC) 한 시간의 `DeleteObject` 110건뿐이고, 같은 시간에 이 워크스페이스들의 업로드가 있었다. [Phase 4D 원격 E2E 기록](REMOTE_DEPLOYMENT_PHASE_4D.md)의 "E2E에서 생성한 R2 객체 정리 완료"와 일치한다. `service_role`에는 `storage_objects` DELETE 권한이 없어 행은 `ready`로 남았다.
- 자동 정리 작업은 Cron에 등록되어 있지 않고 플래그도 꺼져 있어 원인이 아니다. 다만 정리 작업은 R2에 객체가 없는 행을 `delete_pending`으로 바꾼 뒤 아무 보고 없이 건너뛰었다. 이제 `absentR2Objects`·`heldR2Objects`로 집계하며, 없는 객체를 deleted로 표시하지 않는 기존 격리는 유지한다.

결론: 실제 데이터 손실은 없다(사용 중·보존 의무 참조 0). 레지스트리 정합화(34행 상태 변경)는 원격 데이터 변경이므로 별도 승인 대상이며 이번에 하지 않았다.

재발 방지: E2E 정리는 R2 객체를 직접 지우지 않는다. 워크스페이스를 API로 삭제(휴지통)하고, 레지스트리가 `delete_pending`을 거쳐 정리 작업이 R2 삭제와 `deleted` 표시를 함께 하게 둔다. `workspace-storage.integration.test.ts`는 흐름이 끝난 뒤 두 가지를 확인한다. 범위 안의 `ready` 행은 모두 버킷에 객체가 있어야 하고, 버킷 객체는 모두 삭제되지 않은 행이 있어야 한다.

## 5. 이용 제한 계정과 삭제된 워크스페이스

- 원격 계정 64개 중 62개는 2026-12-08에 생성된 테스트 형식 이메일 계정이며, 모두 같은 100년(`876000h`) 이용 제한 상태다. Phase 4D·5D 원격 기록이 "FK 때문에 삭제할 수 없는 테스트 계정은 `ban_duration: 876000h`로 비활성화"라고 남긴 절차와 일치한다. 실제 서비스 이상 상태가 아니라 의도된 E2E 정리 결과다.
- 이용 제한이 없는 2개는 2026-12-09 생성, 교사 역할 없음. 워크스페이스 41개는 모두 이용 제한된 테스트 계정이 만들었고 20개가 삭제(휴지통)되었다. 제출 23건은 모두 삭제된 워크스페이스와 이용 제한된 학생 계정에 속한다(Phase 6E 기록: E2E 워크스페이스 게시 해제·정리).
- 원격 DB 마지막 마이그레이션은 `20261209140000`(50개)이며, 2026-12-09 04:39 UTC 이후 새 객체·제출이 없다. 저장소 main에는 55개가 있다.
- 따라서 이 백업에는 정상 로그인 가능한 교사가 없다. 복원 데이터 기능 검증에는 격리 환경의 합성 계정이 필요하다. 원본 계정의 제한 해제·비밀번호 변경은 하지 않는다.
- 로그인·HTTP 경로는 `workers/api/test/integration`의 일회용 스택 테스트(CI `Worker DB integration`)가 최신 main 마이그레이션과 합성 계정으로 검증한다. 이번에 "이용 제한 계정의 유효 토큰 거부" 회귀를 추가했다.
- 정정: 이전 보고의 "`GET /v1/me`는 토큰만 확인해 프로필을 읽을 수 있다"는 틀렸다. RLS 정책(`profiles_select_own`·`roles_select_own`)이 이미 살아 있는 세션을 요구해 행을 숨겼고, 응답은 404였다. 데이터 노출은 없었다. 다만 클라이언트가 404를 로그아웃 신호로 보지 않으므로, 이제 이 경로도 `verify_live_session`을 먼저 확인해 401 `session_revoked`를 준다.
- 세션 생존 확인을 하지 않는 인증 경로는 `POST /v1/me/roles:request-teacher` 하나다. 항상 403을 주고 아무것도 쓰지 않는다.
- R2 접근은 모두 세션 생존 확인을 거치는 Worker 경로뿐이며, 서명 URL은 없다.
- 공개 경로(카탈로그, 상태, 상태 확인)는 인증과 무관하다.

## 6. 도구 정리

| 도구 | 역할 | 정리 |
|---|---|---|
| `offline-backup-inventory.cjs` | 내용을 읽지 않는 호스트 사전 검사 | 유지(guest 검사 전 단계) |
| `windows-recovery-status.cjs` | WSL2·Docker 준비 검사 | 실제 경로(QEMU·WHPX)는 `host.py check()`가 검사하므로 보조 정보로만 사용 |
| `synthetic-pg17-recovery.cjs`, `synthetic-supabase-container.cjs` | 합성 복원·고정 이미지 | 권한 정렬 회귀도 같은 컨테이너 도구를 재사용 |
| `offline-restore/host.py`·`guest.py`·`init.sh` | 실제 백업 VM 검증 | 권한 정렬·엄격 감사 반영 |
| `backup-verification-status.cjs` | 항목별 판정·승인 산정 | host.py의 고정 승인값 대신 사용 |
| `backup-write-freeze.cjs` | 동결 계획·SQL·판정 | 새 백업 전용 |

`D:\CT-VM-Prep-20261214\Verify-ClassTime.ps1`은 검증기 리비전 `ec5e6d31`을 고정한다. 수정된 guest.py로 재실행하려면 새 리비전을 검토하고 고정값을 바꿔야 한다(사용자 승인). host.py는 최대 절전이 꺼져 있어야 실행되며, 현재는 켜져 있다.

# 비공개 ClassTime 백업·복구 승인 게이트

2026-12-10 KST / #95 #118 #143 #145. **계획서, 미실행.** 기준 main `23577a07808760937d547c30d9abd623876c384c`. 이 문서는 실제 데이터 조회·추출·다운로드, 백업 생성, 비용 발생, 자격 증명 생성, DB/R2 변경 또는 복구 승인에 해당하지 않는다.

## 1. 백업 범위와 차단 조건

| 대상 | 필요한 증거 |
|---|---|
| Supabase | 프로젝트/플랜, 백업 방식/시각 UTC, schema·roles·data·migration ledger 및 custom auth/storage 변경, 복구 결과 |
| R2 classtime-dev | 같은 유지보수 시점의 key·bytes·SHA-256·필요한 HTTP/custom metadata 및 복구 매핑, 별도 암호화 사본 |
| Worker / 계정 웹 | Git commit, 배포 버전, binding 이름/타입, domain, auth redirect/SMTP/template 등 설정 복원 절차; secret 값은 GitHub에 금지 |
| 로컬 앱 | 별도 테스트 프로필의 워크스페이스·학습 기록 보존 및 설치본/업그레이드 검증 |

Supabase의 자동 DB 백업은 Pro 이상(일일); Free는 별도 CLI logical export가 권장된다. 실제 플랜 및 백업 목록은 아직 미확인. DB 백업만으로 R2 파일을 복원할 수 없다. Supabase 관리형 백업을 사용할 수 있어도 최신 복구 시각, 보존 기간, 복구 대상 및 R2 동시점 사본을 확인한다. 자동 백업이 없다면 직접 암호화 백업을 고려할 수 있으며 유료 전환은 강제하지 않는다.

## 2. 실행 전 사용자에게 확인할 항목

- Supabase Dashboard > Database > Backups에서 실제 플랜, 이용 가능한 복원 지점 및 시각을 확인. 실제 연결 문자열/비밀번호/토큰은 채팅에 공유하지 않는다.
- 사용자와 허용 가능한 데이터 손실 범위(RPO), 복구 목표 시간(RTO), 보존 기간, 백업 책임자 및 접근 권한 결정. 수업 데이터가 있을 수 있으므로 개인정보 처리·학교/보호자 절차도 검토.
- 실제 데이터가 포함된 백업은 별도 명시적 승인 후 사용자 PC의 접근 제한된 암호화 저장소에 생성. 평문 dump, object 목록, 학생 코드/성적, 키/비밀번호를 GitHub(비공개 포함), Actions artifact, 채팅, 외부 AI에 올리지 않는다. 외부 보관 및 비용은 별도 승인.
- 새 키 발급/폐기, 비용 발생, 원격 유지보수 및 복원은 각각 별도 승인. CLI 버전/도구 준비와 합성 fixture 리허설은 실제 데이터 추출과 분리.

## 3. 승인된 수동 백업 계획

1. 대상 프로젝트/버킷 및 원격 ledger를 재확인한다. 실제 서비스와 Cron을 포함한 쓰기를 승인된 유지보수 절차로 중지하고 진행 중 upload/DB 쓰기를 정리한다. 단순히 DB dump 시각과 R2 copy 시작 시각이 같다고 일관 스냅샷을 가정하지 않는다.
2. Supabase CLI 버전, `supabase db dump --help`, Docker 환경, PostgreSQL 클라이언트 버전 및 공식 문서를 확인한다. 공식 절차의 roles/schema/data-only dump와 별도 migration history(schema/data)를 검토하고 auth/storage custom 변경, 필요한 extensions, Vault/암호화 키 및 설정 복원 범위를 확인한다. 실제 비밀값이 커맨드라인/기록/로그에 노출되지 않는 로컬 실행 방식을 먼저 확정한다. 여기서는 실제 연결 문자열과 실행 명령을 제공하거나 실행하지 않는다.
3. Cloudflare 공식 rclone/S3 API 문서로 읽기 전용 bucket scope 인증 방법과 복사 방법을 검토한다. 승인된 경우에만 R2 원본에서 암호화 로컬 저장소 또는 승인된 별도 사본으로 복사한다. 키와 메타데이터의 손실 없는 보존 방식을 시험한다(Windows 파일명/대소문자 충돌 및 flat key 주의). 원본 delete/sync/overwrite 금지. 파일 SHA-256을 계산하고 DB의 ready 객체 레지스트리 SHA-256·size와 일치 여부를 검사한다. multipart ETag가 SHA-256이라고 가정하지 않는다. 파일명·키·메타데이터 원문은 외부 보고 금지.
4. 백업의 완료 시간, 건수·바이트·해시 검증 결과, 백업 암호화/접근 제한, 누락/불일치 건수를 기록. DB와 R2 모두 복구 검증이 가능한 사본 없으면 전환 중단. 단순 Git migration archive는 실제 사용자 데이터 백업이 아니다.

## 4. 격리 복구 리허설

- 먼저 합성 데이터로 disposable Supabase/R2 또는 동등하게 격리된 환경에 복구 훈련. 실제 백업을 이용한 복구는 별도 승인된 환경과 개인정보 보호 절차가 필요하며 새로운 클라우드 프로젝트/버킷 비용 및 생성은 승인 전 금지.
- 연결 대상이 원본이 아닌 것을 독립적으로 확인하고 역할/스키마/데이터/이력/설정 복원 순서를 확정한다. migration history 별도 복원이 필요할 수 있다. `ON_ERROR_STOP` 등 실패 중단 사용 및 복원 종료 상태 검사. 원격 원본에 db reset, repair, restore 또는 임의 역방향 SQL 금지.
- 복원한 DB와 파일의 count/size/hash, FK/권한/RLS/트리거 및 migration ledger를 비교한다. synthetic teacher/student A/B로 승인/차단/재참여, 타인 접근 제한, 파일 읽기, 기존 제출/진도 보존을 시험한다. 실제 계정 인증의 설정/비밀번호/암호화 키 복구 가능성은 별도 확인. 실제 발송 금지.
- R2 복구 시 original key, bytes, SHA-256 및 필수 metadata가 보존된 사본으로 앱 파일 다운로드가 정상임을 확인. 새 환경의 auth/session/Worker 설정은 원본 자격 증명 자동 재사용을 가정하지 않는다.
- 승인 후 실제 마이그레이션에서 실패하면 접근 제한을 유지하고 증거 보존. 승인된 복구 또는 검증된 forward fix를 결정한다. DB가 새 버전이면 Worker 단독 rollback의 호환성을 다시 확인한다.

## 5. 기록 양식 (공개 가능한 집계만)

| 항목 | 현재 상태 |
|---|---|
| 원격 ledger/manifest 50개 version/name 일치 | 직전 읽기 전용 점검 완료 |
| pending 4개 / reconstructed baseline 제외 | 직전 점검 완료 |
| 플랜/백업 목록/복구 지점 | NOT RUN — 대시보드 확인 필요 |
| RPO/RTO/보존/접근 승인 | NOT RUN |
| DB 백업 생성/암호화/검사 | NOT RUN |
| R2 일관 사본/해시/메타데이터 검사 | NOT RUN |
| 합성 복구 훈련(실제 백업 복원과 구분) | NOT RUN |
| 실제 백업 격리 복구 검증 | NOT RUN |
| 최종 Windows GUI QA | NOT RUN |
| 실제 dev migration/owner/Worker 배포 승인 | NOT RUN |

참조 (2026-12-10 조회): [Supabase Database Backups](https://supabase.com/docs/guides/platform/backups), [Supabase CLI Backup and Restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), [Cloudflare R2 rclone](https://developers.cloudflare.com/r2/examples/rclone/), [R2 object metadata](https://developers.cloudflare.com/r2/api/), [원격 전환 게이트](PRIVATE_CLASSROOM_REMOTE_READINESS.md). 기존 운영 계획의 GitHub Actions/R2 백업 자동화 예시는 이번 비공개 운영의 승인 및 개인정보 보호 게이트를 대체하지 않는다. DEVFLOW_STOP.


## 6. 합성 파일 백업 검증 도구

`node scripts/backup-rehearsal.cjs`는 임시 폴더에 네 개의 가상 SQL 텍스트와 두 개의 가상 파일을 생성한 후 복사·복원 및 SHA-256/크기/레지스트리 일치를 검사한다. 인수와 실제 연결을 받지 않으며 임시 폴더를 정리한다. `node --test tests/backup-rehearsal.test.cjs`로 누락·변조·경로·레지스트리 검증을 실행한다. 이는 파일 복사 및 무결성 리허설이지 실제 SQL 실행/복원, R2 metadata 복원, 암호화, 인증된 manifest, 실제 백업 또는 스트리밍 대용량 검증이 아니다. manifest/registry는 신뢰된 독립적인 증적을 전제로 한다. 실제 데이터에 적용하기 전에 별도 검토와 승인 필요. 조직 조회 결과 실제 dev는 Free 플랜, 기존 백업 파일 유무 미확인. DEVFLOW_STOP.


## 7. 독립 PostgreSQL 합성 SQL 복구 리허설

`scripts/backup-db-rehearsal.sh` 및 `.github/workflows/backup-db-rehearsal.yml`은 실제 원격 연결 없이 네트워크가 없는 신규 PostgreSQL 17 컨테이너 두 개를 만들고 합성 DB를 custom-format pg_dump로 추출, SHA-256 확인, 별도 빈 DB에 pg_restore(--exit-on-error --single-transaction)한다. 원본/대상 행 및 가상 ledger/identity sequence 스냅샷을 비교하고 학생 A/B/미등록·교사 역할의 RLS/권한, 대상 identity 증가 및 FK/CHECK 제약을 검사한다. 임시 파일/컨테이너는 종료 시 정리하며 artifact 업로드나 secrets 사용 없음. 이미지는 17 major tag에서 한 번 해석한 image ID를 양쪽에 공통 사용한다(패치 버전은 움직일 수 있음). 역할은 양쪽에서 동일 fixture SQL로 별도 생성하므로 실제 globals/roles dump, Supabase Auth/스토리지/설정, 실제 ClassTime schema/ledger, R2 metadata, 실제 데이터·암호화 백업 복원을 검증하는 것은 아니다. 실제 schema의 migration replay는 기존 별도 CI에서 검증한다. CI 성공 여부는 별도 확인. DEVFLOW_STOP.


## 8. 실제 ClassTime 마이그레이션 기반 논리 복구 리허설

Cloud database replay의 55개 SQL 적용 및 rollback regression 직후 GitHub-hosted Linux CI 전용 `scripts/classtime-db-recovery-rehearsal.sh`가 기존 promoted fixture를 합성 데이터로만 commit하고 전체 DB를 custom-format pg_dump 한다. 같은 일회용 Supabase PostgreSQL 17 클러스터에서 template0의 독립 빈 DB로 pg_restore(--exit-on-error --single-transaction)하며 owner/ACL 생략이나 오류 무시를 사용하지 않는다. 원본/복원 대상 public/private/api, migration ledger, auth.users 행 fingerprint와 ACL/RLS/정책 메타데이터 및 실제 owner/student RPC를 검사한다. 실제 원격 접속 입력을 받지 않는다. 전역 역할과 extension binary는 같은 클러스터에서 공유하므로 독립 Supabase 프로젝트 복원, 관리형 서비스 설정, Auth 실제 로그인, R2 객체, 암호화 및 실제 백업의 증거가 아니다. 관리형 스키마 복원 오류 시 실패로 기록한다. CI 미검증 상태로 추가하며 실제 데이터 추출/원격 변경은 별도 승인. DEVFLOW_STOP.


### GraphQL 관리 영역 분리 (CI 후속)

전체 DB 덤프 자체와 SHA-256 검증은 성공했으나 새 template0 DB 복원에서 Supabase 관리 함수 `graphql_public.graphql(text,text,jsonb,jsonb)`의 GRANT가 실패했다. 이 함수는 플랫폼의 별도 초기화/확장 처리에 의존할 수 있다. 현재 리허설의 범위는 ClassTime 애플리케이션 DB 복구로 제한하고 `pg_graphql` 확장 및 `graphql`, `graphql_public` 관리 스키마를 명시적으로 덤프에서 제외한다. 원본의 확장/스키마는 변경하지 않고, 애플리케이션 스키마(public/private/api), auth 및 migration ledger의 fingerprint와 권한/RLS/RPC 검증은 유지한다. 복원 오류 무시, ACL/owner 생략 금지. 이전 '전체 DB' 서술은 이 범위로 정정한다. GraphQL과 전체 Supabase 플랫폼 복구는 별도의 미검증 영역이며, 실제 환경에서 동일한 제외 방법을 그대로 사용하라는 지시가 아니다. PostgreSQL 17 pg_dump 옵션: https://www.postgresql.org/docs/17/app-pgdump.html . CI 재검증 대기. DEVFLOW_STOP.


### 이벤트 트리거의 원래 소유자 복원 (CI 후속)

GraphQL 제외 후 백업/해시 검사는 성공했으나 superuser인 supabase_admin이 non-superuser 소유 함수 public.rls_auto_enable의 이벤트 트리거 ensure_rls를 생성할 때 Supautils 권한 규칙에 의해 실패했다. [Supabase event triggers](https://supabase.com/docs/guides/database/postgres/event-triggers), [Supautils](https://github.com/supabase/supautils), [PostgreSQL 17 pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html) 참고. non-superuser 소유 이벤트 트리거는 원본 카탈로그에서 확인하고 archive TOC에서 정확히 한 건씩 분리한다. 나머지 객체 복원 후 각 원래 소유자 역할로 해당 TOC 항목을 복원하며 관련 COMMENT/SECURITY LABEL도 함께 처리한다. 기존 권한 및 strict restore 유지, 원본 DB/역할 변경 없음. 분리된 트랜잭션은 일회용 대상 DB에서만 사용하며 오류 시 전체 대상 폐기. 이벤트 트리거 메타데이터 fingerprint 비교와 실제 새 public 테이블 자동 RLS 활성화 테스트를 추가했다. CI 재검증 필요. GraphQL 제외 범위는 유지하며 실제 Supabase 복구를 보장하지 않는다. DEVFLOW_STOP.


### 데이터베이스 소유자 및 스키마 권한 복원 (CI 후속)

이벤트 트리거를 원래 역할로 복원한 실행은 모든 pg_restore 명령을 통과했으나 postgres 역할의 신규 public 테이블 생성 권한이 없어 RLS probe에서 실패했다. 원본 DB owner와 복원 DB owner의 차이(특히 pg_database_owner의 DB별 implicit membership)를 가능한 원인으로 보고 원본 catalog owner를 읽어 createdb --owner에 명시한다. 원본/복원 양쪽에 동일 postgres DDL probe를 rollback으로 실행하고, database owner 및 public/private/api/auth/supabase_migrations schema owner/ACL/유효 CREATE/USAGE도 비교한다. probe의 DO $$ 구문을 바로잡고 snapshot 차이 발생 시 이름/집계/해시/권한 메타데이터만 출력한다. 권한 추가 GRANT, 실제 원격 변경 및 검사 우회는 하지 않는다. 정확한 원인은 새 CI 결과로 확인할 필요가 있다. DEVFLOW_STOP.


## F3e. 연결된 워크스페이스의 백업 출처

Editor의 온라인 백업 호출에는 Worker의 `/backups` 게이트와 저장소가 연결되어 있지 않다.
현재 클라이언트 매니페스트는 워크스페이스 ID·리비전·시각만 담고 있어 복구에 필요한
워크스페이스 파일과 제출·성적·객체를 재구성할 수 없다. 휴지통 복구는 기존 ID를 복원한다.

연결형 복구는 서버가 발급한 검증 가능한 카탈로그 항목으로 출처를 확인해야 한다. 항목에
배포 환경, 워크스페이스 ID, 일관된 DB·객체 스냅샷 ID, 소유자 및 아카이브 형식, 전체
매니페스트 SHA-256 및 증분 체인의 부모·블록 해시를 결합한다. 암호 또는 해시만으로 계정
소유권을 인정하지 않는다. 메타데이터 공개, 해독, 최종 쓰기 전에 현재 로그인 세대 및
원본 소유권을 검증한다. 기존 서명 없는 아카이브는 기본 오프라인 흐름에서 기존 형식으로
처리한다. 연결 검토 프로필은 출처를 확인할 때까지 암호화·증분 아카이브 복원을 차단한다.

사용자 수준 복원은 데이터만 복구하고 현재 서버의 권한을 사용한다. 전체 DB 사고 복구는
예전 권한을 복구 시점 이후의 독립적인 철회 기록과 대조하고, 인증 세션과 관리자 이메일
증명을 새로 발급한 뒤 격리를 해제한다. 현재 권한을 확인할 수 없으면 공개와 쓰기를 차단한다.


### F3f-2a-1 검토용 백업 카탈로그

검토용 서버의 백업 목록은 현재 소유자·세션 및 활성 강의를 DB에서 재검증한다.
기존 메타데이터 행만 반환하고 객체 경로 및 다운로드 식별자는 공개하지 않는다.
모든 행은 archiveStatus=unverified, canRestore=false이다. 목록 조회는 실제 백업
생성이나 복구 증거가 아니다. 완전한 아카이브 구현 전까지 검토용 POST 및 Editor의
메타데이터 스텁 업로드를 차단한다. 실제 DB/R2 백업·복구 미실행, CI 검증 대기.
DEVFLOW_STOP.


### F3f-2a-2a 초안 원본 검증 후보

현재 소유자·편집 권한·세션 검증 후 한 DB 스냅샷에서 초안과 직접 참조 파일
(프로젝트 파일, 비공개 자료, 테스트, 라이브러리)의 목록을 캡처한다. 서버 내부
검증기는 키 범위, 실제 파일 크기 및 SHA-256을 확인하고 하나라도 누락·변조되면
실패한다. 크기 한도 초과 시 잘라내지 않는다. 권한 배열은 복원 권한으로 보관하지
않는다. 이 결과는 초안 원본 검증이며 완전한 아카이브, R2 사본 생성, 실제 복구
또는 권한 복원 증거가 아니다. 게시본, 제출, 성적, 이력과 일관된 사본·출처 결합
전까지 백업 생성 POST는 차단 유지. CI 대기. DEVFLOW_STOP.


### F3f-2a-2b-1 학습 기록 원본

초안 원본과 동일한 DB 스냅샷에서 게시본, 수강, 학습 진도·시도, 제출, 채점·성적,
피드백, 재제출 요청, 공지·마감·가시성 및 버전 기록 등 17개 관계를 명시적인 필드
목록으로 수집한다. 과거 수강·게시 상태는 복구 권한이 아니다. 인증 세션, 입장 코드
다이제스트, 계정 역할·초대, 요청 영수증 등은 제외한다. 관계별 5000행, 총 10000행,
학습 JSON 5MB 초과 시 실패하며 일부 기록을 잘라 성공 처리하지 않는다. 학생·게시
파일의 전체 의존성 검사, 삭제된 초안 내용, ID 매핑, 일관된 사본 생성 및 실제 복구는
후속 검증 대상이다. HTTP 백업 생성 차단 유지. 실제 데이터 추출 없음. CI 대기.
DEVFLOW_STOP.


### F3f-2a-2b-2 백업 파일 의존성 클로저 검증

`api.review_capture_backup_closure_source`는 `review_capture_backup_learning_source`와
동일한 `STABLE` MVCC 스냅샷에서 초안, 게시본(`publication_snapshots`), 학습 진도
(`student_progress`), 학생 코드 이력(`student_code_versions`), 제출물(`submissions`),
채점 상세(`grading_runs`), 워크스페이스 버전(`workspace_versions`)의 객체 루트를
수집하고 `storage_object_dependencies`를 재귀 탐색한다. 순환 참조와 타 워크스페이스
객체 참조·미준비·해시 불일치는 `invalid_source`로 차단하며, 깊이 32 이상·객체 5,000개·
개별 10MB·총 250MB 초과는 `too_large`로 실패한다. Worker 검증기
(`verifyReviewBackupClosureSource`)는 R2 읽기 전 전체 키 범위와 예산을 검사한 뒤
실제 스트림 크기와 SHA-256을 순차 검증한다. 삭제된 초안 엔티티, 복구 ID 매핑,
지속 아카이브 생성 및 실제 복원은 후속 단계로 남는다. DEVFLOW_STOP.

인수 검토 보완: 객체별 중복 탐색을 제거하고 간선 20,000개 상한, 순환·깊이 검사,
과거 레코드의 파일 경로 및 결제 계정 범위, 학생 게시본의 공개 파일 범위를 재검증한다.
합성 통합 테스트에서는 실제 R2 테스트 바이트를 생성하고 공통 의존성, 순환, 파일 누락,
동일 크기 변조를 검증한다. 현재는 DB에 등록된 의존성과 바이트 검증이며 매니페스트
본문 참조의 완전성, 미지원 형식, Worker 요청 예산, 일관된 사본 및 복원은 별도 게이트다.
CI 대기. DEVFLOW_STOP.

### F3f-2a-2b-3a 학생 매니페스트 참조 대조

내부 의존성 DTO에 정렬된 간선 목록을 보존하고 Worker는 건수·중복·양 끝 객체를
검사한다. 학습 진도 초안 및 제출 레코드에서 실제 매니페스트 루트를 식별하며,
classtime.manifest v1의 수업·수강·문제·게시본·종류 및 파일 불투명 ID·SHA-256·크기를
대조한다. 등록된 직접 의존성과 파일 참조 집합이 같아야 하고 다른 학생 범위,
누락·추가 간선, 중복 파일 ID 및 미지원 형식은 실패한다. 동일 바이트 중복 참조는
허용한다. 실제 검증된 바이트를 다시 읽지 않고 파싱하며 합성 테스트만 사용한다.
게시본·학생/워크스페이스 버전·채점 상세 형식, 파일 경로와 복구 ID 매핑, 분할 사본 생성
및 복구는 별도 게이트다. HTTP 백업 생성 차단 유지. CI 대기. DEVFLOW_STOP.

### F3f-2a-2b-3b 게시본 매니페스트 대조

현행 평면 v1 게시본 두 종류의 스냅샷·초안 리비전·문제 집합·채점 버전 및
공개 파일/라이브러리와 비공개 답안/테스트 참조를 정합성 검사한다. 참조 집합과
등록된 간선은 정확히 일치해야 한다. 기존 게시 API는 학생 매니페스트의 의존성만
등록하므로 비공개 참조의 핀이 없는 과거 게시본은 검증 실패한다. 별도 생성 경로
개선과 과거 데이터 처리 정책이 필요하며 봉인된 실제 게시본을 수정하지 않는다.
실제 생성기를 사용한 합성 단위 테스트와 격리 DB의 미지원 형식 거부 테스트를 추가한다.
정상 게시본 DB 왕복 검증, 기타 형식, 경로·복구 의미 검증 및 실제 사본 생성은 후속 게이트.
CI 대기. DEVFLOW_STOP.

### F3f-2a-2b-3b-1 비공개 게시본 의존성 등록 후보

격리 검토 경로에서 매니페스트 생성기가 실제 비공개 참조 UUID를 반환하고,
새 RPC는 현재 세션·편집 권한·잠근 초안 리비전과 선택 문제를 검사한 뒤 DB에서
비공개 참조 목록을 독립적으로 계산한다. 두 목록의 정확한 일치 및 준비된 동일
범위 객체를 확인하여 비공개 간선을 봉인 전에 등록한다. 기존 학생 간선 등록과
스냅샷 봉인은 같은 트랜잭션에서 수행하며 실패 시 부분 간선이 남지 않는다.
기존 운영 경로와 과거 봉인 데이터는 변경하지 않는다. 실제 검토 HTTP 게시 요청,
합성 DB/R2 참조 대조 및 실패 롤백 테스트를 추가했으며 CI 검증 대기. 과거 누락
참조 복구 정책과 기타 매니페스트·실제 백업/복구는 별도 게이트. DEVFLOW_STOP.

### F3f-2a-2b-3c-1 학생 코드 이력 참조 대조

실제 학습 진도 RPC 및 보존 트리거는 student_code_versions에서 별도
student_version 파일이 아닌 student_draft 객체를 참조한다. 수집기의 목적과
키 검사를 이 계약에 맞추고 현재 초안과 과거 이력이 같은 파일을 가리켜도
실제 파일은 한 번만 검사한다. 이력 레코드는 각각 보존하며 ID·리비전 중복,
학생/문제/게시본 범위 충돌, 누락 또는 미지원 형식은 차단한다. 합성 DB에서
실제 진도 RPC로 이력 두 건을 기록하는 통합 테스트를 추가한다. CI 대기.
워크스페이스 버전의 현행 메타데이터 스텁 및 채점 상세의 미확정 파일 형식은
완전한 복원 가능성을 증명하지 못하므로 별도 검토가 필요하다. DEVFLOW_STOP.

### F3f-2a-2b-3c-2 서버 작성 워크스페이스 버전

검토용 소유자 경로는 서버 초안과 파일 목록의 결정적 JSON 원문, 정확한
리비전 문자열 및 해시를 저장한다. Worker는 실제 참조·파일 바이트를 검사하고
버전 객체를 등록한 후 SQL에서 잠근 현재 초안의 해시를 재계산해 파일 간선을
원자적으로 봉인한다. Editor는 동기화된 서버 리비전과 레이블만 전달한다.
구형 메타데이터 스텁, 삭제 엔티티 참조 누락, 다른 범위 및 변조는 검증 실패하며
복구 기능 전까지 canRestore=false를 유지한다. 단일 요청 파일 검사 30개 제한,
실패 시 미참조 객체의 기존 정리 정책, DB 지속적 멱등 영수증 부재는 후속 게이트다.
격리 HTTP/DB/R2 및 단위·Editor 회귀 테스트 추가, CI 대기. DEVFLOW_STOP.

### F3f-2a-2b-3c-3 채점 상세 검증

현행 Editor는 채점 실행/테스트 결과를 DB에 기록하고 별도 상세 파일은
생성하지 않는다. 정상적인 DB 전용 기록은 허용한다. 선택적 비공개 상세
객체에는 검토용 classtime.review.grading-detail.v1 형식을 정의하고 제출·실행
ID, 해시, 실제 바이트, 점수·결과·테스트 가시성 및 정확한 시간 문자열을 DB와
대조한다. 원본 출력, 학생 코드, 정답 본문 및 로컬 경로는 형식에 포함하지
않는다. 미지원 파일, 미등록 참조, 다른 범위, 변조는 실패한다. 합성 상세
파일의 실제 RPC/격리 R2 검증과 학생 접근 거부 테스트를 추가했다. 현행
Editor 생성 경로 및 운영 API 변경 없음. CI 대기. DEVFLOW_STOP.

### F3f-2a-2b-3d 삭제 수업/문제 원본 보존

기존 안정 스냅샷 내 학습 원본에 draft_lessons 및 draft_problems를 추가하여
활성/삭제 레코드의 원래 ID, 내용, 삭제 시각 및 정확한 채점 버전을 보존한다.
일반 초안 DTO는 변경하지 않는다. 부모 수업 삭제와 문제 자체 삭제는 서로
다른 상태로 유지한다. 파일·테스트·답안·라이브러리 참조, 게시본 문제 및 과거
학습/제출의 문제 ID와 스냅샷 연결을 검증한다. 기존 행·바이트 한도를 공유한다.
합성 DB/R2와 단위 테스트를 추가했으며 CI 대기. 전체 관계 검사, 복구 ID 매핑,
아카이브 생성·복원은 후속 게이트이며 복구 권한을 생성하지 않는다. DEVFLOW_STOP.

### F3f-2a-2b-3e 학습 데이터 관계 사전 검증

19개 수집 관계 및 행 수, 단일/복합 ID 중복, 게시본·학생 참여·진도·제출·채점·
성적·피드백·재제출·마감·가시성·공지·버전의 참조를 검사한다. 과거 제출은 현재
게시본이 아닌 당시 스냅샷 기준으로 판단하며 bigint 순서를 문자열로 보존한다.
외부 계정 ID는 과거 기록의 참조일 뿐이며 현재 권한 또는 신규 계정 생성 근거가
아니다. 단위/격리 DB 원본 검증 테스트 추가, CI 대기. 전체 필드 검증, 실제 대상 ID
할당, 계정 해결 정책, 매니페스트 내부 참조 재작성 및 복구 실행은 후속 게이트다.
DEVFLOW_STOP.

### F3f-2a-2b-3f 복구 ID 할당 계획 후보

내부 계획기는 검증된 관계와 클로저 메타데이터로부터 수업·문제·게시본·수강·
제출·채점 등 수집된 엔티티와 객체의 유형별 새 UUID를 할당한다. 원본/계정/계획
내 ID 충돌을 거부하며 표준 객체 경로와 간선을 새 ID 기준으로 계산한다. 불투명
파일 ID도 대응시키며 DB 숫자 ID는 임의 배정하지 않고 원본 삽입 순서만 보존한다.
과거 계정은 미해결 참조이며 권한으로 사용하지 않는다. 기존 매니페스트의 해시와
크기는 원본 증적일 뿐 대상 파일 해시로 사용하지 않는다. 대상 DB 충돌 검사,
과거 매니페스트 내부 ID 수집·재작성, 학생 코드 파일 분류, 계정/조직·결제 범위
해결, 지속 계획 저장과 복구 실행은 후속 단계다. canRestore=false 유지.
합성 단위 및 실제 격리 원본 테스트 추가, CI 대기. DEVFLOW_STOP.

### F3f-2a-2b-3g-1 시작 코드 전용 학생 매니페스트 재작성 후보

과거 공개 게시본에서 시작 코드의 legacyId 또는 서버 UUID와 경로를 확인한다.
검증된 학생 초안·제출의 워크스페이스·수강·문제·게시본 ID 및 파일 불투명 ID를
새 계획에 맞춰 재작성하고, legacyId와 실제 코드 바이트의 해시는 보존한다.
새 매니페스트의 SHA-256/크기는 다시 계산한다. 원본 객체 20개/25MB 및 재작성
출력 10MB 한도를 적용한다. 학생 생성/삭제/이름 변경 파일, 비어 있지 않은 편집
상태, 외부 프로젝트, 퀴즈, 미지원 필드 및 과거 전용 ID는 실패하도록 처리한다.
단위 테스트는 실제 게시본 생성기를 사용하며 격리 통합 테스트는 구형 게시본
거부를 확인한다. CI 대기. 아직 게시본과 DB 자체의 참조 재작성, 계정 연결,
지속 계획, 실제 파일 복사 및 복구는 미구현이다. canRestore=false. DEVFLOW_STOP.

### F3f-2a-2b-3g-2 학생 프로젝트 구조 재작성 후보

과거 게시본의 삭제/이름 변경/파일·폴더 생성 권한을 기준으로 sourceEdits와
studentProject를 검증한다. 동일 폴더 내 이름 변경, 상위 폴더 존재, 대소문자
경로 충돌, 파일·폴더 한도 및 실제 매니페스트 파일 집합을 대조한다. 시작 코드의
서버 UUID 편집 키만 새 ID로 변경하고 legacy ID와 학생 로컬 ID는 보존한다.
실제 코드 바이트는 변경하지 않으며 새 매니페스트 해시만 계산한다. 퀴즈는 문제
로컬 ID와 결합된 정답 해시가 있으므로 별도 규격 검증이 필요하고 외부 IDE도
미지원이다. 전체 워크스페이스 로컬 ID 검증, 게시본/DB 재작성 및 실제 복구는
후속 단계다. CI 대기, canRestore=false. DEVFLOW_STOP.

### F3f-2a-2b-3g-3 봉인 퀴즈 답안 재작성 후보

학습 객관식/빈칸/단답형은 정답 해시가 기존 로컬 문제 ID에 묶여 있어
legacyId가 보존되는 경우만 허용한다. 학습 이론과 정답/검증 키가 모두 가려진
평가 객관식·빈칸·단답형은 서버 ID 대체가 가능하다. 평가 이론은 현행 코어의
봉인/검사 규칙 불일치로 차단한다. answer.json 원본 바이트와 매니페스트의 답안
값이 정확히 일치해야 하며 오답·미완성 답안도 그대로 보존한다. 정답 추측이나
재채점은 하지 않는다. 원문 정답, 불일치, 미지원 형식은 실패한다.
보안 게이트: 현행 게시본 생성기가 quizPrompt를 그대로 공개 매니페스트로
복사하고 학생 앱에서 나중에 가린다는 소스상 위험을 발견했다. 실제 운영 노출은
확인하지 않았다. 게시 시점의 분리 및 교사용 원본 정답 보존을 별도 수정해야
하며 기존 게시본을 임의 수정하지 않는다. CI 대기, 외부 IDE/게시본/DB 재작성 및
실제 복구 미구현, canRestore=false. DEVFLOW_STOP.

### F3f-2a-2b-3g-3a 퀴즈 게시본 보안 선행 수정

공통 게시본 생성기에서 업로드 이전에 학습 퀴즈의 정답을 기존 코어와 호환되는
해시로 봉인하고 평가 퀴즈에서는 원문 정답과 해시 모두 제거한다. 평가 AI 설정도
제거한다. 교사용 원본 퀴즈는 비공개 게시본 quizMaterials에 저장하며 해당
레코드가 있는 경우 공개 형태를 재계산해 대조한다. 잘못된/미완성/이미 봉인된
교사용 입력은 거부한다. 구형 원문 정답 게시본은 검토 검증에서 거부하지만
기존 원격 게시본을 변경하거나 접근을 철회하지 않는다. 현재 채점은 교사 최신
원본을 기준으로 하며 과거 quizMaterials 기반 채점은 후속 작업이다. 학습 해시는
기존 오프라인 채점 호환용으로 추측 공격에 대한 완전한 비밀성을 보장하지 않는다.
단위 및 격리 게시 API/R2 테스트 추가, CI 대기. 운영 노출 여부, 기존 게시본
조치, 실제 등록 학생 접근 및 설치본/과거 채점 검증은 별도 게이트다. DEVFLOW_STOP.

### F3f-2a-2b-3g-3b 기존 공개 게시본 접근 검증

검토용 수업 메타데이터·저장소 API에서 기존 수강 권한에 더해 공개 게시본의
등록 정보, 범위, 표준 경로, 최대 10MB 원본 및 SHA-256을 확인한다. 공개 퀴즈가
봉인/정답 비공개 규격을 만족하지 않거나 교사 전용 필드가 있는 경우 일반 404로
차단한다. 304 조건부 응답 전에도 검사하며 수업 응답은 private, no-store를
사용한다. 그대로 읽는 학습용 UUID 기반 해시는 허용하되 복구 재키잉과 구분한다.
합성 정답 노출 게시본 및 실제 격리 수강·변조·권한 철회 테스트를 추가했다.
CI 대기. 실제 운영 게시본 스캔·수정·접근 철회, 학생 로컬 캐시 제거는 수행하지
않았다. 자유 서술에 포함된 비밀이나 다른 참조 파일까지 완전 검증하지 않으며
기존 클라이언트 복사본은 회수할 수 없다. 운영 반영, 사고 대응 및 설치본 검증은
별도 게이트다. DEVFLOW_STOP.

### F3f-2a-2b-3g-4 외부 IDE 프로젝트 스냅샷 재작성 후보

과거 게시본의 외부 IDE 허용 설정, 언어 상속 및 프로젝트 이름을 확인한다.
Eclipse src/와 Visual Studio 프로젝트 폴더의 시작 코드 경로를 구별하고,
project: 경로 기반 로컬 ID와 추가 텍스트 파일의 인라인 내용/고정 파일 해시를
대조한다. 편집 가능 시작 코드 누락 및 안전한 건너뛴 파일 기록은 유지하되 읽기
전용 파일 누락, 충돌 경로, 내부 편집 혼합, 미지원 형식은 거부한다. 새 서버 ID와
불투명 파일 ID만 변환하고 실제 코드 바이트는 그대로 보존한다. 기존 객체/출력
한도와 스캐너 한도 적용. 합성 Java/C# 단위 테스트 추가, CI 대기. 실제 IDE 실행,
설치, 프로젝트 빌드 설정의 실행 안전성 검사 및 파일 복사·복원은 수행하지 않는다.
canRestore=false. DEVFLOW_STOP.

### F3f-2a-2b-3g-5 학생용·교사용 게시본 재작성 후보

학생 초안/제출과 동일한 신규 ID 계획을 공유해 공개·비공개 게시본의
워크스페이스·스냅샷·수업·문제·프로젝트·테스트·라이브러리 및 저장소 참조를
명시적으로 변환한다. 원본 순서와 로컬 ID, 학습 퀴즈 봉인 ID 및 교사용 원본을
보존한다. 인라인 공개 테스트 ID와 교사용 referenceCode 키를 대응시키고 새
매니페스트 해시/크기를 계산한다. 원본 정답이 없는 퀴즈, 미지원 첨부파일 및
중첩 참조, 알 수 없는 과거 ID는 복구 후보에서 제외한다. 대상 게시본 클로저를
메모리에서 다시 검사하는 단위 테스트 추가, CI 대기. 원본 파일은 변경하지
않으며 비공개 테스트/답안 파일 내부 의미 검증, 버전/채점 상세 재작성, 전체 DB
복구는 후속 단계다. 기존 입력 한도와 합산 출력 10MB 적용. canRestore=false.
DEVFLOW_STOP.


### F3f-2a-2b-3g-6 워크스페이스 버전 재작성 후보

공통 학생/게시본 복구 ID 계획을 그대로 사용하여 검증된 서버 작성 버전 v1의 워크스페이스·수업·문제·프로젝트 노드·테스트·라이브러리·비공개 답안 참조와 버전 객체/행 ID를 재작성한다. 원래 리비전 및 채점 버전의 정확한 문자열, 로컬 ID, 원본 파일의 SHA-256/크기는 보존한다. referenceCode의 알려진 파일 키만 변환하고 대상 매니페스트를 기존 파서로 다시 검증한 후 새 해시/크기를 계산한다. 기관 ID, 미등록 과거 ID, 미지원 중첩 식별자/첨부 참조(일부 퀴즈 원본 포함), 미지원 필드는 차단한다. 3회 인벤토리 검증을 위해 12객체/16MB 원본, 합산 10MB 재작성 한도를 적용한다. 합성 대상 버전 클로저 검사만 추가하며 실제 복구, 비공개 원시 페이로드 변환, 채점 상세, 계정 해석 및 대상 DB 저장은 미구현이다. CI 대기, canRestore=false. DEVFLOW_STOP.

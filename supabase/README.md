# 데이터베이스 재구축 및 복구 가이드

## 구성 및 원본
- `migrations/`: 34개 실제 원본 마이그레이션 + 1개 복원된 인증 baseline + 검토된 원격 미적용 4개(`migration-manifest.json`의 `pending_migrations`, Phase 3). timestamp 순서대로 적용한다.
- `migration-manifest.json`: 원본 version/name/byte length/MD5. 원본 파일의 Git blob SHA-1도 원격 DB에서 계산해 GitHub tree와 34/34 일치 검증했다.
- `verify-migration-archive.cjs`: 로컬 파일 원본 바이트 검사. 실행 가능한 SQL의 안전성이나 의미적 동등성을 보증하지 않는다.
- `tests/schema_contract.sql`: STEP 8-8 기준 읽기 전용 구조/권한/카탈로그 검사.

STEP 7-1은 수동 실행되어 원본 ledger에 없다. `20261207144638_classtime_auth_baseline_reconstructed.sql`은 live schema와 후속 마이그레이션의 의존 관계로 복원한 것으로 원본 실행 이력이 아니다. 현재 운영 DB에는 이미 인증 테이블이 있으므로 이 SQL을 다시 실행하면 안 된다. 기존 DB의 migration history를 임의로 수정하지 않는다.

## 신규 격리 환경에서 재구축 (아직 실제 replay 미검증)
1. Node.js와 Supabase CLI, Docker를 준비하고 `supabase --version`, `supabase init --help`, `supabase start --help`, `supabase db reset --help`를 확인한다.
2. 저장소 루트에서 `node supabase/verify-migration-archive.cjs`를 실행한다.
3. CLI 설정 파일이 없다면 로컬 전용으로 `supabase init`을 실행하고 PostgreSQL major version 17인지 확인한다. 이 아카이브는 CLI config와 플랫폼 전체 백업을 포함하지 않는다.
4. Supabase Auth 스키마와 역할(anon, authenticated, service_role, postgres)이 설치된 격리 프로젝트에서만 적용한다. 자동 RLS helper/event trigger가 없는 플랫폼에서는 복원 baseline이 생성을 시도하므로 적절한 관리자 권한이 필요하다. 실패 시 원격 DB에 임의 우회 적용하지 말고 플랫폼 설정을 확인한다.
5. `supabase start` 이후 **로컬 disposable 환경에서만** `supabase db reset --local`을 실행한다. reset은 대상의 데이터가 삭제될 수 있으므로 운영 프로젝트에 실행하지 않는다.
6. 로컬 DB 연결 정보(비밀번호는 Git에 저장하지 않음)를 사용해 psql 등으로 `supabase/tests/schema_contract.sql`을 실행한다.
7. 객체 이름/정의, RLS, seed, Auth trigger, 실제 권한 및 기능 테스트를 live inventory와 비교한다. 실패한 경우 원본 이력은 바꾸지 않고 새 보정 마이그레이션을 추가하거나 재구축 절차를 수정한다.

## 기존 개발 DB
기존 프로젝트에 35개를 다시 실행하지 않는다. CLI `supabase migration list`로 원격 이력을 비교한다. 복원 baseline의 버전이 원격 ledger에 없다는 사실을 확인하고, 이미 동등한 구조가 존재함을 별도 검증한 후에만 운영자가 migration repair (applied) 필요성을 판단한다. 실제 repair 또는 db push는 이번 단계에서 실행하지 않았다. 새 migration은 CLI 도움말을 확인하고 `supabase migration new <name>`으로 생성한다.

## 데이터 백업/복구
SQL 아카이브는 스키마와 초기 카탈로그이지 실제 계정/학생 코드/성적/결제의 데이터 백업이 아니다. 장애 복구에는 DB 데이터 백업과 R2 객체 백업이 모두 필요하다. 비밀키, Auth/메일 설정, OAuth, PG, R2 binding, Worker 배포 및 스케줄은 별도 안전한 설정 관리가 필요하다. 데이터 및 R2의 복원 시점과 manifest hash를 확인하고 서비스 스위치는 검증 완료까지 OFF로 둔다. 무료 플랜에서 필요한 정기 백업 및 복원 시험은 운영 단계에서 별도 구성한다.

## 공식 문서
- https://supabase.com/docs/guides/local-development/cli-workflows
- https://supabase.com/docs/guides/deployment/database-migrations
- https://supabase.com/docs/reference/cli/supabase-db-push

## 기술 문서
[문서 목차](../docs/cloud-database/README.md)

## STEP 8-8 회귀 검증

결제·기관·학습 및 접근 권한 테스트는 `tests/`에 추가했다. 개발 DB에서 모두 성공했으며 새 DB replay는 별도 CI 결과가 필요하다. [최종 검증 기록](../docs/cloud-database/FINAL_REGRESSION.md)을 참조한다.

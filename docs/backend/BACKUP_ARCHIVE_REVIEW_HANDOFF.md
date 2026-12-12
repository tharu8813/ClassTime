# 전체 백업 복구 검토 인수인계

## STEP 16-1 · 신뢰된 DB 카탈로그

- 기준은 PR #297의 `d2477af0`이다. 이 커밋의 ClassTime CI, Worker API, Worker DB integration, Runtime contracts, Cloud database replay가 성공했다.
- 브랜치 `codex/feat-backup-catalog-review`의 최신 커밋 SHA와 격리 CI 기록은 [비교 페이지](https://github.com/tharu8813/ClassTime/compare/feat/multi-teacher-backup-archive-provenance...codex/feat-backup-catalog-review)에서 확인한다.
- `supabase/review/multi_teacher_backup_archive_catalog.sql`은 기존 백업 행에 비공개 봉인 레코드를 결합한다. 보존 기간과 객체 참조는 기존 레지스트리가 관리한다. 봉인 테이블은 서비스 역할의 직접 쓰기를 차단하고, 조회 RPC는 서비스 역할에만 부여한다.
- `workers/api/src/db/backup-archive-catalog.ts`와 `workers/api/src/services/backup-catalog-restore-preflight.ts`는 검증된 세션과 서버 환경을 사용해 기존 아카이브 사전 검증을 호출한다. 조회가 거부되면 아카이브 바이트를 읽지 않는다.
- `workers/api/test/integration/multi-teacher.integration.test.ts`는 일회용 DB의 봉인 행, 저장 레지스트리 및 실제 PostgREST·Auth를 사용한다. 이 단계에서 바이트 리더는 메모리 아카이브를 반환한다. 기존 격리 워크플로에 검토용 SQL을 추가했다.
- 백업 헤더에 기록된 시각과 DB의 보존 시작 시각은 독립적이다. `archive_internal_sha256`은 끝 32바이트를 제외한 CTBK0001의 SHA-256이다. `stored_sha256`과 `stored_bytes`는 암호화된 객체 전체에 적용되는 별도 기록이다.
- 다음 작업은 CTBE0001 암복호화 검토와 저장 크기 검증이다. 그 뒤 실제 저장 예약·R2 조건부 생성·카탈로그 봉인·실패 복구, 관계 행 재작성 및 복구 트랜잭션을 순서대로 검증한다.
- `DEVFLOW_STOP`, `canRestore=false`. 검토용 SQL만 일회용 CI에 적용한다. 운영 및 원격 개발 서비스 변경, 실제 키 설정과 배포는 별도 승인 사항이다.

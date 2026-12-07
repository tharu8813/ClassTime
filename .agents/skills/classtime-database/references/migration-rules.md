# 마이그레이션 작성 규칙

일반 Postgres 규칙(타입, 인덱스, RLS 성능)은 공식 `supabase-postgres-best-practices` Skill에 있다. 여기에는 ClassTime에만 해당하는 규칙만 둔다.

## Supabase (Postgres)

1. **파일로만 변경한다.** `supabase/migrations/<YYYYMMDDHHMMSS>_<설명>.sql`. 대시보드 SQL 편집기, MCP `apply_migration`/`execute_sql`로 원격을 바꾸지 않는다(MCP는 `read_only=true`).
2. **한 파일 한 목적.** 테이블 추가와 기존 데이터 이관은 나눌 수 있으면 나눈다.
3. **새 표는 같은 파일에서 RLS를 켠다.** `alter table ... enable row level security;` 와 최소 정책을 함께 둔다. 정책 없는 공개 표를 만들지 않는다.
4. **학생 데이터 표**(이름, 학년·반·번호, 제출 코드, 점수)는 `classtime-security`의 미성년자 데이터 규칙을 따른다. 필요한 열만 만든다.
5. **이미 적용된 마이그레이션 파일은 고치지 않는다.** 수정은 새 파일로 한다.
6. **파괴적 변경**(`drop`, 타입 축소, `not null` 추가)은 PR 설명에 데이터 영향과 되돌리기 방법을 쓴다.
7. **로컬 SQLite 형식과 섞지 않는다.** `.classworkspace` 스키마는 클라우드 스키마와 독립이다. 동기화가 필요하면 별도 매핑 계층을 설계한다.
8. 마이그레이션을 추가하면 `classtime-architecture/assets/survey.json`의 `repo.supabaseMigrations`도 갱신한다(drift 검사 기준).

## 로컬 SQLite (`.classworkspace`)

1. `core/workspace-store.cjs`의 `migrate()`에 버전 단계를 추가하고 `user_version`을 올린다. 생성 경로(`create`)도 같은 최종 스키마가 되게 한다.
2. 열린 지원 버전 목록(`[1, 2, 3, 4].includes(version)`)을 함께 고친다. 새 앱이 만든 파일을 이전 앱이 열면 "지원하지 않는 버전"으로 거부되어야 한다.
3. `STRICT` 표, 단일 `BEGIN IMMEDIATE` 트랜잭션, 전후 무결성 검사를 유지한다.
4. 이전 버전 파일을 픽스처로 열어 이관하는 테스트를 `tests/workspace-store.test.cjs` 또는 `tests/workspace-database.test.cjs`에 추가한다.
5. 백업·복원(`core/portable-workspace-backup.cjs`, `core/incremental-workspace-backup.cjs`) 검사 대상에 새 표가 들어가는지 확인한다.

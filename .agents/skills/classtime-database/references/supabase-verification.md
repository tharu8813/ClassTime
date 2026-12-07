# Supabase 스키마 재검증 절차 (읽기 전용)

- 마지막 조사: **2026-12-08**, 마지막 마이그레이션 `20261207163617` (34개, STEP 7 지문 갱신). 결과는 `docs/backend/`에 있다.
- 다른 세션이 스키마를 계속 만들고 있으므로, Supabase 표·함수를 쓰는 작업 전에는 이 절차로 문서가 아직 맞는지 확인한다.

## 1. 오프라인 검사 (먼저, 자격 증명 불필요)

```powershell
node scripts/classtime-skills.cjs docs
```

문서 5개·스냅샷·SQL 존재, 문서 머리말의 마이그레이션 버전, `survey.json`과 스냅샷 일치, Skills·문서에 쓴 `public.이름`/`private.이름()`이 스냅샷에 있는지, 스냅샷의 모든 표가 `DATABASE_SCHEMA.md`에 있는지 본다.

## 2. 연결 확인

- `.mcp.json`의 `supabase` URL에 `project_ref=ubwtikzzocuusknonxwp`와 `read_only=true`가 있는지 `node scripts/agent-env.cjs check`로 확인한다.
- 도구가 보이지 않으면 사용자에게 `/mcp`에서 supabase 재인증을 요청한다. 에이전트가 토큰을 받거나 입력하지 않는다.

## 3. 원격 지문과 비교

1. `list_migrations` → 마지막 버전이 `docs/backend/supabase-snapshot.json`의 `fingerprint.migrations.latest.version`과 같은지 본다.
2. `docs/backend/sql/schema-fingerprint.sql` 전체를 `execute_sql`로 실행한다(카탈로그 SELECT만).
3. 결과의 `fingerprint` JSON을 **스크래치 폴더**에 저장한다(저장소 밖, 커밋하지 않음).
4. `node scripts/classtime-skills.cjs remote --input <파일>` → 차이 목록. `fail`이 없으면 문서가 최신이다.

차이 해석:

| 차이 | 뜻 | 할 일 |
|---|---|---|
| 새 마이그레이션 | 다른 세션이 스키마를 바꿈 | 바뀐 영역을 아래 4로 다시 조사 |
| 표·뷰·함수·트리거·정책 추가/삭제 | 구조 변경 | 해당 `docs/backend` 문서와 영역 Skill 갱신 |
| `clientGrants`·정책 해시 변경 | 클라이언트 접근 범위 변경 | `DATABASE_SECURITY.md`, `classtime-security` 검토 |
| 열·제약·인덱스 해시만 변경 | 열·CHECK·인덱스 수정 | 해당 표 열 다시 조회 |

## 4. 세부 조사 (차이가 있을 때)

| 항목 | 도구 |
|---|---|
| 마이그레이션 | `list_migrations` |
| 표·행 수 추정 | `list_tables` (`schemas: []`, `verbose: false`) |
| 열 | `execute_sql`: `pg_attribute` + `format_type` |
| 제약 | `execute_sql`: `pg_constraint` + `pg_get_constraintdef` |
| RLS 정책 | `execute_sql`: `pg_policies` |
| 권한 | `execute_sql`: `aclexplode(pg_class.relacl)` (information_schema는 MCP 역할 때문에 비어 보일 수 있음) |
| 함수·트리거 | `execute_sql`: `pg_proc`, `pg_trigger` + `pg_get_triggerdef` |
| 진단 | `get_advisors` (security, performance) |
| 확장·Edge Functions | `list_extensions`, `list_edge_functions` |

규칙: `execute_sql`에는 SELECT만. 사용자 행은 읽지 않는다(공개 카탈로그 `plans`·`features`·`addons`·`plan_*`·`subscription_policies`·`service_feature_flags`·`service_components`는 예외). `auth` 설정은 MCP로 읽을 수 없으니 대시보드 확인이 필요하다고 기록한다.

## 5. 기록

1. `docs/backend/supabase-snapshot.json`의 `fingerprint`를 새 결과로 바꾸고 `surveyedAt`을 고친다.
2. `docs/backend/*.md` 머리말의 조사일·마지막 마이그레이션과 바뀐 내용을 고친다.
3. `classtime-architecture/assets/survey.json`의 `supabase`(`latestMigration`, 개수)를 맞춘다.
4. 영향을 받는 Skill의 "현재 상태"를 고친다. **DB에 생긴 것은 [DB만]**, 앱 코드가 생겨야 [구현].
5. `node scripts/classtime-skills.cjs`(validate + drift + docs) 통과.

## 6. 저장소 마이그레이션과 원격 비교

`supabase/migrations/`가 생기면 `drift`가 파일 이름(타임스탬프 접두사)을 스냅샷 버전과 비교한다. 다르면:
- 원격에만 있음 → 아직 파일화되지 않았거나 대시보드·SQL로 직접 바뀜. 사용자에게 보고하고 `supabase db pull`로 파일화할지 묻는다.
- 파일에만 있음 → 아직 적용 안 됨. 적용은 `classtime-deployment` 절차를 따른다.

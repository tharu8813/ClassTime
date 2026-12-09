# ClassTime Supabase 보안·RLS·접근 권한

> **조사일 2026-12-09** · **마지막 확인 마이그레이션 `20261209140000`** (총 50개)
> 읽기 전용 조사: `pg_policies`, `pg_class.relacl`(aclexplode), `pg_proc.proacl`, `get_advisors`. 쓰기 작업 없음.
> 정책·권한은 다른 세션이 계속 바꿀 수 있다. 쓰기 전에 [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md)의 재검증 절차를 따른다.

## 1. 접근 모델 요약

| 역할 | 할 수 있는 것 |
|---|---|
| `anon` (로그인 전) | 카탈로그 6개 표 SELECT: `plans`, `features`, `plan_features`, `addons`, `plan_addons`, `subscription_policies` |
| `authenticated` (로그인 사용자) | 위 카탈로그 SELECT + **자기** `profiles`·`user_roles` 행 SELECT. 그 밖의 표·뷰·함수 접근 불가 |
| `service_role` (서버 전용) | 모든 표·뷰 SELECT, 표별로 필요한 INSERT/UPDATE/DELETE만. 공개 함수 4개(결제·체험·베타) 실행 |

즉 **현재 스키마는 "클라이언트는 거의 읽기만, 업무 데이터 쓰기는 신뢰된 백엔드(Worker)가 service_role로" 하는 설계다.** 워크스페이스·수강·제출·결제 표는 RLS가 켜져 있지만 정책이 없으므로 `anon`/`authenticated`로는 0행이다. 이 업무 로직을 수행할 Worker API는 아직 없다(`classtime-backend`).

## 2. RLS 상태

- `public` 표 78개 **전부 RLS 켜짐**(`rlsDisabled = []`). 이벤트 트리거 `ensure_rls`(`public.rls_auto_enable()`)가 `public`에 새로 만드는 표에 RLS를 자동으로 켠다.
- `FORCE ROW LEVEL SECURITY`는 확인 대상이 아니었다(소유자 역할로 접근하는 코드가 없음).
- 뷰 17개는 모두 `security_invoker=true` → 호출자의 RLS가 적용된다. 클라이언트 역할에는 뷰 SELECT 권한도 없다.

### 정책 9개 (전부 PERMISSIVE)

| 표 | 정책 | 명령 | 역할 | 조건 |
|---|---|---|---|---|
| `addons` | `addon_catalog_read` | SELECT | anon, authenticated | `true` |
| `features` | `features_catalog_read` | SELECT | anon, authenticated | `true` |
| `plan_addons` | `plan_addon_catalog_read` | SELECT | anon, authenticated | `true` |
| `plan_features` | `plan_features_catalog_read` | SELECT | anon, authenticated | `true` |
| `plans` | `plans_catalog_read` | SELECT | anon, authenticated | `true` |
| `subscription_policies` | `subscription_policy_read` | SELECT | anon, authenticated | `true` |
| `profiles` | `profiles_select_own` | SELECT | authenticated | `(select auth.uid()) = id and (select private.current_session_is_live())` |
| `profiles` | `profiles_update_own` | UPDATE | authenticated | 같은 조건 (USING, WITH CHECK) |
| `user_roles` | `roles_select_own` | SELECT | authenticated | `(select auth.uid()) = user_id and (select private.current_session_is_live())` |

- `auth.uid()`를 `(select …)`로 감싸 행마다 재평가하지 않게 했다(Supabase 권장 패턴).
- `private.current_session_is_live()`는 JWT의 `session_id`가 `auth.sessions`에 살아 있고 사용자가 삭제·차단되지 않았는지 확인한다 → **로그아웃·차단된 토큰은 만료 전이라도 거부**.
- **정정(STEP 10 재조사, `pg_attribute.attacl`):** `authenticated`에 `profiles` 표 단위 UPDATE는 없지만 **열 단위 UPDATE가 `display_name`·`avatar_url`·`locale`에 있다**(마이그레이션 `…161245_…profile_limits`). 그래서 `profiles_update_own` 정책과 권한은 일치하며, 로그인 사용자는 살아 있는 세션으로 자기 행의 이 3개 열만 고칠 수 있다(CHECK: 이름 100자·제어 문자 금지, 아바타 `https://` 2048자, 로캘 형식). 이전 기록의 "열 권한도 없다"는 `information_schema` 조회 역할 한계로 인한 오판이었다. 이 경로를 유지할지는 [DATABASE_ACCESS.md](DATABASE_ACCESS.md) M-02에서 결정한다.

## 3. 테이블 권한 (GRANT)

- `anon`/`authenticated`: §1의 SELECT 14건뿐(`clientGrants`, [supabase-snapshot.json](supabase-snapshot.json)). INSERT/UPDATE/DELETE 0건.
- `service_role`: SELECT 95개(표 78 + 뷰 17), INSERT 78, UPDATE 60, DELETE 35. 추가 전용 표는 UPDATE/DELETE가 빠져 있다:
  - UPDATE·DELETE 없음: `audit_logs`, `organization_audit_logs`, `grades`, `grading_runs`, `grading_test_results`, `problem_attempts`, `submissions`, `student_feedback`, `support_messages`, `support_ticket_events`, `billing_invoice_fulfillments`, `beta_grants`, `trial_claims`, `storage_object_dependencies`, `service_incident_updates`
  - DELETE 없음(상태 열로 종료): `subscriptions`, `licenses`, `organization_members`, `payments`, `storage_objects`, `email_deliveries` 등
- **관찰:** `service_role`에 뷰 `billing_refund_review_queue`의 TRUNCATE 권한이 있다(뷰라 실제 효과 없음, 기본 권한 정리 누락으로 보임). STEP 10 재조사: `service_role`의 뷰 TRUNCATE는 이 하나뿐이고, 모든 뷰에 MAINTAIN이 있다. 정리 계획은 [DATABASE_ACCESS.md](DATABASE_ACCESS.md) M-01(적용 전).
- 마이그레이션 `…161142_classtime_session_and_default_privilege_hardening`이 기본 권한(default privileges)을 조였다: 새 표·함수가 클라이언트 역할에 자동 공개되지 않는다.

## 4. 함수 실행 권한

- `private` 스키마 함수 79개: `service_role`만 실행(트리거 함수는 트리거로만 호출). 예외 `private.current_session_is_live()`는 RLS 정책에서 쓰려고 `authenticated` 실행 허용, `SECURITY DEFINER`.
- `SECURITY DEFINER` 함수 4개: `private.current_session_is_live()`, `private.session_exists_for_user()`, `private.handle_new_user()`, `public.rls_auto_enable()`. 모두 `search_path` 고정(`""` 또는 `pg_catalog`).
- 나머지 함수도 전부 `search_path=""`로 고정되어 있다(Supabase `function_search_path_mutable` 경고 없음).
- 공개 스키마 RPC(`public.claim_pro_trial` 등)는 `service_role`만 실행 → PostgREST로 클라이언트가 부를 수 없다.

## 5. 개인정보·비밀값 최소화 (표 주석과 열에서 확인)

| 데이터 | 저장 방식 |
|---|---|
| 결제 카드·계좌 | 저장 안 함. `billing_payment_methods`는 제공자 참조 문자열만 |
| 결제 웹훅 | 이벤트 ID·종류·`payload_sha256`만. 원문 미저장 |
| 기관 초대 토큰 | `token_hash`(SHA-256)만. 수락 후 이메일 지움(`email_redacted_at`, 트리거 `guard_invitation_redaction`) |
| 수업 입장 코드 | 서버 비밀 키 HMAC-SHA256 다이제스트(`join_codes.code_digest`) |
| 쿠폰 | `promotions.coupon_digest` |
| 이메일 | `email_deliveries`는 수신자 ID·템플릿 코드·상태만. 본문·재설정 토큰·API 키 금지 |
| 감사 로그 | 비밀값·학생 소스 코드 금지(`guard_audit_metadata`가 메타데이터 검사) |
| 숨은 테스트 | `grading_test_results.visibility='hidden'` 상세는 학생 API로 반환 금지(표 주석) |
| 개인정보 요청 | `privacy_requests`는 워크플로 기록만. 신분증·원본 개인정보 저장 금지 |
| 학생 파일 | 트리거 `guard_student_file_scope`·`guard_manifest_scope`가 학생 초안·제출 객체가 본인 수강 범위를 벗어나지 않게 막음 |

## 6. 진단 결과 (2026-12-08)

`get_advisors` 결과. 보안은 2026-12-07 16:18 UTC, 성능은 16:33 UTC(마이그레이션 `20261207162011` 이후) 관찰.

### 보안 (security)
- `rls_enabled_no_policy` (INFO) **70건**: 정책 없는 RLS 표. 위 설계(서버 전용)에서는 의도된 상태다. 클라이언트 직접 접근 기능을 추가할 때만 정책을 만든다. [안내](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)
- 그 밖의 보안 경고(RLS 꺼짐, `security_definer_view`, 변경 가능한 `search_path`, 노출된 `auth.users` 등) **없음**.
- Auth 설정(유출 비밀번호 차단, OTP 만료, MFA 등)은 이 진단에 나오지 않았다 → 대시보드에서 따로 확인 필요.

### 성능 (performance)
- `unindexed_foreign_keys` (INFO) **6건**: 복합 FK에 같은 순서의 인덱스가 없음. 대상: `billing_invoice_fulfillments`(invoice_id, billing_account_id), `billing_invoices`(billing_account_id, billing_scope), `organizations`(billing_account_id, billing_scope), `payment_refunds`(payment_id, provider), `promotion_redemptions`(invoice_id, billing_account_id), `student_presence`(workspace_id, enrollment_id). 조사 초반 18건이었으나 마이그레이션 `20261207161957`이 12건을 해소했다. [안내](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys)
- `unused_index` (INFO) **88건**: 데이터가 0행이라 당연히 사용 이력이 없다(새 인덱스 포함). 지금 지우지 않는다.

## 7. 에이전트 작업 규칙

- Supabase MCP는 `read_only=true`. `execute_sql`에는 카탈로그 SELECT만, 사용자 행은 읽지 않는다.
- 정책·권한·함수 변경은 마이그레이션 파일과 리뷰로만(`AGENTS.md`). 다른 세션이 스키마를 만들고 있으므로 이 문서를 근거로 원격을 고치지 않는다.
- 클라이언트용 정책을 새로 만들 때는 `classtime-security` Skill과 공식 `supabase-postgres-best-practices`의 RLS 규칙을 따르고, "다른 사용자·다른 기관으로 0행" 테스트를 함께 만든다(`classtime-testing`).

## 8. 저장소에만 있는 권한 변경 (Phase 3, 원격 미적용)

- M-01: 뷰의 `service_role` TRUNCATE·MAINTAIN 회수(§3 관찰 정리).
- M-03: `api` 스키마 — `anon`·`authenticated`에 USAGE·EXECUTE 없음, `service_role`만. 새 함수의 기본 EXECUTE를 모두 회수하므로 함수마다 명시적으로 `grant execute … to service_role`.
- M-02: `profiles` 열 UPDATE(`display_name`·`avatar_url`·`locale`)는 **유지**. Worker `PATCH /v1/me/profile`도 사용자 토큰으로 같은 RLS·열 권한·CHECK를 거친다.
- 회귀: `supabase/tests/account_access_regression.sql`. 상세: [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md) 5장.

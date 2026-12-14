# 비공개 온라인 전환 제한 승인 기록

- 작성: 2026-12-14 09:50 KST
- 대상 백업: `CT-20261213T224825976Z` (criteriaVersion 3)
- 대상 환경: 현재 존재하는 유일한 원격 환경 — Supabase `ubwtikzzocuusknonxwp`, Worker `classtime-api-dev`(`api-dev.class-time.app`), R2 `classtime-dev`
- 상태: **승인 요청 초안**. 사용자가 채팅에서 승인하기 전에는 아래 어느 플래그도 TRUE로 바꾸지 않는다. 저장소의 기존 판정 문서와 검증기 플래그도 바꾸지 않는다.

## 1. 기존 엄격 판정 (변경 없음)

| 항목 | 판정 | 근거 |
|---|---|---|
| 파일 무결성 | PASS | 매니페스트 464, 누락 0, 불일치 0, R2 452/452 해시 일치 |
| PostgreSQL 복원 | PASS | 재덤프 COPY 120표 2,684행, 표 불일치 0, 권한 874/874 |
| 스키마·권한 동등성 | PASS | 카탈로그 차이 0, 통계 초기화 권한 0 |
| R2 객체 정합성 | 예외 승인 범위에서 PASS | 객체 무결성 PASS, 참조 정합성 PASS, 레지스트리 34행 차이는 4장 |
| 계정·인증·API | PASS (격리 환경) | 환경 A 8/9, 환경 B 9/9, 진입점·세션·차단 |
| 최신 마이그레이션 호환성 | PASS (격리 환경) | 4개 적용·롤백 리허설·행 보존, 99/99 |
| 쓰기 동결·시점 일관성 | **FAIL** | `WriteFreezeVerified=false`, `ControlledFreezeVerified=false` |

검증기 값은 그대로 둔다: `WriteFreezeVerified=false`, `RestoreVerified=false`(도구의 `REVIEW_REQUIRED`), `CanRestore=false`, `DeploymentAuthorized=false`, `BackupStatus=PRELIMINARY_ONLY`.

## 2. 이번 전환을 위한 별도 제한 승인 (신규, 기존 플래그와 분리)

| 플래그 | 제안값 | 의미 |
|---|---|---|
| `LimitedCutoverBackupIntegrity` | TRUE | 1장의 파일·DB·R2 무결성 증거 |
| `LimitedCutoverRestoreEvidence` | TRUE | 격리 복원과 환경 B 99/99, 행 보존 |
| `LimitedCutoverFreezeException` | TRUE | 엄격한 쓰기 동결은 미충족임을 **명시적으로 예외 기록** |
| `LimitedCutoverResidualRiskAccepted` | 승인자 | 3장의 잔여 위험 수용 |
| `LimitedCutoverAuthorized` | 승인자 | 이번 1회 유지보수 창의 마이그레이션·owner 등록·Worker 배포 |
| `FullDeploymentAuthorized` | FALSE 유지 | 전체 복구 기준의 운영 배포 승인은 아님 |

이 이름들은 기존 검증기 플래그와 다른 이름공간이며, 기존 문서의 값을 덮어쓰지 않는다.

## 3. 수용하는 잔여 위험

1. 엄격한 쓰기 동결 증거 공백: 외부 세션 1건(`2026-12-13T23:01:11Z`), 사후 스냅샷·카운터·시퀀스 미기록, 해제 후 로그인·쓰기 프로브 미실행.
2. R2 34개 결손(4장) — 사용 중·보존 의무 참조 0, 기존 예외 범위와 일치.
3. 원격 DB는 백업과 같은 50개 마이그레이션이며, 적용 후에는 백업 시점 스키마로 되돌리는 역방향 SQL이 없다.
4. 현재 Worker는 v19(`23d5cbdd`)이고 `BUILD_COMMIT=dev`라 배포 소스 SHA를 추적할 수 없다. 이번 배포에서 SHA를 주입한다.
5. owner를 등록하기 전까지 교사·staff 경로는 fail-closed로 닫힌다. 같은 창에서 owner 등록과 Worker 바인딩을 맞춘다.
6. 이메일 발송 도메인·템플릿이 없어 회원가입 확인 메일은 이번 전환 범위가 아니다.
7. 백업 이후 변경: 5장. 학습 데이터 변경은 확인되지 않았으나 service_role 전수 조회는 하지 않았다.

## 4. R2 결손 34개 대조

백업 덤프(`public.storage_objects` 486행, 전부 `ready`)와 `r2-inventory-after.json`(452개)을 직접 대조했다.

| 항목 | 확인값 | 기존 예외 범위 |
|---|---|---|
| 결손 객체 | 34 | 34 |
| 워크스페이스 | 8 | 8 |
| 종류 | workspace_file 18, test 8, attachment 8 | 같음 |
| 크기 합 | 1,213,424 B (1.21 MB) | 같음 |
| 생성 시각 | 2026-12-08 15:19:53 ~ 15:25:55 UTC | 같음 |
| 워크스페이스 상태 | 8개 모두 `E2E 온라인 수업 …`으로 삭제(휴지통) | 같음 |
| R2에만 있는 객체 | 0 | 0 |
| 삭제 표시된 결손 행 | 0 | 0 |

결론: 현재 결손 집합은 기존에 승인한 예외 범위와 **정확히 일치**한다. 레지스트리 34행 정합화는 원격 데이터 변경이므로 이번 승인 범위에 넣지 않는다.

## 5. 백업 이후 신규 데이터·R2 변경

- R2: 현재 버킷 정보 `object_count=452`로 백업과 같다. 보고된 `bucket_size=3.88 MB`는 백업 합계 3,825,797 B(≈3.83 MB)와 소폭 다르며, 키 단위 재목록 없이는 교체 여부를 배제할 수 없다. 이번 세션에는 S3 자격 증명이 없어 키 단위 목록을 만들지 않았다.
- DB: 이번 세션에서 확인된 변경은 (a) 테스트 계정의 Worker 프로필 변경·원복(최종 값 동일, revision 증가), (b) 그 로그인·토큰 갱신으로 생긴 Auth 세션·refresh token, (c) 2026-12-13T23:02:43Z 동결 해제 배포다. 학습 데이터(수업·문제·제출·성적) 변경은 확인되지 않았다.
- 전수 확인 한계: 원격 `auth.users`·전 표 행 수는 service_role 읽기 없이는 확인할 수 없다.
- 새 전체 백업은 만들지 않는다. 승인된 대로 이번 창에서 **최소 범위 스냅샷**을 별도 파일로 만든다: `public.service_feature_flags` 전체 행, 대상 교사 계정의 `auth.users`·`auth.identities`·`public.profiles`·`public.user_roles` 행, 적용 후의 `private.classroom_owner` 행, 현재 Worker 버전 ID. 학생 데이터와 다른 계정 행은 포함하지 않는다. 파일은 저장소 밖에 두고 커밋하지 않는다.
- 유지보수 창 0단계에서 아래 읽기 전용 질의로 백업 이후 새 행을 확인한다. 실제 학습 데이터가 나오면 그 표만 최소 범위로 별도 백업한다.

```sql
select 'workspaces' t, count(*) from public.workspaces where created_at > '2026-12-13T22:48:25Z'
union all select 'lessons', count(*) from public.lessons where created_at > '2026-12-13T22:48:25Z'
union all select 'problems', count(*) from public.problems where created_at > '2026-12-13T22:48:25Z'
union all select 'publications', count(*) from public.publications where created_at > '2026-12-13T22:48:25Z'
union all select 'enrollments', count(*) from public.enrollments where created_at > '2026-12-13T22:48:25Z'
union all select 'submissions', count(*) from public.submissions where created_at > '2026-12-13T22:48:25Z'
union all select 'profiles', count(*) from public.profiles where created_at > '2026-12-13T22:48:25Z'
union all select 'user_roles', count(*) from public.user_roles where created_at > '2026-12-13T22:48:25Z'
union all select 'storage_objects', count(*) from public.storage_objects where created_at > '2026-12-13T22:48:25Z';
```

## 6. 지정 교사 계정 준비

1. **대상 계정(사용자 결정, 2026-12-14)**: 이미 만들어 둔 계정 하나를 운영 교사 계정으로 전환한다. 2026-12-09 15:02 UTC 생성, 이메일 확인됨, identity 1개, `profiles` 1행, 역할은 `student` 하나, workspace·수강·제출 0건임을 읽기 전용 조회로 확인했다. 금지된 기존 테스트 계정은 아니다. 이메일은 저장소에 기록하지 않는다. **계정 삭제·재생성은 하지 않는다.**
2. **확인 항목(읽기)**: `auth.users.email_confirmed_at`이 비어 있지 않음, `public.profiles` 행 존재(`handle_new_user`가 생성). 확인은 이메일로 찾고 UUID를 출력하지 않는다.
3. **역할 전환(유지보수 창, SQL)**: 기본 `student` 역할은 **회수(delete)**하고 `teacher`·`admin`을 부여한다. `user_roles` 행은 UPDATE가 금지되어 있어(`private.guard_role_identity`) delete + insert로만 바꾼다. delete 시 `private.revoke_global_role_dependents`가 수강을 `blocked`로 바꾸고 `student_presence`를 지우지만, 이 계정은 대상 0건이다. `teacher`는 `can_edit_workspace`, `admin`은 `is_service_admin = owner ∧ admin`에 필요하다. `student`를 남기면 소유자가 학생으로 수업에 참여할 수 있어 회수한다.
4. **owner 등록(같은 트랜잭션, SQL)**: 이메일로 계정을 찾아 등록한다. UUID는 채팅·파일·로그에 남기지 않는다. 활성 조직 구성원·라이선스·공유 행이 있으면 예외로 전체 롤백한다.

```sql
-- 이메일은 실행 시점에만 쓰고 저장소에 기록하지 않는다.
do $$
declare v_owner uuid; v_count int;
begin
  select count(*), min(id) into v_count, v_owner
    from auth.users where lower(email) = lower('<OWNER_EMAIL>');
  if v_count <> 1 then raise exception 'operator email matched % accounts', v_count; end if;
  if not exists (select 1 from public.profiles where id = v_owner) then
    raise exception 'operator profile missing'; end if;
  if exists (select 1 from public.organization_members where user_id = v_owner and revoked_at is null)
     or exists (select 1 from public.licenses where user_id = v_owner and revoked_at is null)
     or exists (select 1 from public.workspace_shares where grantee_user_id = v_owner and revoked_at is null) then
    raise exception 'operator has active organization/license/share rows';
  end if;
  delete from public.user_roles where user_id = v_owner and role = 'student';
  insert into public.user_roles(user_id, role) values
    (v_owner, 'teacher'), (v_owner, 'admin')
  on conflict (user_id, role) do nothing;
  insert into private.classroom_owner(owner_id) values (v_owner)
  on conflict (singleton) do update set owner_id = excluded.owner_id;
end $$;
select u.email, u.email_confirmed_at is not null as confirmed,
       (select string_agg(r.role, ',' order by r.role)
          from public.user_roles r where r.user_id = u.id) as roles,
       private.is_classroom_owner(u.id) as owner,
       private.is_service_admin(u.id) as service_admin,
       api.classroom_owner_matches(u.id) as worker_match
  from auth.users u where lower(u.email) = lower('<OWNER_EMAIL>');
```

5. **Worker 바인딩 일치**: Cloudflare Dashboard의 Worker `classtime-api-dev` → Settings → Variables and Secrets에서 `PRIVATE_CLASSROOM_OWNER_ID`를 **Secret(암호화)** 유형으로 추가하고, Users 화면에서 복사한 UUID를 넣는다. 일반 변수로 넣으면 `wrangler deploy` 출력에 값이 찍히므로 Secret으로 둔다. 값은 저장소·채팅·셸 기록에 남기지 않는다. DB 마이그레이션과 owner 등록을 끝낸 뒤, 배포 전에 설정한다. `keep_vars: true`가 배포에 유지한다.
6. **권한 없는 계정 차단**: 기존 테스트 계정(학생)으로 교사 경로 403, 비소유 admin으로 플래그 변경 400을 확인한다. 환경 B에서 같은 동작을 이미 확인했다.

사용자에게 지금 필요한 입력은 하나다: **새로 만들 교사 계정 이메일**. 앞서 제출된 기존 테스트 계정은 6장 규칙에 따라 사용할 수 없다. 이메일은 실행 시점에만 쓰고 저장소·문서에 기록하지 않는다. 비밀번호는 실행 시점에 숨김 카드로만 받는다.

## 7. 전환 실행 순서 (한 유지보수 창)

| 단계 | 작업 | 확인 |
|---|---|---|
| 0 | 읽기 전용 기준 기록 + 최소 범위 스냅샷(5장): 원격 ledger 50, R2 452, 활성 Worker `23d5cbdd`, 대상 계정 행, `service_feature_flags` | 파일·값 기록 |
| 0.5 | `private-classroom` 프로필 설치본(student/teacher) 빌드·설치(13장) | ASAR 프로필 일치, 앱 로그인 화면 |
| 1 | 4개 마이그레이션을 **한 트랜잭션**으로 적용(8장) | 실패 시 전체 롤백 |
| 2 | ledger 54행, `service_launch_policies`, `api.classroom_owner_matches`, `private.classroom_owner` 확인 | SQL |
| 3 | owner 등록·역할 부여(6장), Cloudflare `PRIVATE_CLASSROOM_OWNER_ID` 설정 | `owner=t`, `service_admin=t` |
| 4 | Worker 배포(9장, 작업 트리 `450d0a20` = main) | `/v1/version` build=SHA |
| 5 | owner 교사 workspace 생성 201, 학생 403, 비소유 admin 플래그 변경 400 | HTTP |
| 6 | 전용 테스트 수업으로 10장 검증 | 앱 |
| 7 | 서비스 개방, 48시간 관찰 | 로그·오류 |

## 8. 마이그레이션 적용과 원격 ledger

적용 파일(순서 고정, SHA-256):

1. `20261209150000_classtime_phase7a_email_outbox_rpcs.sql` — `e0a1f59fc982c70ba3fc5cb67b5a6cb4a87cbe0221acbfa02a8f56c1cb6dd8c4` (17,132 B)
2. `20261209150100_classtime_phase7b_privacy_rpcs.sql` — `2a0f8d01eed0bd6973ddf3d81af1a35ca79c7d4296a481fbc0e01f060d705158` (4,933 B)
3. `20261209150200_classtime_free_launch_policy.sql` — `66256caa9620e788a3129dd2773879f68c8fb1520fccb8da2f06c561874c2c1f` (30,234 B)
4. `20261210042218_classtime_private_classroom_rehearsal.sql` — `39cab6bbbb57d0501306a8cc150dbf9d6d2e134e5dff338ab2b15b5eceb92439` (32,582 B)

- 4번 파일은 자체 `BEGIN; … COMMIT;`을 가진다. 적용 스크립트는 이 두 줄만 실행에서 빼고, ledger에는 파일 원문을 그대로 기록한다. 4개를 하나의 트랜잭션으로 묶어 중간 실패 시 전부 취소한다.
- `supabase db push`는 쓰지 않는다. 원격에 없는 로컬 버전이 baseline `20261207144638`까지 5개라 baseline이 함께 적용될 위험이 있다.
- ledger 표는 백업 덤프에서 확인한 실제 구조를 따른다: `supabase_migrations.schema_migrations(version, statements, name, created_by, idempotency_key, rollback)`. 기존 50행은 `statements`가 파일 원문 1개 원소이고 `idempotency_key`·`rollback`은 NULL이다.
- 삽입 형식은 일회용 PostgreSQL에서 4개 파일 원문으로 왕복 검증했다(4개 모두 `md5(statements[1])`이 파일 MD5와 일치).
- 적용 경로: 이 PC에서는 직접 DB 호스트가 IPv6 전용이고 `psql`이 없어 셸에서 바로 연결할 수 없다. **Supabase Dashboard SQL Editor**에 `cutover-editor.sql`(171,449 B, `\set` 제거)을 붙여 실행하는 것이 기본 경로다. 세션 풀러 연결 문자열과 DB 비밀번호를 쓰는 `psql` 경로도 가능하지만, 비밀번호는 숨김 카드로만 받는다. 어느 경로든 스크립트 자체의 `begin; … commit;`이 하나의 트랜잭션을 만든다.

적용 후 확인:

```sql
select count(*) from supabase_migrations.schema_migrations;                 -- 54
select version, name from supabase_migrations.schema_migrations
 where version in ('20261209150000','20261209150100','20261209150200','20261210042218')
 order by version;                                                          -- 4행
select count(*) from supabase_migrations.schema_migrations
 where version = '20261207144638';                                          -- 0
select to_regclass('public.service_launch_policies'),
       to_regprocedure('api.classroom_owner_matches(uuid)'),
       to_regclass('private.classroom_owner');
```

주의: PowerShell에서 `Get-Content | docker exec`로 SQL을 넘기면 비ASCII 문자가 `?`로 바뀐다(이번 검증에서 확인). 반드시 파일을 마운트해 `-f`로 읽거나 CLI의 `-f`를 쓴다.

## 9. Worker 배포

- 배포 소스: `origin/main` **`4a5be5ac8e382beeda00df91e7408a98e3335034`**(PR #390 squash 병합 후). 환경 B가 검증한 소스와 배포 경로(`workers/api/src`, `packages/api-contract/src`, `supabase/migrations`, `wrangler.jsonc`)가 바이트 단위로 같다(검증 트리 `3350a11d` 대비 차이 0). PR #390은 테스트 파일만 바꾼다.
- **2026-12-14 사전 점검**: 활성 버전 `23d5cbdd-e5a6-4d47-8b74-0fe32782f3bc` @100%(2026-12-13T23:02:43Z, "release backup write freeze"). `/v1/health` ok(바인딩 7개 true), `/v1/version` build `dev`. `wrangler whoami`는 ClassTime 계정, workers write 포함. 작업 트리 `450d0a20`(backup-closure)은 `4a5be5ac`와 **diff 0**이고 `node_modules`가 있어 배포 소스로 쓴다. `wrangler deploy --dry-run` 번들 성공(index.js 853.6 KB, zod 4.6.7 동일).
- 설정: name `classtime-api-dev`, route `api-dev.class-time.app`, workers.dev 유지, R2 `CLASSTIME_STORAGE`→`classtime-dev`, Rate Limit 3개, cron `*/5 * * * *`, `keep_vars: true`.
- 현재 버전의 secret 이름(값 아님): `JOIN_CODE_HMAC_SECRET`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `SUPABASE_SECRET_KEY`. Dashboard 변수: `ACCOUNT_WEB_URL`, `EMAIL_DAILY_BUDGET_LIMIT`, `EMAIL_FROM_NOTICE`, `EMAIL_REPLY_TO`, `SUPABASE_PUBLISHABLE_KEY`. `keep_vars`로 유지된다.
- 배포 명령 예:

```powershell
cd workers/api
npx wrangler deploy `
  --var BUILD_COMMIT:4a5be5ac8e382beeda00df91e7408a98e3335034 `
  --message "private classroom cutover 2026-12-14"
```

- `BUILD_COMMIT`는 `wrangler.jsonc`에 `dev`로 커밋되어 있으므로 `--var`가 그 배포에서 덮어쓴다. 이후 `--var` 없이 배포하면 다시 `dev`가 된다.
- `PRIVATE_CLASSROOM_OWNER_ID`는 배포 명령에 넣지 않는다. Dashboard 변수로 설정되어 있고 `keep_vars`가 유지한다(값이 셸 기록에 남지 않게).
- 배포 후: `/v1/version`의 `build`가 SHA와 일치, `/v1/health` `status=ok`(7개 바인딩), owner 교사 생성 201, 학생 403, 비소유 admin 플래그 변경 400.
- `/v1/health`는 `PRIVATE_CLASSROOM_OWNER_ID`를 검사하지 않는다. owner 일치는 반드시 owner 전용 경로로 확인한다.

## 10. 전환 후 실제 기능 검증 (테스트 계정·테스트 수업만)

1. 회원가입·이메일 인증(가능한 경로 확인) 2. 교사 로그인 3. 학생 로그인 4. 교사 수업 생성·게시 5. 6자리 참여 코드 6. 학생 참여 7. 코드·답안 저장 8. 다른 PC에서 이어 학습 9. 제출·채점 10. 공식 성적·피드백 11. 수업 공지 12. 교차 계정 차단 13. 권한 없는 계정 차단.

실제 학생 데이터는 쓰지 않는다. 각 항목은 앱 화면에서 확인하고, 실패 시 해당 단계만 재현한다.

## 11. 롤백

- 1단계 실패: 트랜잭션 롤백. DB·Worker 변경 없음.
- 2~3단계 실패: DB 변경됨. 역방향 SQL을 쓰지 않고 **승인된 백업 복원 또는 forward fix**. Worker는 아직 v19.
- 4~5단계 실패: `npx wrangler versions deploy 23d5cbdd-e5a6-4d47-8b74-0fe32782f3bc@100`로 Worker만 v19 복귀.
- **v19 단독 복귀는 전체 복구가 아니다.** 4번 마이그레이션 이후 DB 권한 모델이 바뀌어 staff 경로가 닫힌다. DB 스냅샷 복원 또는 forward fix와 함께 해야 한다.
- 백업 복원 시 백업 이후 변경(테스트 계정 프로필·세션)은 사라진다. 실제 사용자 데이터가 쌓인 뒤에는 복원 롤백을 쓰지 않는다.

## 12. 승인자 확인란

2026-12-14 09:55 KST, 사용자가 채팅 승인 양식으로 아래와 같이 승인했다. 교사 계정은 아래 후속 결정대로 기존 계정을 전환했다.

- 승인자: 사용자(채팅 승인)
- 승인 시각(KST): 2026-12-14 09:55
- 유지보수 창: 2026-12-14 12:00 KST 시작
- 전환 대상: 현재 dev 환경을 비공개 서비스로 사용
- 교사 계정: 지정된 기존 계정 1개를 전환(2026-12-14 사용자 결정, 학습·제출 기록 0건 확인). 금지된 기존 테스트 계정은 아니다. 이메일은 저장소에 기록하지 않는다
- owner UUID는 실행 시점에만 취급: 예
- R2 34개 예외 유지: 예
- 새 전체 백업 없이 진행: 예(최소 범위 스냅샷 추가)
- PR #390 병합 시점: 전환 전 — 완료, `4a5be5ac`
- 잔여 위험 수용(3장): 예
- `FullDeploymentAuthorized`: FALSE 유지

## 13. 설치본(클라이언트) 준비

- 현재 공개된 v2.0.1 설치본은 `offline` 프로필이다. `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS`가 비어 있고, 설치본은 ASAR 안의 `electron/build-cloud.json`만 읽으므로 **기존 설치본으로는 온라인 로그인이 되지 않는다**.
- 비공개 서비스에 접속하려면 `private-classroom` 프로필로 설치본을 새로 빌드해 설치해야 한다. 설정 파일은 저장소 밖에 두고 `--private-config`로 넘긴다.
- dev 대상 설정: `apiBaseUrl=https://api-dev.class-time.app`, `supabaseUrl=https://ubwtikzzocuusknonxwp.supabase.co`, `webAccountUrl=https://account-dev.class-time.app`, `publishableKey`는 공개 키. 키 값은 저장소·채팅에 남기지 않는다.
- **2026-12-14 10:07 KST 빌드 완료**(`node scripts/package-windows.cjs all --private-config <저장소 밖 JSON>`):
  - `release/private-windows/ClassTime-Student-Private-2.0.1-x64-Setup.exe` — 290.6 MB, SHA-256 `ee790cbdbabc091237dd8da7c6aa08e59da8aa8a8767be43173bee9123a90fae`
  - `release/private-windows/ClassTime-Teacher-Private-2.0.1-x64-Setup.exe` — 290.7 MB, SHA-256 `de659ab0f6ba312a935f4d6313ec91479f90f8c91c0194b152921ee03312f8b3`
  - 두 ASAR의 `electron/build-cloud.json`을 직접 추출해 `profile=private-classroom`, API `api-dev.class-time.app`, Auth `ubwtikzzocuusknonxwp.supabase.co`, 웹 `account-dev.class-time.app`을 확인했다. 두 설치본은 각 ASAR보다 나중에 생성됐다(학생 10:04:59, 교사 10:07:13).
  - 빌드 래퍼가 마지막에 종료 코드 1을 반환했고 로그에 ISCC 출력이 남지 않았다. 설치본 자체는 정상 크기로 생성됐고 ASAR 프로필 검증도 통과했다. **실제 설치·로그인 시험으로 최종 확인한다**(7장 0.5단계).
- 빌드: `node scripts/package-windows.cjs student|teacher --private-config <저장소 밖 절대 경로 JSON>`. Inno Setup 7은 설치되어 있고, `vendor/jdk`가 없는 작업 트리에서는 저장소 루트의 `vendor/jdk`를 정션으로 연결한다.
- 검증: 패키징 스크립트가 ASAR 내 `build-cloud.json`을 요청 프로필과 대조한다. 설치 후 앱이 계정 로그인 화면을 표시하고 `/v1/health`에 연결되는지 확인한다.
- 주의: dev 엔드포인트를 넣은 설치본은 공개 배포용이 아니다. 이번 비공개 교실용으로만 쓰고 GitHub Releases에 올리지 않는다. 서명되지 않은 로컬 빌드는 SmartScreen 경고가 날 수 있다.

# Worker 상태 기록 (2026-12-08, Phase 3.5 역사 기록)

> 최신 개발 도메인·배포 상태 및 승인 게이트는 [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](../../../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md)를 우선한다. 아래 표는 당시 기록이며 최신 원격 바인딩 상태로 간주하지 않는다. 현재 저장소 설정은 `api-dev.class-time.app` 맞춤 도메인 route와 `workers_dev: true`를 함께 보존한다. 실제 원격 변경 없음.

| 항목 | 값 |
|---|---|
| 이름 | `classtime-api-dev` |
| URL | `https://classtime-api-dev.classtime.workers.dev` |
| compatibility_date | `2026-12-07`, flags 없음 |
| 핸들러 | `fetch` |
| 코드 | `workers/api/` (Phase 1 + Phase 3 배포 완료, Version `8692987a-7592-4725-8f67-38085f9517df`) |
| `workers.dev` | 켜짐 |
| Observability | 로그 켜짐·보관, `redact_query_string: false` |

## 바인딩 (이름과 종류만. 값은 기록하지 않는다)

| 바인딩 | 종류 | 대상 | 비고 |
|---|---|---|---|
| `CLASSTIME_STORAGE` | R2 bucket | `classtime-dev` | `classtime-storage` |
| `RESEND_API_KEY` | secret_text | – | `classtime-email` |
| `SUPABASE_SECRET_KEY` | secret_text | – | Phase 3.5 등록 (`sb_secret_...`, grade S/R) |
| `SUPABASE_URL` | plain_text | – | 공개 값 |
| `SUPABASE_PUBLISHABLE_KEY` | plain_text | – | 공개 키 (`keep_vars: true`로 유지) |
| `RATE_LIMIT_PUBLIC` | ratelimit | ns 1001 | 60 req/60s |
| `RATE_LIMIT_USER` | ratelimit | ns 1002 | 120 req/60s |

### 저장소 `workers/api/wrangler.jsonc` (배포 전, 2026-12-08)

| 항목 | 원격과 비교 |
|---|---|
| 이름 `classtime-api-dev`, `compatibility_date` `2026-12-07` | 같음 |
| `CLASSTIME_STORAGE` → `classtime-dev`, `SUPABASE_URL`(vars) | 같음 |
| `RESEND_API_KEY`, `SUPABASE_PUBLISHABLE_KEY` | `secrets.required`에 이름만. 원격에서 `SUPABASE_PUBLISHABLE_KEY`는 plain_text이며 `keep_vars: true`라 배포 시 대시보드 값이 유지된다(값을 저장소에 넣지 않음). 첫 배포 때 이 동작을 다시 확인할 것 |
| `RATE_LIMIT_PUBLIC`(60/60 s, ns 1001), `RATE_LIMIT_USER`(120/60 s, ns 1002) | **새 바인딩**(원격에 없음). 배포하면 추가된다 |
| `RATE_LIMIT_TRANSFER`(200/10 s, ns 1004), `placement.region` `aws:ap-northeast-2` | 2026-12-15 배포(Version `2684cf45-8891-49e1-9122-1a737dcb7208`, 직전 `424f4dce-2713-4981-b536-9db03e7a8729`). 합성 강의 파일 100개 업로드 24.3초·다운로드 10.3초 |
| vars `API_VERSION`, `BUILD_COMMIT`, `MIN_CLIENT_VERSION`, `RECOMMENDED_CLIENT_VERSION`, `MAINTENANCE_MODE` | **새 공개 값**. 배포하면 추가된다 |
| var `WRITE_FREEZE`(선택) | `wrangler.jsonc`에 **없음**. 백업 쓰기 동결 창에서만 승인 후 `'true'`로 배포하면 모든 비안전 메서드가 503 `maintenance`(`write_freeze`)이고 Cron이 아무 작업도 하지 않는다. `MAINTENANCE_MODE`는 표시만 하고 쓰기를 막지 않는다([BACKUP_WRITE_FREEZE.md](../../../../docs/backend/BACKUP_WRITE_FREEZE.md)) |
| `observability.enabled`, `minify`, `upload_source_maps` | 로그는 원격과 같이 켬. `redact_query_string`은 대시보드 설정이라 그대로 |

`SUPABASE_SECRET_KEY`/`service_role` 바인딩은 원격에 **없다**(2026-12-08 Cloudflare MCP GET 재확인: `CLASSTIME_STORAGE`, `RESEND_API_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`뿐). Phase 3 코드는 이 이름을 `workers/api/src/env.d.ts`에 선언하고 `db/privileged.ts`에서만 읽는다. 등록 전에는 세션 생존·권한·세션 목록·체험 경로가 503 fail-closed다. 등록은 사용자 승인 후 `wrangler secret put SUPABASE_SECRET_KEY`(값은 저장소·로그에 남기지 않음).

## 다시 확인하는 방법

Cloudflare MCP `execute`에서 GET만 사용한다.

```js
async () => {
  const base = `/accounts/${accountId}/workers/scripts/classtime-api-dev`;
  const s = await cloudflare.request({ method: 'GET', path: base + '/settings' });
  return s.result.bindings.map(b => ({ name: b.name, type: b.type, bucket: b.bucket_name }));
}
```

`text` 값이나 secret을 결과로 반환하지 않는다(이름·종류만 고른다).

## 소스가 저장소에 들어오면

1. `wrangler.jsonc`의 이름·바인딩이 위 표와 같은지 확인한다. 다르면 배포가 원격 바인딩을 덮어쓴다.
2. `classtime-architecture/assets/survey.json`의 `repo.wranglerConfig`, `repo.workerSource`를 `true`로 바꾼다.

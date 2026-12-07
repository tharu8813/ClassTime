# Worker 현재 상태 (2026-12-08, Cloudflare MCP GET 조회)

| 항목 | 값 |
|---|---|
| 이름 | `classtime-api-dev` |
| 생성·수정 | 2026-12-07 |
| compatibility_date | `2026-12-07`, flags 없음 |
| 핸들러 | `fetch` |
| 코드 | 대시보드 Hello World 템플릿. 모든 요청에 `Hello World!` |
| 저장소 소스 | **없음** (`wrangler.*`, Worker 코드 모두 없음) |
| `workers.dev` | 켜짐, Preview URL 꺼짐 |
| Observability | 로그 켜짐·보관, traces 꺼짐, `redact_query_string: false` |

## 바인딩 (이름과 종류만. 값은 기록하지 않는다)

| 바인딩 | 종류 | 대상 | 비고 |
|---|---|---|---|
| `CLASSTIME_STORAGE` | R2 bucket | `classtime-dev` | `classtime-storage` |
| `RESEND_API_KEY` | secret_text | – | `classtime-email` |
| `SUPABASE_URL` | plain_text | – | 공개 값 |
| `SUPABASE_PUBLISHABLE_KEY` | plain_text | – | 공개 키. RLS가 유일한 보호 수단 |

`SUPABASE_SECRET_KEY`/`service_role` 바인딩은 **없다.** 서버 권한이 필요한 기능을 만들 때는 secret으로 추가하고 이 표를 고친다.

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

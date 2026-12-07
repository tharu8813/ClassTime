# ClassTime API 설계 규칙 (아직 구현된 API 없음)

> STEP 10(2026-12-08)에서 계약이 확정되었다. **기준은 [docs/backend/API_CONTRACT.md](../../../../docs/backend/API_CONTRACT.md)와 [openapi.yaml](../../../../docs/backend/openapi.yaml)** 이며, 이 문서는 요약이다. 둘이 다르면 API_CONTRACT를 따른다(오류 응답에 `details` 배열, `Idempotency-Key`·`If-Match`·`ClassTime-Client` 헤더, 오류 코드 전체 목록은 그쪽에 있다).

아래는 **앞으로 만들 API가 따를 규칙**이다. 현재 존재하는 엔드포인트는 하나도 없다. 첫 API를 만들 때 이 규칙을 확정하고, 실제 엔드포인트 목록은 `references/endpoints.md`(새 파일)에 코드와 함께 유지한다.

## 경로와 버전

- 모든 경로는 `/v1/` 아래에 둔다. 깨지는 변경은 `/v2/`로 분리하고 데스크톱 앱 구버전을 고려한다(설치본은 즉시 갱신되지 않는다).
- 리소스는 복수 명사(`/v1/<resources>/<id>`). 동작이 필요한 경우만 하위 동사 경로.
- `GET /v1/health`는 바인딩 존재만 확인하고 비밀값·내부 주소를 응답하지 않는다.

## 요청

- JSON 본문(`content-type: application/json`), UTF-8. 크기 상한을 엔드포인트별로 두고 초과 시 413.
- 인증: `Authorization: Bearer <Supabase access token>`. Worker는 토큰을 검증하고 그 사용자 권한으로 Supabase를 호출한다(`classtime-auth`).
- 민감한 값(토큰, 비밀번호, 학생 이름)은 **쿼리 문자열에 넣지 않는다.** 현재 Worker 로그는 `redact_query_string: false`라 쿼리가 로그에 남는다.
- 모든 입력은 스키마로 검증한다(타입, 길이, 열거값). `core/workspace.cjs`의 `normalizeSettings`처럼 허용 목록 방식.

## 응답

성공:
```json
{ "data": { } }
```
실패:
```json
{ "error": { "code": "not_found", "message": "사용자에게 보여 줄 한국어 문장", "requestId": "..." } }
```

| 상황 | 상태 | `code` 예 |
|---|---|---|
| 입력 오류 | 400 | `invalid_request` |
| 인증 없음·만료 | 401 | `unauthorized` |
| 권한 없음 | 403 | `forbidden` |
| 없음 | 404 | `not_found` |
| 상태 충돌(버전 불일치 등) | 409 | `conflict` |
| 요청 제한 | 429 | `rate_limited` (+ `Retry-After`) |
| 서버 오류 | 500 | `internal` — 스택·SQL·외부 오류 원문을 넣지 않는다 |
| 외부 서비스 실패 | 502/503 | `upstream_unavailable` |

- 오류 메시지는 데스크톱 앱 관례대로 한국어. 로그에는 `requestId`와 오류 종류만 남기고 개인정보·토큰은 남기지 않는다.
- 목록은 커서 페이지네이션(`?cursor=`, 응답 `nextCursor`).

## 앱 쪽 호출

- 렌더러는 네트워크가 막혀 있다(`electron/main.cjs` `configureOffline`, CSP `connect-src 'self'`). 호출은 주 프로세스 모듈에서 하고 IPC로 결과만 넘긴다.
- 새 IPC 채널은 역할 경계를 따른다(`electron/ipc-security.cjs`).
- 오프라인이면 로컬 기능은 그대로 두고 온라인 기능만 비활성으로 표시한다.

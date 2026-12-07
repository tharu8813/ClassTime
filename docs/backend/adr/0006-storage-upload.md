# ADR-0006 R2 업로드 방식

- 상태: 채택 (2026-12-08)
- 상세: [STORAGE_ARCHITECTURE.md](../STORAGE_ARCHITECTURE.md)

## 결정
- 업로드·다운로드는 **Worker 경유**(R2 바인딩 `CLASSTIME_STORAGE`). 버킷은 비공개, CORS 없음, `r2.dev` 공개 주소 없음.
- 흐름: 예약(`storage_objects.reserved`) → 본문 PUT(Worker가 `R2Bucket.put(key, body, { sha256 })`로 R2 쪽 무결성 검증) → 크기·해시 확인 후 `ready`.
- SHA-256은 클라이언트가 계산해 보내고 R2가 검증한다. Worker가 본문 전체를 해시하지 않아 CPU 한도(무료 10 ms)를 지킨다.
- 객체는 불변(새 버전 = 새 키). 덮어쓰기 금지.

## 대안
- **서명 URL(S3 호환 presigned)**: Worker 요청·대역을 줄이지만 R2 API 토큰(secret)을 새로 만들어야 하고, 업로드 후 검증·등록 단계가 별도로 필요하다. 파일이 커지거나 Worker 요청 한도가 문제가 될 때 도입(새 ADR).
- **Supabase Storage**: 파일을 R2에 둔다는 기존 DB 설계와 충돌.

## 결과
- 요청 본문 한도(무료 100 MB)보다 훨씬 작은 상한(파일당 25 MB, [STORAGE_ARCHITECTURE.md](../STORAGE_ARCHITECTURE.md))을 둔다.
- 업로드마다 Worker 요청 2회(예약·본문) + 완료 확인. 무료 한도 계산은 [COST_AND_OPERATIONS.md](../COST_AND_OPERATIONS.md).

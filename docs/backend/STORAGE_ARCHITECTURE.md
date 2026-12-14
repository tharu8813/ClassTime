# ClassTime 2.0 R2 저장소 설계

> 상태: **설계 확정, 미구현** (2026-12-08) · 결정 근거 [ADR-0006](adr/0006-storage-upload.md)
> 원격 확인(이 문서 작성일, 읽기만): 버킷 `classtime-dev` 객체 0, CORS 없음, 수명 주기 = 기본 "미완료 멀티파트 업로드 7일 후 중단" 1개. Worker 바인딩 `CLASSTIME_STORAGE`.
> DB 근거: `public.storage_objects`, `public.storage_object_dependencies`, 보존 표 4개, 뷰 `public.storage_usage`·`public.storage_live_references`·`public.storage_cleanup_candidates`·`public.storage_retention_status`, 트리거 `private.guard_storage_object`·`private.guard_storage_reference`·`private.guard_student_file_scope`·`private.guard_manifest_scope`.

## 1. 원칙
1. **파일 본문은 R2, 메타데이터는 DB.** 모든 객체는 `storage_objects` 행이 먼저 있고(예약) 그 뒤에 R2에 쓴다.
2. **불변 객체.** 같은 키를 다시 쓰지 않는다. 새 버전 = 새 키. "현재 버전" 포인터는 DB 행(`problem_tests.payload_object_key` 등)이다.
3. **비공개.** 공개 버킷·`r2.dev`·사용자 지정 공개 도메인·CORS를 쓰지 않는다. 모든 접근은 Worker가 권한을 확인한 뒤 스트리밍한다.
4. **키에 개인정보 없음.** UUID·해시만. 학생 이름·이메일·파일 원래 이름은 키·R2 메타데이터에 넣지 않는다(원래 파일 경로는 매니페스트 JSON 안에 둔다).
5. **환경별 버킷.** dev = `classtime-dev`, prod = `classtime-prod`(계획). 키에 환경 접두사를 넣지 않는다.

## 2. 객체 키 규칙

`{ws}`=workspace_id, `{en}`=enrollment_id, `{pr}`=problem_id, `{sub}`=submission_id, `{snap}`=snapshot_id, `{acct}`=billing_account_id, `{oid}`=새 UUID v4.

| 용도(`purpose`) | 키 | 강제 |
|---|---|---|
| `workspace_file` | `workspaces/{ws}/student/files/{oid}` | **DB CHECK (`workspaces/{ws}/student/`)** |
| `private_material` | `workspaces/{ws}/private/materials/{oid}` | **DB CHECK (`workspaces/{ws}/private/`)** |
| `test` | `workspaces/{ws}/private/tests/{oid}` | **DB CHECK (`workspaces/{ws}/private/`)** |
| `library` | `workspaces/{ws}/private/libraries/{oid}` | **DB CHECK (`workspaces/{ws}/private/`)** |
| `workspace_version` | `workspaces/{ws}/versions/{oid}` | 설계 |
| `backup` | `workspaces/{ws}/backups/{oid}` | 설계 |
| `publication_student` | `published/{ws}/{snap}/student/{oid}` | **DB 제약** |
| `publication_private` | `published/{ws}/{snap}/private/{oid}` | **DB 제약** |
| `student_draft` | `student-progress/{ws}/{en}/{pr}/{oid}` | **DB 트리거** |
| `student_version` | `student-progress/{ws}/{en}/{pr}/versions/{oid}` | **DB 트리거**(접두사) |
| `submission` | `submissions/{ws}/{en}/{pr}/{sub}/{oid}` | **DB 트리거** |
| `grading` | `grading/{sub}/{run}/private/{oid}` | **DB CHECK** |
| `attachment` | `workspaces/{ws}/attachments/{oid}` | 설계 |
| `organization_logo` | `organizations/{acct}/logo/{oid}` | 설계 |

- "설계" 키 규칙도 Worker `storage/keys.ts` 한 곳에서만 만들고, 단위 테스트로 형식을 고정한다. DB 강제가 필요해지면 `private.guard_storage_object` 확장 마이그레이션을 제안한다.
- 클라이언트에는 키 대신 **불투명 ID**(`objectId`)를 준다: `base64url(object_key)`가 아니라 `storage_objects.request_id`(UUID)를 base64url로 줄인 값. 키 구조가 바뀌어도 API가 깨지지 않고, 키로 다른 학생 범위를 추측하지 못한다.

## 3. 매니페스트 (내부 형식, 사용자 파일 아님)

여러 파일로 이루어진 묶음(학생 초안, 제출, 게시본, 워크스페이스 버전)은 **매니페스트 객체 1개 + 파일 객체 N개**로 저장한다.

```json
{ "format": "classtime.manifest", "version": 1, "kind": "submission",
  "entries": [ { "path": "src/Main.java", "objectId": "…", "sha256": "…", "size": 1234 } ],
  "meta": { "problemId": "…", "snapshotId": "…", "createdAt": "…" } }
```
- 매니페스트 → 파일 관계는 `storage_object_dependencies`에 기록하고, 트리거가 학생 매니페스트가 다른 학생·다른 문제 객체를 가리키지 못하게 막는다.
- **새 사용자용 파일 형식은 만들지 않는다.** 앱은 매니페스트를 받아 기존 `.classtime`(학생 수업)·`.classresult`(제출 내보내기)로 조립하거나 그 반대로 분해한다. 변환 코드는 `core/`의 기존 형식 모듈을 그대로 쓰고 Main에서 호출한다(`core/` 형식 변경 없음).
- 작은 파일(4 KiB 미만)이 많은 문제는 매니페스트에 `inline`(base64) 항목을 허용할지 Phase 4A에서 측정 후 결정(요청 수 절감).

## 4. 업로드 흐름

```
Main                          Worker                          DB / R2
 │ POST /v1/storage/uploads ──▶ 입력 검증, 권한(범위별)
 │  {purpose,size,sha256,scope}  api.reserve_storage_object(계획) ─▶ storage_objects(reserved, reserved_bytes, 만료 30분)
 │                               (트리거: 용량·can_write·워크스페이스 활성)
 │ ◀── {uploadId, expiresAt}
 │ PUT /v1/storage/uploads/{id} ▶ 예약 확인(본인·미만료·크기)
 │  (본문 스트림)                 R2.put(key, body, {sha256, httpMetadata, customMetadata:{requestId}}) ─▶ R2 (해시 불일치면 실패)
 │                               크기 = 예약값 확인
 │                               api.complete_storage_object(계획) ─▶ ready, size_bytes, sha256, verified_at
 │ ◀── {objectId, sha256, size}
```
- 같은 범위에 같은 SHA-256의 `ready` 객체가 있으면 예약 응답에 `alreadyStored: true` → 본문 업로드 생략(재전송 절감).
- 실패 처리: R2 put 실패 → 예약 그대로(만료 전 재시도 가능). R2 성공 후 DB 완료 실패 → 클라이언트 재시도 시 `R2.head`로 해시 확인 후 완료만 다시. 만료된 예약 + R2 객체 = 고아 → 정리 작업(§7).
- 중단된 업로드 복구: 단일 PUT(최대 25 MB)이므로 처음부터 다시 보낸다. 큰 파일이 필요해지면 R2 멀티파트(바인딩 `createMultipartUpload`) — 미완료 멀티파트는 버킷 기본 규칙이 7일 뒤 중단한다.

## 5. 다운로드
- `GET /v1/storage/objects/{objectId}` → DB에서 객체·범위 조회 → 권한 판정 → `R2.get` 스트리밍, `ETag: "<sha256>"`, `Cache-Control: private, no-store`(모든 인증 다운로드 및 304). 게시본 바이트는 불변이지만 학생 접근 권한은 취소될 수 있으므로 HTTP 캐시 재사용을 금지한다. 앱의 별도 오프라인 저장 및 이미 다운로드된 자료의 처리 정책은 변경하지 않는다.
- 앱은 받은 뒤 SHA-256을 다시 계산해 비교한다(로컬 `bodyHash` 검증과 같은 방식).

### 5.1 권한 판정 (용도별)
| 용도 | 읽기 | 쓰기(예약) |
|---|---|---|
| `workspace_file`, `test`, `library`, `workspace_version`, `backup` | 편집·채점 권한 | 편집 권한 |
| `private_material`, `publication_private` | 편집·채점 권한(학생 절대 불가) | 편집 권한 |
| `publication_student` | 편집 권한 + 해당 게시의 활성 수강생(`private.learning_context_ok`, 학생별 공개 문제만) | 편집 권한(스냅샷 생성 중) |
| `student_draft`, `student_version` | 본인 학생 + 채점 권한 교사 | 본인 학생(활성 수강) |
| `submission` | 본인 학생 + 채점 권한 교사 | 본인 학생(제출 RPC 안에서) |
| `grading` | 채점 권한(학생에게는 공개 테스트 요약만 API로) | 채점 권한 |
| `attachment` | 계정 소유자·지원 담당 관리자 | 계정 소유자 |
| `organization_logo` | 기관 구성원 | org-admin |

## 6. 크기·용량 제한
| 항목 | 값 | 근거 |
|---|---|---|
| 객체 하나 | 25 MB | `core/package-engine.cjs` `LIMITS.compressed` |
| 매니페스트 항목 수 | 5,000 | `LIMITS.entries` |
| 매니페스트 파일 하나 | 10 MB | `LIMITS.file` |
| 결제 계정 총량 | 요금제 `plans.storage_bytes` + 추가 상품 | `billing_entitlements`, 트리거가 예약 시 강제 |
| 예약 유효 시간 | 30분 | 설계 |

무료 플랜 R2(저장 10 GB-월, Class A 100만/월, Class B 1,000만/월, 송신 무료 — 2026-12-08 공식 가격 페이지)를 넘지 않도록 [COST_AND_OPERATIONS.md](COST_AND_OPERATIONS.md)에서 계정 합계 예산을 관리한다.

## 7. 삭제·복구·정리
1. 사용자 삭제 → `delete_pending`(`delete_requested_at`) — 보존 기한(`storage_retention_status`) 전이면 거부.
2. Cron 정리 작업(플래그 `automatic_storage_cleanup`이 켜졌을 때만): `storage_cleanup_candidates` 조회 → 참조 재확인(`storage_live_references`) → `R2.delete` → `deleted`(`deleted_at`). 작업마다 최대 200개, `automation_runs`에 기록.
3. 만료 예약 정리: `reserved` + `reservation_expires_at` 경과 → R2에 같은 키가 있으면 삭제 → 행 `deleted`.
4. 고아 객체 점검(주 1회, 보고만): R2 `list`(접두사별) ↔ DB 비교 결과를 `automation_runs.processed_count`와 운영 로그에 남긴다. 자동 삭제는 사람이 확인한 뒤.
5. 복구: 워크스페이스 휴지통(`workspace_trash`) 복원, 초안 버전(`workspace_versions`)·학생 코드 버전(`student_code_versions`)·백업(`workspace_backups`)에서 새 초안을 만든다. 복구는 **덮어쓰지 않고 새 revision**을 만든다.

## 8. 기존 로컬 저장과의 관계
- 로컬 원자적 쓰기·자동/암호화/증분 백업·복구 폴더(`core/atomic-file.cjs` 등)는 바뀌지 않는다.
- 클라우드 백업은 **추가 선택지**다. 교사 원본 `.classworkspace` 전체(학생 개인정보·제출 포함)나 앱 데이터의 로그인 키·복구 개인 키는 올리지 않는다. 클라우드 백업은 초안 매니페스트 기준이다.

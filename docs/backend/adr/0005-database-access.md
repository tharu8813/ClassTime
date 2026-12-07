# ADR-0005 DB 접근 방식

- 상태: 채택 (2026-12-08)
- 상세: [DATABASE_ACCESS.md](../DATABASE_ACCESS.md)

## 맥락
`public` 표 78개 중 70개는 RLS가 켜져 있고 정책이 없다(서버 전용). 표 주석은 "trusted backend must …"로 Worker의 책임을 적어 두었다. 결제·체험 RPC는 `service_role`만 실행한다. Worker에는 아직 공개 키만 있다.

## 결정 (접근 등급 3단계)
| 등급 | 방식 | 쓰는 곳 |
|---|---|---|
| **U** 사용자 권한 | 요청자 access token으로 PostgREST 호출 → RLS 적용 | 카탈로그, 자기 프로필·역할 읽기, 자기 프로필 3개 열 수정 |
| **S** 범위 제한 서버 권한 | Supabase **secret 키**(Worker secret `SUPABASE_SECRET_KEY`)로 호출하되, `workers/api/src/db/`의 영역별 저장소 함수만 사용. 모든 함수는 검증된 `actorId`를 받고 그 사용자 범위로 조건을 건다 | 업무 표 조회·단일 행 쓰기 |
| **R** 원자적 RPC | 새 `api` 스키마 함수(SECURITY INVOKER, `service_role`만 EXECUTE, `p_actor_id` 인자, 내부에서 `private.can_*` 판정)를 등급 S 클라이언트로 호출 | 여러 표를 한 트랜잭션으로 바꾸는 작업(게시, 참여, 제출, 초대 수락, 결제 반영) |

- secret 키 클라이언트는 **한 모듈**에서만 만들고 라우트 코드에서 직접 쓰지 않는다(린트 규칙·코드 리뷰 점검표).
- `api` 스키마 함수는 새 마이그레이션 파일로 추가한다(이번 단계에서는 계획만, [DATABASE_ACCESS.md](../DATABASE_ACCESS.md) 6장).
- secret 키 생성·등록은 사용자 승인이 필요하며 이번 단계에서 하지 않는다.

## 검토한 대안
| 대안 | 판단 |
|---|---|
| 모든 업무 표에 사용자 JWT용 RLS 정책 추가 | 수강·게시·기관·결제 권한 판정이 복잡해 정책이 커지고, 클라이언트 직접 쓰기를 열면 우회 경로가 늘어난다. 현재 "서버 전용" 설계와 충돌. 본인 데이터 읽기 일부만 장기적으로 검토 |
| 별도 DB 역할(`classtime_api`, 필요한 GRANT만) + Hyperdrive/직접 연결 | 최소 권한에 가장 가깝지만, 접속 문자열 비밀 관리, 무료 플랜 CPU, 연결 관리 부담. **장기 목표**로 남긴다(운영 전환 시 재검토) |
| `service_role` 키를 모든 API에서 자유롭게 사용 | 범위 실수 하나가 전체 노출로 이어진다. 거부 |
| Supabase Edge Function에서 처리 | ADR-0001 참고 |

## 결과
- 서버 키가 필요한 API와 필요 없는 API를 API 목록에 등급(U/S/R)으로 표시한다.
- DB 가드 트리거가 최종 방어선으로 남아 Worker 실수도 대부분 막는다.
- 단점: secret 키는 RLS를 우회하므로 저장소 함수의 범위 조건이 핵심 통제다 → 다른 사용자·다른 기관 0행 테스트를 영역마다 의무화한다.

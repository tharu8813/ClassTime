# ClassTime 2.0 데이터베이스 기술 문서

STEP 7-1~7-10 구축 및 STEP 8-1~8-8 개선을 반영한 개발 DB 스냅샷. PostgreSQL 17. 테이블 78, View 17, 컬럼 859(View 포함), 제약 654, FK 150, 인덱스 301, 함수 85, public 사용자 정의 트리거 110.

| 문서 | 설명 |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | 시스템 경계, 주요 ERD, 흐름 |
| [DATA_DICTIONARY.md](DATA_DICTIONARY.md) | 전체 컬럼, 타입, 기본값, NULL |
| [FOREIGN_KEYS.md](FOREIGN_KEYS.md) | 외래 키 150개 |
| [CONSTRAINTS_AND_INDEXES.md](CONSTRAINTS_AND_INDEXES.md) | 제약 및 인덱스 |
| [TRIGGERS.md](TRIGGERS.md) | 검증 트리거 |
| [ACCESS_MATRIX.md](ACCESS_MATRIX.md) | 테이블/View/함수 권한 |
| [SECURITY_PRIVACY.md](SECURITY_PRIVACY.md) | RLS 정책 및 개인정보 |
| [BILLING_POLICY.md](BILLING_POLICY.md) | 요금제, 부가상품, 101개 기능 |
| [BACKEND_API_GUIDE.md](BACKEND_API_GUIDE.md) | 후속 API 연동 명세 |
| [재구축 및 복구 가이드](../../supabase/README.md) | 마이그레이션 사용법 및 제한 |

원본 34개는 DB와 GitHub blob 해시 일치를 확인했다. 초기 인증 baseline은 복원본이다. 개발 DB 회귀 테스트는 STEP 8-8에서 성공했다. 실제 새 DB replay는 CI 결과 확인이 필요하다. 현재 스냅샷은 사용자 데이터/서비스 키를 포함하지 않는다. 마이그레이션과 기술 문서는 애플리케이션 실행 코드를 변경하지 않는다.

[STEP 8-8 최종 회귀 검증](FINAL_REGRESSION.md)

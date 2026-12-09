# ClassTime 최소 운영자 콘솔 (`web/admin`)

1인 개발자(서비스 운영자 `user_roles.role = 'admin'`) 전용 최소 운영 화면입니다.

## 포함 기능
- **개요·모니터링**: 가입/활성 사용자 수, 게시 수업 수, R2 사용량, 구성 요소 상태, 무료 한도 경보, 비정상 요청 지표, 수동 사용량 수집
- **장애·공지·플래그**: 구성 요소 상태 변경, 장애 등록/갱신/해결, 서비스 공지 게시/철회, 운영 플래그(`maintenance_mode`, `email_dispatch`, `automatic_storage_cleanup`, `ai_support`, `free_launch_mode`; `payment_checkout` 잠금)
- **고객 문의**: 문의 목록·상세(내부 메모 포함)·답변·상태/담당자 변경
- **사용자·탈퇴 요청**: 최소 계정 메타데이터 조회(표시 이름·로캘·역할), 이용 제한/해제, `privacy_requests` 상태 처리
- **오류·감사 로그**: 비밀값·개인정보가 마스킹된 오류 로그 및 `audit_logs` 조회

## 보안 원칙
- 액세스 토큰은 브라우저 메모리에만 유지하며 `localStorage`/`sessionStorage`/`document.cookie`에 저장하지 않습니다.
- 학생 소스코드·제출 본문·성적 및 결제/환불 관리 기능은 제공하지 않습니다.

## 검증
```bash
npm run check --prefix web/admin
npm test --prefix web/admin
```

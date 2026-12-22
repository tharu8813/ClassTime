# ClassTime 운영자 콘솔 (`web/admin`)

1인 개발자(서비스 운영자 `user_roles.role = 'admin'`) 전용 최소 운영 화면입니다.

## 포함 기능
화면은 데스크톱 라이트 테마 토큰과 홈페이지 상단 바 색을 따르며, 탭은 키보드(←/→/Home/End)로 옮길 수 있습니다.
- **개요**: 가입·활성 사용자, 게시 수업, R2 사용량, 답변할 문의·활성 장애·메일 대기·멈춘 작업, 경보, 무료 한도(80% 경고), 수동 사용량 수집
- **장애·공지**: 구성 요소 상태 선택(상태 페이지에는 `점검`만 반영, 나머지는 서버 실측값), 장애 등록과 단계 진행(조사 중→원인 확인→지켜보는 중→해결), 서비스 공지 게시/철회(전체·교사·학생)
- **운영 플래그**: `maintenance_mode`, `ai_support` 켜기/끄기. `email_dispatch`, `automatic_storage_cleanup`은 끄기만, `payment_checkout`, `free_launch_mode`는 잠금
- **고객 문의**: 상태 필터, 상세·내부 메모, 내게 배정, 상태 변경, 답변 등록
- **사용자·탈퇴 요청**: 표시 이름·역할·ID 조회, 이용 상태 필터(기본은 이용 제한 계정 숨김), 이용 제한/해제, 개인정보 요청 접수→본인 확인→처리 중
- **오류·감사 로그**: 마스킹된 오류 로그, `audit_logs` 조회와 더 보기

공개 등록·게시, 플래그 변경, 이용 제한, 장애 해결, 공지 철회, 개인정보 요청 진행은 한 번 더 확인을 받습니다.

## 보안 원칙
- 기존 Supabase Auth 이메일·비밀번호로 로그인합니다(이메일 인증 필수). 운영자 여부는 Worker가 판정하고, 권한이 없으면 즉시 로그아웃합니다. 액세스 토큰은 메모리에만 두고 `localStorage`/`sessionStorage`/`document.cookie`에 저장하지 않으며, 만료·401·로그아웃 때 화면 데이터와 함께 지웁니다.
- 학생 소스코드·제출 본문·성적 및 결제/환불 관리 기능은 제공하지 않습니다.
- CSP `connect-src`는 `'self'`와 `https://api-dev.class-time.app`만 허용합니다. `index.html`, `_headers`, `scripts/check.mjs`가 같은 값을 가져야 합니다.
- 콘솔 화면은 보류(#201) 중인 `teacher-review/`, `teacher-local/`로 연결하지 않습니다.

## 검증
```bash
npm run check --prefix web/admin
npm test --prefix web/admin
```

## 배포
배포안(Pages 프로젝트 `classtime-admin-dev`, 도메인 `admin-dev.class-time.app`, Cloudflare Access, Worker CORS 선행 조건, 롤백)은
[docs/backend/ADMIN_CONSOLE_DEPLOYMENT.md](../../docs/backend/ADMIN_CONSOLE_DEPLOYMENT.md)를 따릅니다. 업로드 폴더는 다음으로 만듭니다(원격 작업 없음).
```bash
node web/admin/scripts/build-pages.mjs --api-base-url https://api-dev.class-time.app --auth-base-url https://ubwtikzzocuusknonxwp.supabase.co --publishable-key <sb_publishable_ 공개 키> --password-reset-url https://account-dev.class-time.app/recover/
```
실제 Pages 생성·업로드·DNS·Access 설정은 사용자 승인 후에만 합니다.

## 교사 관리 미리보기 (D2a, review only)

기존 콘솔의 교사 관리 링크에서 `teacher-review/`를 열 수 있습니다.
실제 운영자 토큰 또는 비밀번호를 입력하지 않습니다. 가상 로그인,
가상 코드 123456, 승인 대기/승인/거절/정지/복구/철회 및 작업 이력은
모두 브라우저 메모리에만 존재합니다. 코드 5분, 최대 5회 입력,
재발급 1분, 가상 비밀번호 인증 15분, 추가 인증 30분을 재현합니다.
로그아웃·재로그인 시 가상 데이터가 초기화됩니다.
페이지 CSP는 네트워크 연결 및 HTML 폼 전송을 금지합니다.
이 고정 코드는 인증 수단이 아니며 실제 관리자 API에 사용하지 않습니다.
실제 관리자 로그인, 서버 검증, 교사 목록/페이지네이션, 이메일 코드 발급,
운영자 콘솔 전체의 추가 인증 적용 및 배포는 별도 검토 대상입니다.
DEVFLOW_STOP: 원격 계정 변경이나 실제 이메일 발송 금지.

## 관리자 HTTP 연결 후보 (D2b)

`assets/teacher-admin-review-api.mjs`는 명시적 review=true 및 loopback
주소만 허용하는 미연결 어댑터입니다. 인증 포트의 signInWithPassword,
signOut, authorizedFetch를 주입하며 액세스 토큰을 페이지에 반환하지
않습니다. 이메일 코드 발급/검증, 대기 신청 목록, 승인/거절,
교사 상태 변경 HTTP 계약을 검사합니다. 컨트롤러는 추가 인증 성공
전 목록을 열지 않으며, 신청 목록에 없는 ID에 대한 결정과 중복 요청을
막고, 로그아웃 시 이전 응답을 폐기합니다. 로컬 인증 유효 시간은 UI
보조값이고 서버 세션 및 DB proof 검사가 권한의 근거입니다.
이미 전송된 작업은 로그아웃으로 취소되지 않습니다.
가상 미리보기 페이지는 기존 CSP와 네트워크 차단을 유지합니다.
실제 인증 SDK 연결, 교사 전체 목록/페이지네이션, 기존 운영자 기능
전체의 추가 인증, 실제 로컬 브라우저-Worker 통합 검증은 남아 있습니다.
신규 Web admin pages CI에서 정적 검사 및 단위 테스트를 실행합니다.


### 교사 승인 로컬 인증 검토

`teacher-local/`은 기존 네트워크 차단형 `teacher-review/` 미리보기와 별개입니다.
커밋된 설정은 비활성 상태이며, 실제 페이지 출처와 Auth 및 API 주소가 모두
동일한 loopback origin인 경우에만 `teacherReview: 'local'`을 허용합니다.
폐기 가능한 테스트용 reverse proxy로 정적 페이지, /auth/v1, /v1을 제공하고
테스트 공개 키를 주입해야 합니다. 관리자 이메일 전달 포트는 반드시 가상
수신 장치로 연결해야 합니다. 운영 Auth, 운영 DB, 실제 이메일 발송은 금지합니다.
비밀번호 로그인 후 액세스 토큰만 메모리에 보존하고 자동 갱신하지 않습니다.
추가 인증의 서버 만료 시간을 확인한 다음 교사 명단, 이름 검색, 상태 필터, 페이지 이동과
선택한 계정의 상세 및 최근 감사 기록을 표시합니다. 이메일과 Auth 레코드는 명단에 포함하지
않습니다. 승인·거절·정지·철회 및 정책상 허용된 정지 해제는 기존 RPC를 호출합니다.
폐기 가능한 브라우저 통합 테스트에서 이 경로를 실행합니다. 운영자 콘솔 승격은 별도 승인 사항입니다.

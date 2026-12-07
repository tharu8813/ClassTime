# ADR-0004 데스크톱 인증과 토큰 보관

- 상태: 채택 (2026-12-08)
- 상세: [AUTH_ARCHITECTURE.md](../AUTH_ARCHITECTURE.md)

## 결정
1. 계정 시스템은 Supabase Auth(이메일+비밀번호부터). 온라인 계정은 기존 **파일 기반 학생 로그인과 완전히 별개**다.
2. 앱 안 로그인 폼(렌더러) → 제한된 IPC → **Main이 Supabase Auth REST를 호출**한다. 비밀번호는 Main 메모리에서 한 번 쓰고 버리며 저장하지 않는다.
3. 토큰은 Main만 가진다. access token은 메모리, refresh token은 `safeStorage`(Windows DPAPI)로 암호화해 앱 데이터에 저장. `safeStorage`를 쓸 수 없으면 저장하지 않고(세션 동안만 로그인) 사용자에게 알린다.
4. 렌더러에는 토큰을 절대 보내지 않는다. 렌더러는 `{ signedIn, displayName, roles, entitlementsSummary }`만 받는다.
5. 메일 링크(가입 확인, 비밀번호 재설정)는 **ClassTime Web 계정 페이지**에서 `token_hash` + `verifyOtp` 방식으로 처리한다(기기 간에도 동작, PKCE 코드 검증자 불필요). 앱은 브라우저를 열기만 한다.
6. 소셜·SSO 로그인(후순위)은 **시스템 브라우저 + 루프백 리디렉션(`http://127.0.0.1:<임의 포트>/callback`) + PKCE**(RFC 8252)를 Main이 처리한다. 사용자 지정 프로토콜(`classtime://`)로 토큰·코드를 받지 않는다(다른 앱이 가로챌 수 있음).
7. Worker는 JWT를 JWKS로 검증하고, 쓰기·민감 조회에서는 `public.verify_live_session`으로 세션 생존을 추가 확인한다.

## 대안
- 렌더러에서 supabase-js 사용: CSP·`configureOffline`을 풀어야 하고 토큰이 렌더러 저장소(localStorage)에 남는다. 거부.
- 모든 로그인을 브라우저로: 첫 실행 경험이 나빠지고 루프백 서버가 항상 필요하다. 이메일+비밀번호는 앱 안에서, 메일 링크와 소셜만 브라우저.
- Worker가 로그인 대행(`/v1/auth/login`): 비밀번호가 Worker를 거쳐 로그·속도 제한 책임이 늘고, Supabase의 자체 보호(속도 제한, 유출 비밀번호 차단)를 우회한다. 거부.
- Windows 자격 증명 관리자(keytar 등): 네이티브 의존성 추가. 이미 쓰는 `safeStorage`로 충분.

## 결과
- 토큰이 렌더러·파일·로그에 남지 않는다. 기존 `safeStorage` 사용 패턴(`electron/ai-ipc.cjs`)을 재사용한다.
- 다른 PC에서는 다시 로그인해야 한다(DPAPI가 PC·계정에 묶임). 의도된 동작이다.

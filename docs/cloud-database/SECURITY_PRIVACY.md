# 보안과 개인정보 처리 명세

## 권한 경계
- public 테이블 78개는 RLS 활성화. 17개 View는 security_invoker. DB 접근 상세는 [ACCESS_MATRIX.md](ACCESS_MATRIX.md).
- anon/authenticated는 공개 카탈로그 조회 이외에 백엔드 영역에 직접 접근하지 못한다. authenticated는 유효한 세션의 자기 프로필과 권한만 조회하고 지정된 프로필 컬럼만 수정한다.
- service_role은 RLS를 우회하므로 사용자의 JWT를 검증한 Workers만 보관한다. 학생/교사 앱 및 로그에 서비스 키를 넣지 않는다.
- `verify_live_session`은 서명 검증이 아니라 세션 존재/만료/정지 확인이다. JWT 서명, issuer, audience, expiry, sub, session_id 확인은 API에서 먼저 수행한다.
- 기관 교사 소속 해제와 전역 역할 회수는 라이선스/학급/공유 권한을 회수한다. 교육 데이터는 보존한다.
- 참여 코드는 6자리 평문이 아니라 서버 비밀키 기반 HMAC으로 관리한다. 코드 시도 제한과 안전한 생성은 API에서 구현해야 한다.
- R2 버킷은 private. 학생용 manifest에서 교사 정답 및 hidden test를 제외하고 파일 참조 권한과 경로를 검사한다. 서버가 해시/실제 바이트를 검증해야 한다.
- 학생 로컬 결과는 신뢰할 수 있는 공식 성적이 아니다. 교사 또는 신뢰된 채점 실행 환경의 기록을 별도 관리한다.
- 감사 로그는 제한된 구조 필드만 저장. API에서도 토큰, 코드, 이메일, 원문 오류를 정제한다.

## 실제 RLS 정책 (카탈로그 추출)
### addons.addon_catalog_read

~~~text
command: SELECT
roles: {anon,authenticated}
USING: true
WITH CHECK: —
~~~

### features.features_catalog_read

~~~text
command: SELECT
roles: {anon,authenticated}
USING: true
WITH CHECK: —
~~~

### plan_addons.plan_addon_catalog_read

~~~text
command: SELECT
roles: {anon,authenticated}
USING: true
WITH CHECK: —
~~~

### plan_features.plan_features_catalog_read

~~~text
command: SELECT
roles: {anon,authenticated}
USING: true
WITH CHECK: —
~~~

### plans.plans_catalog_read

~~~text
command: SELECT
roles: {anon,authenticated}
USING: true
WITH CHECK: —
~~~

### profiles.profiles_select_own

~~~text
command: SELECT
roles: {authenticated}
USING: ((( SELECT auth.uid() AS uid) = id) AND ( SELECT private.current_session_is_live() AS current_session_is_live))
WITH CHECK: —
~~~

### profiles.profiles_update_own

~~~text
command: UPDATE
roles: {authenticated}
USING: ((( SELECT auth.uid() AS uid) = id) AND ( SELECT private.current_session_is_live() AS current_session_is_live))
WITH CHECK: ((( SELECT auth.uid() AS uid) = id) AND ( SELECT private.current_session_is_live() AS current_session_is_live))
~~~

### subscription_policies.subscription_policy_read

~~~text
command: SELECT
roles: {anon,authenticated}
USING: true
WITH CHECK: —
~~~

### user_roles.roles_select_own

~~~text
command: SELECT
roles: {authenticated}
USING: ((( SELECT auth.uid() AS uid) = user_id) AND ( SELECT private.current_session_is_live() AS current_session_is_live))
WITH CHECK: —
~~~


## 개인정보 및 운영 보안
profiles에는 ID, 표시 이름, 이미지 URL, 언어, 생성 시간이 있다. 인증 이메일/비밀번호는 Supabase Auth 영역이다. 기관 초대 이메일은 종료 후 제거 가능하다. privacy_requests는 열람/정정/삭제/제한/철회 요청 처리 이력을 기록하지만 실제 탈퇴/삭제/익명화는 실행하지 않는다. 만 14세 미만 이용 정책, 보존 기간, 교육기관 및 결제 기록의 처리 근거, 개인정보 처리방침은 출시 전 확정한다. 로그아웃/세션 검사는 실제 API에서 다시 검증한다. R2 접근, 실제 JWT/세션, 비밀키 회전, 침투 및 동시성 테스트는 아직 미완료다.

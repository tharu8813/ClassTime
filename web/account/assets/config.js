// ClassTime 웹 계정 페이지 설정 — 브라우저에 그대로 공개되는 값만 넣는다.
// 절대 넣지 않는 값: sb_secret_ 키, service_role 키, JWT secret, Resend API 키, 비밀번호.
// (넣으면 페이지가 "설정 오류"로 멈춘다. assets/js/config.mjs의 inspectKey 참고)
// 웹 도메인·호스팅이 정해지기 전에는 비워 두며, 이때 페이지는 Mock(미리보기) 모드로 동작한다.
window.CLASSTIME_ACCOUNT_CONFIG = {
  // 'auto' | 'mock' | 'live'. auto는 주소와 공개 키가 모두 있으면 live, 아니면 mock.
  mode: 'auto',
  // 예: 'https://<project-ref>.supabase.co'
  supabaseUrl: '',
  // 예: 'sb_publishable_...' (공개 키)
  supabasePublishableKey: '',
  // 개발 배포 때 apiUrl: 'https://api-dev.class-time.app' 주입. 기존 workers.dev 주소도 호환.
  // 저장소는 Mock/미설정 상태를 유지한다(비우면 프로필·탈퇴 API 비활성).
  apiUrl: '',
  // 개발 배포 때 siteUrl: 'https://account-dev.class-time.app' 주입. 비우면 현재 위치에서 계산.
  // 메일 링크의 리디렉션 주소(<siteUrl>/auth/confirm/)가 되므로 Auth 허용 목록과 같아야 한다.
  siteUrl: '',
  // Supabase Auth의 최소 비밀번호 길이와 맞춘다(원격 설정 미확인, 설계 권장 10).
  minPasswordLength: 10,
  // 이용약관·개인정보 처리방침·연령 확인 절차가 확정되면 true. false면 실제 모드에서 가입을 받지 않는다.
  policyReady: false,
  features: {
    // 'disabled' | 'mock'. 계정 삭제 요청 API(Phase 9) 전에는 실제 모드에서 항상 disabled.
    accountDeletion: 'disabled',
    // Private online teacher application requires a separately approved build configuration.
    teacherReview: 'disabled',
  },
};

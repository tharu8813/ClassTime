// 배포 시에만 운영/개발 API 주소를 주입합니다. 저장소에는 항상 빈 값을 유지합니다.
globalThis.CLASSTIME_ADMIN_CONFIG = {
  apiBaseUrl: '',
  teacherReview: 'disabled',
  authBaseUrl: '',
  publishableKey: '',
};

# 요금제와 구독 정책 (STEP 8-6 기준)

아래 가격·제한·기능 권한은 실제 DB 카탈로그에서 읽었다. 통화 KRW, 저장 단위 1GB = 1,000,000,000 bytes. NULL 제한은 무제한이다. 학생 기본 이용은 무료이며, 교육기관 관리 전용 계정은 교사 좌석을 사용하지 않는다.

| 요금제 | 월간 | 연간 | 교사 | 동시 게시 | 학생/워크스페이스 | 저장 bytes | 휴지통 일 | 백업 일 | 작업공간 이력 일 | 학생 이력 일 | 지원 우선순위 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| free | 0 | 0 | 1 | 5 | 30 | 3000000000 | 30 | 30 | 0 | 0 | 0 |
| pro | 9900 | 99000 | 1 | 20 | 50 | 10000000000 | 90 | 60 | 90 | 90 | 1 |
| education | 69000 | 690000 | 10 | 무제한 | 무제한 | 50000000000 | 90 | 90 | 180 | 365 | 2 |

## 부가 상품 (17)
| 코드 | 적용 지표 | 증가량 | 월간 | 연간 | 요금제 |
|---|---|---:|---:|---:|---|
| publish_10 | published_workspaces | 10 | 3500 | 35000 | pro |
| publish_5 | published_workspaces | 5 | 1900 | 19000 | pro |
| storage_100gb | storage_bytes | 100000000000 | 11900 | 119000 | education |
| storage_10gb | storage_bytes | 10000000000 | 1900 | 19000 | education, pro |
| storage_25gb | storage_bytes | 25000000000 | 3900 | 39000 | education, pro |
| storage_500gb | storage_bytes | 500000000000 | 49900 | 499000 | education |
| storage_50gb | storage_bytes | 50000000000 | 6900 | 69000 | education, pro |
| storage_5gb | storage_bytes | 5000000000 | 990 | 9900 | education, pro |
| student_history_90 | student_history_days | 90 | 2900 | 29000 | education, pro |
| students_10 | students_per_workspace | 10 | 1900 | 19000 | pro |
| students_30 | students_per_workspace | 30 | 4900 | 49000 | pro |
| students_50 | students_per_workspace | 50 | 6900 | 69000 | pro |
| teachers_1 | teacher_seats | 1 | 6900 | 69000 | education |
| teachers_10 | teacher_seats | 10 | 54900 | 549000 | education |
| teachers_5 | teacher_seats | 5 | 29900 | 299000 | education |
| trash_90 | trash_retention_days | 90 | 990 | 9900 | education, pro |
| workspace_history_90 | workspace_history_days | 90 | 1900 | 19000 | education, pro |

## 기능별 권한 (101)
| 코드 | 분류 | 명칭 | Free | Pro | Education |
|---|---|---|---|---|---|
| ai.student_clio | ai | 학생용 클리오 AI | ✓ | ✓ | ✓ |
| ai.teacher_chat | ai | 교사용 AI 채팅 | ✓ | ✓ | ✓ |
| ai.lesson_generation | ai | AI 수업 및 문제 자동 제작 | — | ✓ | ✓ |
| ai.test_generation | ai | AI 테스트 케이스 자동 제작 | ✓ | ✓ | ✓ |
| ai.workspace_generation | ai | AI 워크스페이스 자동 제작 | — | ✓ | ✓ |
| ai.external_provider | ai | 외부 AI 서비스 연동 | ✓ | ✓ | ✓ |
| ai.local_model | ai | 로컬 AI 모델 연결 | ✓ | ✓ | ✓ |
| ai.code_highlight | ai | AI 코드 하이라이트 | ✓ | ✓ | ✓ |
| ai.code_notes | ai | AI 코드 메모 및 주석 | ✓ | ✓ | ✓ |
| ai.code_relationship | ai | AI 코드 관계 흐름 시각화 | — | ✓ | ✓ |
| ai.visual_cursor | ai | AI 커서 및 시각적 학습 지원 | ✓ | ✓ | ✓ |
| ai.student_ai_control | ai | 교사의 학생 AI 사용 제어 | ✓ | ✓ | ✓ |
| analytics.problem_accuracy | analytics | 문제별 정답률 및 오답률 통계 | ✓ | ✓ | ✓ |
| analytics.student_solve_time | analytics | 학생별 문제 풀이 시간 분석 | ✓ | ✓ | ✓ |
| analytics.student_attempts | analytics | 학생별 정답 확인 시도 횟수 분석 | — | ✓ | ✓ |
| analytics.average_solve_time | analytics | 문제별 평균 풀이 시간 분석 | — | ✓ | ✓ |
| analytics.weakness | analytics | 학생별 취약 학습 영역 분석 | — | ✓ | ✓ |
| analytics.achievement | analytics | 학습 성취도 시각화 | — | ✓ | ✓ |
| analytics.ai_report | analytics | AI 기반 학습 분석 보고서 | — | ✓ | ✓ |
| analytics.report_card | analytics | 학생별 성적표 자동 생성 | — | ✓ | ✓ |
| authoring.multiple_choice | authoring | 객관식 문제 | ✓ | ✓ | ✓ |
| authoring.short_answer | authoring | 주관식 문제 | ✓ | ✓ | ✓ |
| authoring.code_blank | authoring | 코드 빈칸 채우기 문제 | ✓ | ✓ | ✓ |
| authoring.code_writing | authoring | 코드 작성 문제 | ✓ | ✓ | ✓ |
| authoring.multi_file | authoring | 다중 소스 파일 프로젝트 | ✓ | ✓ | ✓ |
| authoring.languages | authoring | 모든 지원 프로그래밍 언어 | ✓ | ✓ | ✓ |
| authoring.external_ide | authoring | 외부 IDE 연동 (Visual Studio, Eclipse) | — | ✓ | ✓ |
| authoring.gui | authoring | GUI 프로그래밍 문제 (WinForms, Swing) | ✓ | ✓ | ✓ |
| authoring.database | authoring | 데이터베이스 연동 문제 | — | ✓ | ✓ |
| authoring.file_permissions | authoring | 소스 파일 및 폴더 권한 설정 | ✓ | ✓ | ✓ |
| authoring.required_classes_methods | authoring | 필수 클래스 및 메서드 지정 | ✓ | ✓ | ✓ |
| authoring.required_gui_controls | authoring | 필수 GUI 컨트롤 지정 | — | ✓ | ✓ |
| authoring.runtime_settings | authoring | 문제별 실행 환경 설정 | ✓ | ✓ | ✓ |
| authoring.attempt_limit | authoring | 문제별 정답 확인 횟수 제한 | ✓ | ✓ | ✓ |
| authoring.time_limit | authoring | 문제별 제한 시간 설정 | ✓ | ✓ | ✓ |
| classroom.presence | classroom | 학생 접속 상태 확인 | ✓ | ✓ | ✓ |
| classroom.progress | classroom | 학생별 학습 진행률 확인 | ✓ | ✓ | ✓ |
| classroom.current_problem | classroom | 현재 풀이 중인 문제 확인 | ✓ | ✓ | ✓ |
| classroom.submission_alert | classroom | 실시간 제출 알림 | ✓ | ✓ | ✓ |
| classroom.live_code | classroom | 학생 코드 실시간 열람 | — | ✓ | ✓ |
| classroom.code_feedback | classroom | 교사의 학생 코드 직접 피드백 | ✓ | ✓ | ✓ |
| classroom.announcements | classroom | 수업 전체 공지 및 알림 | ✓ | ✓ | ✓ |
| classroom.deadline | classroom | 과제 제출 기한 설정 | ✓ | ✓ | ✓ |
| classroom.exam | classroom | 시험 및 평가 모드 | — | ✓ | ✓ |
| cloud.autosave | cloud | 클라우드 자동 저장 | ✓ | ✓ | ✓ |
| cloud.device_sync | cloud | 기기 간 데이터 동기화 | ✓ | ✓ | ✓ |
| cloud.join_code | cloud | 6자리 코드 수업 참여 | ✓ | ✓ | ✓ |
| cloud.publication_sync | cloud | 수업 변경사항 자동 동기화 | ✓ | ✓ | ✓ |
| cloud.enrollment_control | cloud | 수업 참여 승인 및 차단 | ✓ | ✓ | ✓ |
| cloud.join_code_reset | cloud | 수업 참여 코드 재발급 | ✓ | ✓ | ✓ |
| cloud.workspace_clone | cloud | 워크스페이스 복제 | ✓ | ✓ | ✓ |
| cloud.import_export | cloud | 워크스페이스 가져오기 및 내보내기 | ✓ | ✓ | ✓ |
| cloud.schedule_publish | cloud | 수업 게시 예약 | — | ✓ | ✓ |
| cloud.schedule_unpublish | cloud | 수업 게시 종료 예약 | — | ✓ | ✓ |
| cloud.student_visibility | cloud | 학생별 수업 공개 범위 설정 | ✓ | ✓ | ✓ |
| cloud.cross_workspace_copy | cloud | 워크스페이스 간 수업 및 문제 복사 | ✓ | ✓ | ✓ |
| collaboration.workspace_share | collaboration | 다른 교사에게 워크스페이스 공유 | ✓ | ✓ | ✓ |
| collaboration.shared_clone | collaboration | 다른 교사의 워크스페이스 복제 | ✓ | ✓ | ✓ |
| collaboration.coauthoring | collaboration | 공동 수업 제작 | — | — | ✓ |
| collaboration.live_edit | collaboration | 실시간 공동 편집 | — | — | ✓ |
| collaboration.shared_grading | collaboration | 공동 채점 및 성적 관리 | — | — | ✓ |
| collaboration.editor_permissions | collaboration | 교사별 편집 권한 설정 | — | — | ✓ |
| collaboration.template_share | collaboration | 교사 간 수업 템플릿 공유 | — | ✓ | ✓ |
| grades.student_submissions | grades | 학생별 제출 결과 확인 | ✓ | ✓ | ✓ |
| grades.problem_scores | grades | 문제별 점수 및 정답 여부 확인 | ✓ | ✓ | ✓ |
| grades.student_scores | grades | 학생별 전체 성적 확인 | ✓ | ✓ | ✓ |
| grades.manual_score | grades | 교사의 수동 점수 수정 | ✓ | ✓ | ✓ |
| grades.student_feedback | grades | 학생별 피드백 작성 | ✓ | ✓ | ✓ |
| grades.resubmission | grades | 재제출 요청 | ✓ | ✓ | ✓ |
| grades.bulk_regrade | grades | 일괄 재채점 | ✓ | ✓ | ✓ |
| grades.export | grades | Excel 및 CSV 성적 내보내기 | ✓ | ✓ | ✓ |
| grading.io_tests | grading | 기본 입출력 테스트 | ✓ | ✓ | ✓ |
| grading.multiple_tests | grading | 다중 테스트 케이스 | ✓ | ✓ | ✓ |
| grading.hidden_tests | grading | 비공개 테스트 케이스 | — | ✓ | ✓ |
| grading.structure_tests | grading | 소스 코드 구조 검사 | ✓ | ✓ | ✓ |
| grading.gui_tests | grading | GUI 화면 및 컨트롤 테스트 | ✓ | ✓ | ✓ |
| grading.database_tests | grading | 데이터베이스 검증 테스트 | — | ✓ | ✓ |
| grading.partial_score | grading | 부분 점수 및 테스트별 배점 | ✓ | ✓ | ✓ |
| grading.custom_rules | grading | 사용자 정의 채점 규칙 | — | ✓ | ✓ |
| grading.resource_limit_settings | grading | CPU 및 메모리 사용량 제한 설정 | — | ✓ | ✓ |
| history.backup | history | 기본 데이터 자동 백업 | ✓ | ✓ | ✓ |
| history.workspace_history | history | 워크스페이스 버전 기록 열람 | — | ✓ | ✓ |
| history.restore_version | history | 이전 버전 복원 | — | ✓ | ✓ |
| history.compare_versions | history | 버전 간 변경사항 비교 | — | ✓ | ✓ |
| history.restore_deleted | history | 삭제된 워크스페이스 복구 | ✓ | ✓ | ✓ |
| history.student_history | history | 학생 코드 변경 이력 확인 | — | ✓ | ✓ |
| history.restore_student_code | history | 학생 코드 이전 버전 복원 | — | ✓ | ✓ |
| institution.admin_page | institution | 교육기관 전용 관리 페이지 | — | — | ✓ |
| institution.teacher_accounts | institution | 기관 소속 교사 계정 관리 | — | — | ✓ |
| institution.student_accounts | institution | 기관 소속 학생 계정 관리 | — | — | ✓ |
| institution.class_grade | institution | 학년 및 학급 관리 | — | — | ✓ |
| institution.bulk_student_registration | institution | 학생 계정 일괄 등록 | — | — | ✓ |
| institution.seat_management | institution | 교사 라이선스 배정 및 회수 | — | — | ✓ |
| institution.shared_storage | institution | 기관 공용 클라우드 저장소 | — | — | ✓ |
| institution.library | institution | 기관 전용 수업 자료 라이브러리 | — | — | ✓ |
| institution.branding | institution | 기관 로고 및 이름 설정 | — | — | ✓ |
| institution.audit_history | institution | 기관 활동 및 변경 이력 확인 | — | — | ✓ |
| institution_analytics.teacher_overview | institution_analytics | 여러 교사의 수업 현황 통합 조회 | — | — | ✓ |
| institution_analytics.learning_statistics | institution_analytics | 기관 전체 학습 통계 | — | — | ✓ |
| institution_analytics.grade_comparison | institution_analytics | 학급 및 학년별 성적 비교 | — | — | ✓ |
| institution_analytics.grade_report | institution_analytics | 기관 통합 성적 보고서 | — | — | ✓ |

## 권한 및 결제 흐름
- `billing_entitlements`를 실시간 권한 계산의 기준으로 사용한다. 계정/조직/라이선스/워크스페이스 소유권은 별도 확인한다.
- Pro 체험 30일, 계정당 1회, 결제수단 불필요, 자동 갱신 및 부가상품 구매 불가. 베타 3개월 관리자 지급.
- 정상 결제된 청구서는 `fulfill_paid_invoice`로 원자적으로 반영한다. 제공자 서명/결제 금액/상태 확인은 API가 선행한다.
- 갱신 실패는 `mark_renewal_payment_failed`로 7일 유예를 적용한다. 기관 만료 유예는 30일이며 이후 읽기 전용.
- 보관 기관은 활성 구독이 있어도 읽기 전용. 라이선스 초과 시 임의로 교사를 제거하지 않는다.
- 첫 결제 30% 할인은 등록만 되어 있고 비활성화 상태. 현재 기본 구독료에만 할인, 청구서당 단일 프로모션.
- VAT, 환불 후 권한 회수, 중도 부가 상품 및 일할 계산, 체험 중 유료 전환, 월말 갱신 기준은 미확정/미구현. 현재 중도 구매 및 수동 유료 권한 지급을 제한한다.

## STEP 8-8 추가 보호
결제가 pending 또는 succeeded이고 아직 fulfillment가 없으면 다른 청구서의 결제와 무료 체험/베타 구독 생성이 차단된다. 계정 단위 잠금으로 직렬화한다. 환불 등 미처리 결제의 해소는 별도 운영 정책이 필요하다.

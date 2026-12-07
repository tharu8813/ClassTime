# ClassTime 문서

문서는 사용자 안내, 시스템 설계, 개선 계획, 과거 작업 기록으로 구분합니다. 로드맵의 당시 평가 점수와 제안 사항은 최신 구현 여부를 뜻하지 않습니다.

## 사용자 및 운영 안내

- [프로젝트 README](../README.md): 설치, 사용 방법 및 역할별 안내
- [파일 형식](FILE_FORMAT.md): 교사 워크스페이스, 학생 수업 및 제출 파일
- [클리오 AI 사용 안내](AI_ASSIST.md)
- [Windows 빌드 안내](../WINDOWS_BUILD.md)
- [VS Code 디버깅](VSCODE_DEBUGGING.md)
- [보안 정책](../SECURITY.md)

## 설계 및 개발 참고

- [제품 초기 설계](PRODUCT_SPEC.md) (v0.2 기준, 최신 구현과 차이가 있을 수 있음)
- [공통 엔진 책임 경계](SHARED_ENGINE.md)
- [실행 런타임 설계](RUNTIME_DESIGN.md)
- [GUI·DB·외부 IDE 채점 설계](COMPETITION_DESIGN.md)
- [오프라인 Java 언어 서버(JDT LS)](JDTLS_OFFLINE.md)
- [공통 UI 디자인 시스템](UI_DESIGN_SYSTEM.md)
- [클리오 Skill 엔진](CLIO_SKILLS.md) (앱 안의 Clio AI 기능)
- [에이전트 공통 지침](../AGENTS.md) · [작업 흐름](AGENT_WORKFLOW.md) · [외부 서비스 권한](AGENT_PERMISSIONS.md) · [동시 작업](AGENT_COLLABORATION.md) (코딩 에이전트용)
- [에이전트 개발 환경](AGENT_ENVIRONMENT.md) (코딩 에이전트용 Skills·MCP 설정)
- [ClassTime 전용 Agent Skills](CLASSTIME_SKILLS.md) (코딩 에이전트용 구조·DB·백엔드 안내 13개)
- [Supabase DB 구조](backend/DATABASE_SCHEMA.md) · [관계](backend/DATABASE_RELATIONSHIPS.md) · [보안](backend/DATABASE_SECURITY.md) · [함수](backend/DATABASE_FUNCTIONS.md) · [마이그레이션·재검증](backend/DATABASE_MIGRATIONS.md) (2026-12-08 조사, 앱 미연동)
- [ClassTime 2.0 백엔드 설계](backend/BACKEND_ARCHITECTURE.md) — API 계약([openapi.yaml](backend/openapi.yaml)), 인증, DB 접근, 저장소, 동기화, 메일·결제, 비용·운영, 테스트, [ADR](backend/adr/README.md) (STEP 10 확정, 미구현)
- [ClassTime 2.0 개발 로드맵](roadmaps/CLASSTIME_2_DEVELOPMENT.md) — Phase·병렬 범위·[에이전트 프롬프트](roadmaps/prompts/README.md)
- [ClassTime 2.0 DB 기술 문서](cloud-database/README.md) (데이터 사전·FK·제약·트리거·권한·요금제, STEP 8-8 기준)
- [교사 라이브 DB 암호화 설계 검토](SYSTEM_PHASE3_ENCRYPTED_DB_DESIGN.md) (설계 검토, 전체 암호화 미구현)

## 개선 로드맵 및 평가 자료

- [시스템 종합 평가·개선 로드맵 (2026-12-06)](SYSTEM_REVIEW_2026-12-06.md)
- [UI/UX 종합 평가·개선 로드맵 (2026-12-06)](UI_UX_REVIEW_2026-12-06.md)
- [AI·업데이트 개선 로드맵](AI_UPDATE_ROADMAP.md)
- [프로젝트 탐색기 로드맵](PROJECT_EXPLORER_ROADMAP.md)

## 과거 작업 기록

- [2026-12-06 시스템 개선 1~6단계, UI/UX 3단계, 2차 UI/UX Phase 2~8](archive/2026-12-06/README.md)
- [v1.0 리워크 로드맵·구현 기록·UI/UX 점검](archive/v1.0/README.md)

작업이 병합된 뒤 상세 진행 기록은 날짜별 archive에 보존합니다. 현재 사용 중인 설계, 안내, 로드맵은 개별 문서 경로를 유지합니다. 실행 코드, 테스트, 설치용 파일과 문서용 이미지·영상은 단순히 오래되었다는 이유로 삭제하지 않습니다.

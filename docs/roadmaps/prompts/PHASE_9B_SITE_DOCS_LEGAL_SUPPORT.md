# Phase 9B — 홈페이지 개선·사용자 가이드·FAQ·법률 문서

당신은 **Phase 9B** 담당이다. 목표: ClassTime 2.0 무료 온라인 서비스 출시에 맞춰 공식 홈페이지(`site/`), 교사/학생 사용자 가이드·FAQ, 개인정보 처리방침·이용약관·미성년자 보호 안내 페이지를 정비한다.

## 먼저 읽을 것
- `docs/backend/FREE_LAUNCH_POLICY.md`
- `docs/backend/RELEASE_READINESS_TRACKING.md` (REL-08, REL-14)
- `site/index.html`, `web/account/README.md`
- Skills: `classtime-security`

## 선행·병렬 관계
- 선행: 사용자의 법률 문서(개인정보 처리방침·이용약관·미성년자 보호 문구) 및 무료 정책 수치 확정.
- 병렬: Phase 7A, 7B, 8A, 8B, 8C, 9A와 완전 병렬.

## 담당 범위 (파일 소유권)
- `site/**` (홈페이지 개편, 온라인 기능 소개, 무료 공개 안내, 다운로드·가이드·FAQ 링크)
- `docs/user-guide/**` (신규: 교사용·학생용 시작 가이드, 오프라인/온라인 전환 안내, FAQ)
- `web/account/legal/**` (신규: 개인정보 처리방침, 서비스 이용약관, 만 14세 미만 개인정보 보호 안내)

## 세부 과제
1. **ClassTime 홈페이지(`site/`) 개편**:
   - ClassTime 2.0의 오프라인 + 무료 온라인 클라우드 수업(동기화, 6자리 코드 참여, 자동 채점, Clio AI) 핵심 가치 반영.
   - 무료 공개 정책 안내 및 추후 유료 요금제 도입 시 사전 공지 원칙 명시(가격표/결제 버튼 노출 금지).
   - 최신 스크린샷/데모 미디어 정합성 확인 및 고객 문의(`web/account/support/`)·법률 문서 링크 연결.
2. **사용자 가이드 및 FAQ (`docs/user-guide/` 및 `site/` 연계)**:
   - 교사 가이드: 회원가입, 워크스페이스 동기화, 온라인 게시·입장 코드 공유, 공지·공식 채점·성적표 CSV 내보내기, 오프라인 백업.
   - 학생 가이드: 6자리 코드 입장, 다중 PC 이어가기 및 충돌 해결, 제출 및 `.classresult` 백업.
   - FAQ: 무료 사용량 한도, 오프라인 동작, Java/C/C++/Python 환경 문제 해결.
3. **법률 문서 페이지 (`web/account/legal/`)**:
   - 사용자가 확정한 개인정보 처리방침, 서비스 이용약관, 만 14세 미만 학생 데이터 보호 안내 및 회원 탈퇴 경로(`web/account/privacy/`) 연결.

## 테스트·완료 조건
- `site/` 및 `web/account/legal/` 깨진 링크·콘솔 오류 없음, 모바일/데스크톱 뷰포트 스크린샷 확인.
- `npm.cmd run agent:check` 통과.

## 하지 말 것
- 확정되지 않은 법률 조항·사업자 정보·유료 요금제 가격을 임의로 만들어 게시하지 않는다(미확정 항목은 명시적 자리 표시자 + 사용자 확인 요청).
- `electron/`, `core/`, `workers/` 코드 수정 금지.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).

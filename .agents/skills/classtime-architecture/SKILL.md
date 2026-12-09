---
name: classtime-architecture
description: ClassTime Student/Editor, 공통 엔진, 로컬 파일 및 Supabase·Workers·R2·Resend 관계와 구현·원격 검증·계획의 경계를 안내한다. Use for ClassTime architecture, module boundaries, implemented-vs-planned status.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "desktop implemented; Phase 5D dev online publish/enrollment and Phase 6E online learning/submission/grading deployed to dev (Supabase 50 migrations, Worker, R2, Pages); remote E2E 18/18"
---

# ClassTime 아키텍처

## 언제 사용하나

- ClassTime 저장소에서 새 기능을 시작하거나 위치(렌더러·주 프로세스·core·백엔드)를 정할 때
- "이 기능이 이미 있나?"를 판단해야 할 때
- 다른 `classtime-*` Skill 중 무엇을 읽을지 고를 때

## 현재 상태 (2026-12-10 GitHub 기준)

- **[미구현/검증 필요]** 현재 정책: [단일 교사·비공개 교육 운영](../../../docs/backend/PRIVATE_CLASSROOM_POLICY.md). 공개 운영/구독/기관 UI/다중 교사 보류. 단일 교사 및 강의 구조는 목표이며 아직 구현 완료가 아니다.
- **[구현]** 오프라인 앱과 공통 엔진 유지. Phase 1~6E의 개발 환경 원격 API E2E 18/18 기록, 이후 #150~#153 main 병합(문서, 이메일, 계정, 학습 안정화). #154~#156 통합 대기. 실제 Windows GUI, 최신 dev 배포 및 설치본 검증 필요.
- DB 스키마에 표가 존재하는 것, 코드 구현, 원격 배포, 실동작 검증을 구분한다. 최신 상태는 [CURRENT_DEVELOPMENT_STATUS.md](../../../docs/roadmaps/CURRENT_DEVELOPMENT_STATUS.md)와 #95. survey 자료와 metadata의 원격 스키마 조사일은 이전 기록이며 이번 문서 변경에서 갱신하거나 원격 재검증하지 않았다.

## 관련 시스템

| 구성 요소 | 역할 | 상세 Skill |
|---|---|---|
| `src/` 렌더러 | 화면. 네트워크 금지(CSP `connect-src 'self'`) | – |
| `electron/` 주 프로세스 | IPC, 역할 경계, 파일·네트워크 접근 | `classtime-security` |
| `core/` 공통 엔진 | 파일 형식, 저장소, 실행·채점, AI | `classtime-workspace`, `classtime-grading` |
| Supabase | 계정·Auth·관계형 데이터·RLS·가드 트리거 | `classtime-database`, `classtime-auth` |
| Cloudflare Workers | API 게이트웨이, `service_role`로 DB 쓰기, 비밀값 보관 | `classtime-backend` |
| Cloudflare R2 | 파일 본문 저장(메타데이터는 `public.storage_objects`) | `classtime-storage` |
| Resend | 인증 SMTP 및 서비스 알림(최신 원격 웹훅/발송 검증 대기) | `classtime-email` |

코드 위치는 [references/code-map.md](references/code-map.md).

## 작업 절차

1. 현재 개발 현황과 #95 및 대상 소스·테스트를 먼저 확인한다. [references/survey.md](references/survey.md)는 과거 조사 자료다.
2. `node scripts/classtime-skills.cjs`(validate·drift·docs)로 조사 기록이 낡지 않았는지 본다. Supabase를 쓰는 작업이면 `classtime-database`의 원격 재검증도 한다.
3. 기능을 둘 계층을 정한다. 순수 로직은 `core/`, 권한·파일·네트워크는 `electron/`, 화면은 `src/`, 여러 사용자가 공유하는 데이터는 백엔드.
4. 해당 영역 Skill(아래 표)을 읽고 그 절차를 따른다.
5. 상태가 바뀌었으면(예: 첫 마이그레이션 추가) `survey.json`과 `survey.md`를 같은 변경에 포함한다.

## 개발 규칙

- 오프라인 우선: 실행·채점·제출은 인터넷 없이 동작해야 한다. 백엔드 기능은 추가 기능이며 로컬 흐름을 대체하지 않는다.
- 같은 기능을 역할별로 두 번 구현하지 않는다(`docs/SHARED_ENGINE.md`).
- 렌더러는 백엔드를 직접 부르지 않는다. 원격 호출은 주 프로세스나 Worker를 거친다.
- 데스크톱 앱에는 Supabase `service_role` 키나 Resend 키를 넣지 않는다. 앱에 들어갈 수 있는 값은 공개 키(publishable/anon)뿐이다.
- 기존 파일 형식과 사용자 동작의 호환성을 유지한다.

## 금지 사항

- 조사되지 않은 Supabase 테이블·컬럼·API 이름을 사실처럼 쓰지 않는다. 확인된 이름도 재검증 없이 코드 근거로 쓰지 않는다.
- Supabase에 표가 있다는 이유로 기능을 [구현]으로 기록하지 않는다. 앱에서 동작해야 [구현]이다.
- `workspace:publish` 파일 내보내기와 별도 온라인 게시 기능을 구분하고, 실제 설치본/원격 배포 검증 여부를 확인한다.
- Clio AI의 Cloudflare Workers AI(사용자 개인 계정)를 ClassTime 백엔드와 혼동하지 않는다.

## 검증 절차

- `node scripts/classtime-skills.cjs` 실패 0 (validate·drift·docs)
- 구조 변경 후 `npm.cmd test`

## 관련 Skills와 문서

- 영역별: `classtime-database`, `classtime-backend`, `classtime-auth`, `classtime-license`, `classtime-education`, `classtime-workspace`, `classtime-grading`, `classtime-storage`, `classtime-email`, `classtime-security`, `classtime-deployment`, `classtime-testing`
- 공식: `cloudflare`(제품 선택), `supabase`
- 문서: `docs/SHARED_ENGINE.md`, `docs/RUNTIME_DESIGN.md`, `docs/REWORK.MD`, `docs/CLASSTIME_SKILLS.md`, `docs/backend/DATABASE_SCHEMA.md`

## 참조 파일

- `references/survey.md`, `references/code-map.md`, `assets/survey.json`
- `electron/main.cjs`, `electron/role.cjs`, `electron/ipc-security.cjs`, `electron/preload.cjs`
- `docs/SHARED_ENGINE.md`, `docs/REWORK.MD`

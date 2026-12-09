---
name: classtime-architecture
description: ClassTime 전체 구조 안내. Student/Editor 두 Electron 앱, 공통 core 엔진, 로컬 파일 형식과 Supabase·Cloudflare Workers·R2·Resend 백엔드의 관계, 그리고 무엇이 구현되었고(데스크톱), 무엇이 DB에만 구축되었고(Supabase 스키마 34개 마이그레이션, 앱 미연동), 무엇이 미구현인지 세 단계로 알려 준다. ClassTime 작업을 처음 시작할 때, 기능을 어느 계층에 둘지 정할 때, 백엔드 연동을 설계할 때, 다른 classtime-* Skill을 고르기 전에 사용한다. Use for ClassTime architecture, module boundaries, implemented-vs-planned status.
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

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(2026-12-08, STEP 10) 및 2026-12-09 전략 개편:** 전체 백엔드 구조·신뢰 경계·장애 동작은 [docs/backend/BACKEND_ARCHITECTURE.md](../../../docs/backend/BACKEND_ARCHITECTURE.md)와 ADR 8개가 기준이다. 2026-12-09에 구독제·결제는 추후 버전으로 보류하고 **무료 온라인 서비스 우선 출시**로 전환했다([docs/backend/FREE_LAUNCH_POLICY.md](../../../docs/backend/FREE_LAUNCH_POLICY.md), [docs/backend/BILLING_DEFERMENT.md](../../../docs/backend/BILLING_DEFERMENT.md)). 개발 순서·병렬 범위는 [docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md](../../../docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md).
- **[구현]** 오프라인 데스크톱 앱 두 개(ClassTime Student, ClassTime Editor)와 공통 엔진. 수업 배포·제출은 파일(`.classtime`, `.classresult`)로 주고받는다.
- **[구현, 서버 미연결]** 데스크톱 온라인 계정 기반(Phase 2A): Main의 `electron/cloud/`(Auth REST 로그인·토큰 갱신·`safeStorage` 세션·API 클라이언트·`cloud:*` IPC)와 공통 계정 UI `src/shared/cloud-account.mjs`. 설치본 엔드포인트가 비어 있어 실제로는 꺼져 있고, 가짜 서버로만 검증했다. `docs/backend/AUTH_ARCHITECTURE.md` §11
- **[DB만]** Supabase에 계정·역할, 요금제·구독·결제, 기관·학급, 워크스페이스 초안, 게시·수강, 학습·제출·채점, 저장소 등록, 지원·운영 표가 있다(마이그레이션 34개, 마지막 `20261207163617`). 쓰기는 서버(`service_role`) 전용 설계이고, 그 서버 API와 앱 연동 코드는 없다. `docs/backend/DATABASE_SCHEMA.md`
- **[구현·dev 배포·원격 E2E 18/18] Phase 6 온라인 학습·제출·재채점 (Phase 6A~6D, 6E 통합 2026-12-09):** Worker 학습·제출·채점·공지 API(6A), Student 자동 저장·다중 PC·오프라인 큐·제출(6B, `electron/cloud/learning/`), Editor 제출 관리·로컬 공식 재채점(6C, `electron/cloud/grading/`), 무결성·보안 회귀(6D). 원격 dev(Supabase 50개, Worker `classtime-api-dev`)에서 18개 시나리오를 실제 API로 검증했다([docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md](../../../docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md)). 교사 공지 작성 UI는 아직 없다(API만). 아래 [미구현] 줄의 Worker·R2 항목은 Phase 4D~5D에서 dev 배포로 바뀌었다([docs/backend/REMOTE_DEPLOYMENT_PHASE_5D.md](../../../docs/backend/REMOTE_DEPLOYMENT_PHASE_5D.md)).
- **[미구현]** Worker API(빈 `classtime-api-dev`), R2 업로드(빈 `classtime-dev`), 이메일 발송(Resend 도메인 없음), 결제 대행사 연동, 앱의 온라인 게시·동기화.
- 상세 근거: [references/survey.md](references/survey.md). 스키마는 다른 세션이 계속 바꾸는 중이다.

## 관련 시스템

| 구성 요소 | 역할 | 상세 Skill |
|---|---|---|
| `src/` 렌더러 | 화면. 네트워크 금지(CSP `connect-src 'self'`) | – |
| `electron/` 주 프로세스 | IPC, 역할 경계, 파일·네트워크 접근 | `classtime-security` |
| `core/` 공통 엔진 | 파일 형식, 저장소, 실행·채점, AI | `classtime-workspace`, `classtime-grading` |
| Supabase | [DB만] 계정·Auth·관계형 데이터·RLS·가드 트리거 | `classtime-database`, `classtime-auth` |
| Cloudflare Workers | [미구현] API 게이트웨이, `service_role`로 DB 쓰기, 비밀값 보관 | `classtime-backend` |
| Cloudflare R2 | [미구현] 파일 본문 저장(메타데이터는 `public.storage_objects`) | `classtime-storage` |
| Resend | [미구현] 인증·알림 메일(발송 큐 표는 [DB만]) | `classtime-email` |

코드 위치는 [references/code-map.md](references/code-map.md).

## 작업 절차

1. [references/survey.md](references/survey.md)에서 대상 기능의 상태([구현]/[DB만]/[미구현])를 확인한다.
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
- "온라인 게시"를 현재 기능으로 설명하지 않는다. 현재 `workspace:publish`는 파일 내보내기다.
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

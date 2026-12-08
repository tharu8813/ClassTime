# ClassTime 2.0 출시 준비 추적 (Phase 3.5 / Phase 4D / Phase 5D 미검증 항목)

> 기준일: 2026-12-09 · 대상: 운영(prod) 전환 및 출시 전 해결 필요 항목  
> 원칙: 운영 도메인은 임의로 구매·확정하지 않으며, 사용자 결정 및 DNS 설정이 필요한 항목은 절차만 안내한다.

---

## 1. 추적 항목 요약

| ID | 항목 | 현재 상태 | 차단 범위 | 담당 |
|---|---|---|---|---|
| REL-01 | **실제 외부 이메일 수신 검증** | 미검증 (`generate_link` + `/auth/v1/verify`로 대체 검증) | 실제 메일함(가입·비밀번호 재설정·초대) 전달 확인 | Phase 7 / 운영 전 |
| REL-02 | **Resend 발송 도메인 미등록** | Resend 등록 도메인 0개, Supabase 기본 메일(시간당 2건 제한) | 대량 발송, 스팸함 방지(SPF/DKIM/DMARC) | 사용자 DNS 설정 |
| REL-03 | **설치본 기본 엔드포인트 미설정** | `electron/cloud/config.cjs` `DEFAULT_ENDPOINTS` 빈 값 유지 | 일반 설치본(`packaged: true`)의 기본 클라우드 연결 | Phase 10 (운영 배포 시) |
| REL-04 | **R2 보존·정리 및 Supabase Auth 설정** | `automatic_storage_cleanup` 꺼짐, `storage_objects` 삭제 정책(`service_role` DELETE 차단) | 휴지통/고아 객체 자동 정리, 운영 Auth SMTP 전환 | Phase 7 / Phase 10 |

---

## 2. 사용자 직접 설정 안내: Resend 발송 도메인 및 Supabase Custom SMTP

운영 또는 테스트 발송 도메인(예: `mail.example.edu`)을 확보한 뒤 아래 순서로 설정한다.

1. **도메인 등록 (Resend)**
   - [Resend Dashboard → Domains](https://resend.com/domains)에서 **Add Domain** 선택
   - 발송 전용 서브도메인 입력 권장(예: `mail.<도메인>`), 리전 선택(예: `ap-northeast-1`)
2. **DNS 레코드 추가 (도메인 DNS 관리자)**
   - Resend가 발급한 아래 레코드를 DNS에 그대로 등록한다:
     - **DKIM** (`TXT` 레코드 `resend._domainkey.<서브도메인>`)
     - **SPF** (`TXT` 및 `MX` 레코드 — `send.<서브도메인>`)
     - **DMARC** (`TXT` 레코드 `_dmarc.<도메인>`, 초기 `v=DMARC1; p=none;` 권장)
   - Resend 대시보드에서 **Verify DNS Records**가 `Verified`로 바뀔 때까지 대기한다.
3. **Supabase Auth Custom SMTP 연결**
   - Supabase Dashboard → **Authentication → SMTP Settings**에서 **Enable Custom SMTP** 활성화
   - Host: `smtp.resend.com`, Port: `465` (또는 `587`), Username: `resend`, Password: Resend API Key
   - Sender email: 등록한 도메인 주소(예: `noreply@mail.<도메인>`), Sender name: `ClassTime`
4. **외부 수신함 검증**
   - `https://classtime-account-dev.pages.dev/signup/` 및 `/recover/`에서 실제 외부 메일(Gmail/Naver 등)로 가입·재설정 메일 수신 및 링크 클릭 확인.

---

## 3. 설치본 기본 엔드포인트(`DEFAULT_ENDPOINTS`) 활성화 시점

- 현재 `electron/cloud/config.cjs`의 `DEFAULT_ENDPOINTS`는 운영 환경 확정(Phase 10) 전까지 의도적으로 비워 두었다.
- 개발·QA 검증 시에는 환경 변수로 dev 원격을 연결한다:
  - `CLASSTIME_SUPABASE_URL=https://ubwtikzzocuusknonxwp.supabase.co`
  - `CLASSTIME_SUPABASE_PUBLISHABLE_KEY=<dev publishable key>`
  - `CLASSTIME_CLOUD_API_URL=https://classtime-api-dev.classtime.workers.dev`
  - `CLASSTIME_CLOUD_WEB_URL=https://classtime-account-dev.pages.dev`
- Phase 10에서 운영 Worker/Pages/Supabase URL이 확정되면 `DEFAULT_ENDPOINTS`를 채워 설치본 릴리스를 빌드한다.

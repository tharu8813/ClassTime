# 비공개 출시 후보 독립 보안 검토

2026-12-13 기준. main `fb8c9f17`, 관리자 인증 변경 `9805ddd5`, R2 합성 테스트 `c8f6af24`, 메일 검토 SQL `9119f4af`를 검토했다. 이후 통합 HEAD의 전체 CI와 별도 승인 기록을 대조하기 전까지 **DEVFLOW_STOP**, **canRestore=false**, **deploymentAuthorized=false**를 유지한다.

## 역할별 검증 범위

| 주체 | 필요한 근거 | 거부해야 하는 경우 |
|---|---|---|
| 서비스 관리자 | 검증된 사용자·DB 역할·활성 세션, 최근 비밀번호 인증과 같은 세션의 이메일 추가 인증 | 만료, 다른 세션, 철회, 추가 인증 없는 교사 승인 |
| 소유 교사 | 승인 상태와 해당 강의 소유권 | 타인 강의 변경, 정지 후 기존 세션으로 게시 |
| 공동 교사 | 승인된 교사의 해당 강의 초대 수락과 현재 권한 | 초대 대기·철회, 다른 강의 접근, 소유자 전용 작업 |
| 학생 | 승인된 수강 관계와 본인 학습·제출 범위 | 타인 기록, 비공개 정답·숨김 테스트, 교사 IPC, 수강 철회 후 접근 |

- `admin-email-challenge.ts` 변경은 비동기 예약·조회 이후 발송 및 증명 소비 직전에 인증 시각을 다시 검사한다. 최종 DB 권한 재검사와 기존 UUID 충돌 거부를 유지한다. 세션 식별자 독립 정책은 미승인 상태다.
- Worker 오류 로거는 요청 본문과 상위 서비스 메시지를 기록하지 않는다. 실제 로그 수집 설정, 외부 프록시의 URL 및 헤더 기록은 미확인이다. 배포 전 합성 표식으로 로그·오류·테스트 산출물에서 메일 주소, 코드, 인증값, 제출 내용이 노출되지 않는지 재확인한다.
- 로컬 main에서 `npm.cmd ci` 후 `node --test`로 아래 두 묶음이 각각 48건과 67건 통과했다. 실패·건너뜀은 모두 0건이다. Worker의 학생용 응답 필터와 다른 학생의 404는 `workers/api/test/unit/learning-grading.test.ts`를 검토했다. 실제 RLS와 권한 철회는 최종 후보의 격리 DB 통합 작업에서 확인한다.

```powershell
node --test tests/cli-ipc-security.test.cjs tests/step16-promotion-evidence.test.cjs tests/package-role-security.test.cjs tests/cloud-learning-ipc.test.cjs tests/cloud-grading-ipc.test.cjs tests/cloud-collaboration-review-ipc.test.cjs tests/backup-rehearsal.test.cjs
node --test tests/cloud-publish-ipc.test.cjs tests/cloud-publish-client.test.cjs tests/ai-system-phase6.test.cjs
```

## 전환 차단과 사고 대응

1. 계정 소유자가 Cloudflare 계정 구성원과 역할, 계정·개인 토큰, S3 호환 자격 증명, Worker 환경별 바인딩, CI·외부 백업 도구, 공개 경로와 수명 주기 규칙을 버킷별로 대조한다. 값은 기록하지 않고 권한 범위, 책임자, 만료와 확인 시각만 남긴다. 미확인 쓰기·삭제 주체가 있으면 전환을 중단한다.
2. #367은 격리 버킷에서 목록·바이트·메타데이터와 덮어쓰기 거부를 확인한다. 실제 DB와 객체의 동일 시점 보존은 미확인이다. PUT·DELETE 응답이 불확실하면 해당 작업과 용량을 보류한다. 자동 재시도·해제·삭제 없이 원장, 키, 해시와 최종 소유권을 대조하고 동시 작업 및 오래된 스냅샷의 거부를 확인한다.
3. #368의 사용량 SQL은 검토용이다. 실제 수집기 신뢰 경계와 SMTP 등 외부 사용량, 최초 발송과 재시도의 동일성, 기존 호출 경로의 우회 방지를 확인하기 전에는 발송을 열지 않는다. 불확실한 발송은 재전송 전에 관리자 대조가 필요하다.
4. 승계 전 별도 승인으로 쓰기를 동결하고 기존 교사와 강의 소유권, 수강·제출·성적 건수, DB 참조와 R2 해시를 동일 시점에 대조한다. 격리 복원과 재검증에 실패하면 승계를 보류한다. 전환 후 이상 징후가 있으면 신규 쓰기와 발송을 멈추고 증거를 보존한다. 기존 버전의 스키마 호환성을 확인한 뒤 승인된 버전으로 복귀한다. 새 쓰기가 있으면 차분 보존·재적용 검증 전 과거 스냅샷을 덮어쓰지 않는다.

실제 접근 주체 확인, 자료 조회·백업, 원격 SQL, 복구, 배포, 키 변경은 각기 별도 승인 대상이다. 비용은 저장량·보존 기간·요청 수와 사용 플랜 확인 전 미확정이다. 세부 절차는 [전환 조건](../backend/STEP16_OPERATIONS.md)과 [백업·복구 계획](../backend/PRIVATE_CLASSROOM_BACKUP_RECOVERY.md)을 따른다.

# ClassTime v0.1 설계 기준

## 제품 원칙

1. 수업·실행·채점·저장·제출에서 인터넷 필요 없음.
2. Windows 우선, Java 우선, 한 앱에 학생/교사 모드.
3. 수업 파일과 학생 진행도 분리. 다른 학생의 저장 상태를 섞지 않음.
4. 코드 편집 경험은 Monaco 기반, 개발 후 Java LSP 연동.
5. 파일로 평가 결과를 전달하되 무결성·신뢰성은 보장하지 않음.

## 사용자 시나리오

- 교사: `수업 제목 입력 → 문제 작성 → 테스트 입력 → 문제 추가 → .classtime 저장`.
- 학생: `이름 입력 → .classtime 열기 → 진도 불러오기(재개 시) → 문제 선택 → 코드 작성 → 실행 → 테스트 → .classresult 내보내기`.
- 교사: `.classresult 열기 → 통과/실패 결과 및 실제 제출 코드 확인`.

## 데이터 계약 v1

수업 파일 JSON `kind="classtime.lesson"`, `schemaVersion=1`, `id`, `title`, `language="java"`, `tasks:[{id,title,description,starterCode,tests:[{input,expectedOutput}]}]`.

진도 JSON `kind="classtime.progress"`, `schemaVersion=1`, `lessonId`, `studentName`, `codes:{taskId:code}`, `updatedAt`.

제출 JSON `kind="classtime.result"`, `schemaVersion=1`, `lessonId`, `lessonTitle`, `studentName`, `submittedAt`, `tasks:[{id,title,code,passed,tests:[{number,passed}]}]`.

### 버전 정책

- 수업 스키마 변경 시 반드시 schemaVersion 증가. 구버전 변환은 명시적 마이그레이션.
- ID로 수업과 문제 식별, 화면 순서는 ID와 분리.
- 새 문제 내용으로 기존 수업을 덮어쓰는 것은 별도 버전/배포 정책 설계 필요.

## 개발 우선순위

### P0: 실습 기능 시연
- [x] 파일 기반 수업·제출 스키마 검증
- [x] Java CLI 실행 및 입출력 자동 비교
- [x] 진도 자동 저장 및 제출 결과 내보내기 코드
- [x] 선생님 수업 제작 화면 코드
- [x] 학생 Monaco 편집 화면 코드
- [ ] Electron 실제 Windows GUI 동작 검증
- [ ] Windows 오프라인 패키지 설치 검증
- [ ] OS 수준 안전한 코드 실행 경계 완성

### P1: 사용성·정확도
- [ ] Java LSP 통합 자동완성/실시간 진단/이름 탐색
- [ ] JVM 실행 캐싱: 문제당 1회 컴파일, 테스트별 실행
- [ ] 파일 복구와 충돌 대응: 수업 버전, 학생 진도 백업
- [ ] 정밀 javac 오류 위치 표시
- [ ] 표준 입출력·공백 비교 정책 교사 설정
- [ ] 수업 파일 생성 UI 고도화 (테스트 표, 여러 파일)
- [ ] 결과 일괄 불러오기 및 CSV 내보내기

### P2: 확장
- [ ] Python 등 다중 언어
- [ ] JUnit 등 단위 테스트 방식
- [ ] 학생별 학습 통계
- [ ] 힌트·설명형 문제, 문제 묶음

## 오프라인 실행 경계

- 앱 자체의 외부 연결은 차단.
- **학생이 작성한 Java 코드의 연결은 현재 차단되지 않음.** 별도 Windows 실행 격리(제한된 토큰/격리 사용자/Job Object/파일 접근 제어/네트워크 정책 등)와 실패 시 종료 처리 필요.
- Java 프로그램은 실행 결과가 악성일 수 있다고 가정. 교사 결과 뷰어에서는 코드를 표시만 하고 실행하지 않음.
- 결과 JSON은 편집 가능하므로 시험에서 신뢰할 수 있는 점수 증거가 아님.

## 오프라인 검수 체크리스트

1. Wi-Fi·유선망 비활성화하고 새 Windows 계정/PC에서 설치.
2. 외부 JDK·Node.js·인터넷 없이 앱 실행.
3. `.classtime` 열기, Java 컴파일 및 테스트 수행.
4. 앱 강제 종료 후 진도 복구.
5. `.classresult` 저장 후 교사 모드 열기.
6. 외부 HTTP(S) 요청·설치 중 다운로드가 없는지 확인.
7. 무한 루프, 과다 출력, 파일 쓰기, 네트워크 접근, 하위 프로세스 실행 등 안전성 테스트.

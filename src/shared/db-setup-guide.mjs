// Written setup procedures for the competition databases (docs/COMPETITION_DESIGN.md §5).
// ClassTime deliberately does not change these settings itself: students must be able to
// repeat the procedure by hand at the competition. Each step is one action on screen.
export const DB_SETUP_GUIDES = Object.freeze({
  mssql: {
    title: 'SQL Server 2022 Express 설치·설정 방법',
    sections: [
      { heading: '설치', steps: [
        'SQL2022-SSEI-Expr.exe를 실행하고 설치 유형에서 "기본"을 선택합니다.',
        '사용 조건에 동의하고 설치 위치를 확인한 뒤 [설치]를 누릅니다. 인스턴스 이름은 기본값 SQLEXPRESS를 그대로 둡니다.',
        'SSMS-Setup-KOR.exe로 SQL Server Management Studio(SSMS)를 설치합니다.'
      ] },
      { heading: 'Windows 인증으로 처음 접속', steps: [
        'SSMS를 실행합니다.',
        '서버 이름에 .\\sqlexpress를 입력하고 인증은 "Windows 인증"을 선택합니다.',
        '"서버 인증서 신뢰"를 체크하고 [연결]을 누릅니다.'
      ] },
      { heading: 'SQL Server 및 Windows 인증 모드 켜기', steps: [
        '개체 탐색기에서 .\\sqlexpress(맨 위 서버)를 마우스 오른쪽 단추로 누르고 [속성]을 엽니다.',
        '[보안] 페이지에서 서버 인증을 "SQL Server 및 Windows 인증 모드"로 바꾸고 [확인]을 누릅니다.'
      ] },
      { heading: 'sa 로그인 설정', steps: [
        '개체 탐색기에서 .\\sqlexpress › 보안 › 로그인을 펼칩니다.',
        'sa를 마우스 오른쪽 단추로 누르고 [속성]을 엽니다.',
        '[일반] 페이지에서 암호와 암호 확인에 1234를 입력하고 "암호 정책 강제 적용"의 체크를 해제합니다.',
        '[상태] 페이지에서 로그인을 "사용"으로 선택하고 [확인]을 누릅니다.'
      ] },
      { heading: '적용과 확인', steps: [
        '.\\sqlexpress를 마우스 오른쪽 단추로 누르고 [다시 시작]을 눌러 서비스를 다시 시작합니다. (인증 모드 변경은 다시 시작해야 적용됩니다.)',
        '연결을 끊고 다시 연결합니다. 인증 "SQL Server 인증", 로그인 sa, 암호 1234, "서버 인증서 신뢰" 체크로 접속되면 성공입니다.',
        'ClassTime의 [점검]을 눌러 모든 항목이 통과하는지 확인합니다.'
      ] }
    ]
  },
  mysql: {
    title: 'MySQL 8.0.16 설치·설정 방법',
    sections: [
      { heading: '설치', steps: [
        'mysql-installer-community-8.0.16.0.msi를 실행합니다.',
        '설치 유형(Setup Type)은 수업에서 정한 유형을 선택합니다. MySQL Server와 MySQL Workbench가 포함되어야 합니다.',
        '[Execute]로 제품을 설치한 뒤 [Next]로 설정 단계로 넘어갑니다.'
      ] },
      { heading: '서버 설정', steps: [
        'Type and Networking: Config Type은 "Development Computer", TCP/IP 포트는 3306을 그대로 둡니다.',
        'Authentication Method: 수업에서 정한 방식을 선택합니다. (mysql-connector-j 8.x는 두 방식 모두 지원합니다.)',
        'Accounts and Roles: MySQL Root Password와 Repeat Password에 1234를 입력합니다.',
        'Windows Service: "Configure MySQL Server as a Windows Service"를 켜고 서비스 이름 MySQL80, "Start the MySQL Server at System Startup"을 체크합니다.',
        'Apply Configuration에서 [Execute]를 누르고 모든 단계가 완료되면 [Finish]를 누릅니다.'
      ] },
      { heading: '확인', steps: [
        'MySQL Workbench에서 Local instance MySQL80(root@localhost:3306)에 접속해 암호 1234로 로그인되는지 확인합니다.',
        'ClassTime의 [점검]을 눌러 모든 항목이 통과하는지 확인합니다.'
      ] }
    ]
  }
});

#if AppRole == "teacher"
  #define AppId "edu.classtime.teacher"
  #define AppName "ClassTime Editor"
  #define AppFolder "Editor"
  #define DownloadName "ClassTime-Teacher"
#elif AppRole == "student"
  #define AppId "edu.classtime.student"
  #define AppName "ClassTime Student"
  #define AppFolder "Student"
  #define DownloadName "ClassTime-Student"
#else
  #error AppRole must be teacher or student
#endif
#define AppExe AppName + ".exe"

[Setup]
AppId={#AppId}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=ClassTime
AppPublisherURL=https://github.com/tharu8813/ClassTime
AppUpdatesURL=https://github.com/tharu8813/ClassTime/releases
DefaultDirName={localappdata}\Programs\ClassTime\{#AppFolder}
DisableDirPage=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#AppExe}
SetupIconFile=..\electron\icons\{#AppRole}.ico
#ifdef PrivateClassroom
OutputDir=..\release\private-windows
OutputBaseFilename={#DownloadName}-Private-{#AppVersion}-x64-Setup
#else
OutputDir=..\release\windows
OutputBaseFilename={#DownloadName}-{#AppVersion}-x64-Setup
#endif
Compression=lzma2
ChangesAssociations=yes
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "relaunch"; Description: "설치가 끝나면 {#AppName} 시작"; GroupDescription: "추가 작업:"

[Files]
; Let Setup replace these files transactionally. Pre-deleting the installed bundle bypasses its rollback.
#ifdef PrivateClassroom
Source: "..\release\private\{#AppRole}\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
#else
Source: "..\release\{#AppRole}\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
#endif

#if AppRole == "student"
Source: "..\electron\icons\lesson.ico"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
; .classtime opens in ClassTime Student (per user; no administrator rights needed).
Root: HKCU; Subkey: "Software\Classes\.classtime"; ValueType: string; ValueName: ""; ValueData: "ClassTime.Lesson"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\ClassTime.Lesson"; ValueType: string; ValueName: ""; ValueData: "ClassTime Lesson"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\ClassTime.Lesson\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\lesson.ico"",0"
Root: HKCU; Subkey: "Software\Classes\ClassTime.Lesson\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
#else
Source: "..\electron\icons\workspace.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\electron\icons\result.ico"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
Root: HKCU; Subkey: "Software\Classes\.classworkspace"; ValueType: string; ValueName: ""; ValueData: "ClassTime.Workspace"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\ClassTime.Workspace"; ValueType: string; ValueName: ""; ValueData: "ClassTime Workspace"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\ClassTime.Workspace\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\workspace.ico"",0"
Root: HKCU; Subkey: "Software\Classes\ClassTime.Workspace\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
Root: HKCU; Subkey: "Software\Classes\.classresult"; ValueType: string; ValueName: ""; ValueData: "ClassTime.Result"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\ClassTime.Result"; ValueType: string; ValueName: ""; ValueData: "ClassTime Submission"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\ClassTime.Result\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: """{app}\result.ico"",0"
Root: HKCU; Subkey: "Software\Classes\ClassTime.Result\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
#endif

[Icons]
Name: "{userprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; AppUserModelID: "{#AppId}"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; AppUserModelID: "{#AppId}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; WorkingDir: "{app}"; Flags: nowait postinstall; Tasks: relaunch

[Code]
// In-app updates run with /SILENT /CLASSTIMEUPDATE (electron/app-update.cjs installerArguments): Setup's own progress
// window shows the real install, and errors are shown, not suppressed. When the person turned off relaunch, nothing
// else would tell them the install finished, so say so here. Installs without /CLASSTIMEUPDATE are unchanged.
function IsClassTimeUpdate: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/CLASSTIMEUPDATE') = 0 then
      Result := True;
end;

// ClassTime starts Setup while it is quitting, after its own window has closed. Windows then refuses foreground
// activation to the new process, so Setup's progress window opened behind whatever app the person was using and the
// update looked like a silent background install. Keep the progress window on top for in-app updates only: a
// topmost z-order is not subject to that foreground lock.
const
  HWND_TOPMOST = -1;
  SWP_NOSIZE = $0001;
  SWP_NOMOVE = $0002;
  SWP_SHOWWINDOW = $0040;

function SetWindowPos(hWnd: HWND; hWndInsertAfter: Longint; X, Y, cx, cy: Integer; uFlags: Cardinal): Boolean;
  external 'SetWindowPos@user32.dll stdcall';

procedure ShowUpdateProgressOnTop;
begin
  if IsClassTimeUpdate and WizardSilent then
  begin
    BringToFrontAndRestore;
    SetWindowPos(WizardForm.Handle, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE or SWP_NOSIZE or SWP_SHOWWINDOW);
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpInstalling then
    ShowUpdateProgressOnTop;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
    ShowUpdateProgressOnTop;
  if (CurStep = ssDone) and IsClassTimeUpdate and WizardSilent and not WizardIsTaskSelected('relaunch') then
    MsgBox('{#AppName} 업데이트 설치를 마쳤습니다. 프로그램을 다시 열어 주세요.', mbInformation, MB_OK);
end;

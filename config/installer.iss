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
OutputDir=..\release\windows
OutputBaseFilename={#DownloadName}-{#AppVersion}-x64-Setup
Compression=lzma2
ChangesAssociations=yes
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[InstallDelete]
; Remove the previous app bundle so no renamed/left-behind Electron file survives the update. The uninstaller
; itself, the app's own icons and every kind of user data (settings, .classtime, results, AI models) stay.
Type: filesandordirs; Name: "{app}\resources"
Type: filesandordirs; Name: "{app}\locales"
Type: files; Name: "{app}\{#AppExe}"
Type: files; Name: "{app}\*.dll"
Type: files; Name: "{app}\*.pak"
Type: files; Name: "{app}\*.bin"
Type: files; Name: "{app}\*.dat"
Type: files; Name: "{app}\*.asar"
Type: files; Name: "{app}\version"
Type: files; Name: "{app}\LICENSE*"

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "relaunch"; Description: "설치가 끝나면 {#AppName} 시작"; GroupDescription: "추가 작업:"

[Files]
Source: "..\release\{#AppRole}\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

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

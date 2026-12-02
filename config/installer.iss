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
#if AppRole == "student"
ChangesAssociations=yes
#endif
SolidCompression=yes

[Languages]
Name: "korean"; MessagesFile: "compiler:Languages\Korean.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\release\{#AppRole}\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

#if AppRole == "student"
[Registry]
; .classtime opens in ClassTime Student (per user; no administrator rights needed).
Root: HKCU; Subkey: "Software\Classes\.classtime"; ValueType: string; ValueName: ""; ValueData: "ClassTime.Lesson"; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\ClassTime.Lesson"; ValueType: string; ValueName: ""; ValueData: "ClassTime Lesson"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\ClassTime.Lesson\DefaultIcon"; ValueType: string; ValueName: ""; ValueData: "{app}\{#AppExe},0"
Root: HKCU; Subkey: "Software\Classes\ClassTime.Lesson\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\{#AppExe}"" ""%1"""
#endif

[Icons]
Name: "{userprograms}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; AppUserModelID: "{#AppId}"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; AppUserModelID: "{#AppId}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent

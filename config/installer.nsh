; ClassTime installer additions (electron-builder nsis.include).
; Desktop shortcut is a choice: a page after the folder page has a checkbox (checked by default).
; Silent installs create it unless --no-desktop-shortcut is given. Updates keep whatever is there.

!macro customPageAfterChangeDir
  Var ctDesktopShortcut
  Var ctDesktopCheckbox
  Page custom ctDesktopPageShow ctDesktopPageLeave

  Function ctDesktopPageShow
    ${if} ${isUpdated}
      Abort
    ${endIf}
    !insertmacro MUI_HEADER_TEXT "바로 가기" "바로 가기를 만들 위치를 고르세요."
    nsDialogs::Create 1018
    Pop $0
    ${if} $0 == error
      Abort
    ${endIf}
    ${NSD_CreateLabel} 0 0 100% 24u "시작 메뉴에는 바로 가기가 만들어집니다."
    Pop $0
    ${NSD_CreateCheckbox} 0 34u 100% 12u "바탕 화면에 바로 가기 만들기"
    Pop $ctDesktopCheckbox
    ${if} $ctDesktopShortcut == 1
      ${NSD_Check} $ctDesktopCheckbox
    ${endIf}
    nsDialogs::Show
  FunctionEnd

  Function ctDesktopPageLeave
    ${NSD_GetState} $ctDesktopCheckbox $0
    ${if} $0 == ${BST_CHECKED}
      StrCpy $ctDesktopShortcut 1
    ${else}
      StrCpy $ctDesktopShortcut 0
    ${endIf}
  FunctionEnd
!macroend

!macro customInit
  StrCpy $ctDesktopShortcut 1
  ${if} ${isNoDesktopShortcut}
    StrCpy $ctDesktopShortcut 0
  ${endIf}
!macroend

!macro customInstall
  ${ifNot} ${isUpdated}
    ${if} $ctDesktopShortcut == 1
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    ${endIf}
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isKeepShortcuts}
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
  ${endIf}
!macroend

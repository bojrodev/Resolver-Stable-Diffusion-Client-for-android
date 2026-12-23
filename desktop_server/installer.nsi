Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"

!ifdef TESTBUILD
  !define ID "BojroDevPower-Test"
  !define TITLE "Bojro Dev Power Test"
  !define FLAGS "-Sandbox"
  OutFile "dist\InstallerTest.exe"
!else
  ; Keep the installed ID, mutex and data location stable for in-place upgrades.
  !define ID "BojroDevPower-v6"
  !define TITLE "Bojro Dev Power v7"
  !define FLAGS ""
  OutFile "dist\BojroDevPower-v7-Setup.exe"
!endif
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
Name "${TITLE}"
InstallDir "$LOCALAPPDATA\Programs\${ID}"
BrandingText "Bojrodev"
VIProductVersion "7.0.0.0"
VIAddVersionKey "ProductName" "${TITLE}"
VIAddVersionKey "CompanyName" "Bojrodev"
VIAddVersionKey "FileDescription" "${TITLE} Setup"
VIAddVersionKey "FileVersion" "7.0.0"
VIAddVersionKey "LegalCopyright" "Bojrodev"
!define MUI_ICON "app.ico"
!define MUI_UNICON "app.ico"
!define MUI_WELCOMEPAGE_TEXT "Install the Resolver companion for your Windows account.$\r$\n$\r$\nSetup checks previous versions, keeps your service paths and repairs startup. Approve the Windows Firewall prompt for access from phones on your private network. Setup will ask before closing an older copy."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\BojroDevPower.exe"
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Quit Bojro Dev Power from the tray first. This removes its program, shortcuts, settings shared with v6, startup entry, cache and firewall rule. Your AI programs, models and separately extracted portable copies stay in place."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!macro helper action
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "setup.ps1"
  StrCpy $2 ""
  IfSilent 0 +2
    StrCpy $2 "-Quiet"
  nsExec::ExecToLog '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\setup.ps1" -Mode ${action} ${FLAGS} $2'
  Pop $0
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "Requires 64-bit Windows 10 or 11." /SD IDOK
    Abort
  ${EndIf}
  ; Never accept an arbitrary /D= path for a managed installation.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${ID}"
FunctionEnd

Section "Bojro Dev Power"
  SetShellVarContext current
  SetRegView 64
  DetailPrint "Checking older versions and the Wake port..."
  !insertmacro helper Prepare
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Setup stopped. Check the running copy, Wake port and Windows PowerShell access." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  ; Extract before replacing the previous runtime.
  SetOutPath "$INSTDIR\_staging"
  File /r "dist\BojroDevPower\*"
  SetOutPath "$INSTDIR"
  ClearErrors
  IfFileExists "$INSTDIR\BojroDevPower.exe" 0 +2
    Rename "$INSTDIR\BojroDevPower.exe" "$INSTDIR\_previous.exe"
  IfErrors installFailed
  IfFileExists "$INSTDIR\_internal\*.*" 0 +2
    Rename "$INSTDIR\_internal" "$INSTDIR\_previous"
  IfErrors restoreExe
  Rename "$INSTDIR\_staging\_internal" "$INSTDIR\_internal"
  IfErrors restoreRuntime
  Rename "$INSTDIR\_staging\BojroDevPower.exe" "$INSTDIR\BojroDevPower.exe"
  IfErrors 0 installed
  Rename "$INSTDIR\_internal" "$INSTDIR\_staging\_internal"
  restoreRuntime:
    Rename "$INSTDIR\_previous" "$INSTDIR\_internal"
  restoreExe:
    Rename "$INSTDIR\_previous.exe" "$INSTDIR\BojroDevPower.exe"
  installFailed:
    RMDir /r "$INSTDIR\_staging"
    MessageBox MB_OK|MB_ICONSTOP "Cannot replace the previous version. Close Dev Power and try again." /SD IDOK
    SetErrorLevel 4
    Abort
  installed:
  RMDir "$INSTDIR\_staging"
  Delete "$INSTDIR\_previous.exe"
  RMDir /r "$INSTDIR\_previous"
  !ifndef TESTBUILD
    Delete "$SMPROGRAMS\Bojro Dev Power v6\Bojro Dev Power v6.lnk"
    Delete "$SMPROGRAMS\Bojro Dev Power v6\Uninstall.lnk"
    RMDir "$SMPROGRAMS\Bojro Dev Power v6"
  !endif
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\${TITLE}"
  CreateShortcut "$SMPROGRAMS\${TITLE}\${TITLE}.lnk" "$INSTDIR\BojroDevPower.exe"
  CreateShortcut "$SMPROGRAMS\${TITLE}\Uninstall.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${ARP}" "DisplayName" "${TITLE}"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "7.0.0"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" "$INSTDIR\BojroDevPower.exe"
  WriteRegStr HKCU "${ARP}" "Publisher" "Bojrodev"
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${ARP}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${ARP}" "NoModify" 1
  WriteRegDWORD HKCU "${ARP}" "NoRepair" 1
  DetailPrint "Updating startup and private network access..."
  !insertmacro helper Install
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Installed, but startup or firewall repair was incomplete. Run setup again and approve the firewall prompt before using phone controls." /SD IDOK
    SetErrorLevel 3
  ${EndIf}
  SetOutPath "$INSTDIR"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${ID}"
  System::Call 'kernel32::OpenMutexW(i 0x100000,i 0,w "Local\${ID}") p.r0'
  ${If} $0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
    MessageBox MB_OK|MB_ICONSTOP "Quit Bojro Dev Power from the system tray and run Uninstall again." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  !insertmacro helper Remove
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Cleanup could not finish. Run Uninstall again and approve the Windows Firewall prompt." /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
  Delete "$SMPROGRAMS\${TITLE}\${TITLE}.lnk"
  Delete "$SMPROGRAMS\${TITLE}\Uninstall.lnk"
  RMDir "$SMPROGRAMS\${TITLE}"
  Delete "$APPDATA\${ID}\jobs.id"
  Delete "$APPDATA\${ID}\config.tmp"
  Delete "$APPDATA\${ID}\config.json"
  RMDir "$APPDATA\${ID}"
  RMDir /r "$LOCALAPPDATA\${ID}\WebView2"
  RMDir "$LOCALAPPDATA\${ID}"
  Delete "$INSTDIR\BojroDevPower.exe"
  RMDir /r "$INSTDIR\_internal"
  IfFileExists "$INSTDIR\BojroDevPower.exe" cleanupFailed
  IfFileExists "$INSTDIR\_internal\*.*" cleanupFailed
  IfFileExists "$APPDATA\${ID}\config.json" cleanupFailed
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${ARP}"
  Goto cleanupDone
  cleanupFailed:
    SetErrorLevel 4
    MessageBox MB_OK|MB_ICONSTOP "Some files are in use. Close Dev Power and try uninstalling again." /SD IDOK
  cleanupDone:
SectionEnd

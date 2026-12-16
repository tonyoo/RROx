; RailLink installer (NSIS 3). Built by release/build.sh; the stage folder is passed as /DSTAGE=...
; Installs the RailLink map program, the RRWorld UE4SS mod and (optionally) UE4SS itself.
; Never starts the game and never touches SaveGames.
;
; Silent use:  RailLink-Setup.exe /S [/GAMEDIR=<Railroads Online folder>] [/UE4SS=auto|skip|install]
;              [/NODESKTOP] [/D=<program folder>]       (/D must be last)
;   /UE4SS=auto (default): install UE4SS only when the game folder has none.
;   /UE4SS=install: also replace dwmapi.dll and UE4SS.dll when UE4SS is already there (settings and mods kept).
; Uninstall silently: Uninstall.exe /S [/REMOVEUE4SS=1] _?=<program folder>

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef STAGE
  !error "pass /DSTAGE=<stage folder>"
!endif
!ifndef OUTFILE
  !define OUTFILE "RailLink-Setup.exe"
!endif
!define UE4SS_VERSION "v4.0.0"
!define REGKEY "Software\RailLink"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\RailLink"

Name "RailLink ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\RailLink"
InstallDirRegKey HKCU "${REGKEY}" "InstallDir"
BrandingText "RailLink ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "RailLink"
VIAddVersionKey "FileDescription" "RailLink installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "RailLink contributors; UE4SS (MIT) and RROx art (GPL-3.0) bundled"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "Sections.nsh"
!include "nsDialogs.nsh"

Var GameDir
Var Win64
Var ModsDir
Var UE4SSState     ; none | present <ver> | legacy <ver>
Var UE4SSMode      ; auto | skip | install
Var UE4SSFresh     ; 1 when this run installs UE4SS into an empty game folder
Var Out
Var UnRemoveUE4SS
Var UnCheck

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "This installs:$\r$\n$\r$\n  - the RailLink map program (RailLink.exe, opens in your browser at 127.0.0.1:4732),$\r$\n  - the RRWorld mod for Railroads Online,$\r$\n  - UE4SS ${UE4SS_VERSION}, only if your game does not have UE4SS yet.$\r$\n$\r$\nClose Railroads Online before you continue, and back up %LOCALAPPDATA%\arr\Saved\SaveGames.$\r$\n$\r$\nRailLink never starts the game. The stuck-car rescue is off until you turn it on in config.lua."
!insertmacro MUI_PAGE_WELCOME

!define MUI_PAGE_HEADER_TEXT "Railroads Online folder"
!define MUI_PAGE_HEADER_SUBTEXT "Where the game is installed."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Pick the Railroads Online folder (the one that contains the arr folder). It was looked up in your Steam libraries; use Browse if it is somewhere else."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "Railroads Online folder"
!define MUI_DIRECTORYPAGE_VARIABLE $GameDir
!define MUI_PAGE_CUSTOMFUNCTION_PRE GamePagePre
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE GamePageLeave
!insertmacro MUI_PAGE_DIRECTORY

!insertmacro MUI_PAGE_COMPONENTS

!define MUI_PAGE_HEADER_TEXT "RailLink program folder"
!define MUI_DIRECTORYPAGE_TEXT_TOP "RailLink.exe and the map files go here. Your map names and logs are kept in %LOCALAPPDATA%\RailLink."
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_RUN "$INSTDIR\RailLink.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start the RailLink map now"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\docs\README.md"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Show the README"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!insertmacro MUI_PAGE_FINISH

UninstPage custom un.OptionsPage un.OptionsLeave
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; ---------------------------------------------------------------------------------------------
!macro RunHelper ARGS
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\raillink-setup.ps1" ${ARGS}'
  Pop $0
  Pop $Out
!macroend

; ---------------------------------------------------------------------------------------------
Section "RailLink map program" SecApp
  SectionIn RO
  SetOutPath "$INSTDIR"
  ${If} ${FileExists} "$INSTDIR\RailLink.exe"
    DetailPrint "Stopping a running RailLink map (if any)..."
    nsExec::ExecToLog '"$INSTDIR\RailLink.exe" --stop'
    Pop $0
  ${EndIf}
  File "${STAGE}\app\RailLink.exe"
  SetOutPath "$INSTDIR\public"
  File /r "${STAGE}\app\public\*.*"
  SetOutPath "$INSTDIR\control"
  File /r "${STAGE}\app\control\*.*"
  SetOutPath "$INSTDIR\art"
  File /r "${STAGE}\app\art\*.*"
  SetOutPath "$INSTDIR\docs"
  File /r "${STAGE}\app\docs\*.*"
  SetOutPath "$INSTDIR\LICENSES"
  File /r "${STAGE}\app\LICENSES\*.*"
  SetOutPath "$INSTDIR"
  File "/oname=$INSTDIR\raillink-setup.ps1" "raillink-setup.ps1"
  ${If} $ModsDir != ""
    !insertmacro RunHelper '-Action WriteSettings -AppDir "$INSTDIR" -ModsDir "$ModsDir"'
    DetailPrint "rrmap.json: $Out"
  ${EndIf}
  CreateDirectory "$SMPROGRAMS\RailLink"
  CreateShortcut "$SMPROGRAMS\RailLink\RailLink Map.lnk" "$INSTDIR\RailLink.exe" "" "$INSTDIR\RailLink.exe" 0
  CreateShortcut "$SMPROGRAMS\RailLink\RailLink Map (console).lnk" "$INSTDIR\RailLink.exe" "--console" "$INSTDIR\RailLink.exe" 0
  CreateShortcut "$SMPROGRAMS\RailLink\Stop RailLink Map.lnk" "$INSTDIR\RailLink.exe" "--stop" "$INSTDIR\RailLink.exe" 0
  CreateShortcut "$SMPROGRAMS\RailLink\RailLink README.lnk" "$INSTDIR\docs\README.md"
  CreateShortcut "$SMPROGRAMS\RailLink\Uninstall RailLink.lnk" "$INSTDIR\Uninstall.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${REGKEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REGKEY}" "Version" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "RailLink ${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "RailLink (tonyoo/RROx)"
  WriteRegStr HKCU "${UNINSTKEY}" "URLInfoAbout" "https://github.com/tonyoo/RROx"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\RailLink.exe"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" "$0"
SectionEnd

Section "Desktop shortcut" SecDesktop
  CreateShortcut "$DESKTOP\RailLink Map.lnk" "$INSTDIR\RailLink.exe" "" "$INSTDIR\RailLink.exe" 0
SectionEnd

Section "UE4SS ${UE4SS_VERSION} (MIT)" SecUE4SS
  ${If} $UE4SSState == "none"
    DetailPrint "Installing UE4SS ${UE4SS_VERSION} into $Win64"
    SetOverwrite off
    SetOutPath "$Win64"
    File /r "${STAGE}\ue4ss\*.*"
    SetOverwrite on
    StrCpy $UE4SSFresh "1"
    WriteRegStr HKCU "${REGKEY}" "UE4SSByRailLink" "1"
    WriteRegStr HKCU "${REGKEY}" "UE4SSWin64" "$Win64"
  ${Else}
    DetailPrint "UE4SS already present ($UE4SSState): replacing only dwmapi.dll and UE4SS.dll"
    SetOverwrite on
    SetOutPath "$Win64"
    File "${STAGE}\ue4ss\dwmapi.dll"
    StrCpy $0 $UE4SSState 6
    ${If} $0 == "legacy"
      File "${STAGE}\ue4ss\ue4ss\UE4SS.dll"
    ${Else}
      SetOutPath "$Win64\ue4ss"
      File "${STAGE}\ue4ss\ue4ss\UE4SS.dll"
      SetOverwrite off
      File "${STAGE}\ue4ss\ue4ss\LICENSE"
      SetOverwrite on
    ${EndIf}
  ${EndIf}
SectionEnd

Section "RRWorld mod (game side)" SecMod
  ${If} $ModsDir == ""
    DetailPrint "No game folder; RRWorld skipped."
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$ModsDir\*.*"
  ${AndIf} $UE4SSFresh != "1"
    MessageBox MB_ICONEXCLAMATION "UE4SS was not found in the game folder and is not being installed. RRWorld is copied anyway, but it only runs once UE4SS is installed." /SD IDOK
  ${EndIf}
  SetOverwrite on
  SetOutPath "$ModsDir\RRWorld\Scripts"
  File "${STAGE}\mod\RRWorld\Scripts\main.lua"
  File "${STAGE}\mod\RRWorld\Scripts\util.lua"
  File "${STAGE}\mod\RRWorld\Scripts\ipc.lua"
  File "${STAGE}\mod\RRWorld\Scripts\export.lua"
  File "${STAGE}\mod\RRWorld\Scripts\commands.lua"
  File "${STAGE}\mod\RRWorld\Scripts\autopilot.lua"
  File "${STAGE}\mod\RRWorld\Scripts\mu.lua"
  ${If} ${FileExists} "$ModsDir\RRWorld\Scripts\config.lua"
    ; keep the user's settings; the new defaults go next to it for comparison
    DetailPrint "Keeping your existing RRWorld config.lua; the new default is config.lua.default"
    File "/oname=config.lua.default" "${STAGE}\mod\RRWorld\Scripts\config.lua"
  ${Else}
    File "${STAGE}\mod\RRWorld\Scripts\config.lua"
  ${EndIf}
  !insertmacro RunHelper '-Action MergeMods -ModsDir "$ModsDir"'
  DetailPrint "mods.txt: $Out"
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Could not update mods.txt ($Out). Add the line RRWorld : 1 to $ModsDir\mods.txt by hand." /SD IDOK
  ${EndIf}
  WriteRegStr HKCU "${REGKEY}" "GameDir" "$GameDir"
  WriteRegStr HKCU "${REGKEY}" "ModsDir" "$ModsDir"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecApp} "RailLink.exe (the map and its hub; no Node.js needed), the map files, docs and licenses, Start Menu shortcuts and an uninstaller."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "A RailLink Map shortcut on the desktop."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecUE4SS} "UE4SS ${UE4SS_VERSION} (RE-UE4SS, MIT license) into arr\Binaries\Win64. Ticked only when the game has no UE4SS. When UE4SS is already there, ticking it replaces only dwmapi.dll and UE4SS.dll; UE4SS-settings.ini and other mods are never overwritten."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMod} "The RRWorld Lua mod (exports the world for the map and runs host-only commands). Adds RRWorld : 1 to mods.txt if it is missing. An existing config.lua is kept."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function TrimNl
  ; trims trailing CR/LF/spaces from $Out
  loop:
    StrCpy $1 $Out 1 -1
    ${If} $1 == "$\r"
    ${OrIf} $1 == "$\n"
    ${OrIf} $1 == " "
      StrCpy $Out $Out -1
      Goto loop
    ${EndIf}
FunctionEnd

Function ResolveGame
  ; $GameDir may be the game root or its arr\Binaries\Win64 folder
  ${If} ${FileExists} "$GameDir\arr\Binaries\Win64\arr-Win64-Shipping.exe"
    StrCpy $Win64 "$GameDir\arr\Binaries\Win64"
  ${ElseIf} ${FileExists} "$GameDir\arr-Win64-Shipping.exe"
    StrCpy $Win64 "$GameDir"
  ${Else}
    StrCpy $Win64 ""
  ${EndIf}
FunctionEnd

Function .onInit
  InitPluginsDir
  File "/oname=$PLUGINSDIR\raillink-setup.ps1" "raillink-setup.ps1"
  StrCpy $UE4SSMode "auto"
  StrCpy $UE4SSFresh "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/GAMEDIR=" $R1
  ${IfNot} ${Errors}
    StrCpy $GameDir $R1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/UE4SS=" $R1
  ${IfNot} ${Errors}
    StrCpy $UE4SSMode $R1
  ${EndIf}
  ${If} $GameDir == ""
    ReadRegStr $GameDir HKCU "${REGKEY}" "GameDir"
  ${EndIf}
  ${If} $GameDir == ""
    !insertmacro RunHelper "-Action Detect"
    Call TrimNl
    StrCpy $GameDir $Out
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/NODESKTOP" $R1
  ${IfNot} ${Errors}
    !insertmacro UnselectSection ${SecDesktop}
  ${EndIf}
  ${If} ${Silent}
    Call CheckGame
  ${EndIf}
FunctionEnd

Function CheckGame
  Call ResolveGame
  ${If} $Win64 == ""
    MessageBox MB_ICONSTOP "Railroads Online was not found in:$\r$\n$GameDir$\r$\n$\r$\nPick the folder that contains arr\Binaries\Win64\arr-Win64-Shipping.exe." /SD IDOK
    ${If} ${Silent}
      SetErrorLevel 2
      Quit
    ${EndIf}
    Abort
  ${EndIf}
  !insertmacro RunHelper '-Action UE4SSInfo -Win64 "$Win64"'
  Call TrimNl
  StrCpy $UE4SSState $Out
  ${If} $UE4SSState == "none"
    StrCpy $ModsDir "$Win64\ue4ss\Mods"
    ${If} $UE4SSMode == "skip"
      !insertmacro UnselectSection ${SecUE4SS}
    ${Else}
      !insertmacro SelectSection ${SecUE4SS}
    ${EndIf}
  ${Else}
    StrCpy $0 $UE4SSState 6
    ${If} $0 == "legacy"
      StrCpy $ModsDir "$Win64\Mods"
    ${Else}
      StrCpy $ModsDir "$Win64\ue4ss\Mods"
    ${EndIf}
    ${If} $UE4SSMode == "install"
      !insertmacro SelectSection ${SecUE4SS}
    ${Else}
      !insertmacro UnselectSection ${SecUE4SS}
      ${IfNot} ${Silent}
        MessageBox MB_ICONINFORMATION "UE4SS is already installed in this game folder ($UE4SSState).$\r$\n$\r$\nIt will be skipped, and your UE4SS settings and other mods stay as they are. Only tick UE4SS on the next page if you want to replace dwmapi.dll and UE4SS.dll with ${UE4SS_VERSION} (settings and mods are still kept)."
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function GamePagePre
FunctionEnd

Function GamePageLeave
  Call CheckGame
FunctionEnd


; ---------------------------------------------------------------------------------------------
; Uninstaller: removes the program and RRWorld. UE4SS stays unless the box is ticked (or /REMOVEUE4SS=1).
; SaveGames are never touched. %LOCALAPPDATA%\RailLink (map names, logs) is kept.

Function un.onInit
  StrCpy $UnRemoveUE4SS "0"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/REMOVEUE4SS=" $R1
  ${IfNot} ${Errors}
    StrCpy $UnRemoveUE4SS $R1
  ${EndIf}
FunctionEnd

Function un.OptionsPage
  !insertmacro MUI_HEADER_TEXT "Uninstall RailLink" "Choose what to remove."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 48u "RailLink.exe, its Start Menu and desktop shortcuts and the RRWorld mod (with its config.lua; a copy is saved in %LOCALAPPDATA%\RailLink) will be removed, and the RRWorld line is taken out of mods.txt. Your SaveGames are never touched."
  Pop $0
  ${NSD_CreateCheckbox} 0 56u 100% 24u "Also remove UE4SS (only the files this installer put there; other mods and your changes stay)"
  Pop $UnCheck
  ReadRegStr $0 HKCU "${REGKEY}" "UE4SSByRailLink"
  ${If} $0 != "1"
    EnableWindow $UnCheck 0
    ${NSD_CreateLabel} 0 84u 100% 24u "UE4SS was already installed before RailLink, so it is left alone."
    Pop $0
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function un.OptionsLeave
  ${NSD_GetState} $UnCheck $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $UnRemoveUE4SS "1"
  ${EndIf}
FunctionEnd

Section "Uninstall"
  ReadRegStr $ModsDir HKCU "${REGKEY}" "ModsDir"
  ${If} ${FileExists} "$INSTDIR\RailLink.exe"
    nsExec::ExecToLog '"$INSTDIR\RailLink.exe" --stop'
    Pop $0
  ${EndIf}
  ${If} $ModsDir != ""
  ${AndIf} ${FileExists} "$ModsDir\RRWorld\*.*"
    CreateDirectory "$LOCALAPPDATA\RailLink"
    ${If} ${FileExists} "$ModsDir\RRWorld\Scripts\config.lua"
      CopyFiles /SILENT "$ModsDir\RRWorld\Scripts\config.lua" "$LOCALAPPDATA\RailLink\RRWorld-config.lua.bak"
    ${EndIf}
    RMDir /r "$ModsDir\RRWorld"
    ${If} ${FileExists} "$INSTDIR\raillink-setup.ps1"
      nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\raillink-setup.ps1" -Action UnmergeMods -ModsDir "$ModsDir"'
      Pop $0
      Pop $1
      DetailPrint "mods.txt: $1"
    ${EndIf}
  ${EndIf}
  ${If} $UnRemoveUE4SS == "1"
    ReadRegStr $0 HKCU "${REGKEY}" "UE4SSByRailLink"
    ReadRegStr $Win64 HKCU "${REGKEY}" "UE4SSWin64"
    ${If} $0 == "1"
    ${AndIf} $Win64 != ""
      DetailPrint "Removing UE4SS files installed by RailLink from $Win64"
      !include "ue4ss_uninstall.nsh"
      ${If} ${FileExists} "$INSTDIR\raillink-setup.ps1"
        nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\raillink-setup.ps1" -Action CleanMods -ModsDir "$Win64\ue4ss\Mods"'
        Pop $0
        Pop $1
        DetailPrint "UE4SS Mods: $1"
      ${EndIf}
      RMDir "$Win64\ue4ss\Mods"
      RMDir "$Win64\ue4ss"
      DeleteRegValue HKCU "${REGKEY}" "UE4SSByRailLink"
      DeleteRegValue HKCU "${REGKEY}" "UE4SSWin64"
    ${EndIf}
  ${EndIf}
  Delete "$DESKTOP\RailLink Map.lnk"
  RMDir /r "$SMPROGRAMS\RailLink"
  Delete "$INSTDIR\RailLink.exe"
  Delete "$INSTDIR\raillink-setup.ps1"
  Delete "$INSTDIR\rrmap.json"
  RMDir /r "$INSTDIR\public"
  RMDir /r "$INSTDIR\control"
  RMDir /r "$INSTDIR\art"
  RMDir /r "$INSTDIR\docs"
  RMDir /r "$INSTDIR\LICENSES"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegValue HKCU "${REGKEY}" "InstallDir"
  DeleteRegValue HKCU "${REGKEY}" "Version"
  DeleteRegValue HKCU "${REGKEY}" "GameDir"
  DeleteRegValue HKCU "${REGKEY}" "ModsDir"
  DeleteRegKey /ifempty HKCU "${REGKEY}"
SectionEnd

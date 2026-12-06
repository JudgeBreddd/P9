; electron-builder NSIS hooks (package.json build.nsis.include): register the daemon's per-user Scheduled Task on
; install, stop and remove it on uninstall and before an update replaces its files (release r1 R1-2).
; The workspace is the installed task's, or a new, empty %USERPROFILE%\P9; install-windows.ps1 -Workspace <folder>
; points it elsewhere. An update stops the task but keeps it, so its workspace survives (release r2 R2-6).
; The installer is a 32-bit program; with WOW64 redirection off it runs the 64-bit PowerShell a user opens. (Not the
; cause of run 39532602630's missing task: 32-bit PowerShell ran the script fine in run 39535290300; Set-Acl's module
; path was, see install-windows.ps1.) cmd's redirection keeps the script's whole output in service-install.log (nsExec's own
; capture is cut at NSIS's string limit), since a silent install shows nothing. -Node: an installed build never falls
; back to a node on PATH, which a tester's laptop does not have (arm64 job 119719813897 registered the runner's).
; -Installer: this installer, kept for a rollback to this version (AU5, install-windows.ps1).
!include x64.nsh
!include LogicLib.nsh

!macro customInstall
  ${If} ${RunningX64}
    ${DisableX64FSRedirection}
  ${EndIf}
  nsExec::ExecToLog '"$SYSDIR\cmd.exe" /C ""$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -InputFormat None -ExecutionPolicy Bypass -File "$INSTDIR\resources\daemon\scripts\install-windows.ps1" -Node "$INSTDIR\resources\daemon\node.exe" -Installer "$EXEPATH" > "$INSTDIR\service-install.log" 2>&1"'
  Pop $0
  ${If} ${RunningX64}
    ${EnableX64FSRedirection}
  ${EndIf}
  ${If} $0 != "0"
    MessageBox MB_ICONEXCLAMATION|MB_OK "P9 is installed, but its background service did not start (code $0). Details: $INSTDIR\service-install.log. Run $INSTDIR\resources\daemon\scripts\install-windows.ps1 -Workspace <folder> from PowerShell to try again." /SD IDOK
  ${EndIf}
!macroend

!macro customUnInstall
  ${If} ${RunningX64}
    ${DisableX64FSRedirection}
  ${EndIf}
  ; Stop-ScheduledTask ends only conhost.exe, the task's process; the PowerShell host and the daemon outlive it (GitHub run
  ; 39540753837). So the daemon's own node.exe is ended too; its host then exits and its Job Object ends the daemon's children.
  ; It runs from %LOCALAPPDATA%\P9\daemon\<version> (AU4, install-windows.ps1), or the install folder (v0.1.4 and before).
  ; A real uninstall also removes those copies and the launcher; an update keeps them (install-windows.ps1 keeps two).
  ; Review 3 L6: the install folder reaches PowerShell as $env:P9_INSTDIR, never inside its quoted text, so an apostrophe in
  ; it (C:\Users\O'Brien) cannot end the string and skip the stop; [ and ] in LOCALAPPDATA are escaped for -like.
  System::Call 'Kernel32::SetEnvironmentVariable(t "P9_INSTDIR", t "$INSTDIR")'
  nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -InputFormat None -Command "Stop-ScheduledTask -TaskName 'P9 Foundation' -ErrorAction SilentlyContinue; Get-CimInstance Win32_Process -Filter 'Name = ''node.exe''' | Where-Object { $$_.ExecutablePath -eq ($$env:P9_INSTDIR + '\resources\daemon\node.exe') -or $$_.ExecutablePath -like ([WildcardPattern]::Escape($$env:LOCALAPPDATA) + '\P9\daemon\*\node.exe') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $0
  ${ifNot} ${isUpdated}
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -InputFormat None -Command "Unregister-ScheduledTask -TaskName 'P9 Foundation' -Confirm:$$false -ErrorAction SilentlyContinue"`
    Pop $0
    RMDir /r "$LOCALAPPDATA\P9\daemon"
    RMDir /r "$LOCALAPPDATA\P9\launcher"
    ; The p9 command (install-windows.ps1): its folder leaves the user's PATH, read and written unexpanded as it was added.
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -InputFormat None -Command "$$b = $$env:LOCALAPPDATA + '\P9\bin'; $$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); $$p = [string]$$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $$n = @($$p -split ';' | Where-Object { $$_ -and $$_.TrimEnd('\') -ne $$b }) -join ';'; if ($$n -ne $$p) { $$k.SetValue('Path', $$n, [Microsoft.Win32.RegistryValueKind]::ExpandString); [Environment]::SetEnvironmentVariable('P9_PATH_CHANGED', '1', 'User'); [Environment]::SetEnvironmentVariable('P9_PATH_CHANGED', $$null, 'User') }"`
    Pop $0
    RMDir /r "$LOCALAPPDATA\P9\bin"
  ${endIf}
  ${If} ${RunningX64}
    ${EnableX64FSRedirection}
  ${EndIf}
!macroend

; Before an install or update replaces any file: the same stop as customUnInstall, for an older version whose uninstaller
; left its daemon running and holding files open (issue #6 B10). electron-builder runs customInit in .onInit after
; initMultiUser, so $INSTDIR is already the install folder.
!macro customInit
  ; Marks this installer's own %TEMP%\ns*.tmp ($PLUGINSDIR), so install-windows.ps1 clears only P9's leftovers (v0.1.3
  ; review finding 3). customInit runs before the template's InitPluginsDir; a second InitPluginsDir does nothing.
  InitPluginsDir
  FileOpen $0 "$PLUGINSDIR\p9-event-horizon.marker" w
  FileClose $0
  ${If} ${RunningX64}
    ${DisableX64FSRedirection}
  ${EndIf}
  ; Review 3 L6: the install folder reaches PowerShell as $env:P9_INSTDIR, never inside its quoted text, so an apostrophe in
  ; it (C:\Users\O'Brien) cannot end the string and skip the stop; [ and ] in LOCALAPPDATA are escaped for -like.
  System::Call 'Kernel32::SetEnvironmentVariable(t "P9_INSTDIR", t "$INSTDIR")'
  nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -InputFormat None -Command "Stop-ScheduledTask -TaskName 'P9 Foundation' -ErrorAction SilentlyContinue; Get-CimInstance Win32_Process -Filter 'Name = ''node.exe''' | Where-Object { $$_.ExecutablePath -eq ($$env:P9_INSTDIR + '\resources\daemon\node.exe') -or $$_.ExecutablePath -like ([WildcardPattern]::Escape($$env:LOCALAPPDATA) + '\P9\daemon\*\node.exe') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $0
  ${If} ${RunningX64}
    ${EnableX64FSRedirection}
  ${EndIf}
!macroend

param(
  [string]$Workspace,
  [string]$Settings = (Join-Path $env:APPDATA 'P9\settings.json'),
  [string]$Node,
  [string]$Server,
  [string]$Installer,
  # O6b: a second (dev) P9 beside the daily one: its own task 'P9 <unit>', its own %LOCALAPPDATA%\<unit> (runtime, conflicts,
  # ownership: ledger and lock pipe), so registering, stopping and starting it never touch the daily P9 Foundation task.
  [string]$Unit = 'p9-foundation'
)

$ErrorActionPreference = 'Stop'
# Timestamps in service-install.log, and the line a failure stopped at (a tester's log had neither, issue #6).
function Say([string]$Text) { Write-Output ((Get-Date -Format o) + ' ' + $Text) }
trap { Say ('failed at line ' + $_.InvocationInfo.ScriptLineNumber + ': ' + $_); exit 1 }
Say ('install-windows.ps1 as ' + [Security.Principal.WindowsIdentity]::GetCurrent().Name)
# Windows PowerShell started under a PowerShell 7 process (the installer run from pwsh) inherits 7's module folders,
# autoloads 7's Microsoft.PowerShell.Security and Set-Acl fails (GitHub run 39535290300). Keep only its own folders.
if ($PSVersionTable.PSEdition -eq 'Desktop') { $env:PSModulePath = (($env:PSModulePath -split ';') | Where-Object { $_ -notmatch '\\PowerShell\\' }) -join ';' }
if ($Unit -cnotmatch '^p9-[a-z-]+$') { Say ('invalid unit ' + $Unit); exit 1 }
$dev = $Unit -ne 'p9-foundation'
$taskName = if ($dev) { 'P9 ' + $Unit } else { 'P9 Foundation' }
Say ('task ' + $taskName)
function Full([string]$Value, [string]$Name) {
  if ([string]::IsNullOrWhiteSpace($Value) -or $Value.IndexOfAny([char[]]@([char]0, [char]13, [char]10, [char]34)) -ge 0) { throw "invalid-$Name" }
  return [IO.Path]::GetFullPath($Value)
}

# No -Workspace (the installer, and every update): keep the installed task's workspace, else a new %USERPROFILE%\P9
# (release r2 R2-6). Re-registering on update also gives an older task this version's settings.
$away = $false
if (-not $Workspace) {
  $installed = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($installed -and $installed.Actions[0].Arguments -match '-Payload (\S+)') {
    # A payload this cannot read (not base64, not JSON, no argv: hand-edited, cut short, a later format) falls to the
    # default folder; before, it failed every reinstall and the app's launch repair (v0.1.3 review finding 2).
    try {
      $old = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Matches[1])) | ConvertFrom-Json
      # An older task with no --workspace gave IndexOf -1, so argv[0], node.exe, became the workspace (issue #6 B7).
      $i = [Array]::IndexOf([string[]]$old.argv, '--workspace')
      if ($i -ge 0) { $Workspace = $old.argv[$i + 1] }
      # A saved folder that is not there now (an unplugged drive, a locked or offline share) failed every reinstall with
      # workspace-not-found. The task keeps it; the daemon runs on the default folder until it is back and /health says so
      # (Fable review finding 1). An explicit -Workspace that does not exist still fails below.
      if ($Workspace -and -not (Test-Path -LiteralPath $Workspace -PathType Container)) {
        Say ('saved workspace ' + $Workspace + ' is not there now; the task keeps it and the daemon uses the default ' + (Join-Path $env:USERPROFILE 'P9') + ' until it is back')
        $away = $true
      }
    } catch { Say ('task payload unreadable, so the default workspace: ' + $_); $Workspace = $null }
  }
  if (-not $Workspace) {
    $Workspace = Join-Path $env:USERPROFILE 'P9'
    New-Item -ItemType Directory -Force -Path $Workspace | Out-Null
  }
}
Say ('workspace ' + $Workspace)
$Workspace = Full $Workspace 'workspace'
$Settings = Full $Settings 'settings'
if (-not $away -and -not (Test-Path -LiteralPath $Workspace -PathType Container)) { throw 'workspace-not-found' }
# No settings file yet is fine: the daemon starts and Mission Control says settings-missing (release r1 R1-2).

$bundledNode = Join-Path $PSScriptRoot '..\node.exe'
if (-not $Node) { $Node = if (Test-Path -LiteralPath $bundledNode -PathType Leaf) { $bundledNode } else { (Get-Command node.exe -ErrorAction Stop).Source } }
if (-not $Server) { $Server = Join-Path $PSScriptRoot '..\apps\server\main.mjs' }
$Node = Full $Node 'node'
$Server = Full $Server 'server'
# The arm64 CI install (job 119704715150) registered the runner's node from PATH though node.exe was in the package.
Say ('node ' + $Node + ' (bundled ' + (Test-Path -LiteralPath $bundledNode -PathType Leaf) + '), PowerShell ' + $PSHOME +
  ', 64-bit ' + [Environment]::Is64BitProcess + ', ' + $env:PROCESSOR_ARCHITECTURE)
if (-not (Test-Path -LiteralPath $Node -PathType Leaf)) {
  $dir = Split-Path $Node
  Say ('in ' + $dir + ': ' + ((Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ' ' + $_.Length }) -join ', '))
  throw 'node-not-found'
}
if (-not (Test-Path -LiteralPath $Server -PathType Leaf)) { throw 'server-not-found' }

$root = Join-Path $env:LOCALAPPDATA $(if ($dev) { $Unit } else { 'P9' })
$state = Join-Path $root 'runtime'
$recovery = Join-Path $root 'conflicts'
New-Item -ItemType Directory -Force -Path $root, $state, $recovery | Out-Null
# Owner-only, through icacls (the pattern in apps/desktop/editor-host.mjs). Set-Acl threw PrivilegeNotHeldException
# (SeSecurityPrivilege) for a standard user installing over an earlier install, so no task was re-registered and
# v0.1.1's visible task kept running (issue #6 item 4). Why Set-Acl wanted that privilege there is not proven.
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls.exe $root /reset /q | Out-Null
if ($LASTEXITCODE -ne 0) { throw ('icacls-failed reset ' + $LASTEXITCODE) }
& icacls.exe $root /inheritance:r /grant:r ('*' + $sid + ':(OI)(CI)F') /q | Out-Null
if ($LASTEXITCODE -ne 0) { throw ('icacls-failed grant ' + $LASTEXITCODE) }
Say ('owner-only ' + $root)

$hostScript = Full (Join-Path $PSScriptRoot 'windows-host.ps1') 'host'
if (-not (Test-Path -LiteralPath $hostScript -PathType Leaf)) { throw 'host-not-found' }
$hostArguments = @('-Mode', 'Daemon')

# Every caller (the installer, the app's repair, Setup's Change the folder, a hand run) stops the running daemon here, as
# installer.nsh customInit does: Register -Force leaves it running, and Start-ScheduledTask on a running task is refused
# (v0.1.3 review finding 1). Stop-ScheduledTask ends only conhost.exe, so the bundled node.exe is ended too; its host exits.
# It runs from daemon\<version> now (below), or from the install folder (v0.1.4 and before).
# ponytail: a daemon on a node from PATH (a source run) is not ended, so it keeps the lock and the new one exits.
Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
$bundled = Full $bundledNode 'node'
$daemons = Join-Path $root 'daemon'
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { (-not $dev -and $_.ExecutablePath -eq $bundled) -or $_.ExecutablePath -like ($daemons + '\*\node.exe') } | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Wait-Process -Id $_.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
  Say ('stopped the daemon ' + $_.ProcessId) }

# AU4: the installed app's daemon runs from a copy in daemon\<version>, through the fixed launcher\p9-launch.ps1, which
# starts the version daemon\current names. An update then replaces no file the daemon holds, and the version before
# stays for a rollback: only current and the one it replaced are kept. A source run (node from PATH) runs as before.
if ($Node -eq $bundled) {
  $source = Split-Path $bundled
  $version = (Get-Content -LiteralPath (Join-Path $source 'package.json') -Raw | ConvertFrom-Json).version
  if ($version -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') { throw 'version-unreadable' }
  $target = Join-Path $daemons $version
  # .complete is written last: a copy cut short is made again.
  if (-not (Test-Path -LiteralPath (Join-Path $target '.complete') -PathType Leaf)) {
    Remove-Item -LiteralPath ($target + '.tmp'), $target -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $daemons | Out-Null
    Copy-Item -LiteralPath $source -Destination ($target + '.tmp') -Recurse
    New-Item -ItemType File -Path (Join-Path ($target + '.tmp') '.complete') | Out-Null
    Rename-Item -LiteralPath ($target + '.tmp') -NewName $version
    Say ('copied the daemon to ' + $target)
  }
  $launcher = Join-Path $root 'launcher\p9-launch.ps1'
  New-Item -ItemType Directory -Force -Path (Split-Path $launcher) | Out-Null
  # AU5: only the first install writes the launcher itself. After that this version's goes to p9-launch.ps1.next, which
  # the app renames over it after a healthy start (apps/desktop/rollback.mjs), so a broken update cannot break it.
  $launcherCopy = if (Test-Path -LiteralPath $launcher -PathType Leaf) { $launcher + '.next' } else { $launcher }
  Copy-Item -LiteralPath (Join-Path $target 'scripts\launcher\p9-launch.ps1') -Destination $launcherCopy -Force
  $current = Join-Path $daemons 'current'
  $previous = if (Test-Path -LiteralPath $current -PathType Leaf) { [IO.File]::ReadAllText($current).Trim() } else { '' }
  [IO.File]::WriteAllText($current, $version)
  # AU5: the installer that installed this version (installer.nsh passes $EXEPATH) is kept as installers\<version>.exe,
  # with the one before it, for a rollback (p9-launch.ps1 -Rollback). Not kept costs the rollback a download, nothing more.
  if ($Installer) {
    try {
      $installers = Join-Path $root 'installers'
      $keep = Join-Path $installers ($version + '.exe')
      New-Item -ItemType Directory -Force -Path $installers | Out-Null
      if ((Full $Installer 'installer') -ne $keep) {
        Copy-Item -LiteralPath $Installer -Destination ($keep + '.tmp') -Force
        Move-Item -LiteralPath ($keep + '.tmp') -Destination $keep -Force
        Say ('kept the installer as ' + $keep)
      }
      if ($previous -ne $version) {
        Get-ChildItem -LiteralPath $installers -File | Where-Object { $_.Name -ne ($version + '.exe') -and $_.Name -ne ($previous + '.exe') } | ForEach-Object {
          Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue; Say ('removed ' + $_.FullName) }
      }
    } catch { Say ('the installer was not kept: ' + $_) }
  }
  # Only when current changes: a second install of the same version keeps the one before it.
  if ($previous -ne $version) {
    Get-ChildItem -LiteralPath $daemons -Directory | Where-Object { $_.Name -ne $version -and $_.Name -ne $previous } | ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue; Say ('removed ' + $_.FullName) }
  }
  Say ('daemon ' + $version + ', before it ' + $(if ($previous) { $previous } else { 'none' }))
  # p9 on PATH (p9 doctor, scripts/doctor.mjs): bin\p9.cmd runs the version daemon\current names with its own node, so an
  # update writes the same file. Its folder goes on the user's PATH once (new terminals see it); the uninstall
  # (installer.nsh) takes both away. A dev unit's install leaves them to the daily one.
  if (-not $dev) {
    try {
      $bin = Join-Path $root 'bin'
      # P9_APP: the daemon copy has no Electron, so plain p9, p9 edit and p9 diff open the installed app (scripts/p9.mjs).
      # This script is resources\daemon\scripts; the exe is beside resources, the same folder every update.
      $exe = Full (Join-Path $PSScriptRoot '..\..\..\p9-event-horizon.exe') 'app'
      New-Item -ItemType Directory -Force -Path $bin | Out-Null
      [IO.File]::WriteAllText((Join-Path $bin 'p9.cmd'), ("@echo off`r`nrem Written by P9's installer: p9 doctor and P9's other commands. P9's uninstall removes it.`r`n" +
        "setlocal`r`nset `"s=%LOCALAPPDATA%\P9`"`r`nset /p v=<`"%s%\daemon\current`"`r`nset `"P9_APP=" + $exe + "`"`r`n`"%s%\daemon\%v%\node.exe`" `"%s%\daemon\%v%\scripts\p9.mjs`" %*`r`n"))
      # Read and written unexpanded, so a %USERPROFILE% entry stays one; an entry already there is not added again.
      $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
      $path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if (@($path -split ';' | ForEach-Object { $_.TrimEnd('\') }) -notcontains $bin) {
        $key.SetValue('Path', ((@($path -split ';' | Where-Object { $_ }) + $bin) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
        # Tells Explorer the user's environment changed, so a new terminal has the folder.
        [Environment]::SetEnvironmentVariable('P9_PATH_CHANGED', '1', 'User'); [Environment]::SetEnvironmentVariable('P9_PATH_CHANGED', $null, 'User')
        Say ('added ' + $bin + ' to the PATH')
      }
      $key.Close()
    } catch { Say ('the p9 command was not added: ' + $_) }
  }
  $Node = Join-Path $target 'node.exe'
  $Server = Join-Path $target 'apps\server\main.mjs'
  $hostScript = $launcher
  $hostArguments = @()
}
$allow = @('HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'COLORTERM', 'TMPDIR',
  'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramData')
$environment = @{}
Get-ChildItem Env: | Where-Object { $allow -icontains $_.Name } | ForEach-Object { $environment[$_.Name] = $_.Value }
$argv = @($Node, $Server, '--workspace', $Workspace, '--state', $state, '--recovery', $recovery, '--settings', $Settings)
# O6b: a dev unit's ledger and lock pipe are its own root's; the daily task's argv stays as it was.
if ($dev) { $argv += @('--ownership', $root) }
$payloadJson = @{ argv = $argv; env = $environment } | ConvertTo-Json -Compress -Depth 4
$payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($payloadJson))
# The daemon's output goes to daemon.log, which inherits the root's owner-only ACL; teh doctor reads it (issue #6 B4).
$log = Full (Join-Path $root 'daemon.log') 'log'
$arguments = (@('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $hostScript + '"')) +
  $hostArguments + @('-Log', ('"' + $log + '"'), '-Payload', $payload)) -join ' '
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
# conhost --headless: the host gets a console with no window. Plain powershell.exe opened one at every logon, and closing it
# killed the daemon (GitHub issue #4; on Windows 11, Terminal ignores -WindowStyle Hidden).
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ('--headless powershell.exe ' + $arguments)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $taskSettings -Force | Out-Null
Say 'task registered'
Start-ScheduledTask -TaskName $taskName
Say 'task started'
# Each install leaves an ns*.tmp folder in %TEMP% when its files stay locked (the leftover in a tester's %TEMP%, issue #6 B6).
# Only P9's own: older than an hour and holding the marker P9's installer writes there (installer.nsh customInit). Any
# electron-builder installer holds app-64.7z, so another app's, left open on a page for an hour, lost its files (v0.1.3
# review finding 3). ponytail: a P9 installer itself left open over an hour while the app repairs the task loses its folder.
Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter 'ns*.tmp' -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddHours(-1) -and (Test-Path -LiteralPath (Join-Path $_.FullName 'p9-event-horizon.marker') -PathType Leaf) } |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue; Say ('removed ' + $_.FullName) }
# ponytail: started, not proven answering (release r2 R2-8); the app shows daemon-unreachable if it never comes up.
Write-Output 'P9_WINDOWS_TASK_INSTALLED'

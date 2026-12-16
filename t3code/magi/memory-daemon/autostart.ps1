# Registers (or with -Remove, unregisters) the memory daemon as a per-user logon task.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$name = 'MagiMemoryDaemon'
if ($Remove) {
  Stop-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  return
}
$python = $env:MAGI_PYTHONW
if (-not $python) {
  $python = 'C:\MAGI\env\python\venv-latest\Scripts\pythonw.exe'
  if (-not (Test-Path -LiteralPath $python)) {
    $python = 'G:\マイドライブ\Library\env\python\venv-latest\Scripts\pythonw.exe'
  }
}
$log = Join-Path $env:LOCALAPPDATA 'MAGI\memory-daemon.stderr.log'
$script = Join-Path $PSScriptRoot 'memory_daemon.py'
if (-not (Test-Path -LiteralPath $python)) { throw "Python not found: $python" }
$action = New-ScheduledTaskAction -Execute $python -Argument "-B `"$script`" run --stderr-log `"$log`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 5) `
  -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
  -Description 'MAGI memory daemon (no LLM, no network)' -Force | Out-Null
Start-ScheduledTask -TaskName $name
Get-ScheduledTask -TaskName $name | Select-Object TaskName, State

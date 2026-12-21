[CmdletBinding()]
param(
  [string] $Editor = 'D:\unity\6000.6.12f1\Editor\Unity.exe',
  [string] $NodeRuntime,
  [switch] $Rebuild,
  [switch] $Live,
  [switch] $ShowWindow,
  [ValidateSet('observe','help','hold','live-idle')][string[]] $Modes = @('observe','help','hold'),
  [string] $Output = (Join-Path $PSScriptRoot 'build\Windows')
)
$ErrorActionPreference = 'Stop'
$player = Join-Path $Output 'Tidewatch.exe'
if ($Rebuild -or !(Test-Path -LiteralPath $player)) {
  & (Join-Path $PSScriptRoot 'build.ps1') -Editor $Editor -Output $Output -NodeRuntime $NodeRuntime
}
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$root = Join-Path $PSScriptRoot "build\runs\$stamp"
$beforeTour = $env:TIDEWATCH_TOUR
$beforeShots = $env:TIDEWATCH_SHOTS
try {
  $cases = @($Modes)
  if ($Live) { $cases += 'live' }
  foreach ($mode in $cases) {
    $folder = (New-Item -ItemType Directory -Force -Path (Join-Path $root $mode)).FullName
    $env:TIDEWATCH_TOUR = if ($mode -eq 'live-idle') { 'observe' } else { $mode }
    $env:TIDEWATCH_SHOTS = $folder
    $log = Join-Path $folder 'Player.log'
    $arguments = @('-screen-fullscreen','0','-screen-width','1440','-screen-height','900','-logFile',('"{0}"' -f $log))
    if ($mode -notin @('live','live-idle')) { $arguments += '-offline' }
    Write-Output "Testing $mode in $folder"
    $style = if ($ShowWindow) { 'Normal' } else { 'Hidden' }
    $p = Start-Process -FilePath $player -WorkingDirectory $Output -ArgumentList $arguments -WindowStyle $style -PassThru
    if (!$p.WaitForExit(140000)) {
      $p.Kill()
      throw "Player did not exit. See $log"
    }
    $trace = Join-Path $folder 'trace.txt'
    if ($p.ExitCode -ne 0 -or !(Test-Path -LiteralPath $trace) -or
        (Select-String -LiteralPath $log -Pattern 'Exception|Shader error|Crash!!!|Unable to load font face|No Font Asset' -Quiet) -or
        !(Select-String -LiteralPath $trace -SimpleMatch 'tour complete' -Quiet) -or
        !(Select-String -LiteralPath $trace -SimpleMatch 'Outcome OK' -Quiet)) {
      Get-Content -LiteralPath $log -Tail 30
      throw "Player check failed. See $folder"
    }
    $record = (Get-Content -LiteralPath $trace -Encoding UTF8 | Where-Object { $_.StartsWith('07-ferry  ') } | Select-Object -Last 1).Substring(10) | ConvertFrom-Json
    if ((Get-Item -LiteralPath (Join-Path $folder '05-island.png')).Length -lt 50000) { throw "Empty capture in $folder" }
    if ($ShowWindow -and !(Select-String -LiteralPath $trace -Pattern 'frame 08-journal .* repaints [1-9]' -Quiet)) { throw 'No HUD was painted' }
    if ($record.habits -lt 1) { throw 'No habit receipt' }
    if ($mode -eq 'live-idle' -and ($record.applied -lt 1 -or $record.meetings -lt 1 -or $record.model -ne 'live')) { throw 'No live autonomous decision' }
    if ($mode -in @('observe','live-idle') -and ($record.bodies[0].x -ne 0 -or [Math]::Abs($record.bodies[0].z + 1.8) -gt 0.01)) { throw 'Idle player moved' }
    if ($mode -eq 'live' -and ($record.spoken -lt 2 -or $record.ok -lt 2 -or !(Test-Path (Join-Path $folder '04-answer.png')))) { throw 'No confirmed live dialogue' }
    Write-Output ($record | Select-Object time,habits,meetings,calls,applied,ok,spoken,failed,cancelled,discarded,ships,missed,shipped | ConvertTo-Json -Compress)
  }
} finally {
  $env:TIDEWATCH_TOUR = $beforeTour
  $env:TIDEWATCH_SHOTS = $beforeShots
}

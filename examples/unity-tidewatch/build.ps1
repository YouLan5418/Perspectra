[CmdletBinding()]
param(
  [string] $Editor = 'D:\unity\6000.6.12f1\Editor\Unity.exe',
  [string] $NodeRuntime,
  [string] $Output = (Join-Path $PSScriptRoot 'build\Windows')
)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'UnityProject')).Path
$path = (New-Item -ItemType Directory -Path $Output -Force).FullName
$log = Join-Path (Split-Path $path -Parent) 'build.log'
$previous = $env:TIDEWATCH_BUILD
try {
  node (Join-Path $PSScriptRoot 'bundle.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Host bundle failed' }
  node --disable-warning=ExperimentalWarning (Join-Path $project 'Assets\StreamingAssets\Tidewatch\host.mjs') --smoke
  if ($LASTEXITCODE -ne 0) { throw 'Host smoke check failed' }
  $env:TIDEWATCH_BUILD = Join-Path $path 'Tidewatch.exe'
  $arguments = @('-batchmode','-nographics','-quit','-projectPath',('"{0}"' -f $project),
    '-executeMethod','TidewatchBuild.Build','-logFile',('"{0}"' -f $log))
  $result = Start-Process -FilePath $Editor -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
  if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $env:TIDEWATCH_BUILD) -or
    !(Select-String -LiteralPath $log -SimpleMatch 'TIDEWATCH_BUILD_OK' -Quiet)) {
    Get-Content -LiteralPath $log -Tail 30
    throw "Unity player build failed. See $log"
  }
  if ($NodeRuntime) {
    $runtime = New-Item -ItemType Directory -Force -Path (Join-Path $path 'runtime')
    $node = Get-Item -LiteralPath (Join-Path $NodeRuntime 'node.exe')
    $license = Get-Item -LiteralPath (Join-Path $NodeRuntime 'NODE-LICENSE.txt')
    if ($node.VersionInfo.FileMajorPart -ne 24) { throw 'Use Node.js 24 x64' }
    Copy-Item -LiteralPath $node.FullName,$license.FullName -Destination $runtime.FullName -Force
  }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\LICENSE') -Destination (Join-Path $path 'PERSPECTRA-LICENSE.txt') -Force
  $bundled = Join-Path $path 'runtime\node.exe'
  if (Test-Path -LiteralPath $bundled) {
    & $bundled --disable-warning=ExperimentalWarning (Join-Path $path 'Tidewatch_Data\StreamingAssets\Tidewatch\host.mjs') --smoke
    if ($LASTEXITCODE -ne 0) { throw 'Packaged host smoke check failed' }
  }
  Write-Output $env:TIDEWATCH_BUILD
} finally {
  $env:TIDEWATCH_BUILD = $previous
}

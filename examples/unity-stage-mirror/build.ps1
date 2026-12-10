[CmdletBinding()]
param([Parameter(Mandatory = $true)] [string] $Editor)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'UnityProject')).Path
$output = Join-Path $env:TEMP 'PerspectraUnityStageMirror'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$log = Join-Path $output 'build.log'
$previous = $env:PERSPECTRA_STAGE_MIRROR_BUILD
try {
  $env:PERSPECTRA_STAGE_MIRROR_BUILD = Join-Path $output 'UnityStageMirror.exe'
  $args = @('-batchmode','-nographics','-quit','-projectPath',('"{0}"' -f $project),
    '-executeMethod','MirrorBuild.Build','-logFile',('"{0}"' -f $log))
  $result = Start-Process -FilePath $Editor -ArgumentList $args -WindowStyle Hidden -Wait -PassThru
  if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $env:PERSPECTRA_STAGE_MIRROR_BUILD) -or
      !(Select-String -LiteralPath $log -SimpleMatch 'PERSPECTRA_STAGE_MIRROR_BUILD_OK' -Quiet)) {
    throw "Unity stage mirror build failed. See $log"
  }
  Write-Output $env:PERSPECTRA_STAGE_MIRROR_BUILD
} finally {
  $env:PERSPECTRA_STAGE_MIRROR_BUILD = $previous
}

[CmdletBinding()]
param(
  [string] $Editor = 'D:\unity\6000.6.12f1\Editor\Unity.exe'
)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'UnityProject')).Path
$output = Join-Path $env:TEMP 'PerspectraUnityBridgeLab'
New-Item -ItemType Directory -Force -Path $output | Out-Null
$log = Join-Path $output 'build.log'
$previous = $env:PERSPECTRA_UNITY_LAB_BUILD
try {
  $env:PERSPECTRA_UNITY_LAB_BUILD = Join-Path $output 'UnityBridgeLab.exe'
  $arguments = @('-batchmode', '-nographics', '-quit', '-projectPath', ('"{0}"' -f $project),
    '-executeMethod', 'LabBuild.Build', '-logFile', ('"{0}"' -f $log))
  $result = Start-Process -FilePath $Editor -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
  if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $env:PERSPECTRA_UNITY_LAB_BUILD) -or
    !(Select-String -LiteralPath $log -SimpleMatch 'PERSPECTRA_UNITY_LAB_BUILD_OK' -Quiet)) {
    throw "Unity player build failed. See $log"
  }
  Write-Output $env:PERSPECTRA_UNITY_LAB_BUILD
} finally {
  $env:PERSPECTRA_UNITY_LAB_BUILD = $previous
}

[CmdletBinding()]
param([Parameter(Mandatory = $true)] [string] $Editor, [string] $OutputDirectory)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'UnityProject')).Path
$output = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $env:TEMP 'PerspectraUnityCarrierBridge' }
New-Item -ItemType Directory -Force -Path $output | Out-Null
$log = Join-Path $output 'build.log'
# Use the Newtonsoft.Json net472 library shipped in the local Unity Editor.
$editorDir = Split-Path -Parent (Resolve-Path -LiteralPath $Editor).Path
$dll = Get-ChildItem -LiteralPath (Join-Path $editorDir 'Data/DotNetSdk/sdk') -Directory |
  Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'Containers/tasks/net472/Newtonsoft.Json.dll' } |
  Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$dll) { throw 'Unity Editor bundled net472 Newtonsoft.Json.dll not found' }
Copy-Item -LiteralPath $dll -Destination (Join-Path $project 'Assets/Newtonsoft.Json.dll') -Force
$previous = $env:PERSPECTRA_CARRIER_BUILD
try {
  $env:PERSPECTRA_CARRIER_BUILD = Join-Path $output 'UnityCarrierBridge.exe'
  $args = @('-batchmode','-nographics','-quit','-projectPath',('"{0}"' -f $project),
    '-executeMethod','CarrierBuild.Build','-logFile',('"{0}"' -f $log))
  $result = Start-Process -FilePath $Editor -ArgumentList $args -WindowStyle Hidden -Wait -PassThru
  if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $env:PERSPECTRA_CARRIER_BUILD) -or
      !(Select-String -LiteralPath $log -SimpleMatch 'PERSPECTRA_CARRIER_BUILD_OK' -Quiet)) {
    throw "Unity carrier bridge build failed. See $log"
  }
  Write-Output $env:PERSPECTRA_CARRIER_BUILD
} finally {
  $env:PERSPECTRA_CARRIER_BUILD = $previous
}

# Windows bootstrap behind setup.cmd: puts the pinned Node into tools\node when there is no Node 22+ there, then runs
# tool\setup\setup.js (the same steps as ./setup in Git Bash).
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Pins = @{}
foreach ($Line in Get-Content (Join-Path $Root 'tool\setup\pins.txt')) {
  $Parts = @($Line.Trim() -split '\s+')
  if ($Parts.Count -ge 2 -and -not $Parts[0].StartsWith('#')) { $Pins[$Parts[0]] = @($Parts[1..($Parts.Count - 1)]) }
}

function Find-Node {
  foreach ($Candidate in @('tools\node\node.exe', 'tools\node\bin\node.exe')) {
    $Path = Join-Path $Root $Candidate
    if (Test-Path $Path) {
      & $Path -e "process.exit(+process.versions.node.split('.')[0] >= 22 ? 0 : 1)"
      if ($LASTEXITCODE -eq 0) { return $Path }
    }
  }
  return $null
}

$Node = Find-Node
if (-not $Node) {
  $Version = $Pins['version'][0]; $File = $Pins['win-x64'][0]; $Sum = $Pins['win-x64'][1]
  $Downloads = Join-Path $Root 'tools\.download'
  New-Item -ItemType Directory -Force -Path $Downloads | Out-Null
  $Zip = Join-Path $Downloads $File
  Write-Host "setup: downloading Node $Version ($File)..."
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'
  Invoke-WebRequest -Uri "https://nodejs.org/dist/v$Version/$File" -OutFile "$Zip.part" -UseBasicParsing
  if ((Get-FileHash "$Zip.part" -Algorithm SHA256).Hash.ToLower() -ne $Sum) { Remove-Item "$Zip.part"; throw "checksum mismatch for $File" }
  Move-Item -Force "$Zip.part" $Zip
  $Unpack = Join-Path $Downloads 'unpack'
  if (Test-Path $Unpack) { Remove-Item -Recurse -Force $Unpack }
  New-Item -ItemType Directory -Force -Path $Unpack | Out-Null
  & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $Zip -C $Unpack
  if ($LASTEXITCODE -ne 0) { throw "could not unpack $File" }
  $NodeHome = Join-Path $Root 'tools\node'
  if (Test-Path $NodeHome) { Rename-Item $NodeHome ('node.old-' + (Get-Date -Format 'yyyyMMddHHmmss')) }
  Move-Item (Join-Path $Unpack "node-v$Version-win-x64") $NodeHome
  Remove-Item -Recurse -Force $Unpack, $Zip
  $Node = Find-Node
  if (-not $Node) { throw 'Node did not install into tools\node' }
}
& $Node (Join-Path $Root 'tool\setup\setup.js') @args
exit $LASTEXITCODE

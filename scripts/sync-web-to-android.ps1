$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$SourceDir = Join-Path $RepoRoot 'ui\dist'
$TargetDir = Join-Path $RepoRoot 'android\app\src\main\assets\web'
$IndexPath = Join-Path $SourceDir 'index.html'

if (-not (Test-Path -LiteralPath $IndexPath -PathType Leaf)) {
    throw "Built Web UI not found at $IndexPath. Run 'cd ui\web; npm run build' first."
}

if (Test-Path -LiteralPath $TargetDir) {
    Remove-Item -LiteralPath $TargetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

Copy-Item -Path (Join-Path $SourceDir '*') -Destination $TargetDir -Recurse -Force

$Files = Get-ChildItem -LiteralPath $TargetDir -Recurse -File
$TotalBytes = ($Files | Measure-Object -Property Length -Sum).Sum
Write-Host ("Synced {0} files ({1} bytes) from ui/dist to android/app/src/main/assets/web" -f $Files.Count, $TotalBytes)

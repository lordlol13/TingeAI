<#
.SYNOPSIS
    Automated quality, security invariant, and Web UI checks for TingeAI (Argon) on Windows.
.DESCRIPTION
    PowerShell equivalent of scripts/checks.sh. Automatically activates
    .toolchain\env.bat if present (handling non-ASCII Windows workspace paths)
    and executes all 7 checks:
      1. cargo test --workspace
      2. cargo test --workspace --features experimental
      3. cargo clippy --workspace --all-targets -- -D warnings
      4. cargo clippy --workspace --all-targets --features experimental -- -D warnings
      5. cargo run --bin llm_bench & argon_wallet_server --check
      6. Web UI JS syntax (node --check ui/*.js) and zero-XSS DOM sink check
      7. Static security invariants (I-01..I-12) and config/*.json sync check
.PARAMETER WithLlm
    Include default `llm` (llama-cpp-2) feature instead of `--no-default-features`.
#>
[CmdletBinding()]
param(
    [switch]$WithLlm
)

$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ToolchainEnv = Join-Path $RepoRoot '.toolchain\env.bat'
$UseToolchainEnv = Test-Path -LiteralPath $ToolchainEnv
$FeatureFlag = if ($WithLlm) { '' } else { '--no-default-features' }

$TingeToolsRoot = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'tingeai-tools' } else { '' }
$TingeGcc = if ($TingeToolsRoot) { Join-Path $TingeToolsRoot 'winlibs\mingw64\bin\x86_64-w64-mingw32-gcc.exe' } else { '' }
$UseTingeTools = (-not $UseToolchainEnv) -and $TingeGcc -and (Test-Path -LiteralPath $TingeGcc -PathType Leaf)

function Invoke-RustCmd {
    param([Parameter(Mandatory = $true)][string]$CommandLine)

    Push-Location -LiteralPath $RepoRoot
    try {
        if ($UseToolchainEnv) {
            & cmd.exe /c "call .toolchain\env.bat && $CommandLine"
        } elseif ($UseTingeTools) {
            $mingwBin = Join-Path $TingeToolsRoot 'winlibs\mingw64\bin'
            $perlBin = Join-Path $TingeToolsRoot 'perl\perl\bin'
            $cmakeBin = Join-Path $TingeToolsRoot 'cmake\cmake-4.4.5-windows_x86_64\bin'
            $opensslDir = Join-Path $TingeToolsRoot 'openssl-mingw64'
            $envPrefix = @(
                "set `"PATH=$mingwBin;$perlBin;$cmakeBin;%PATH%`"",
                "set `"CC_x86_64_pc_windows_gnu=$TingeGcc`"",
                "set `"X86_64_PC_WINDOWS_GNU_OPENSSL_DIR=$opensslDir`"",
                "set `"X86_64_PC_WINDOWS_GNU_OPENSSL_NO_VENDOR=1`"",
                "set `"X86_64_PC_WINDOWS_GNU_OPENSSL_STATIC=1`""
            ) -join ' && '
            & cmd.exe /c "$envPrefix && $CommandLine"
        } else {
            & cmd.exe /c $CommandLine
        }
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed with exit code ${LASTEXITCODE}: $CommandLine"
        }
    } finally {
        Pop-Location
    }
}

$flagSuffix = if ($FeatureFlag) { " $FeatureFlag" } else { '' }

Write-Host "==> [1/7] Running cargo test --workspace$flagSuffix..."
Invoke-RustCmd "cargo test --workspace$flagSuffix"

Write-Host "==> [2/7] Running cargo test --workspace$flagSuffix --features experimental..."
Invoke-RustCmd "cargo test --workspace$flagSuffix --features experimental"

Write-Host "==> [3/7] Running cargo clippy --workspace --all-targets$flagSuffix -- -D warnings..."
Invoke-RustCmd "cargo clippy --workspace --all-targets$flagSuffix -- -D warnings"

Write-Host "==> [4/7] Running cargo clippy --workspace --all-targets$flagSuffix --features experimental -- -D warnings..."
Invoke-RustCmd "cargo clippy --workspace --all-targets$flagSuffix --features experimental -- -D warnings"

Write-Host "==> [5/7] Running llm_bench and argon_wallet_server --check..."
Invoke-RustCmd "cargo run --quiet$flagSuffix --bin llm_bench"
Invoke-RustCmd "cargo run --quiet$flagSuffix --bin argon_wallet_server -- --check"

Write-Host "==> [6/7] Checking Web UI scripts (JS syntax & zero-XSS DOM sinks)..."
$uiDir = Join-Path $RepoRoot 'ui'
$uiJsFiles = Get-ChildItem -LiteralPath $uiDir -Filter '*.js' -File | Sort-Object Name
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
foreach ($jsFile in $uiJsFiles) {
    if ($nodeCmd) {
        & $nodeCmd.Source --check $jsFile.FullName
        if ($LASTEXITCODE -ne 0) {
            Write-Error "FAIL [Web UI]: Syntax error in $($jsFile.Name)"
            exit 1
        }
    }
    $xssMatches = Select-String -LiteralPath $jsFile.FullName -Pattern '(\.\s*(innerHTML|outerHTML|insertAdjacentHTML)\b|\[\s*[''"](innerHTML|outerHTML|insertAdjacentHTML)[''"]\s*\])' -CaseSensitive
    if ($xssMatches) {
        Write-Error "FAIL [Web XSS]: Unsafe HTML sink found in ui/$($jsFile.Name)"
        exit 1
    }
}
if (-not $nodeCmd) {
    Write-Warning "NOTE: node not found in PATH; skipped JS syntax check (zero-XSS sink check ran)."
}

$webSrcDir = Join-Path $RepoRoot 'ui\web\src'
if (Test-Path -LiteralPath $webSrcDir -PathType Container) {
    $webFiles = Get-ChildItem -LiteralPath $webSrcDir -Recurse -File -Include *.ts,*.tsx
    foreach ($wf in $webFiles) {
        $webXssMatches = Select-String -LiteralPath $wf.FullName -Pattern '(\.\s*(innerHTML|outerHTML|insertAdjacentHTML)\b|\[\s*[''"](innerHTML|outerHTML|insertAdjacentHTML)[''"]\s*\]|\bdangerouslySetInnerHTML\b)' -CaseSensitive
        if ($webXssMatches) {
            Write-Error "FAIL [Web XSS]: Unsafe HTML sink found in $($wf.FullName)"
            exit 1
        }
    }
}
$webDir = Join-Path $RepoRoot 'ui\web'
$webNodeModules = Join-Path $webDir 'node_modules'
if ((Test-Path -LiteralPath $webNodeModules -PathType Container) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    Push-Location -LiteralPath $webDir
    try {
        npm run lint
        if ($LASTEXITCODE -ne 0) { throw "ui/web lint failed" }
        npm test
        if ($LASTEXITCODE -ne 0) { throw "ui/web tests failed" }
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "ui/web build failed" }
    } finally {
        Pop-Location
    }
}

Write-Host "==> [7/7] Checking static invariants (I-01..I-12) and config sync..."

$legacyBinding = Join-Path $RepoRoot 'bindings\kotlin\uniffi\argon_core\argon_core.kt'
if (Test-Path -LiteralPath $legacyBinding) {
    Write-Error "FAIL [Bindings Hygiene]: Duplicate UniFFI binding found at $legacyBinding (canonical path is android/app/src/main/java/uniffi/argon_core/argon_core.kt)"
    exit 1
}
$binding = Join-Path $RepoRoot 'android\app\src\main\java\uniffi\argon_core\argon_core.kt'
if (-not (Test-Path -LiteralPath $binding)) {
    Write-Error "FAIL [F0.6]: Missing canonical UniFFI binding $binding"
    exit 1
}
$match = Select-String -LiteralPath $binding -Pattern 'Invest|SavingsGoal|scanBill' -CaseSensitive
if ($match) {
    Write-Error "FAIL [F0.6]: Experimental symbols leaked into $binding"
    exit 1
}

$cratesDir = Join-Path $RepoRoot 'crates'
$recurringMatches = Get-ChildItem -LiteralPath $cratesDir -Recurse -File |
    Select-String -Pattern 'RecurringAuto' -CaseSensitive
if ($recurringMatches) {
    Write-Error "FAIL [I-01/F0.12]: RecurringAuto found in crates/"
    exit 1
}

$manifestPath = Join-Path $RepoRoot 'android\app\src\main\AndroidManifest.xml'
$permMatches = Select-String -LiteralPath $manifestPath -Pattern 'READ_SMS|READ_CONTACTS' -CaseSensitive
if ($permMatches) {
    Write-Error "FAIL [F1.5]: Forbidden permissions READ_SMS/READ_CONTACTS found in AndroidManifest.xml"
    exit 1
}

$notifDir = Join-Path $RepoRoot 'android\app\src\main\java\uz\tingeai\argon\notifications'
if (Test-Path -LiteralPath $notifDir) {
    $llmInNotif = Get-ChildItem -LiteralPath $notifDir -Recurse -File |
        Select-String -Pattern 'llm_load|llmLoad' -CaseSensitive
    if ($llmInNotif) {
        Write-Error "FAIL [I-06]: llm_load/llmLoad referenced in NotificationListenerService package"
        exit 1
    }
}

$assetConfigDir = Join-Path $RepoRoot 'android\app\src\main\assets\config'
$rootConfigDir = Join-Path $RepoRoot 'config'
$assetConfigs = Get-ChildItem -LiteralPath $assetConfigDir -Filter '*.json' -File
foreach ($assetCfg in $assetConfigs) {
    $rootCfgPath = Join-Path $rootConfigDir $assetCfg.Name
    if (-not (Test-Path -LiteralPath $rootCfgPath)) {
        Write-Error "FAIL [Config Sync]: Missing $rootCfgPath matching $($assetCfg.FullName)"
        exit 1
    }
    $rootText = (Get-Content -LiteralPath $rootCfgPath -Raw -Encoding UTF8) -replace "`r`n", "`n"
    $assetText = (Get-Content -LiteralPath $assetCfg.FullName -Raw -Encoding UTF8) -replace "`r`n", "`n"
    if ($rootText -ne $assetText) {
        Write-Error "FAIL [Config Sync]: Drift detected between config/$($assetCfg.Name) and android/app/src/main/assets/config/$($assetCfg.Name)"
        exit 1
    }
}

Write-Host "==> ALL CHECKS PASSED SUCCESSFULLY."

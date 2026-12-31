# Windows Tauri/WebView2 acceptance, independent of the daily development build.
param([switch]$Manual, [switch]$Privacy, [switch]$Passages)
$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$suiteDirectory = if ($Privacy) { 'm29-private-native' } elseif ($Passages) { 'passages-native' } else { 'reusable-tests' }
$root = Join-Path (Join-Path $workspace '.local') $suiteDirectory
$identifier = if ($Privacy) { 'com.thoughtrail.development.reusabletests.privacy' } elseif ($Passages) { 'com.thoughtrail.development.reusabletests.passages' } else { 'com.thoughtrail.development.reusabletests' }
$target = Join-Path $root 'cargo-output'
$exe = Join-Path $target 'debug/thoughtrail.exe'
$mutexName = if ($Privacy) { 'Local\ThoughtRailPrivateAcceptance' } else { 'Local\ThoughtRailReusableAcceptance' }
$mutex = [Threading.Mutex]::new($false, $mutexName)
$previousConfig = $env:TAURI_CONFIG
$previousLanguage = $env:VITE_LANGUAGE
$env:VITE_LANGUAGE = 'zh-Hans'
$previousBuildDir = $env:CARGO_BUILD_BUILD_DIR
$ownsMutex = $false

Push-Location -LiteralPath $workspace
try {
    try { $ownsMutex = $mutex.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw 'A ThoughtRail reusable test is already running.' }
    # A failed previous run may have left its own process open. Leave it for inspection.
    if (Get-Process -Name 'thoughtrail' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $exe }) {
        throw 'Close the existing ThoughtRail synthetic regression window before running again.'
    }
    $checker = Join-Path $PSScriptRoot 'check-reusable-native.mjs'
    & node $checker --check-module
    if ($LASTEXITCODE -ne 0) { throw 'Playwright is required. See docs/REUSABLE_TESTS.md.' }

    $runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $run = Join-Path (Join-Path $root 'runs') $runId
    New-Item -ItemType Directory -Path $run | Out-Null
    Write-Host "Evidence: $run"

    $sourceHead = & git rev-parse HEAD
    if ($LASTEXITCODE -ne 0) { throw 'Could not identify the source checkout.' }
    $sourceChanges = @(& git status --porcelain -- src src-tauri assets index.html package.json package-lock.json tsconfig.json vite.config.ts)
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the source status.' }

    $config = Get-Content -LiteralPath 'src-tauri/tauri.dev-isolated.json' -Raw -Encoding UTF8 | ConvertFrom-Json
    $config.identifier = $identifier
    $config.productName = 'ThoughtRail 合成回归'
    $config.app.windows[0].title = $config.productName
    if ($Privacy) {
        $config.build | Add-Member -NotePropertyName frontendDist -NotePropertyValue "../.local/$suiteDirectory/frontend"
        & npm.cmd run build -- --outDir (Join-Path $root 'frontend')
    } else { & npm.cmd run build }
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    $env:TAURI_CONFIG = $config | ConvertTo-Json -Depth 12 -Compress
    # Cargo can share intermediates while the runnable EXE remains in its own target directory.
    $env:CARGO_BUILD_BUILD_DIR = Join-Path $workspace 'src-tauri/target'
    & cargo build --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --target-dir $target --bin thoughtrail
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic acceptance build failed.' }

    @{
        identifier = $identifier
        executable = $exe
        sha256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
        sourceHead = $sourceHead
        sourceChanges = $sourceChanges
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $run 'build.json') -Encoding UTF8

    $localData = [Environment]::GetFolderPath('LocalApplicationData')
    $roamingData = [Environment]::GetFolderPath('ApplicationData')
    $mode = if ($Privacy) { 'privacy' } elseif ($Manual) { 'manual' } elseif ($Passages) { 'passages' } else { 'check' }
    & node $checker $run $localData $roamingData $mode
    if ($LASTEXITCODE -ne 0) { throw "Native regression failed. See $run." }
} finally {
    $env:TAURI_CONFIG = $previousConfig
    $env:VITE_LANGUAGE = $previousLanguage
    $env:CARGO_BUILD_BUILD_DIR = $previousBuildDir
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    Pop-Location
}

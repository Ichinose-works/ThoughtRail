param([switch]$Inspect, [switch]$LegacyM18, [switch]$ImportPreferences)
$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$testExecutable = Join-Path $workspace 'src-tauri/target/debug/thoughtrail.exe'
$build = Get-Content -LiteralPath (Join-Path $workspace 'src-tauri/target/dev-build.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($build.identifier -ne 'com.thoughtrail.development' -or $build.sha256 -ne (Get-FileHash -LiteralPath $testExecutable -Algorithm SHA256).Hash) {
    throw 'Run scripts/build-dev.ps1 first; this executable is not the verified isolated developer build.'
}
if ($LegacyM18) {
    $fixture = Get-Content -LiteralPath (Join-Path $workspace '.local/acceptance/fixture.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $fixture.synthetic) { throw 'Missing synthetic M18 identity.' }
    $vaultPath = $fixture.vault
    $startOptions = @()
} else {
    $helper = Join-Path $workspace 'src-tauri/target/debug/thoughtrail-acceptance.exe'
    if (-not $build.acceptanceSha256 -or $build.acceptanceSha256 -ne (Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash) {
        throw 'Rebuild the daily development version with scripts/build-dev.ps1.'
    }
    $vaultPath = Join-Path $workspace '.local/manual-acceptance/ThoughtRail 人工验收.idea-vault'
    $receipt = & $helper --deliver $vaultPath
    if ($LASTEXITCODE -ne 0) { throw 'The human acceptance library could not be prepared.' }
    $sample = ($receipt -join "") | ConvertFrom-Json
    if ($sample.pendingUpgrade) { Write-Output '原人工库将由开发版先执行正常迁移，再增补本批样本。' }
    if ($ImportPreferences) {
        & node (Join-Path $PSScriptRoot 'manual-acceptance/read-preferences.mjs')
        if ($LASTEXITCODE -ne 0) { Write-Warning 'Using the last available acceptance preferences.' }
    }
    $startOptions = @('--folder-path', ('"开发批次/' + $sample.batch + '"'))
    Write-Output ("ThoughtRail 人工验收 / 开发批次 / " + $sample.batch)
}
$evidence = Join-Path $workspace 'src-tauri/target/dev-runtime'
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
$previousArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
try {
    if ($Inspect) { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-address=127.0.0.1 --remote-debugging-port=9326' }
    $launchId = [Guid]::NewGuid().ToString('N')
    Start-Process -FilePath $testExecutable -WindowStyle Hidden -ArgumentList (@('--library-path', ('"' + $vaultPath + '"'), '--mode=single', '--sidebar=show') + $startOptions) -RedirectStandardError (Join-Path $evidence ($launchId + '.stderr.log')) -RedirectStandardOutput (Join-Path $evidence ($launchId + '.stdout.log'))
} finally { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previousArguments }
if ($Inspect -and -not $LegacyM18) {
    & node (Join-Path $PSScriptRoot 'manual-acceptance/check-handoff.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'The running acceptance page has not been verified.' }
    $handoff = Get-Content -LiteralPath (Join-Path $workspace '.local/manual-acceptance/handoff.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $running = Get-Process -Id $handoff.pid -ErrorAction Stop
    if (-not $running.Path -or [IO.Path]::GetFullPath($running.Path) -ne [IO.Path]::GetFullPath($testExecutable) -or
        (Get-FileHash -LiteralPath $running.Path -Algorithm SHA256).Hash -ne $build.sha256) {
        throw 'The open acceptance window is running a different build.'
    }
}

param([string]$Name = ('multiwindow-' + (Get-Date -Format 'yyyyMMdd-HHmmss')), [switch]$NoCount)
# Measures multi-window cost on the verified isolated developer build with a fresh QA copy.
$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$executable = Join-Path $workspace 'src-tauri/target/debug/thoughtrail.exe'
$helper = Join-Path $workspace 'src-tauri/target/debug/thoughtrail-acceptance.exe'
$build = Get-Content -LiteralPath (Join-Path $workspace 'src-tauri/target/dev-build.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($build.identifier -ne 'com.thoughtrail.development' -or $build.sha256 -ne (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash -or
    $build.acceptanceSha256 -ne (Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash) {
    throw 'Run scripts/build-dev.ps1 first; this executable is not the verified isolated developer build.'
}
# The single-instance guard would hand the launch to an open developer window.
if (Get-Process thoughtrail -ErrorAction SilentlyContinue) { throw 'Close the running ThoughtRail developer instance first.' }
if ($Name -notmatch '^[A-Za-z0-9._-]+$') { throw 'Use a plain name for the QA copy.' }
$qa = Join-Path $workspace ".local/manual-acceptance/qa/$Name"
if (Test-Path -LiteralPath $qa) { throw "QA copy $qa already exists; choose another name." }
New-Item -ItemType Directory -Path $qa -Force | Out-Null
$vault = Join-Path $qa 'ThoughtRail 人工验收.idea-vault'
$null = & $helper --prepare $vault
if ($LASTEXITCODE -ne 0) { throw 'The QA copy could not be prepared.' }
$evidence = Join-Path $workspace "output/playwright/multiwindow-perf"
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
# Run with an empty restore journal: windows of other libraries would otherwise open and skew the
# numbers, and this run's windows must not reopen at the next launch. The original comes back after.
$journal = Join-Path $env:LOCALAPPDATA 'com.thoughtrail.development/window-session-v1.json'
$journalBackup = Join-Path $qa 'window-session-before.json'
$hadJournal = Test-Path -LiteralPath $journal
if ($hadJournal) { Copy-Item -LiteralPath $journal -Destination $journalBackup }
$previous = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$process = $null
try {
    New-Item -ItemType Directory -Path (Split-Path $journal -Parent) -Force | Out-Null
    [IO.File]::WriteAllText($journal, '{"version":1,"windows":{},"organizer":{"parked":{},"closed":{},"groups":{},"layouts":{},"recentTabs":{},"landing":null}}')
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-address=127.0.0.1 --remote-debugging-port=9326'
    $process = Start-Process -FilePath $executable -PassThru -WindowStyle Hidden `
        -ArgumentList @('--library-path', ('"' + $vault + '"'), '--mode=single', '--sidebar=show') `
        -RedirectStandardError (Join-Path $evidence "$Name.stderr.log") -RedirectStandardOutput (Join-Path $evidence "$Name.stdout.log")
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previous
    Write-Output "Build $($build.sha256), process $($process.Id), QA copy $vault"
    & node (Join-Path $PSScriptRoot 'measure-multiwindow-native.mjs') $Name $vault (Join-Path $evidence "$Name.json") ($(if ($NoCount) { 'none' } else { 'count' }))
    if ($LASTEXITCODE -ne 0) { throw 'The measurement did not finish.' }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previous
    # The journal may only be restored once this QA instance can no longer write it.
    if ($process -and -not $process.WaitForExit(30000)) { Stop-Process -Id $process.Id -Force; $process.WaitForExit() }
    if ($hadJournal) { Copy-Item -LiteralPath $journalBackup -Destination $journal -Force }
    else { Remove-Item -LiteralPath $journal -ErrorAction SilentlyContinue }
}

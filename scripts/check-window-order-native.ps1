param([string]$Name = ('window-order-' + (Get-Date -Format 'yyyyMMdd-HHmmss')))
# Checks how windows come back after "Close all windows" and an ordinary restart, on the verified isolated
# developer build with a fresh QA copy. Rerun it after changing window restore. Evidence goes to the QA folder.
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
# Same swap as scripts/measure-multiwindow-native.ps1: start from an empty restore journal so only this
# run's windows come back, and put the original back once the build can no longer write it.
$journal = Join-Path $env:LOCALAPPDATA 'com.thoughtrail.development/window-session-v1.json'
$journalBackup = Join-Path $qa 'window-session-before.json'
$hadJournal = Test-Path -LiteralPath $journal
if ($hadJournal) { Copy-Item -LiteralPath $journal -Destination $journalBackup }
try {
    New-Item -ItemType Directory -Path (Split-Path $journal -Parent) -Force | Out-Null
    [IO.File]::WriteAllText($journal, '{"version":1,"windows":{},"organizer":{"parked":{},"closed":{},"groups":{},"layouts":{},"recentTabs":{},"landing":null}}')
    Write-Output "Build $($build.sha256), QA copy $vault"
    & node (Join-Path $PSScriptRoot 'check-window-order-native.mjs') $executable $vault $journal (Join-Path $qa 'window-order.json')
    if ($LASTEXITCODE -ne 0) { throw 'The window-order check failed.' }
} finally {
    # The driver closes the windows it opened; a run that failed midway may leave the build running.
    $path = (Resolve-Path -LiteralPath $executable).Path
    foreach ($process in @(Get-Process thoughtrail -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $path })) {
        if (-not $process.WaitForExit(20000)) { Stop-Process -Id $process.Id -Force; $process.WaitForExit() }
    }
    if ($hadJournal) { Copy-Item -LiteralPath $journalBackup -Destination $journal -Force }
    else { Remove-Item -LiteralPath $journal -ErrorAction SilentlyContinue }
}

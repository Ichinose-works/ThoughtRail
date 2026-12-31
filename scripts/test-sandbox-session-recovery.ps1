# Exercise the exact, hash-verified development binaries in the project's running guest.
[CmdletBinding()] param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedSha256,
    [ValidatePattern('^[a-f0-9]{32}$')][string]$FromBatch,
    [switch]$Ime
)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$session = & (Join-Path $PSScriptRoot 'sandbox-session.ps1') Status
if ($session.State -ne 'owned-running') { throw 'Open the project sandbox and verify its VC++ and WebView2 runtimes first.' }
$bin = Join-Path $project 'src-tauri/target/debug'
$receipt = Join-Path $project 'src-tauri/target/dev-build.json'
if ($FromBatch) {
    $bin = Join-Path $project ".local/sandbox/batches/$FromBatch/app"
    $receipt = Join-Path $bin 'build.json'
}
$build = Get-Content -Encoding UTF8 -Raw -LiteralPath $receipt | ConvertFrom-Json
if ($build.identifier -ne 'com.thoughtrail.development' -or $build.sha256 -ne $ExpectedSha256) { throw 'Requested build does not match the development receipt.' }
$batch = [guid]::NewGuid().ToString('N')
$local = Join-Path $project ".local/sandbox/batches/$batch"
$app = New-Item -ItemType Directory -Force (Join-Path $local 'app')
$driver = New-Item -ItemType Directory (Join-Path $local 'driver')
$out = New-Item -ItemType Directory (Join-Path $local 'evidence')
foreach ($item in @(@('thoughtrail.exe', $ExpectedSha256), @('thoughtrail-acceptance.exe', $build.acceptanceSha256))) {
    $copy = Join-Path $app.FullName $item[0]
    Copy-Item -LiteralPath (Join-Path $bin $item[0]) -Destination $copy
    if ((Get-FileHash -LiteralPath $copy).Hash -ne $item[1]) { throw 'A native binary differs from its build receipt.' }
}
Copy-Item -LiteralPath $receipt -Destination (Join-Path $app.FullName 'build.json')
Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination (Join-Path $driver.FullName 'node.exe')
$entry = if ($Ime) { 'ime-selection.ps1' } else { 'session-recovery.cjs' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "sandbox-guest/$entry") -Destination $driver.FullName
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'sandbox-guest/session-window.ps1') -Destination $driver.FullName
$guest = "C:\TRShare\$batch"
foreach ($part in @(@('app',$app.FullName), @('driver',$driver.FullName), @('out',$out.FullName))) {
    $arguments = @('share','--id',$session.Id,'-f',$part[1],'-s',"$guest\$($part[0])",'--raw')
    if ($part[0] -eq 'out') { $arguments += '--allow-write' }
    & wsb.exe @arguments
    if ($LASTEXITCODE -ne 0) { throw "Could not mount $($part[0]) into project sandbox." }
}
Write-Host "Guest evidence: $($out.FullName)"
$command = if ($Ime) {
    "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File $guest\driver\$entry -Batch $batch"
} else { "$guest\driver\node.exe $guest\driver\$entry $batch" }
$reply = & wsb.exe exec --id $session.Id -r ExistingLogin -c $command --raw
$result = Join-Path $out.FullName 'result.json'
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $result)) { throw "Guest returned no completed test receipt: $reply. Inspect $out." }
$record = Get-Content -Raw -Encoding UTF8 -LiteralPath $result | ConvertFrom-Json
if ($Ime -and ($record.batch -ne $batch -or $record.status -eq 'blocked')) {
    throw "IME check incomplete: $($record.error). Evidence: $result"
}
if (($reply | ConvertFrom-Json).ExitCode -ne 0 -or $record.status -ne 'passed' -or $record.sha256 -ne $ExpectedSha256) { throw "Guest regression failed: $($record.error). Evidence: $result" }
if ($Ime -and (($record.completed -join ',') -ne 'single,quick,flow,passages' -or $record.stage -ne 'reopen' -or $record.undoSteps -notin 1,2)) {
    throw "Missing IME checks. Evidence: $result"
}
$record

$ErrorActionPreference = 'Stop'
$workspace = Split-Path $PSScriptRoot -Parent
$configuration = Get-Content -LiteralPath (Join-Path $workspace 'src-tauri/tauri.dev-isolated.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$frontend = Join-Path $workspace 'src-tauri/target/dev-frontend'
$configuration.build | Add-Member -NotePropertyName frontendDist -NotePropertyValue 'target/dev-frontend' -Force
$previousConfiguration = $env:TAURI_CONFIG
$previousLanguage = $env:VITE_LANGUAGE
$env:VITE_LANGUAGE = 'zh-Hans'
Push-Location $workspace
try {
    & npm.cmd run build -- --mode manual-acceptance --outDir $frontend
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    $env:TAURI_CONFIG = $configuration | ConvertTo-Json -Depth 12 -Compress
    & cargo build --manifest-path src-tauri/Cargo.toml --features 'tauri/custom-protocol,manual-acceptance' --bins
    if ($LASTEXITCODE -ne 0) { throw 'Isolated native build failed.' }
    $executable = Join-Path $workspace 'src-tauri/target/debug/thoughtrail.exe'
    $frontendHtml = [IO.File]::ReadAllText((Join-Path $frontend 'index.html'))
    $frontendEntry = [regex]::Match($frontendHtml, 'src="[^"]*/(index-[^"/]+\.js)"').Groups[1].Value
    if (-not $frontendEntry) { throw 'Could not identify the frontend entry.' }
    @{
        identifier = $configuration.identifier
        sha256 = (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash
        frontendEntry = $frontendEntry
        acceptanceSha256 = (Get-FileHash -LiteralPath (Join-Path $workspace 'src-tauri/target/debug/thoughtrail-acceptance.exe') -Algorithm SHA256).Hash
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $workspace 'src-tauri/target/dev-build.json') -Encoding UTF8
} finally {
    $env:TAURI_CONFIG = $previousConfiguration
    $env:VITE_LANGUAGE = $previousLanguage
    Pop-Location
}

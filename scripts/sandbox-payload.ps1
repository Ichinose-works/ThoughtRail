# Copy only the standalone synthetic test EXE and a closed, verified synthetic fixture.
[CmdletBinding()] param([Parameter(Mandatory)][ValidatePattern('^\d{8}-\d{6}-[a-f0-9]{8}$')][string]$Run)
$ErrorActionPreference='Stop'
$project=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$root=Join-Path $project '.local/reusable-tests'
$from=Join-Path $root "runs/$Run"
$exe=[IO.Path]::GetFullPath((Join-Path $root 'cargo-output/debug/thoughtrail.exe'))
$vault=[IO.Path]::GetFullPath((Join-Path $from '搜索与改名合成库.idea-vault'))
function ReadRecord($p){Get-Content -Raw -Encoding utf8 -LiteralPath $p | ConvertFrom-Json}
$build=ReadRecord (Join-Path $from 'build.json')
$result=ReadRecord (Join-Path $from 'result.json')
$fixture=ReadRecord (Join-Path $from 'fixture.json')
$manifest=ReadRecord (Join-Path $vault 'manifest.json')
$id='com.thoughtrail.development.reusabletests'
$hash=(Get-FileHash -LiteralPath $exe).Hash
if($result.status -ne 'passed' -or $build.identifier -ne $id -or $build.executable -ne $exe -or $hash -ne $build.sha256 -or $hash -ne $result.build.sha256 -or $result.runs[0].session.appIdentifier -ne $id -or $fixture.synthetic -ne $true -or $fixture.identifier -ne $id -or $fixture.vault -ne $vault -or $manifest.format -ne 'ThoughtRailIdeaVault' -or $manifest.name -ne '搜索与改名合成库' -or $manifest.vaultId -ne $result.runs[0].library.libraryId){throw 'Wrong or stale fixture/build receipt; run the dedicated native checks on the intended build.'}
if((Test-Path "$vault/vault.sqlite3-wal") -or (Test-Path "$vault/vault.sqlite3-shm")){throw 'Fixture is not quiescent.'}
# No links to other libraries or outputs, even at intermediate directory levels.
foreach($path in @($exe,"$vault/manifest.json","$vault/vault.sqlite3")){
    $p=Get-Item -LiteralPath $path
    while($p.FullName -ne $project){if($p.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Refusing redirected input: $p"}; $p=Get-Item -LiteralPath (Split-Path -Parent $p.FullName)}
}
$output=Join-Path $project ('.local/sandbox/batches/'+[guid]::NewGuid().ToString('N'))
$app=New-Item -ItemType Directory -Force (Join-Path $output 'app');$seed=New-Item -ItemType Directory (Join-Path $output 'seed')
$evidence=New-Item -ItemType Directory (Join-Path $output 'evidence')
Copy-Item -LiteralPath $exe -Destination $app.FullName
foreach($f in @('manifest.json','vault.sqlite3')){
    Copy-Item -LiteralPath (Join-Path $vault $f) -Destination $seed.FullName
    if((Get-FileHash (Join-Path $seed.FullName $f)).Hash -ne (Get-FileHash (Join-Path $vault $f)).Hash){throw 'Fixture changed during staging.'}
}
if((Get-FileHash (Join-Path $app.FullName 'thoughtrail.exe')).Hash -ne $hash){throw 'Build changed during staging.'}
$build | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 -LiteralPath (Join-Path $app.FullName 'build.json')
[pscustomobject]@{Batch=$output; App=$app.FullName; Seed=$seed.FullName; Evidence=$evidence.FullName; SHA256=$hash; SourceHead=$build.sourceHead; SourceChanges=$build.sourceChanges}

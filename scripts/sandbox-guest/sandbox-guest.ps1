# Run only via wsb exec --run-as ExistingLogin. Bundle is per batch; never overwrite an active process.
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Batch)
$ErrorActionPreference='Stop'
if($env:USERNAME -ne 'WDAGUtilityAccount'){throw 'Guest only'}
$inputRoot="C:\TRShare\$Batch"; $local="C:\ThoughtRailQA\$Batch"
$receipt=Get-Content -Raw -Encoding UTF8 -LiteralPath "$inputRoot\app\build.json" | ConvertFrom-Json
if($receipt.identifier -ne 'com.thoughtrail.development.reusabletests' -or (Get-FileHash "$inputRoot\app\thoughtrail.exe").Hash -ne $receipt.sha256){throw 'Unexpected test EXE'}
if(-not (Test-Path "$env:windir\System32\vcruntime140_1.dll") -or -not (Get-ChildItem "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe" -ErrorAction SilentlyContinue)){throw 'Guest VC++ x64 or WebView2 missing; see WINDOWS_SANDBOX.md.'}
# A second instance may forward the request to the old executable. Fail before claiming a new build.
if(Get-Process thoughtrail -ErrorAction SilentlyContinue){throw 'A guest ThoughtRail is already open; verify its identity, save and close it normally before deploying a batch.'}
if(Test-Path $local){throw 'Batch already staged. Reopen its verified EXE with its local library or prepare a fresh batch; never overwrite its data.'}
$vault=Join-Path $local 'MenuFixture.idea-vault'; $null=New-Item -ItemType Directory -Force $vault
$exe=Join-Path $local 'thoughtrail.exe'; Copy-Item -LiteralPath "$inputRoot\app\thoughtrail.exe" -Destination $exe
foreach($leaf in @('manifest.json','vault.sqlite3')){Copy-Item -LiteralPath "$inputRoot\seed\$leaf" -Destination $vault}
if((Get-FileHash $exe).Hash -ne $receipt.sha256){throw 'Guest copy differs from host receipt'}
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $local 'webview2'
$p=Start-Process -FilePath $exe -ArgumentList "--library-path=$vault",'--mode=single','--sidebar=show' -PassThru
for($i=0;$i -lt 40;$i++){Start-Sleep -Milliseconds 250;$p.Refresh();if($p.HasExited -or ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -like '*搜索与改名合成库*')){break}}
if($p.HasExited -or $p.Path -ne $exe -or $p.MainWindowTitle -notlike '*搜索与改名合成库*'){throw 'Expected guest window not verified'}
[ordered]@{pid=$p.Id;exe=$p.Path;sha256=(Get-FileHash $p.Path).Hash;title=$p.MainWindowTitle;requestedVault=$vault} | ConvertTo-Json | Set-Content -LiteralPath "$inputRoot\out\launch.json" -Encoding utf8

# Prepare a NEW, dedicated Windows Sandbox. Nothing is installed on the host.
[CmdletBinding()] param(
    [string]$RuntimeDir = (Join-Path $env:LOCALAPPDATA 'ThoughtRailQA\runtimes')
)
$ErrorActionPreference = 'Stop'
$manager = Join-Path $PSScriptRoot 'sandbox-session.ps1'
if ((& $manager Status).State -ne 'closed') { throw 'Expected a closed sandbox. Leave existing desktops untouched.' }

# Stage only the two signed installers, never the user's download folder.
$share = New-Item -ItemType Directory -Path (Join-Path $PSScriptRoot "../.local/sandbox/setup/$([guid]::NewGuid().ToString('N'))")
$installers = 'vc_redist.x64.exe','MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
foreach ($name in $installers) {
    $file = Copy-Item -LiteralPath (Join-Path $RuntimeDir $name) -Destination $share.FullName -PassThru
    $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
        throw "Expected a valid Microsoft signature for $name"
    }
}

$session = & $manager Open
if ($session.State -ne 'owned-started') { throw 'Expected a fresh sandbox.' }
Write-Host "Preparing sandbox $($session.Id)"
& wsb.exe share --id $session.Id -f $share.FullName -s 'C:\TRSetup' --raw
if ($LASTEXITCODE -ne 0) { throw 'Could not share installers read-only.' }

function Invoke-Guest([string]$Account, [scriptblock]$Action) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('$ErrorActionPreference="Stop";' + $Action.ToString()))
    $command = "powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand $encoded"
    $result = & wsb.exe exec --id $session.Id -r $Account -c $command --raw
    if ($LASTEXITCODE -ne 0 -or ($result | ConvertFrom-Json).ExitCode -ne 0) {
        throw "Guest preparation failed ($Account). See docs/WINDOWS_SANDBOX.md. $result"
    }
}

# Some images already include WebView2. Check the runtime files after installation.
Write-Host 'Checking the VC++ and WebView2 runtimes inside the guest...'
Invoke-Guest System {
    function Install-Runtime($name, $options) {
        $path = Join-Path $env:TEMP $name
        Copy-Item -LiteralPath "C:\TRSetup\$name" -Destination $path
        Start-Process -FilePath $path -ArgumentList $options -Wait -WindowStyle Hidden
    }
    if (!(Test-Path "$env:windir\System32\msvcp140.dll")) {
        Install-Runtime 'vc_redist.x64.exe' '/install /quiet /norestart'
    }
    if (!(Test-Path "$env:windir\System32\msvcp140.dll")) { exit 10 }
    $webview = "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe"
    if (!(Test-Path $webview)) {
        Install-Runtime 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe' '/silent /install'
    }
    if (!(Test-Path $webview)) { exit 11 }
}
foreach ($name in $installers) {
    Remove-Item -LiteralPath (Join-Path $share.FullName $name)
}
Write-Host 'Setting up Microsoft Pinyin in the guest...'
Invoke-Guest ExistingLogin {
    if ($env:USERNAME -ne 'WDAGUtilityAccount') { exit 12 }
    $languages = New-WinUserLanguageList 'zh-CN'
    $languages.Add('en-US')
    Set-WinUserLanguageList -LanguageList $languages -Force
    $tip = '0804:{81D4E9C9-1D3B-41BC-9E6C-4B40BF79E35E}{FA550B04-5AD7-411F-A5AC-CA038EC515D7}'
    Set-WinDefaultInputMethodOverride -InputTip $tip
    if ((Get-WinDefaultInputMethodOverride).InputMethodTip -ne $tip) { exit 13 }
}
& $manager Status

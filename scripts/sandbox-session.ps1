# Host-side only. Status is read-only; Open only starts/reconnects this checkout's test desktop.
[CmdletBinding()] param([ValidateSet('Status','Open')][string]$Action='Status')
$ErrorActionPreference='Stop'
$root=Join-Path $PSScriptRoot '../.local/sandbox'
$marker=Join-Path $root 'owned-id.txt'
if (-not (Get-Command wsb.exe -ErrorAction SilentlyContinue)) { throw 'wsb.exe unavailable. See docs/WINDOWS_SANDBOX.md (Windows feature and user client).' }
function RunningIds {
    $raw = & wsb.exe list --raw
    if ($LASTEXITCODE -ne 0) { throw 'Cannot enumerate sandboxes; no changes made.' }
    $list = ($raw -join "`n") | ConvertFrom-Json
    if ($null -eq $list.PSObject.Properties['WindowsSandboxEnvironments']) { throw 'Unexpected sandbox list; no changes made.' }
    foreach ($item in $list.WindowsSandboxEnvironments) { ([guid]$item.Id).ToString() }
}
$active=@(RunningIds)
$owned=if(Test-Path -LiteralPath $marker) { ([guid]((Get-Content -Raw -LiteralPath $marker).Trim())).ToString() }
$state=if($active.Count -eq 0){'closed'}elseif($active.Count -eq 1 -and $active[0] -eq $owned){'owned-running'}else{'unrelated-or-unknown'}
if($Action -eq 'Open'){
    if($state -eq 'unrelated-or-unknown'){throw 'Another or unverified sandbox is running. Do not share files, attach or stop it.'}
    if($state -eq 'closed'){
        $owned=[guid]::NewGuid().ToString()
        $null=New-Item -ItemType Directory -Force $root
        # Record intended ownership before starting: a timeout must not orphan our instance.
        [IO.File]::WriteAllText([IO.Path]::GetFullPath($marker),$owned)
        & wsb.exe start --id $owned --raw | Out-Host
        $active=@(RunningIds)
        if($active.Count -ne 1 -or $active[0] -ne $owned){throw 'New sandbox not verified. Inspect Status before any retry.'}
        $state='owned-started'
    }
    # Only connect when the test desktop has no existing viewer.
    if(-not (Get-Process WindowsSandboxRemoteSession -ErrorAction SilentlyContinue | Where-Object MainWindowHandle)){
        # A pipeline can stay open as long as the viewer inherits its output handle.
        # Wait for the CLI process alone, not its interactive child.
        $cli=Start-Process -FilePath (Get-Command wsb.exe).Source -ArgumentList @('connect','--id',$owned,'--raw') -WindowStyle Hidden -PassThru
        if(!$cli.WaitForExit(30000) -or $cli.ExitCode -ne 0){throw 'Viewer connection not confirmed. Inspect the current instance before retrying.'}
    }
}
[pscustomobject]@{State=$state; Id=if($state -like 'owned-*'){$owned}else{$null}; RunningIds=$active}

# Run only on a dedicated Windows Sandbox desktop. No clipboard, CDP or live library.
param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Batch)
$ErrorActionPreference = 'Stop'
$share = "C:\TRShare\$Batch"
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or $PSScriptRoot -ne "$share\driver") { throw 'Guest only' }
$dir = "C:\ThoughtRailQA\$Batch"
$exe = "$dir\thoughtrail.exe"
$out = "$share\out"
$node = "$PSScriptRoot\node.exe"
$report = @{batch=$Batch; status='blocked'; checks=@(); completed=@(); stage='setup'}
$journal = "$env:LOCALAPPDATA\com.thoughtrail.development\window-session-v1.json"
$title = '摘录剪切练习'
$focusName = "$title 正文"
function Need($ok, $message) { if (!$ok) { throw $message } }
function Expect($ok, $message) {
    if (!$ok) { $report.status='failed'; throw $message }
}
function Stored {
    $query = "const db=new(require('node:sqlite').DatabaseSync)(process.argv[1],{readOnly:true});console.log(JSON.stringify(db.prepare('SELECT body FROM documents WHERE title=?').get(process.argv[2])))"
    $row = & $node --disable-warning=ExperimentalWarning -e $query "$vault\vault.sqlite3" $title
    Need ($LASTEXITCODE -eq 0 -and $row) 'Cannot read synthetic document'
    $row | ConvertFrom-Json
}
function Find-Control($name) {
    $cond = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$name)
    $window.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)
}
function Focus-Editor {
    $editor = Find-Control "$title 正文"
    Need $editor 'Expected M37 document not displayed'
    if ($report.stage -eq 'flow' -or $report.stage -eq 'reopen') {
        $editor.GetCurrentPattern([Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView()
        Start-Sleep -Milliseconds 450
    }
    # Flow cards can shift after the first paint. Reacquire the editor before retrying.
    Click-Control (Find-Control "$title 正文")
    if ([Windows.Automation.AutomationElement]::FocusedElement.Current.Name -ne "$title 正文") {
        Start-Sleep -Milliseconds 800
        Click-Control (Find-Control "$title 正文")
    }
    # A fresh guest can keep its login layout even after the default TIP changes.
    if (![ImeProbe]::IsChinese($hwnd)) {
        Need ([SessionWindow]::GetForegroundWindow() -eq $hwnd -and
            [Windows.Automation.AutomationElement]::FocusedElement.Current.Name -eq "$title 正文") 'Cannot switch layout outside the editor'
        [ImeProbe]::SwitchLayout()
        Start-Sleep -Milliseconds 1250
        if (![ImeProbe]::IsChinese($hwnd)) { Save-Screen 'layout' }
        Check-Focus
    }
}
function Click-Control($control) {
    $pt=New-Object 'SessionWindow+Point'
    if ($control.Current.Name -eq "$title 正文") {
        $rect=$control.Current.BoundingRectangle
        Need ($rect.Width -gt 0) 'Editor text is outside the window'
        $pt.x=[int]$rect.Left+45; $pt.y=[int]($rect.Top+[Math]::Min(65.0,$rect.Height/2))
    } else {
        $point=$control.GetClickablePoint()
        $pt.x=[int]$point.X; $pt.y=[int]$point.Y
    }
    Need ([SessionWindow]::GetForegroundWindow() -eq $hwnd -and [SessionWindow]::GetAncestor([SessionWindow]::WindowFromPoint($pt),2) -eq $hwnd) 'Obstructed control'
    [void][SessionWindow]::SetCursorPos($pt.x,$pt.y)
    [SessionWindow]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
    [SessionWindow]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
    Start-Sleep -Milliseconds 250
}
function Check-Focus {
    Need ((Get-Process -Id $app.Id).Path -eq $exe -and [SessionWindow]::GetForegroundWindow() -eq $hwnd) 'Wrong foreground window'
    $focused=[Windows.Automation.AutomationElement]::FocusedElement.Current.Name
    Need ([ImeProbe]::IsChinese($hwnd)) 'Select Microsoft Pinyin in the tested window'
    Need ($focused -eq $focusName) "Editor lost focus ($focused)"
}
function Read-Editor {
    Check-Focus
    $el=[Windows.Automation.AutomationElement]::FocusedElement
    $text=$el.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern)
    @{body=$text.DocumentRange.GetText(-1); selected=$text.GetSelection()[0].GetText(-1)}
}
function Type-Shortcut($keys) {
    Check-Focus
    [Windows.Forms.SendKeys]::SendWait($keys)
    Start-Sleep -Milliseconds 220
}
function Tap([byte]$vk) {
    Check-Focus
    $scan=[byte][ImeProbe]::MapVirtualKey($vk,0)
    [ImeProbe]::keybd_event($vk,$scan,0,[UIntPtr]::Zero)
    Start-Sleep -Milliseconds 45
    [ImeProbe]::keybd_event($vk,$scan,2,[UIntPtr]::Zero)
    Start-Sleep -Milliseconds 230
}
function Observe($label) {
    $screen=[Windows.Forms.Screen]::PrimaryScreen
    $ids=@(Get-Process -Name TextInputHost,ChsIME -ErrorAction Ignore | ForEach-Object Id)
    $s=Read-Editor
    $s.hits=[ImeProbe]::Hits($ids,$screen.WorkingArea)
    $s.label="$mode-$label"
    $report.checks += $s
    Save-Screen $s.label
    $s
}
function Save-Screen($label) {
    $screen=[Windows.Forms.Screen]::PrimaryScreen
    $bmp=[Drawing.Bitmap]::new($screen.Bounds.Width,$screen.Bounds.Height)
    $g=[Drawing.Graphics]::FromImage($bmp)
    try {
        $g.CopyFromScreen($screen.Bounds.Location,[Drawing.Point]::Empty,$screen.Bounds.Size)
        $bmp.Save("$out\$label.png",[Drawing.Imaging.ImageFormat]::Png)
    } finally { $g.Dispose(); $bmp.Dispose() }
}
function Select-Passage {
    Type-Shortcut '^{HOME}{RIGHT 6}+({LEFT}{LEFT})'
    Need ((Read-Editor).selected -eq '渡船') 'Could not make backward selection'
}
function Cancel-Selection($mode, [switch]$Closing) {
    Select-Passage
    $before=Observe 'selected'
    Need ($before.hits -eq 0 -and $before.body.StartsWith('第一段：渡船的汽笛')) 'Wrong sample or input panel already open'
    Tap 78
    $first=Observe 'first'
    Tap 73
    $ni=Observe 'ni'
    if (!$ni.hits -and $ni.body -eq $before.body.Replace('渡船','ni')) {
        # Pinyin in English mode. Undo on the synthetic sample, switch once and retry.
        Type-Shortcut '^z'
        Select-Passage
        Tap 16
        Tap 78
        $first=Observe 'retry-first'
        Tap 73
        $ni=Observe 'retry-ni'
    }
    Need ($ni.hits -gt 2) 'No ni candidate. Check Microsoft Pinyin and the desktop.'
    Need ($first.hits -gt 2) 'No candidate after the first letter'
    Expect ($first.body -eq $before.body -and $first.selected -eq '渡船') 'First letter replaced the selection'
    Expect ($ni.body -eq $before.body -and $ni.selected -eq '渡船') 'Selection lost while composing ni'
    if ($mode -eq 'single' -and !$Closing) {
        Start-Sleep -Milliseconds 1500
        Expect ((Stored).body -eq $source.body) 'Preedit was saved as document text'
    }
    Tap 8
    $n=Observe 'n'
    Need ($n.hits -gt 2) 'Expected intermediate n candidate'
    Expect ($n.body -eq $before.body -and $n.selected -eq '渡船') 'Selection lost after one backspace'
    Tap 8
    $end=Observe 'cancel'
    Need ($end.hits -eq 0) 'Input panel did not close'
    Expect ($end.body -eq $before.body -and $end.selected -eq '渡船') 'Cancellation lost text or selection'
    if (!$Closing -and $mode -ne 'quick') {
        Type-Shortcut '+{RIGHT}'
        Expect ((Read-Editor).selected -eq '船') 'Selection direction changed'
        Type-Shortcut '+{LEFT}'
    }
    $before
}
function Wait-Saved($body) {
    for ($i=0; $i -lt 12; $i++) {
        Start-Sleep -Milliseconds 300
        if ((Stored).body -eq $body) {return}
    }
    Expect $false 'Unexpected text in saved document'
}
function Test-Cancel($mode) {
    $report.stage=$mode
    $region=@{single='单篇编辑';quick='专注写作';flow='一图流编辑'}[$mode]
    Need (Find-Control $region) "Not in $mode"
    Focus-Editor
    $before=Cancel-Selection $mode
    # Quick capture retries immediately, without a caret move or autosave wait.
    if ($mode -ne 'quick') {
        Start-Sleep -Milliseconds 1100
        Expect ((Stored).body -eq $source.body) 'Cancellation changed saved text'
    }
    Tap 78
    Tap 73
    $retry=Observe 'again'
    Need ($retry.hits -gt 2) 'No candidate on retry'
    Expect ($retry.body -eq $before.body -and $retry.selected -eq '渡船') 'Retry changed the selection'
    Tap 49
    Start-Sleep -Milliseconds 420
    $committed=Observe 'commit'
    Need (!$committed.hits) 'Candidate not committed. Check first-run prompts.'
    # First candidate for ni in a fresh Microsoft Pinyin profile. See the "again" screenshot.
    Expect ($committed.body -eq $before.body.Replace('渡船','你')) 'Expected only the selection to be replaced by 你'
    Wait-Saved ($source.body.Replace('渡船','你'))
    Type-Shortcut '^z'
    Expect ((Read-Editor).body -eq $before.body) 'Undo after commit failed'
    Type-Shortcut '^y'
    Expect ((Read-Editor).body -eq $committed.body) 'Redo after commit failed'
    Type-Shortcut '^z'
    Select-Passage
    Tap 8
    Expect ((Read-Editor).body -eq $before.body.Replace('渡船','')) 'Ordinary backspace failed'
    Type-Shortcut '^z'
    Expect ((Read-Editor).body -eq $before.body) 'Undo after deletion failed'
    Wait-Saved $source.body
    if ($mode -eq 'single') {
        # Cancelling preedit should not consume an undo step.
        Type-Shortcut '^{END}{BACKSPACE}'
        $prior=(Read-Editor).body
        Need ($prior -ne $before.body) 'No prior edit for undo test'
        Start-Sleep -Milliseconds 800
        $null=Cancel-Selection 'undo'
        Type-Shortcut '^z'
        $report.undoSteps=1
        if ((Read-Editor).body -eq $prior) {
            Type-Shortcut '^z'
            $report.undoSteps=2
        }
        Expect ((Read-Editor).body -eq $before.body) 'Could not undo previous edit'
        Expect ($report.undoSteps -eq 1) 'Cancellation consumed an undo step'
        Wait-Saved $source.body
    }
    # A later successful edit can hide a bad save on cancellation. Close with no intervening input.
    $beforeClose=Cancel-Selection "$mode-close" -Closing
    Stop-Sample
    Expect ((Stored).body -eq $source.body) "$mode cancellation changed saved text on close"
    $report.stage='reopen'
    Start-Sample
    Focus-Editor
    Expect ((Stored).body -eq $source.body -and (Read-Editor).body -eq $beforeClose.body) "$mode cancellation changed reopened text"
    $report.completed+=$mode
}
# Composition beside a passage that the manuscript hides, and in that passage in its side draft.
function Type-Ni($label) {
    Tap 78
    Tap 73
    $ni=Observe $label
    Need ($ni.hits -gt 2) "No ni candidate ($label)"
}
# The mark at a hidden passage is read out as its label or as an embedded object.
function Words($state) { $state.body.Replace([string][char]0xFFFC,'').Replace('这里有一段收在侧稿里，点一下打开','') }
function Test-Passages {
    $report.stage='passages'
    $script:mode='passages'
    Focus-Editor
    Type-Shortcut '^{HOME}{DOWN 2}{HOME}+{END}'
    Need ((Read-Editor).selected.StartsWith('第二段：')) 'Could not select the second paragraph'
    Type-Shortcut '^%j'
    Start-Sleep -Milliseconds 1200
    $hidden=Read-Editor
    Expect (!$hidden.body.Contains('第二段')) 'The passage is still shown'
    Expect ((Stored).body -eq $source.body) 'Hiding a passage changed the manuscript'
    Type-Ni 'beside'
    Tap 8
    Tap 8
    $cancel=Observe 'beside-cancel'
    Need (!$cancel.hits) 'Input panel did not close'
    Expect ((Words $cancel) -eq (Words $hidden)) 'Cancelling beside a passage changed the text'
    Wait-Saved $source.body
    Type-Ni 'beside-again'
    Tap 49
    Start-Sleep -Milliseconds 420
    Expect ((Words (Observe 'beside-commit')) -eq (Words $hidden).Replace('第三段','你第三段')) 'Text was not put in front of the third paragraph'
    Wait-Saved ($source.body.Replace('第三段','你第三段'))
    Type-Shortcut '^z'
    Expect ((Words (Read-Editor)) -eq (Words $hidden)) 'Undo beside a passage failed'
    Wait-Saved $source.body
    # The mark at the hidden passage opens it in its side draft, with the caret in it.
    Click-Control (Find-Control '这里有一段收在侧稿里，点一下打开')
    Start-Sleep -Milliseconds 900
    $script:focusName='剪切收集侧稿编辑区'
    Type-Shortcut '{END}'
    Type-Ni 'side'
    Tap 49
    Start-Sleep -Milliseconds 420
    # End stops where the line wraps, so the word lands inside the passage.
    $passage=@($source.body -split '\n' | Where-Object { $_.StartsWith('第二段') })[0]
    $edited=@((Observe 'side-commit').body -split '\n' | Where-Object { $_.StartsWith('第二段') })[0]
    Expect ($edited -ne $passage -and $edited.Replace('你','') -eq $passage) 'Text was not added to the passage'
    $changed=$source.body.Replace($passage,$edited)
    Wait-Saved $changed
    $script:focusName="$title 正文"
    Stop-Sample
    $report.stage='reopen'
    Start-Sample
    Focus-Editor
    Expect ((Stored).body -eq $changed -and (Words (Read-Editor)) -eq (Words $hidden)) 'The passage did not stay hidden'
    $report.completed+='passages'
}
function Start-Sample {
    Need (!(Get-Process -Name thoughtrail -ErrorAction Ignore)) 'Another sandbox app is running'
    if (Test-Path $journal) {
        $previous=Get-Content -LiteralPath $journal -Raw -Encoding UTF8 | ConvertFrom-Json
        Need ($previous.version -eq 1 -and !@($previous.windows.psobject.Properties).Count) 'Preserving existing guest session'
    }
    $script:app=Start-Process -FilePath $exe -WorkingDirectory $dir -ArgumentList "--library-path=""$vault"" --mode=single --sidebar=show" -PassThru
    $request=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"kind":"inspect"}'))
    if (!('SessionWindow' -as [type])) {
        & "$PSScriptRoot\session-window.ps1" -Batch $Batch -ProcessId $app.Id -Request $request | Out-Null
    }
    for($i=0;$i -lt 100;$i++) {
        Start-Sleep -Milliseconds 250
        $windows=@([SessionWindow]::Inspect($app.Id))
        if($windows.Count -eq 1) {
            $script:hwnd=[IntPtr]::new([long]$windows[0].handle)
            $script:window=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
            if(Find-Control "$title 正文"){break}
        }
    }
    Need ($windows.Count -eq 1 -and [SessionWindow]::Focus($hwnd)) 'Expected one dedicated window'
    # The window can be on screen shortly before its session record is written.
    for ($i=0; $i -lt 20; $i++) {
        $j=Get-Content -LiteralPath $journal -Raw -Encoding UTF8 | ConvertFrom-Json
        $records=@($j.windows.psobject.Properties.Value)
        if ($records.Count -eq 1) { break }
        Start-Sleep -Milliseconds 250
    }
    Need ($records.Count -eq 1 -and $records[0].libraryId -eq $library.vaultId -and
        $records[0].libraryPath.Replace('\\?\','') -eq $vault) 'Wrong bound library'
}
function Stop-Sample {
    if ($app -and !$app.HasExited -and $app.Path -eq $exe) {
        Need ($app.CloseMainWindow() -and $app.WaitForExit(15000)) 'Normal close failed'
    }
}
try {
    Add-Type -AssemblyName System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class ImeProbe {
    [DllImport("user32")] public static extern void keybd_event(byte v,byte s,uint f,UIntPtr x);
    public static void SwitchLayout() {
        // The dedicated guest has two layouts. Win+Space selects the other one.
        keybd_event(0x5B, 0x5B, 1, UIntPtr.Zero);
        try {
            System.Threading.Thread.Sleep(120);
            keybd_event(0x20, 0x39, 0, UIntPtr.Zero);
            System.Threading.Thread.Sleep(100);
            keybd_event(0x20, 0x39, 2, UIntPtr.Zero);
            System.Threading.Thread.Sleep(300);
        } finally { keybd_event(0x5B, 0x5B, 3, UIntPtr.Zero); }
    }
    [DllImport("user32")] public static extern uint MapVirtualKey(uint v,uint m);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    [DllImport("user32")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32")] static extern IntPtr GetKeyboardLayout(uint tid);
    [StructLayout(LayoutKind.Sequential)]
    struct GuiThreadInfo {
        public int size, flags;
        public IntPtr active, focus, capture, menu, move, caret;
        public Rectangle caretRect;
    }
    [DllImport("user32")] static extern bool GetGUIThreadInfo(uint tid, ref GuiThreadInfo info);
    public static bool IsChinese(IntPtr h) {
        // WebView2 can own the keyboard focus on a different thread from the host window.
        var info = new GuiThreadInfo { size = Marshal.SizeOf(typeof(GuiThreadInfo)) };
        if (!GetGUIThreadInfo(0, ref info) || info.active != h || info.focus == IntPtr.Zero)
            throw new InvalidOperationException("Cannot locate the focused keyboard target");
        int pid;
        return (GetKeyboardLayout(GetWindowThreadProcessId(info.focus,out pid)).ToInt64() & 65535)==0x0804;
    }
    // TextInputHost spans the desktop even when hidden. Count only hit-testable points.
    public static int Hits(int[] ids,Rectangle r) {
        int hits=0;
        for (int y=r.Top+5;y<r.Bottom;y+=12)
            for (int x=r.Left+8;x<r.Right;x+=32) {
                int id; GetWindowThreadProcessId(WindowFromPoint(new Point(x,y)),out id);
                if (Array.IndexOf(ids,id)>=0) hits++;
            }
        return hits;
    }
}
'@
    $report.inputTip=(Get-WinDefaultInputMethodOverride).InputMethodTip
    Need ($report.inputTip -eq '0804:{81D4E9C9-1D3B-41BC-9E6C-4B40BF79E35E}{FA550B04-5AD7-411F-A5AC-CA038EC515D7}') 'Set Microsoft Pinyin as the sandbox default first'
    $build=Get-Content "$share\app\build.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    Need ($build.identifier -eq 'com.thoughtrail.development' -and !(Test-Path $dir)) 'Wrong build or stale batch'
    $null=New-Item -ItemType Directory $dir
    $helper="$dir\thoughtrail-acceptance.exe"
    Copy-Item -LiteralPath "$share\app\thoughtrail.exe","$share\app\thoughtrail-acceptance.exe" -Destination $dir
    $report.sha256=(Get-FileHash $exe).Hash
    Need ($report.sha256 -eq $build.sha256 -and (Get-FileHash $helper).Hash -eq $build.acceptanceSha256) 'Binary mismatch'
    $vault="$env:LOCALAPPDATA\ThoughtRailAcceptanceSandbox\.local\manual-acceptance\qa\$Batch-normal\ThoughtRail 人工验收.idea-vault"
    Need (!(Test-Path $vault)) 'Synthetic library already exists'
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $library=& $helper --prepare $vault | ConvertFrom-Json
    Need ($LASTEXITCODE -eq 0 -and $library.vaultId) 'Failed to prepare synthetic library'
    $source=Stored
    $env:WEBVIEW2_USER_DATA_FOLDER="$dir\webview"
    Start-Sample
    Test-Cancel 'single'
    # Every reopening starts in a single draft again.
    $button=Find-Control '专注'
    Need $button 'Missing focus button'
    Click-Control $button
    Start-Sleep -Milliseconds 650
    Test-Cancel 'quick'
    # From the draft being written, so the flow stands at it.
    Type-Shortcut '^%r'
    Start-Sleep -Milliseconds 1200
    Test-Cancel 'flow'
    Test-Passages
    Stop-Sample
    Need (($report.completed -join ',') -eq 'single,quick,flow,passages') 'Incomplete coverage'
    $report.status='passed'
} catch {
    $report.error="$($report.stage): $($_.Exception.Message)"
    $report.trace=$_.ScriptStackTrace
    try { Save-Screen 'stopped' } catch { }
} finally {
    try { Stop-Sample } catch { $report.closeError=$_.Exception.Message }
    $report | ConvertTo-Json -Depth 6 | Set-Content "$out\result.json" -Encoding UTF8
}
if ($report.status -ne 'passed'){exit 1}

param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Batch,
      [Parameter(Mandatory)][int]$ProcessId, [Parameter(Mandatory)][string]$Request)
$ErrorActionPreference='Stop'
$share = "C:\TRShare\$Batch"
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or $PSScriptRoot -ne "$share\driver") { throw 'Guest only.' }
$action = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Request)) | ConvertFrom-Json
$expected = "C:\ThoughtRailQA\$Batch\thoughtrail.exe"
if ($action.kind -eq 'launch') {
    if ($ProcessId -ne 0 -or $action.receipt -notmatch '^native-launch-[a-f0-9-]{36}\.json$' -or (Get-Process -Name thoughtrail -ErrorAction SilentlyContinue)) { throw 'Unexpected launch context.' }
    $parameters = @{FilePath=$expected; WorkingDirectory=(Split-Path -Parent $expected); PassThru=$true}
    if ($action.args.Count) {
        $parameters.ArgumentList = @($action.args | ForEach-Object {
            if ($_.Contains('"')) {throw 'Invalid fixture argument'}
            '"' + $_ + '"'
        })
    }
    $p = Start-Process @parameters
    [IO.File]::WriteAllText((Join-Path $parameters.WorkingDirectory $action.receipt),[string]$p.Id)
    $p.WaitForExit()
    exit $p.ExitCode
}
$process = Get-Process -Id $ProcessId
if ($process.Path -ne $expected) { throw 'Unexpected native process.' }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class SessionWindow {
  public class Window {
    public long handle; public string title; public int x,y,width,height;
  }
  [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
  [StructLayout(LayoutKind.Sequential)] public struct Point {public int x,y;}
  public delegate bool Visitor(IntPtr hwnd, IntPtr context);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Visitor visit,IntPtr context);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder text,int size);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr z,int x,int y,int width,int height,uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  public static Window[] Inspect(uint pid) {
    var list=new List<Window>();
    EnumWindows((h,ctx)=>{
      uint owner; GetWindowThreadProcessId(h,out owner);
      if(owner!=pid || !IsWindowVisible(h))return true;
      var title=new StringBuilder(1024); if(GetWindowText(h,title,title.Capacity)==0)return true;
      // Tauri debug builds can also own a console and the single-instance notification window.
      // Only actual library/document windows carry the application's title suffix.
      if(!title.ToString().EndsWith(" - ThoughtRail",StringComparison.Ordinal))return true;
      Rect r; if(!GetWindowRect(h,out r))return true;
      list.Add(new Window{handle=h.ToInt64(),title=title.ToString(),x=r.left,y=r.top,width=r.right-r.left,height=r.bottom-r.top});
      return true;
    },IntPtr.Zero);
    return list.ToArray();
  }
  public static bool Focus(IntPtr h) {
    SetForegroundWindow(h);
    if(GetForegroundWindow()==h)return true;
    // Foreground lock is enabled in the guest too. Click the actual verified title bar.
    Rect r; if(!GetWindowRect(h,out r))return false;
    var point=new Point{x=r.left+(r.right-r.left)/3,y=r.top+14};
    SetWindowPos(h,new IntPtr(-1),0,0,0,0,0x13);
    try {
      if(GetAncestor(WindowFromPoint(point),2)!=h)return false;
      SetCursorPos(point.x,point.y);
      mouse_event(2,0,0,0,UIntPtr.Zero); mouse_event(4,0,0,0,UIntPtr.Zero);
      System.Threading.Thread.Sleep(160);
      return GetForegroundWindow()==h;
    } finally {SetWindowPos(h,new IntPtr(-2),0,0,0,0,0x13);}
  }
}
'@
[void][SessionWindow]::SetProcessDpiAwarenessContext([IntPtr]::new(-4))
$windows = @([SessionWindow]::Inspect($process.Id))
if ($action.kind -eq 'inspect') {
    $area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $reply = @{windows=$windows; workArea=@{x=$area.X;y=$area.Y;width=$area.Width;height=$area.Height}}
} else {
    $wanted = @($windows | Where-Object {$action.kind -eq 'group' -or $_.handle -eq $action.handle})
    if (-not $wanted.Count -or ($action.kind -ne 'group' -and $wanted.Count -ne 1) -or
        ($action.kind -eq 'group' -and $wanted.Count -ne $action.count)) { throw 'The targeted window set changed.' }
    foreach ($win in $wanted) {
        $h = [IntPtr]::new([long]$win.handle)
        switch ($action.kind) {
            'move' {
                if (-not [SessionWindow]::SetWindowPos($h,[IntPtr]::Zero,$action.x,$action.y,$action.width,$action.height,0x14)) { throw 'Could not place window.' }
            }
            'key' {
                if (-not [SessionWindow]::Focus($h)) { throw 'The verified guest window did not receive focus.' }
                $keys = switch ($action.key) { 'new' {'^n'} 'close' {'^w'} 'body' {'291107'} default { throw 'Unknown test key.' } }
                [Windows.Forms.SendKeys]::SendWait($keys)
            }
            {$_ -in 'close','group'} {
                if (-not [SessionWindow]::PostMessage($h,0x10,[IntPtr]::Zero,[IntPtr]::Zero)) {throw 'Native close request failed.'}
            }
            default { throw 'Unknown window operation.' }
        }
    }
    $reply = @{ok=$true}
}
# ASCII transport also works with the Windows PowerShell 5.1 OEM console codepage.
$encoded = [Text.Encoding]::UTF8.GetBytes(($reply | ConvertTo-Json -Depth 5 -Compress))
[Console]::Out.WriteLine([Convert]::ToBase64String($encoded))

param([int]$ProcessId, [string]$Close, [switch]$Stack, [long]$Switch, [long]$Minimize)
# Lists a process's visible top-level windows, or posts WM_CLOSE to them and prints the time it was posted:
# -Close takes one handle, or several comma-separated ones posted back to back like the taskbar's
# "Close all windows". -Stack prints them top-first as JSON with title, minimized, foreground and active
# (the window its thread last activated, which stays meaningful when Windows keeps the app out of the
# foreground); use it to check how restored windows were stacked. -Switch hands a window the focus through
# the system's Alt+Tab switch (SwitchToThisWindow) and -Minimize minimizes one, both without key input.
# Never inject keys to move focus between windows: an Alt press split across windows hangs WebView2.
# For checks by hand, switch windows with Cua clicks.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class ThoughtRailNativeWindows {
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool altTab);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize, flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT caret; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  public class Row { public long hwnd; public string title; public bool minimized, foreground, active; }
  // EnumWindows walks top to bottom, so the list is in stacking order.
  public static List<Row> Stack(uint target) {
    var rows = new List<Row>();
    var foreground = GetForegroundWindow();
    foreach (var value in List(target)) {
      var h = new IntPtr(value);
      var text = new StringBuilder(512); GetWindowText(h, text, 512);
      // WebView2 keeps untitled helper windows; app windows end with the product name.
      if (!text.ToString().EndsWith(" - ThoughtRail")) continue;
      uint pid; uint thread = GetWindowThreadProcessId(h, out pid);
      var info = new GUITHREADINFO(); info.cbSize = Marshal.SizeOf(info);
      rows.Add(new Row { hwnd = value, title = text.ToString(), minimized = IsIconic(h), foreground = h == foreground,
        active = GetGUIThreadInfo(thread, ref info) && info.hwndActive == h });
    }
    return rows;
  }
  public static List<long> List(uint target) {
    var found = new List<long>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == target && IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero) found.Add(h.ToInt64());
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
if ($Close) {
  foreach ($handle in $Close -split ',') {
    [void][ThoughtRailNativeWindows]::PostMessage([IntPtr][long]$handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
  }
  [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
} elseif ($Switch) {
  [ThoughtRailNativeWindows]::SwitchToThisWindow([IntPtr]$Switch, $true)
} elseif ($Minimize) {
  [void][ThoughtRailNativeWindows]::ShowWindow([IntPtr]$Minimize, 6)
} elseif ($Stack) {
  ConvertTo-Json -InputObject @([ThoughtRailNativeWindows]::Stack([uint32]$ProcessId)) -Compress
} else { [ThoughtRailNativeWindows]::List([uint32]$ProcessId) -join ',' }

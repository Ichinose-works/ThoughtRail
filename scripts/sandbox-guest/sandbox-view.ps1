param([Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Batch,[string]$Action='shot',[int]$X,[int]$Y,[ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$Label='guest',[string]$Keys,[int]$Delay=0)
$ErrorActionPreference='Stop'
if($env:USERNAME -ne 'WDAGUtilityAccount' -or -not (Test-Path -LiteralPath "C:\TRShare\$Batch\out" -PathType Container)){
 throw 'Run this driver in the project Windows Sandbox with the batch evidence folder mounted.'
}
try{
 Add-Type -AssemblyName System.Windows.Forms,System.Drawing
 Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PilotUi {
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint d,uint x,uint y,uint a,UIntPtr b);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint MapVirtualKey(uint key,uint type);
[DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w,out uint p);
}
"@
 [void][PilotUi]::SetProcessDPIAware()
 $bounds=[Windows.Forms.Screen]::PrimaryScreen.Bounds
 if($Delay -gt 0){Start-Sleep -Seconds $Delay}
 if($Action -in @('right','left')){
  if(-not $bounds.Contains($X,$Y)){throw 'Outside guest screen'}
  [void][PilotUi]::SetCursorPos($X,$Y)
  $down=2;$up=4;if($Action -eq 'right'){$down=8;$up=16}
  [PilotUi]::mouse_event($down,0,0,0,[UIntPtr]::Zero); [PilotUi]::mouse_event($up,0,0,0,[UIntPtr]::Zero)
 } elseif($Action -eq 'pinyin'){
  if($Keys -notmatch '^[a-z]{1,16}$'){throw 'Pass one short sequence of pinyin letters'}
  [uint32]$id=0;[void][PilotUi]::GetWindowThreadProcessId([PilotUi]::GetForegroundWindow(),[ref]$id)
  $proc=Get-Process -Id $id
  if($proc.Path -ne "C:\ThoughtRailQA\$Batch\thoughtrail.exe"){throw 'The verified batch window must have guest keyboard focus.'}
  foreach($ch in $Keys.ToUpperInvariant().ToCharArray()){
   $vk=[byte][char]$ch;$scan=[byte][PilotUi]::MapVirtualKey($vk,0)
   [PilotUi]::keybd_event($vk,$scan,0,[UIntPtr]::Zero);[PilotUi]::keybd_event($vk,$scan,2,[UIntPtr]::Zero)
   Start-Sleep -Milliseconds 100
  }
 } elseif($Action -eq 'keys'){[Windows.Forms.SendKeys]::SendWait($Keys)} elseif($Action -ne 'shot'){throw 'Unknown action'}
 Start-Sleep -Milliseconds 550
 $bmp=New-Object Drawing.Bitmap $bounds.Width,$bounds.Height
 $g=[Drawing.Graphics]::FromImage($bmp)
 $g.CopyFromScreen($bounds.Location,[Drawing.Point]::Empty,$bounds.Size)
 $bmp.Save("C:\TRShare\$Batch\out\$Label.png",[Drawing.Imaging.ImageFormat]::Png);$g.Dispose();$bmp.Dispose()
 [uint32]$fg=0; [void][PilotUi]::GetWindowThreadProcessId([PilotUi]::GetForegroundWindow(),[ref]$fg)
 Get-Process -Id $fg -ErrorAction SilentlyContinue|Select-Object Id,ProcessName,MainWindowTitle|ConvertTo-Json | Set-Content "C:\TRShare\$Batch\out\$Label.json" -Encoding UTF8
} catch {$_.Exception.Message|Set-Content "C:\TRShare\$Batch\out\$Label-error.txt";exit 1}

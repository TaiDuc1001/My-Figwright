import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Only this constant reaches the PowerShell command line. All user data travels as JSON on stdin.
const script = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class NotesKeys {
  [StructLayout(LayoutKind.Sequential)]
  struct Input {
    // Win64 aligns the INPUT union at offset 8 and reserves 32 bytes for it.
    public uint type, alignment;
    public ushort key, scan;
    public uint flags, time;
    public IntPtr extra;
    public long padding;
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static uint Owner(IntPtr h) {
    uint pid;
    GetWindowThreadProcessId(h,out pid);
    return pid;
  }
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [StructLayout(LayoutKind.Sequential)]
  struct LastInput { public uint size, time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  public static bool Idle(){
    var info = new LastInput{size=8};
    return GetLastInputInfo(ref info) && unchecked((uint)Environment.TickCount-info.time)>1200;
  }
  [DllImport("user32.dll")] static extern uint SendInput(uint n, Input[] data, int size);
  static void Key(List<Input> a, ushort code, bool unicode) {
    Input k = new Input {type=1};
    if(unicode){ k.scan=code; k.flags=4; } else k.key=code;
    a.Add(k); k.flags|=2; a.Add(k);
  }
  public static void Send(IntPtr h,string action,string text) {
    var a = new List<Input>();
    if(action=="enter") Key(a,13,false);
    else {
      a.Add(new Input{type=1,key=17});
      Key(a,65,false);
      a.Add(new Input{type=1,key=17,flags=2});
      if(text.Length==0) Key(a,8,false);
      // Typing the space after "1." or "-" creates a Figma list. Insert it first.
      var lines=text.Split('\n');
      for(int i=0;i<lines.Length;i++){
        if(i>0) Key(a,13,false);
        var line=lines[i];
        var prefix=System.Text.RegularExpressions.Regex.Match(line,@"^ *(?:[0-9]+[.)]|[-*+]) ");
        if(prefix.Success){
          Key(a,32,true);
          Key(a,37,false);
          for(int j=0;j<prefix.Length-1;j++) Key(a,line[j],true);
          Key(a,39,false);
        }
        for(int j=prefix.Length;j<line.Length;j++) Key(a,line[j],true);
      }
    }
    foreach(int key in new int[]{1,2,16,17,18,27,91,92}) if(GetAsyncKeyState(key)<0) throw new Exception();
    if(GetForegroundWindow()!=h || SendInput((uint)a.Count,a.ToArray(),Marshal.SizeOf(typeof(Input)))!=a.Count) throw new Exception();
  }
}
'@
$lock=[Threading.Mutex]::new($false,'Local\MyFigwrightPresenterNotes')
$owned=$false
$window=[IntPtr]::Zero
$activated=$false
$element=[Windows.Automation.AutomationElement]
$original=[IntPtr]::Zero
function Name-Filter($name){
  return [Windows.Automation.PropertyCondition]::new($element::NameProperty,$name)
}
function Fail-Notes($code){throw "NOTES_$code"}
function Check-Window {
  if($root.Current.Name -cne $title){Fail-Notes 'WINDOW_CHANGED'}
  if($activated -and [NotesKeys]::GetForegroundWindow() -ne $window){Fail-Notes 'FOCUS_LOST'}
}
function Find-Notes {
  Check-Window
  # Filter in the UIA provider to avoid a cross-process read for every layer and plugin log entry.
  $filter=[Windows.Automation.OrCondition]::new([Windows.Automation.Condition[]]@(
    (Name-Filter $q.file),
    (Name-Filter "Slide $($q.number)"),
    (Name-Filter 'Press Enter to edit presenter notes'),
    [Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty,[Windows.Automation.ControlType]::Edit)
  ))
  $nodes=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$filter)
  $fields=@();$buttons=@();$selected=@();$tabs=0
  foreach($n in $nodes){
    $c=$n.Current
    if($c.ControlType -eq [Windows.Automation.ControlType]::TabItem -and $c.Name -ceq $q.file){$tabs++}
    if($c.ControlType -eq [Windows.Automation.ControlType]::Edit -and $c.Name -like 'Add presenter notes*'){$fields+=$n}
    if($c.Name -ceq 'Press Enter to edit presenter notes'){$buttons+=$n}
    if($c.Name -ceq "Slide $($q.number)"){
      $tp=$null
      if($n.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$tp) -and $tp.Current.ToggleState -eq 'On'){$selected+=$c.Name}
    }
  }
  if($tabs -ne 1 -or $fields.Count -ne 1 -or $buttons.Count -ne 1){Fail-Notes 'UNSUPPORTED_UI'}
  if($selected.Count -ne 1 -or $selected[0] -cne "Slide $($q.number)"){Fail-Notes 'SLIDE_MISMATCH'}
  $script:field=$fields[0]
  $script:button=$buttons[0]
}
function Read-Value {
  $v=$field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value
  return ($v.Replace([string][char]13,'') -replace '\n\z','')
}
function Wait-Slide {
  for($i=0;$i -lt 12;$i++){
    try { Find-Notes; return }
    catch {
      if($_.Exception.Message -notin @('NOTES_SLIDE_MISMATCH','NOTES_UNSUPPORTED_UI') -or $i -eq 11){throw}
      Start-Sleep -Milliseconds 90
    }
  }
}
function Reply($obj){[Console]::WriteLine(($obj | ConvertTo-Json -Compress));[Console]::Out.Flush()}
try {
  try {$owned=$lock.WaitOne(0)} catch [Threading.AbandonedMutexException] {$owned=$true}
  if(!$owned){Fail-Notes 'BUSY'}
  while($null -ne ($line=[Console]::ReadLine())){
    $q=$line|ConvertFrom-Json
    if($q.cmd -eq 'restore'){
      $restored=$false
      if($activated -and $original -ne [IntPtr]::Zero -and [NotesKeys]::GetForegroundWindow() -eq $window -and $root.Current.Name -ceq $title -and [NotesKeys]::Owner($original) -eq $owner){
        if($original -ne $window){[void][NotesKeys]::SetForegroundWindow($original)}
        $restored=[NotesKeys]::GetForegroundWindow() -eq $original
      }
      if($restored){Reply @{text='restored'}}else{Reply @{text='skipped'}}
      continue
    }
    if($q.cmd -eq 'open'){
      $title=$q.file+' - Figma'
      $windows=@(Get-Process -Name Figma | Where-Object {$_.MainWindowTitle -ceq $title -and $_.MainWindowHandle -ne 0})
      if($windows.Count -ne 1){Fail-Notes 'WINDOW_NOT_UNIQUE'}
      $window=$windows[0].MainWindowHandle
      $root=$element::FromHandle($window)
      Check-Window
      Reply @{ok=$true}
      continue
    }
    if(!$activated -and $q.cmd -eq 'prepare'){
      Find-Notes
      for($attempt=0;$attempt -lt 15 -and ![NotesKeys]::Idle();$attempt++){Start-Sleep -Milliseconds 200}
      if(![NotesKeys]::Idle()){Fail-Notes 'USER_ACTIVE'}
      Check-Window
      $original=[NotesKeys]::GetForegroundWindow()
      $owner=[NotesKeys]::Owner($original)
      [void][NotesKeys]::SetForegroundWindow($window)
      if([NotesKeys]::GetForegroundWindow() -ne $window){
        [void](New-Object -ComObject WScript.Shell).AppActivate([int]$windows[0].Id)
        $button.SetFocus()
      }
      Start-Sleep -Milliseconds 150
      $activated=$true
    }
    if($q.cmd -eq 'observe' -or $q.cmd -eq 'read'){Wait-Slide}else{Find-Notes}
    if($q.cmd -eq 'observe'){Reply @{text=''};continue}
    if($q.cmd -eq 'prepare'){
      if(!$field.Current.HasKeyboardFocus -or $button.Current.HasKeyboardFocus){
        $button.SetFocus()
        Start-Sleep -Milliseconds 120
        Check-Window
        if(!$button.Current.HasKeyboardFocus){Fail-Notes 'BUTTON_FOCUS'}
        [NotesKeys]::Send($window,'enter','')
        for($i=0;$i -lt 10 -and !$field.Current.HasKeyboardFocus;$i++){
          Start-Sleep -Milliseconds 80
          Check-Window
        }
        if(!$field.Current.HasKeyboardFocus -and $button.Current.HasKeyboardFocus){
          $field.SetFocus()
          Start-Sleep -Milliseconds 180
        }
      }
      if(!$field.Current.HasKeyboardFocus){Fail-Notes 'EDITOR_FOCUS'}
    }
    if($q.cmd -eq 'commit'){
      if(!$activated -or !$field.Current.HasKeyboardFocus){Fail-Notes 'EDITOR_FOCUS'}
      if(![string]::Equals((Read-Value),$q.expected)){Fail-Notes 'CONFLICT'}
      Check-Window
      if(!$field.Current.HasKeyboardFocus){Fail-Notes 'EDITOR_FOCUS'}
      [NotesKeys]::Send($window,'replace',$q.text)
      $polls=[Math]::Min(90,25+[int]($q.text.Length/150))
      for($i=0;$i -lt $polls;$i++){
        Start-Sleep -Milliseconds 60
        Check-Window
        if([string]::Equals((Read-Value),$q.text)){break}
      }
    }
    Check-Window
    Reply @{text=(Read-Value)}
  }
} catch {
  $reason=$_.Exception.Message
  if($reason -notmatch '^NOTES_[A-Z_]+$'){$reason='NOTES_DESKTOP_ERROR'}
  Reply @{error=$reason}
} finally {
  if($owned){$lock.ReleaseMutex()}
  $lock.Dispose()
}
`;

export function openNotesDesktop(file: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('NOTES_WINDOWS_X64_REQUIRED');
  const proc = spawn(
    join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    ),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  proc.on('error', () => proc.stdout.destroy());
  proc.stdin.on('error', () => proc.kill());
  return {
    async request(cmd: string, number = 0, expected?: string, text?: string): Promise<string> {
      const timer = setTimeout(() => proc.kill(), 10000);
      try {
        proc.stdin.write(JSON.stringify({ file, cmd, number, expected, text }) + '\n');
        const line = await lines.next();
        if (line.done) throw Error('NOTES_HELPER_STOPPED');
        const reply = JSON.parse(line.value);
        if (reply.error) throw Error(reply.error);
        if (cmd !== 'open' && typeof reply.text !== 'string') throw Error('NOTES_INVALID_READ');
        return reply.text ?? '';
      } finally {
        clearTimeout(timer);
      }
    },
    close() {
      proc.stdin.end();
    },
  };
}

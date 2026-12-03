# Ghostline "hands": sees windows, reads their controls and works them, through Windows UI Automation and SendInput.
# Same idea as Roamies' hands-win (Rust): one command in, one JSON line out. Runs as a long-lived PowerShell 5.1
# process (built into Windows, nothing to install); Ghostline talks to it over stdin/stdout.
#
#   {"id":1,"cmd":"windows"}                                   visible top-level windows, front one marked
#   {"id":2,"cmd":"read","window":"front"}                     a window's controls, numbered (ids for act)
#   {"id":3,"cmd":"step","window":"front","step":{...}}        one action: click, invoke, set_value, type, key, scroll, focus
#   {"id":4,"cmd":"whois","window":"notepad"}                  which window/app a target means (for permission prompts)
#
# Safety, as in Roamies: never acts in terminals, system tools, credential prompts or password managers (HANDS_OFF),
# never types into password fields, and Ghostline itself asks you before it controls each app.
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class GLNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

  const uint MOUSE = 0, KEY = 1;
  const uint KEYUP = 0x2, UNICODE = 0x4, EXTENDED = 0x1;
  const uint LDOWN = 0x2, LUP = 0x4, RDOWN = 0x8, RUP = 0x10, WHEEL = 0x800, HWHEEL = 0x1000;

  static void Send(INPUT[] list) { SendInput((uint)list.Length, list, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT M(uint flags, uint data) { var i = new INPUT(); i.type = MOUSE; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
  static INPUT K(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = KEY; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }

  public static void DpiAware() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { } }

  public static uint ProcessOf(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }

  // Bring a window to the front with keyboard focus, even when Windows would rather not (as in Roamies' force_front).
  public static bool Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint dummy;
    uint me = GetCurrentThreadId(), them = GetWindowThreadProcessId(fg, out dummy);
    bool attached = them != 0 && them != me && AttachThreadInput(me, them, true);
    SetForegroundWindow(h); BringWindowToTop(h);
    if (attached) AttachThreadInput(me, them, false);
    if (GetForegroundWindow() != h) { Send(new INPUT[] { K(0x12, 0, 0), K(0x12, 0, KEYUP) }); SetForegroundWindow(h); }
    Thread.Sleep(60);
    return GetForegroundWindow() == h;
  }

  public static IntPtr TopWindowAt(int x, int y) { var p = new POINT(); p.X = x; p.Y = y; return GetAncestor(WindowFromPoint(p), 2); }

  public static void Click(int x, int y, string button, int count) {
    SetCursorPos(x, y); Thread.Sleep(30);
    uint down = button == "right" ? RDOWN : LDOWN, up = button == "right" ? RUP : LUP;
    for (int i = 0; i < count; i++) { Send(new INPUT[] { M(down, 0), M(up, 0) }); Thread.Sleep(60); }
  }

  public static void Scroll(int x, int y, int amount, bool horizontal) {
    SetCursorPos(x, y); Thread.Sleep(30);
    Send(new INPUT[] { M(horizontal ? HWHEEL : WHEEL, unchecked((uint)(amount * 120))) });
  }

  public static void Type(string text) {
    foreach (char c in text) {
      if (c == '\r') continue;
      if (c == '\n') { Send(new INPUT[] { K(0x0D, 0, 0), K(0x0D, 0, KEYUP) }); }
      else if (c == '\t') { Send(new INPUT[] { K(0x09, 0, 0), K(0x09, 0, KEYUP) }); }
      else { Send(new INPUT[] { K(0, c, UNICODE), K(0, c, UNICODE | KEYUP) }); }
      Thread.Sleep(4);
    }
  }

  static bool IsExtended(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C; }

  // Modifiers down, the key, modifiers up (in reverse).
  public static void Keys(ushort[] mods, ushort key) {
    foreach (var m in mods) { Send(new INPUT[] { K(m, 0, IsExtended(m) ? EXTENDED : 0) }); }
    uint f = IsExtended(key) ? EXTENDED : 0;
    Send(new INPUT[] { K(key, 0, f), K(key, 0, f | KEYUP) });
    for (int i = mods.Length - 1; i >= 0; i--) { Send(new INPUT[] { K(mods[i], 0, (IsExtended(mods[i]) ? EXTENDED : 0) | KEYUP) }); }
  }

  public static int[] Cursor() { POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y }; }
}
'@

[GLNative]::DpiAware()

$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]

$HANDS_OFF = @{
  'cmd' = 'Command Prompt'; 'powershell' = 'PowerShell'; 'powershell_ise' = 'PowerShell'; 'pwsh' = 'PowerShell';
  'windowsterminal' = 'Windows Terminal'; 'openconsole' = 'Windows Terminal'; 'conhost' = 'Console'; 'mintty' = 'mintty';
  'wsl' = 'WSL'; 'wslhost' = 'WSL'; 'wslg' = 'WSL'; 'alacritty' = 'Alacritty'; 'wezterm-gui' = 'WezTerm'; 'wezterm' = 'WezTerm';
  'hyper' = 'Hyper'; 'tabby' = 'Tabby'; 'warp' = 'Warp'; 'putty' = 'PuTTY'; 'regedit' = 'Registry Editor';
  'mmc' = 'Management Console'; 'taskmgr' = 'Task Manager'; 'systemsettings' = 'Settings'; 'consent' = 'User Account Control';
  'credentialuibroker' = 'Windows Security'; 'logonui' = 'Windows sign-in'; 'sechealthui' = 'Windows Security';
  '1password' = '1Password'; 'bitwarden' = 'Bitwarden'; 'keepass' = 'KeePass'; 'keepassxc' = 'KeePassXC';
  'lastpass' = 'LastPass'; 'dashlane' = 'Dashlane'; 'nordpass' = 'NordPass'; 'keeper' = 'Keeper'; 'roboform' = 'RoboForm';
  'devenv' = 'Visual Studio'; 'searchhost' = 'Windows Search'; 'searchapp' = 'Windows Search';
  'startmenuexperiencehost' = 'Start menu'; 'shellexperiencehost' = 'Windows shell'; 'ghostline' = 'Ghostline'
}

# Ghostline's own windows (the installed app, or Electron in a dev run): never the "front" window you mean.
$SELF = @('ghostline', 'electron')

# Control types worth listing even without a name.
$INTERACTIVE = @('Button','Edit','CheckBox','RadioButton','ComboBox','Hyperlink','MenuItem','TabItem','ListItem','TreeItem','Slider','Spinner','SplitButton','Document','MenuBar','Menu','Tab','DataItem','Thumb','ScrollBar')

$script:els = @{}
$script:win = $null

function AppOf([int]$procId) {
  try { return ([System.Diagnostics.Process]::GetProcessById($procId)).ProcessName } catch { return '' }
}
function OffLimits([string]$app) {
  $k = $app.ToLower()
  if ($HANDS_OFF.ContainsKey($k)) { return $HANDS_OFF[$k] }
  return $null
}
function RectOf($r) {
  if ($r.IsEmpty -or [double]::IsInfinity($r.Width) -or $r.Width -le 0 -or $r.Height -le 0) { return $null }
  return @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
}
function Cut([string]$s, [int]$n) {
  if ($null -eq $s) { return '' }
  $s = ($s -replace '\s+', ' ').Trim()
  if ($s.Length -gt $n) { return $s.Substring(0, $n) + '...' }
  return $s
}

function TopWindows {
  $fg = [GLNative]::GetForegroundWindow().ToInt64()
  $list = @()
  foreach ($w in $AE::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    try {
      $c = $w.Current
      if ($c.IsOffscreen -or -not $c.Name) { continue }
      $rect = RectOf $c.BoundingRectangle
      if (-not $rect) { continue }
      $app = AppOf $c.ProcessId
      $list += [ordered]@{ hwnd = [int64]$c.NativeWindowHandle; title = (Cut $c.Name 100); app = $app; rect = $rect; front = ([int64]$c.NativeWindowHandle -eq $fg); offLimits = (OffLimits $app) }
    } catch { }
  }
  return ,$list
}

# "front", a window handle, or part of a title / app name.
function FindWindow($target) {
  if ($null -eq $target -or "$target" -eq '' -or "$target" -eq 'front') {
    # The front window that isn't Ghostline itself: when you ask from Ghostline's prompt, its overlay has focus, but
    # you mean the app underneath. Top-level windows come in z-order, topmost first.
    foreach ($w in (TopWindows)) {
      if ($SELF -contains $w.app.ToLower()) { continue }
      return $AE::FromHandle([IntPtr]$w.hwnd)
    }
    throw 'No window is open.'
  }
  $n = 0L
  if ([int64]::TryParse("$target", [ref]$n) -and $n -gt 0) { return $AE::FromHandle([IntPtr]$n) }
  $t = "$target".ToLower()
  $best = $null
  foreach ($w in (TopWindows)) {
    if ($w.app.ToLower() -eq $t) { $best = $w; break }
    if (-not $best -and ($w.title.ToLower().Contains($t) -or $w.app.ToLower().Contains($t))) { $best = $w }
  }
  if (-not $best) { throw "No open window matches `"$target`"." }
  return $AE::FromHandle([IntPtr]$best.hwnd)
}

function WinInfo($w) {
  $c = $w.Current
  $app = AppOf $c.ProcessId
  return [ordered]@{ hwnd = [int64]$c.NativeWindowHandle; title = (Cut $c.Name 100); app = $app; rect = (RectOf $c.BoundingRectangle); offLimits = (OffLimits $app) }
}

function ReadWindow($target, [int]$max) {
  $w = FindWindow $target
  $info = WinInfo $w
  if ($info.offLimits) { throw "Ghostline doesn't read or control $($info.offLimits)." }
  $cr = New-Object System.Windows.Automation.CacheRequest
  foreach ($p in @($AE::NameProperty, $AE::ControlTypeProperty, $AE::BoundingRectangleProperty, $AE::IsEnabledProperty,
                   $AE::AutomationIdProperty, $AE::IsPasswordProperty, $AE::IsOffscreenProperty, $AE::HasKeyboardFocusProperty,
                   $AE::IsInvokePatternAvailableProperty, $AE::IsValuePatternAvailableProperty, $AE::IsTogglePatternAvailableProperty,
                   $AE::IsExpandCollapsePatternAvailableProperty, $AE::IsSelectionItemPatternAvailableProperty,
                   [System.Windows.Automation.ValuePattern]::ValueProperty, [System.Windows.Automation.TogglePattern]::ToggleStateProperty)) { $cr.Add($p) }
  $h = $cr.Activate()
  try { $all = $w.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition) } finally { $h.Dispose() }
  $script:els = @{}
  $script:win = $w
  $out = @()
  $id = 0
  $total = 0
  foreach ($e in $all) {
    $total++
    try {
      $c = $e.Cached
      if ($c.IsOffscreen) { continue }
      $rect = RectOf $c.BoundingRectangle
      if (-not $rect) { continue }
      $role = $c.ControlType.ProgrammaticName -replace '^ControlType\.', ''
      $name = Cut $c.Name 80
      if (-not $name -and -not ($INTERACTIVE -contains $role)) { continue }
      if ($role -eq 'Text' -and -not $name) { continue }
      $id++
      $script:els[$id] = $e
      $item = [ordered]@{ id = $id; role = $role; name = $name; rect = $rect }
      if (-not $c.IsEnabled) { $item.disabled = $true }
      if ($c.HasKeyboardFocus) { $item.focused = $true }
      if ($c.IsPassword) { $item.password = $true }
      elseif ($e.GetCachedPropertyValue($AE::IsValuePatternAvailableProperty)) {
        $v = $e.GetCachedPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty)
        if ($v -is [string] -and $v -ne '' -and $v -ne $name) { $item.value = Cut $v 80 }
      }
      if ($e.GetCachedPropertyValue($AE::IsTogglePatternAvailableProperty)) {
        $ts = $e.GetCachedPropertyValue([System.Windows.Automation.TogglePattern]::ToggleStateProperty)
        if ($ts -is [System.Windows.Automation.ToggleState]) { $item.checked = ($ts -eq [System.Windows.Automation.ToggleState]::On) }
      }
      $out += $item
      if ($id -ge $max) { break }
    } catch { }
  }
  return [ordered]@{ window = $info; elements = $out; truncated = ($id -ge $max); scanned = $total }
}

$VK = @{
  'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B; 'windows' = 0x5B;
  'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B; 'space' = 0x20; 'backspace' = 0x08;
  'delete' = 0x2E; 'del' = 0x2E; 'insert' = 0x2D; 'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22;
  'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27; 'menu' = 0x5D; 'apps' = 0x5D
}
for ($i = 1; $i -le 12; $i++) { $VK["f$i"] = 0x6F + $i }
foreach ($ch in [char[]]'abcdefghijklmnopqrstuvwxyz') { $VK["$ch"] = [int][char]::ToUpper($ch) }
foreach ($ch in [char[]]'0123456789') { $VK["$ch"] = [int]$ch }
$VK['plus'] = 0xBB; $VK['minus'] = 0xBD; $VK['comma'] = 0xBC; $VK['period'] = 0xBE; $VK['/'] = 0xBF; $VK['.'] = 0xBE; $VK[','] = 0xBC

# Shortcuts that open a way to run commands (Run box, admin menu, sign-out screen) aren't sent.
$BLOCKED_KEYS = @('win+r', 'win+x', 'ctrl+alt+delete', 'ctrl+alt+del', 'ctrl+shift+esc', 'win+l')

function FrontApp {
  $h = [GLNative]::GetForegroundWindow()
  return AppOf ([int][GLNative]::ProcessOf($h))
}

function Element([int]$id) {
  if (-not $script:els.ContainsKey($id)) { throw "There's no control $id. Read the window again." }
  return $script:els[$id]
}
function Center($e) {
  $r = $e.Current.BoundingRectangle
  if ($r.IsEmpty -or [double]::IsInfinity($r.Width)) { throw 'That control is not on screen.' }
  return @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
}
function CheckPoint([int]$x, [int]$y) {
  $h = [GLNative]::TopWindowAt($x, $y)
  $app = AppOf ([int][GLNative]::ProcessOf($h))
  $off = OffLimits $app
  if ($off) { throw "That spot is in $off, which Ghostline doesn't control." }
}

function Step($target, $s) {
  $w = FindWindow $target
  $info = WinInfo $w
  if ($info.offLimits) { throw "Ghostline doesn't control $($info.offLimits)." }
  $what = "$($s.do)"
  if ($what -ne 'wait') { [void][GLNative]::Focus([IntPtr]$info.hwnd) }
  $front = OffLimits (FrontApp)
  if ($front -and $what -ne 'wait') { throw "$front is in front, and Ghostline doesn't control it." }
  $restore = [GLNative]::Cursor()
  try {
    switch ($what) {
      'focus' { if ($s.id) { (Element $s.id).SetFocus() } ; return 'focused' }
      'wait' { Start-Sleep -Milliseconds ([math]::Min([int]$s.ms, 5000)); return 'waited' }
      'invoke' {
        $e = Element $s.id
        $o = $null
        if ($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$o)) { $o.Invoke(); return "pressed [$($s.id)]" }
        if ($e.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$o)) { $o.Toggle(); return "toggled [$($s.id)]" }
        if ($e.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$o)) { $o.Select(); return "selected [$($s.id)]" }
        if ($e.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$o)) {
          if ($o.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Expanded) { $o.Collapse() } else { $o.Expand() }
          return "expanded/collapsed [$($s.id)]"
        }
        $p = Center $e; CheckPoint $p[0] $p[1]; [GLNative]::Click($p[0], $p[1], 'left', 1); return "clicked [$($s.id)]"
      }
      { $_ -in 'click', 'double_click', 'right_click' } {
        $button = 'left'; $count = 1
        if ($what -eq 'right_click') { $button = 'right' }
        if ($what -eq 'double_click') { $count = 2 }
        if ($s.id) { $p = Center (Element $s.id) } else { $p = @([int]$s.x, [int]$s.y) }
        CheckPoint $p[0] $p[1]
        [GLNative]::Click($p[0], $p[1], $button, $count)
        if ($s.id) { return "$what [$($s.id)]" } else { return "$what at ($($p[0]), $($p[1]))" }
      }
      'set_value' {
        $e = Element $s.id
        if ($e.Current.IsPassword) { throw "That's a password field. Ghostline never types passwords." }
        $o = $null
        if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$o)) { $o.SetValue("$($s.text)"); return "set [$($s.id)]" }
        $e.SetFocus(); Start-Sleep -Milliseconds 80; [GLNative]::Keys(@(0x11), 0x41); [GLNative]::Type("$($s.text)"); return "typed into [$($s.id)]"
      }
      'type' {
        if ($s.id) { (Element $s.id).SetFocus(); Start-Sleep -Milliseconds 80 }
        $f = $AE::FocusedElement
        if ($f -and $f.Current.IsPassword) { throw "The focused field is a password field. Ghostline never types passwords." }
        [GLNative]::Type("$($s.text)")
        return "typed $(("$($s.text)").Length) characters"
      }
      'key' {
        $combo = ("$($s.keys)").ToLower() -replace '\s', ''
        if ($BLOCKED_KEYS -contains $combo) { throw "Ghostline doesn't press $combo." }
        $parts = $combo.Split('+')
        $mods = @(); $key = $null
        foreach ($k in $parts) {
          if (-not $VK.ContainsKey($k)) { throw "Unknown key `"$k`"." }
          if ($k -in 'ctrl', 'control', 'shift', 'alt', 'win', 'windows') { $mods += [uint16]$VK[$k] } else { $key = [uint16]$VK[$k] }
        }
        if ($null -eq $key) { if ($mods.Count -eq 1 -and $mods[0] -eq 0x5B) { throw 'Opening the Start menu is not allowed; use open for apps.' } ; $key = $mods[-1]; $mods = @($mods | Select-Object -SkipLast 1) }
        [GLNative]::Keys([uint16[]]$mods, $key)
        return "pressed $combo"
      }
      'scroll' {
        if ($s.id) { $p = Center (Element $s.id) } elseif ($s.x) { $p = @([int]$s.x, [int]$s.y) } else { $r = $info.rect; $p = @([int]($r[0] + $r[2] / 2), [int]($r[1] + $r[3] / 2)) }
        CheckPoint $p[0] $p[1]
        $n = [math]::Max(1, [math]::Min(20, [int]$s.amount)); if (-not $s.amount) { $n = 5 }
        $dir = "$($s.dir)"
        $amount = $n; if ($dir -eq 'down' -or $dir -eq 'right') { $amount = -$n }
        [GLNative]::Scroll($p[0], $p[1], $amount, ($dir -eq 'left' -or $dir -eq 'right'))
        return "scrolled $dir"
      }
      default { throw "Unknown step `"$what`"." }
    }
  } finally {
    # Give the cursor back where the user left it.
    if ($what -in 'click', 'double_click', 'right_click', 'scroll', 'invoke') { [void][GLNative]::SetCursorPos($restore[0], $restore[1]) }
  }
}

function Reply($id, $ok, $value) {
  if ($ok) { $o = [ordered]@{ id = $id; ok = $true; result = $value } } else { $o = [ordered]@{ id = $id; ok = $false; error = "$value" } }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 8))
  [Console]::Out.Flush()
}

Reply 0 $true 'ready'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $req = $null
  try {
    $req = $line | ConvertFrom-Json
    switch ("$($req.cmd)") {
      'windows' { Reply $req.id $true (TopWindows) }
      'read' { $m = 250; if ($req.max) { $m = [int]$req.max }; Reply $req.id $true (ReadWindow $req.window $m) }
      'whois' { Reply $req.id $true (WinInfo (FindWindow $req.window)) }
      'step' { Reply $req.id $true (Step $req.window $req.step) }
      'ping' { Reply $req.id $true 'pong' }
      default { Reply $req.id $false "Unknown command $($req.cmd)" }
    }
  } catch {
    $rid = 0; if ($req) { $rid = $req.id }
    Reply $rid $false $_.Exception.Message
  }
}

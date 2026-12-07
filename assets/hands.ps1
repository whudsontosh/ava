# Ava "hands": sees windows, reads their controls and works them, through Windows UI Automation and SendInput.
# Same idea as Roamies' hands-win (Rust): one command in, one JSON line out. Runs as a long-lived PowerShell 5.1
# process (built into Windows, nothing to install); Ava talks to it over stdin/stdout.
#
#   {"id":1,"cmd":"windows"}                                   visible top-level windows, front one marked
#   {"id":2,"cmd":"read","window":"front"}                     a window's controls, numbered (ids for act)
#   {"id":3,"cmd":"step","window":"front","step":{...}}        one action: click, invoke, set_value, type, key, scroll, focus
#   {"id":4,"cmd":"whois","window":"notepad"}                  which window/app a target means (for permission prompts)
#   {"id":5,"cmd":"ocr","window":"front"} or "rect":[x,y,w,h]  the text on screen there, lines and words with rectangles
#
# Safety, as in Roamies: never acts in terminals, system tools, credential prompts or password managers (HANDS_OFF),
# never types into password fields, and Ava itself asks you before it controls each app.
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch { }

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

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

  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);
  // Real screen pixels everywhere (positions, UI Automation rectangles, SetCursorPos). The process-wide call fails
  // silently when PowerShell already has a DPI setting, and then Windows rescales every coordinate on screens with
  // display scaling (125 %, 150 %...); the per-thread call always works, so both are used.
  public static void DpiAware() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { }
  }
  /** 0 = unaware, 1 = system aware, 2 = per-monitor aware (what we need). */
  public static int Awareness() { try { return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()); } catch { return -1; } }
  public static int[] VirtualScreen() { return new int[] { GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79) }; }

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

  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  const uint MDOWN = 0x20, MUP = 0x40, MOVE = 0x1, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000;
  static uint Down(string b) { return b == "right" ? RDOWN : b == "middle" ? MDOWN : LDOWN; }
  static uint Up(string b) { return b == "right" ? RUP : b == "middle" ? MUP : LUP; }

  // Move the pointer with a real input event (some apps ignore SetCursorPos-only moves while dragging).
  public static void MoveTo(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = Math.Max(2, GetSystemMetrics(78)), vh = Math.Max(2, GetSystemMetrics(79));
    var i = M(MOVE | ABSOLUTE | VIRTUALDESK, 0);
    i.u.mi.dx = (int)Math.Round((x - vx) * 65535.0 / (vw - 1));
    i.u.mi.dy = (int)Math.Round((y - vy) * 65535.0 / (vh - 1));
    Send(new INPUT[] { i });
    SetCursorPos(x, y);
  }

  // Ease the pointer from where it is to (x, y) over ms milliseconds, like a hand would.
  public static void Glide(int x, int y, int ms) {
    int[] c = Cursor();
    int steps = Math.Max(6, Math.Min(90, ms / 12));
    for (int k = 1; k <= steps; k++) {
      double t = (double)k / steps, e = t < 0.5 ? 2 * t * t : 1 - Math.Pow(-2 * t + 2, 2) / 2;
      MoveTo((int)Math.Round(c[0] + (x - c[0]) * e), (int)Math.Round(c[1] + (y - c[1]) * e));
      Thread.Sleep(Math.Max(1, ms / steps));
    }
  }

  static void Mods(ushort[] mods, bool down) {
    if (mods == null) return;
    if (down) { foreach (var m in mods) Send(new INPUT[] { K(m, 0, IsExtended(m) ? EXTENDED : 0) }); }
    else { for (int i = mods.Length - 1; i >= 0; i--) Send(new INPUT[] { K(mods[i], 0, (IsExtended(mods[i]) ? EXTENDED : 0) | KEYUP) }); }
  }

  public static void Click(int x, int y, string button, int count) { ClickEx(x, y, button, count, null, 0); }

  // Click with any button, 1 to 3 times, optionally holding modifier keys or holding the button down (long press).
  public static void ClickEx(int x, int y, string button, int count, ushort[] mods, int holdMs) {
    MoveTo(x, y); Thread.Sleep(30);
    Mods(mods, true);
    try {
      for (int i = 0; i < count; i++) {
        Send(new INPUT[] { M(Down(button), 0) });
        if (holdMs > 0) Thread.Sleep(holdMs);
        Send(new INPUT[] { M(Up(button), 0) });
        Thread.Sleep(count > 1 ? 45 : 60);
      }
    } finally { Mods(mods, false); }
  }

  // Press at the first point, move through the rest, let go at the last: drag and drop, sliders, selecting, drawing.
  public static void Drag(int[] xs, int[] ys, string button, ushort[] mods, int ms) {
    MoveTo(xs[0], ys[0]); Thread.Sleep(40);
    Mods(mods, true);
    Send(new INPUT[] { M(Down(button), 0) });
    try {
      Thread.Sleep(90);
      MoveTo(xs[0] + 3, ys[0] + 3); Thread.Sleep(30); // past the drag threshold
      int per = Math.Max(40, ms / Math.Max(1, xs.Length - 1));
      for (int k = 1; k < xs.Length; k++) Glide(xs[k], ys[k], per);
      Thread.Sleep(90);
    } finally {
      Send(new INPUT[] { M(Up(button), 0) });
      Mods(mods, false);
    }
  }

  // If anything went wrong mid-gesture, make sure no button or modifier is left held down.
  public static void ReleaseAll() {
    Send(new INPUT[] { M(LUP, 0), M(RUP, 0), M(MUP, 0) });
    Mods(new ushort[] { 0x11, 0x10, 0x12 }, false);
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
  'startmenuexperiencehost' = 'Start menu'; 'shellexperiencehost' = 'Windows shell'; 'ghostline' = 'Ava'; 'ava' = 'Ava'
}

# Ava's own windows (the installed app, or Electron in a dev run): never the "front" window you mean.
$SELF = @('ava', 'ghostline', 'electron')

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

# The monitor the mouse is on (real pixels): the screen the user is working on.
function MouseMonitor {
  $c = [GLNative]::Cursor()
  return [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point $c[0], $c[1])).Bounds
}
function OnMonitor($rect, $b) {
  if (-not $rect) { return $false }
  $cx = $rect[0] + $rect[2] / 2; $cy = $rect[1] + $rect[3] / 2
  return ($cx -ge $b.X -and $cx -lt ($b.X + $b.Width) -and $cy -ge $b.Y -and $cy -lt ($b.Y + $b.Height))
}

function TopWindows {
  $fg = [GLNative]::GetForegroundWindow().ToInt64()
  $mon = MouseMonitor
  $list = @()
  foreach ($w in $AE::RootElement.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
    try {
      $c = $w.Current
      if ($c.IsOffscreen -or -not $c.Name) { continue }
      $rect = RectOf $c.BoundingRectangle
      if (-not $rect) { continue }
      $app = AppOf $c.ProcessId
      $list += [ordered]@{ hwnd = [int64]$c.NativeWindowHandle; title = (Cut $c.Name 100); app = $app; rect = $rect; front = ([int64]$c.NativeWindowHandle -eq $fg); here = (OnMonitor $rect $mon); offLimits = (OffLimits $app) }
    } catch { }
  }
  return ,$list
}

# "front", a window handle, or part of a title / app name.
function FindWindow($target) {
  if ($null -eq $target -or "$target" -eq '' -or "$target" -eq 'front') {
    # The front window that isn't Ava itself, on the monitor the mouse is on: when you ask from Ava's prompt,
    # its overlay has focus, but you mean the app underneath, on the screen you're using. Top-level windows come
    # in z-order, topmost first; if nothing is open on that monitor, the topmost anywhere.
    $all = @(TopWindows | ForEach-Object { $_ } | Where-Object { $SELF -notcontains $_.app.ToLower() })
    if ($all.Count -eq 0) { throw 'No window is open.' }
    $pick = $all | Where-Object { $_.here } | Select-Object -First 1
    if (-not $pick) { $pick = $all[0] }
    return $AE::FromHandle([IntPtr]$pick.hwnd)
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
  if ($info.offLimits) { throw "Ava doesn't read or control $($info.offLimits)." }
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
  if ($off) { throw "That spot is in $off, which Ava doesn't control." }
}

$MOUSE_STEPS = @('click', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'wait')

function ModKeys($list) {
  $out = @()
  foreach ($m in @($list)) {
    $k = "$m".ToLower().Trim()
    if ($k -eq '') { continue }
    if ($k -notin 'ctrl', 'control', 'shift', 'alt') { throw "Only ctrl, shift and alt can be held while using the mouse (not `"$k`")." }
    $out += [uint16]$VK[$k]
  }
  return [uint16[]]$out
}
function Button($s) {
  $b = "$($s.button)".ToLower()
  if ($b -eq '') { return 'left' }
  if ($b -notin 'left', 'right', 'middle') { throw "Unknown mouse button `"$b`"." }
  return $b
}
function PointOf($s, [string]$prefix) {
  $idv = $s."${prefix}id"; $xv = $s."${prefix}x"; $yv = $s."${prefix}y"
  if ($idv) { return (Center (Element $idv)) }
  if ($null -ne $xv -and $null -ne $yv) { return @([int]$xv, [int]$yv) }
  return $null
}

function Step($target, $s) {
  $what = "$($s.do)"
  $screen = ("$target" -eq '@screen')
  if ($screen) {
    # Screen-wide mouse: no window is brought forward; every point is checked instead.
    if ($what -notin $MOUSE_STEPS) { throw "On the whole screen only mouse steps work (click, move, drag, scroll, wait), not $what." }
    $info = $null
  } else {
    $w = FindWindow $target
    $info = WinInfo $w
    if ($info.offLimits) { throw "Ava doesn't control $($info.offLimits)." }
    if ($what -ne 'wait' -and $what -ne 'move') { [void][GLNative]::Focus([IntPtr]$info.hwnd) }
    $front = OffLimits (FrontApp)
    if ($front -and $what -notin 'wait', 'move') { throw "$front is in front, and Ava doesn't control it." }
  }
  $restore = [GLNative]::Cursor()
  try {
    switch ($what) {
      'move' {
        $p = PointOf $s ''
        if (-not $p) { throw 'move needs an id or x, y.' }
        CheckPoint $p[0] $p[1]
        [GLNative]::Glide($p[0], $p[1], 220)
        return "pointer at ($($p[0]), $($p[1])), left there (hovering)"
      }
      'drag' {
        $pts = @()
        $a = PointOf $s ''
        if ($a) { $pts += , $a }
        foreach ($q in @($s.path)) { if ($null -ne $q -and $null -ne $q.x) { $pts += , @([int]$q.x, [int]$q.y) } }
        $b = PointOf $s 'to_'
        if ($b) { $pts += , $b }
        if ($pts.Count -lt 2) { throw 'drag needs a start (id or x, y) and an end (to_id or to_x, to_y), or a path of points.' }
        if ($pts.Count -gt 60) { $pts = $pts[0..59] }
        foreach ($q in $pts) { CheckPoint $q[0] $q[1] }
        $ms = 500; if ($s.ms) { $ms = [math]::Max(150, [math]::Min(4000, [int]$s.ms)) }
        $xs = [int[]]@($pts | ForEach-Object { $_[0] }); $ys = [int[]]@($pts | ForEach-Object { $_[1] })
        [GLNative]::Drag($xs, $ys, (Button $s), (ModKeys $s.mods), $ms)
        return "dragged from ($($xs[0]), $($ys[0])) to ($($xs[-1]), $($ys[-1]))"
      }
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
        $button = Button $s; $count = 1
        if ($what -eq 'right_click') { $button = 'right' }
        if ($what -eq 'double_click') { $count = 2 }
        if ($s.clicks) { $count = [math]::Max(1, [math]::Min(3, [int]$s.clicks)) }
        $hold = 0; if ($s.hold_ms) { $hold = [math]::Max(0, [math]::Min(3000, [int]$s.hold_ms)) }
        $p = PointOf $s ''
        if (-not $p) { throw "$what needs an id or x, y." }
        CheckPoint $p[0] $p[1]
        $mods = ModKeys $s.mods
        [GLNative]::ClickEx($p[0], $p[1], $button, $count, $mods, $hold)
        $how = "$button x$count"; if ($mods.Count) { $how += " with $((@($s.mods)) -join '+')" }; if ($hold) { $how += " held $hold ms" }
        if ($s.id) { return "clicked [$($s.id)] ($how)" } else { return "clicked at ($($p[0]), $($p[1])) ($how)" }
      }
      'set_value' {
        $e = Element $s.id
        if ($e.Current.IsPassword) { throw "That's a password field. Ava never types passwords." }
        $o = $null
        if ($e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$o)) { $o.SetValue("$($s.text)"); return "set [$($s.id)]" }
        $e.SetFocus(); Start-Sleep -Milliseconds 80; [GLNative]::Keys(@(0x11), 0x41); [GLNative]::Type("$($s.text)"); return "typed into [$($s.id)]"
      }
      'type' {
        if ($s.id) { (Element $s.id).SetFocus(); Start-Sleep -Milliseconds 80 }
        $f = $AE::FocusedElement
        if ($f -and $f.Current.IsPassword) { throw "The focused field is a password field. Ava never types passwords." }
        [GLNative]::Type("$($s.text)")
        return "typed $(("$($s.text)").Length) characters"
      }
      'key' {
        $combo = ("$($s.keys)").ToLower() -replace '\s', ''
        if ($BLOCKED_KEYS -contains $combo) { throw "Ava doesn't press $combo." }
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
        $p = PointOf $s ''
        if (-not $p) {
          if (-not $info) { throw 'scroll on the screen needs x, y.' }
          $r = $info.rect; $p = @([int]($r[0] + $r[2] / 2), [int]($r[1] + $r[3] / 2))
        }
        CheckPoint $p[0] $p[1]
        $n = [math]::Max(1, [math]::Min(20, [int]$s.amount)); if (-not $s.amount) { $n = 5 }
        $dir = "$($s.dir)"
        $amount = $n; if ($dir -eq 'down' -or $dir -eq 'right') { $amount = -$n }
        [GLNative]::Scroll($p[0], $p[1], $amount, ($dir -eq 'left' -or $dir -eq 'right'))
        return "scrolled $dir"
      }
      default { throw "Unknown step `"$what`"." }
    }
  } catch {
    if ($what -in 'click', 'double_click', 'right_click', 'drag') { [GLNative]::ReleaseAll() }
    throw
  } finally {
    # Give the cursor back where the user left it (unless the step was to hover, or keep_cursor was asked for).
    if (($what -in 'click', 'double_click', 'right_click', 'scroll', 'invoke', 'drag') -and -not $s.keep_cursor) { [void][GLNative]::SetCursorPos($restore[0], $restore[1]) }
  }
}

# ---- Text on screen (Windows' built-in OCR, Windows.Media.Ocr) ---------------------------------------------------
# For apps and pages that don't tell UI Automation what they show (games, canvases, some browsers and installers).
# The area is captured from the screen, so the window has to be in front: it's brought forward first.
$script:ocrReady = $null
$script:ocrError = ''
function OcrInit {
  if ($null -ne $script:ocrReady) { return $script:ocrReady }
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
    $script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    $script:ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $script:ocrEngine) { $script:ocrError = 'Windows has no text-recognition language installed (Settings > Time & language > Language: add the OCR feature).' }
    $script:ocrReady = ($null -ne $script:ocrEngine)
  } catch { $script:ocrReady = $false; $script:ocrError = $_.Exception.Message }
  return $script:ocrReady
}
function Await($op, [Type]$type) {
  $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(20000)) { throw 'Text recognition took too long.' }
  return $task.Result
}

function OcrRect([int]$x, [int]$y, [int]$w, [int]$h) {
  if (-not (OcrInit)) { throw "Text recognition isn't available: $($script:ocrError)" }
  if ($w -lt 4 -or $h -lt 4) { throw 'That area is too small to read.' }
  $max = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  # Small UI text reads better enlarged; very large areas are shrunk to what the engine accepts.
  $k = 2.0
  if ([math]::Max($w, $h) * $k -gt $max) { $k = [math]::Min(1.0, $max / [double][math]::Max($w, $h)) }
  $src = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($src)
  $g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $g.Dispose()
  $sw = [math]::Max(1, [int]($w * $k)); $sh = [math]::Max(1, [int]($h * $k))
  $img = New-Object System.Drawing.Bitmap $sw, $sh
  $g = [System.Drawing.Graphics]::FromImage($img)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.DrawImage($src, 0, 0, $sw, $sh)
  $g.Dispose(); $src.Dispose()
  $file = Join-Path ([System.IO.Path]::GetTempPath()) ("ava-ocr-{0}.png" -f [System.Diagnostics.Process]::GetCurrentProcess().Id)
  $img.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $img.Dispose()
  $stream = $null
  try {
    $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($file)) ([Windows.Storage.StorageFile])
    $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($script:ocrEngine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
  } finally {
    if ($stream) { $stream.Dispose() }
    Remove-Item $file -ErrorAction SilentlyContinue
  }
  $lines = @()
  foreach ($ln in $res.Lines) {
    $words = @()
    $x0 = [int]::MaxValue; $y0 = [int]::MaxValue; $x1 = [int]::MinValue; $y1 = [int]::MinValue
    foreach ($wd in $ln.Words) {
      $r = $wd.BoundingRect
      $rx = [int]($x + $r.X / $k); $ry = [int]($y + $r.Y / $k); $rw = [int]([math]::Ceiling($r.Width / $k)); $rh = [int]([math]::Ceiling($r.Height / $k))
      $words += , [ordered]@{ t = $wd.Text; r = @($rx, $ry, $rw, $rh) }
      $x0 = [math]::Min($x0, $rx); $y0 = [math]::Min($y0, $ry); $x1 = [math]::Max($x1, $rx + $rw); $y1 = [math]::Max($y1, $ry + $rh)
    }
    if ($words.Count -eq 0) { continue }
    $lines += , [ordered]@{ text = $ln.Text; rect = @($x0, $y0, ($x1 - $x0), ($y1 - $y0)); words = $words }
    if ($lines.Count -ge 400) { break }
  }
  return [ordered]@{ area = @($x, $y, $w, $h); lines = $lines; language = $script:ocrEngine.RecognizerLanguage.LanguageTag }
}

# Read the text in a window (brought to the front), an area, or the screen under the mouse.
function ReadText($req) {
  if ($null -ne $req.rect) {
    $r = @($req.rect)
    $cx = [int]($r[0] + $r[2] / 2); $cy = [int]($r[1] + $r[3] / 2)
    CheckPoint $cx $cy
    return (OcrRect ([int]$r[0]) ([int]$r[1]) ([int]$r[2]) ([int]$r[3]))
  }
  if ("$($req.window)" -eq '@screen') {
    [void](OcrInit)
    $c = [GLNative]::Cursor()
    $b = [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point $c[0], $c[1])).Bounds
    return (OcrRect $b.X $b.Y $b.Width $b.Height)
  }
  $w = FindWindow $req.window
  $info = WinInfo $w
  if ($info.offLimits) { throw "Ava doesn't read or control $($info.offLimits)." }
  if (-not $info.rect) { throw 'That window is not on screen.' }
  [void][GLNative]::Focus([IntPtr]$info.hwnd)
  Start-Sleep -Milliseconds 120
  $r = $info.rect
  # Only the part that's on a screen can be captured.
  $vs = [GLNative]::VirtualScreen()
  $x = [math]::Max($r[0], $vs[0]); $y = [math]::Max($r[1], $vs[1])
  $x2 = [math]::Min($r[0] + $r[2], $vs[0] + $vs[2]); $y2 = [math]::Min($r[1] + $r[3], $vs[1] + $vs[3])
  $out = OcrRect ([int]$x) ([int]$y) ([int]($x2 - $x)) ([int]($y2 - $y))
  $out['window'] = $info
  return $out
}

# A screenshot of the monitor the mouse is on (by the helper's own reading of the cursor, in real pixels, so it
# can't be confused by display scaling), or of the monitor containing a point, sized for Claude:
# at most 1568 px on the long edge and about 1.1 megapixels. Bounds are real screen pixels.
function Shot($req) {
  if ($null -ne $req.at) { $p = @($req.at); $b = [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point ([int]$p[0]), ([int]$p[1]))).Bounds }
  else { $b = MouseMonitor }
  $w = $b.Width; $h = $b.Height
  $k = [math]::Min(1.0, [math]::Min(1568.0 / [math]::Max($w, $h), [math]::Sqrt(1100000.0 / ($w * $h))))
  if ($req.full) { $k = 1.0 }
  $src = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($src)
  $g.CopyFromScreen($b.X, $b.Y, 0, 0, (New-Object System.Drawing.Size $w, $h))
  $g.Dispose()
  $sw = [math]::Max(1, [int][math]::Round($w * $k)); $sh = [math]::Max(1, [int][math]::Round($h * $k))
  $img = $src
  if ($sw -ne $w -or $sh -ne $h) {
    $img = New-Object System.Drawing.Bitmap $sw, $sh
    $g = [System.Drawing.Graphics]::FromImage($img)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($src, 0, 0, $sw, $sh)
    $g.Dispose(); $src.Dispose()
  }
  # Written to a file, not sent as text: Windows PowerShell's JSON writer refuses strings over ~2 MB, which a
  # full-resolution capture exceeds.
  $script:shotN = 1 + [int]$script:shotN
  $file = Join-Path ([System.IO.Path]::GetTempPath()) ("ava-shot-{0}-{1}.jpg" -f [System.Diagnostics.Process]::GetCurrentProcess().Id, $script:shotN)
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $q = 82; if ($req.full) { $q = 92 }  # full-size pictures are cropped (ask about an area), so keep text crisp
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$q)
  $img.Save($file, $enc, $ep)
  $img.Dispose()
  $c = [GLNative]::Cursor()
  return [ordered]@{ file = $file; bounds = @($b.X, $b.Y, $w, $h); imgW = $sw; imgH = $sh; cursor = @($c[0], $c[1]); byMouse = ($null -eq $req.at) }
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
    [GLNative]::DpiAware()
    $req = $line | ConvertFrom-Json
    switch ("$($req.cmd)") {
      'windows' { Reply $req.id $true (TopWindows) }
      'read' { $m = 250; if ($req.max) { $m = [int]$req.max }; Reply $req.id $true (ReadWindow $req.window $m) }
      'whois' { Reply $req.id $true (WinInfo (FindWindow $req.window)) }
      'at' {
        $h = [GLNative]::TopWindowAt([int]$req.x, [int]$req.y)
        if ($h -eq [IntPtr]::Zero) { throw 'Nothing is at that spot.' }
        Reply $req.id $true (WinInfo ($AE::FromHandle($h)))
      }
      'step' { Reply $req.id $true (Step $req.window $req.step) }
      'ping' { Reply $req.id $true 'pong' }
      'ocr' { Reply $req.id $true (ReadText $req) }
      'shot' { Reply $req.id $true (Shot $req) }
      'cursortest' {
        # Put the pointer on a point, read where Windows says it is, put it back (for the self-test).
        $was = [GLNative]::Cursor()
        [GLNative]::MoveTo([int]$req.x, [int]$req.y); Start-Sleep -Milliseconds 60
        $got = [GLNative]::Cursor()
        [void][GLNative]::SetCursorPos($was[0], $was[1])
        Reply $req.id $true ([ordered]@{ got = $got; was = $was })
      }
      'speechcheck' {
        $n = 0; $err = ''
        try { Add-Type -AssemblyName System.Speech; $n = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()).Count } catch { $err = $_.Exception.Message }
        Reply $req.id $true ([ordered]@{ recognizers = $n; error = $err })
      }
      'ocrcheck' { $ok = OcrInit; $lang = ''; if ($ok) { $lang = $script:ocrEngine.RecognizerLanguage.LanguageTag }; Reply $req.id $true ([ordered]@{ ok = $ok; language = $lang; error = $script:ocrError }) }
      'screen' { Reply $req.id $true ([ordered]@{ awareness = [GLNative]::Awareness(); virtual = [GLNative]::VirtualScreen(); cursor = [GLNative]::Cursor() }) }
      default { Reply $req.id $false "Unknown command $($req.cmd)" }
    }
  } catch {
    $rid = 0; if ($req) { $rid = $req.id }
    Reply $rid $false $_.Exception.Message
  }
}

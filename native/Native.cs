// Windows input and window helpers (user32), from the earlier script's embedded C#.
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace AvaHands {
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

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO mi);

  /// <summary>The monitor containing a point (real pixels): x, y, width, height.</summary>
  public static int[] MonitorAt(int x, int y) {
    var p = new POINT(); p.X = x; p.Y = y;
    IntPtr h = MonitorFromPoint(p, 2);
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (h == IntPtr.Zero || !GetMonitorInfo(h, ref mi)) return new int[] { 0, 0, 0, 0 };
    return new int[] { mi.rcMonitor.Left, mi.rcMonitor.Top, mi.rcMonitor.Right - mi.rcMonitor.Left, mi.rcMonitor.Bottom - mi.rcMonitor.Top };
  }
  /// <summary>The monitor the mouse is on.</summary>
  public static int[] MouseMonitor() { int[] c = Cursor(); return MonitorAt(c[0], c[1]); }
}
}

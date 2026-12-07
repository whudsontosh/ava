// ava-hands.exe: sees windows, reads their controls and works them, through Windows UI Automation and SendInput.
// A compiled program (it replaced a PowerShell script that Windows Security flagged). Same idea as Roamies'
// hands-win helper: one JSON command per line on stdin, one JSON reply per line on stdout.
//
//   {"id":1,"cmd":"windows"}                                   visible top-level windows, front one marked
//   {"id":2,"cmd":"read","window":"front"}                     a window's controls, numbered (ids for act)
//   {"id":3,"cmd":"step","window":"front","step":{...}}        one action: click, invoke, set_value, type, key, scroll...
//   {"id":4,"cmd":"whois","window":"notepad"}                  which window/app a target means (for permission prompts)
//   {"id":5,"cmd":"at","x":100,"y":200}                        the window at a screen point
//
// Safety, as in Roamies: never acts in terminals, system tools, credential prompts or password managers (HANDS_OFF),
// never types into password fields, and Ava itself asks you before it controls each app.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

namespace AvaHands
{
    public class Fail : Exception { public Fail(string m) : base(m) { } }

    public static class Program
    {
        static readonly Dictionary<string, string> HANDS_OFF = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            {"cmd","Command Prompt"},{"powershell","PowerShell"},{"powershell_ise","PowerShell"},{"pwsh","PowerShell"},
            {"windowsterminal","Windows Terminal"},{"openconsole","Windows Terminal"},{"conhost","Console"},{"mintty","mintty"},
            {"wsl","WSL"},{"wslhost","WSL"},{"wslg","WSL"},{"alacritty","Alacritty"},{"wezterm-gui","WezTerm"},{"wezterm","WezTerm"},
            {"hyper","Hyper"},{"tabby","Tabby"},{"warp","Warp"},{"putty","PuTTY"},{"regedit","Registry Editor"},
            {"mmc","Management Console"},{"taskmgr","Task Manager"},{"systemsettings","Settings"},{"consent","User Account Control"},
            {"credentialuibroker","Windows Security"},{"logonui","Windows sign-in"},{"sechealthui","Windows Security"},
            {"1password","1Password"},{"bitwarden","Bitwarden"},{"keepass","KeePass"},{"keepassxc","KeePassXC"},
            {"lastpass","LastPass"},{"dashlane","Dashlane"},{"nordpass","NordPass"},{"keeper","Keeper"},{"roboform","RoboForm"},
            {"devenv","Visual Studio"},{"searchhost","Windows Search"},{"searchapp","Windows Search"},
            {"startmenuexperiencehost","Start menu"},{"shellexperiencehost","Windows shell"},{"ghostline","Ava"},{"ava","Ava"},
            {"ava-hands","Ava"},{"ava-ocr","Ava"},
        };
        // Ava's own windows (the installed app, or Electron in a dev run): never the "front" window you mean.
        static readonly string[] SELF = { "ava", "ghostline", "electron" };
        // Control types worth listing even without a name.
        static readonly HashSet<string> INTERACTIVE = new HashSet<string> {
            "Button","Edit","CheckBox","RadioButton","ComboBox","Hyperlink","MenuItem","TabItem","ListItem","TreeItem","Slider",
            "Spinner","SplitButton","Document","MenuBar","Menu","Tab","DataItem","Thumb","ScrollBar" };
        // Shortcuts that open a way to run commands (Run box, admin menu, sign-out screen) aren't sent.
        static readonly string[] BLOCKED_KEYS = { "win+r", "win+x", "ctrl+alt+delete", "ctrl+alt+del", "ctrl+shift+esc", "win+l" };
        static readonly string[] MOUSE_STEPS = { "click", "double_click", "right_click", "move", "drag", "scroll", "wait" };
        static readonly Dictionary<string, ushort> VK = BuildVk();

        static Dictionary<int, AutomationElement> els = new Dictionary<int, AutomationElement>();

        static Dictionary<string, ushort> BuildVk()
        {
            var vk = new Dictionary<string, ushort> {
                {"ctrl",0x11},{"control",0x11},{"shift",0x10},{"alt",0x12},{"win",0x5B},{"windows",0x5B},
                {"enter",0x0D},{"return",0x0D},{"tab",0x09},{"esc",0x1B},{"escape",0x1B},{"space",0x20},{"backspace",0x08},
                {"delete",0x2E},{"del",0x2E},{"insert",0x2D},{"home",0x24},{"end",0x23},{"pageup",0x21},{"pagedown",0x22},
                {"up",0x26},{"down",0x28},{"left",0x25},{"right",0x27},{"menu",0x5D},{"apps",0x5D},
                {"plus",0xBB},{"minus",0xBD},{"comma",0xBC},{"period",0xBE},{"/",0xBF},{".",0xBE},{",",0xBC},
            };
            for (int i = 1; i <= 12; i++) vk["f" + i] = (ushort)(0x6F + i);
            foreach (char c in "abcdefghijklmnopqrstuvwxyz") vk[c.ToString()] = (ushort)char.ToUpperInvariant(c);
            foreach (char c in "0123456789") vk[c.ToString()] = (ushort)c;
            return vk;
        }

        // ---- small helpers ------------------------------------------------------------------------------------
        static string AppOf(int pid) { try { return Process.GetProcessById(pid).ProcessName; } catch { return ""; } }
        static string OffLimits(string app) { string v; return app != null && HANDS_OFF.TryGetValue(app, out v) ? v : null; }
        static int[] RectOf(System.Windows.Rect r)
        {
            if (r.IsEmpty || double.IsInfinity(r.Width) || r.Width <= 0 || r.Height <= 0) return null;
            return new[] { (int)r.X, (int)r.Y, (int)r.Width, (int)r.Height };
        }
        static string Cut(string s, int n)
        {
            if (s == null) return "";
            s = Regex.Replace(s, @"\s+", " ").Trim();
            return s.Length > n ? s.Substring(0, n) + "..." : s;
        }
        static bool OnMonitor(int[] rect, int[] b)
        {
            if (rect == null) return false;
            double cx = rect[0] + rect[2] / 2.0, cy = rect[1] + rect[3] / 2.0;
            return cx >= b[0] && cx < b[0] + b[2] && cy >= b[1] && cy < b[1] + b[3];
        }
        static Dictionary<string, object> O(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        // ---- windows ----------------------------------------------------------------------------------------------
        class Win { public long Hwnd; public string Title; public string App; public int[] Rect; public bool Front; public bool Here; public string Off; }

        static List<Win> TopWindows()
        {
            long fg = GLNative.GetForegroundWindow().ToInt64();
            int[] mon = GLNative.MouseMonitor();
            var list = new List<Win>();
            foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, Condition.TrueCondition))
            {
                try
                {
                    var c = w.Current;
                    if (c.IsOffscreen || string.IsNullOrEmpty(c.Name)) continue;
                    int[] rect = RectOf(c.BoundingRectangle);
                    if (rect == null) continue;
                    string app = AppOf(c.ProcessId);
                    list.Add(new Win { Hwnd = c.NativeWindowHandle, Title = Cut(c.Name, 100), App = app, Rect = rect, Front = c.NativeWindowHandle == fg, Here = OnMonitor(rect, mon), Off = OffLimits(app) });
                }
                catch { }
            }
            return list;
        }

        static Dictionary<string, object> WinJson(Win w)
        {
            return O("hwnd", w.Hwnd, "title", w.Title, "app", w.App, "rect", w.Rect, "front", w.Front, "here", w.Here, "offLimits", w.Off);
        }

        /// <summary>"front" (the top window on the monitor with the mouse), a window handle, or part of a title / app name.</summary>
        static AutomationElement FindWindow(string target)
        {
            if (string.IsNullOrEmpty(target) || target == "front")
            {
                var all = TopWindows().Where(w => !SELF.Contains(w.App.ToLowerInvariant())).ToList();
                if (all.Count == 0) throw new Fail("No window is open.");
                var pick = all.FirstOrDefault(w => w.Here) ?? all[0];
                return AutomationElement.FromHandle(new IntPtr(pick.Hwnd));
            }
            long n;
            if (long.TryParse(target, NumberStyles.Integer, CultureInfo.InvariantCulture, out n) && n > 0) return AutomationElement.FromHandle(new IntPtr(n));
            string t = target.ToLowerInvariant();
            Win best = null;
            foreach (var w in TopWindows())
            {
                if (w.App.ToLowerInvariant() == t) { best = w; break; }
                if (best == null && (w.Title.ToLowerInvariant().Contains(t) || w.App.ToLowerInvariant().Contains(t))) best = w;
            }
            if (best == null) throw new Fail("No open window matches \"" + target + "\".");
            return AutomationElement.FromHandle(new IntPtr(best.Hwnd));
        }

        static Dictionary<string, object> WinInfo(AutomationElement w)
        {
            var c = w.Current;
            string app = AppOf(c.ProcessId);
            return O("hwnd", (long)c.NativeWindowHandle, "title", Cut(c.Name, 100), "app", app, "rect", RectOf(c.BoundingRectangle), "offLimits", OffLimits(app));
        }

        static Dictionary<string, object> ReadWindow(string target, int max)
        {
            var w = FindWindow(target);
            var info = WinInfo(w);
            if (info["offLimits"] != null) throw new Fail("Ava doesn't read or control " + info["offLimits"] + ".");
            var cr = new CacheRequest();
            foreach (var p in new AutomationProperty[] {
                AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty,
                AutomationElement.IsEnabledProperty, AutomationElement.AutomationIdProperty, AutomationElement.IsPasswordProperty,
                AutomationElement.IsOffscreenProperty, AutomationElement.HasKeyboardFocusProperty,
                AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty,
                AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty,
                AutomationElement.IsSelectionItemPatternAvailableProperty, ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty })
                cr.Add(p);
            AutomationElementCollection all;
            using (cr.Activate()) all = w.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            els = new Dictionary<int, AutomationElement>();
            var outList = new List<object>();
            int id = 0, total = 0;
            foreach (AutomationElement e in all)
            {
                total++;
                try
                {
                    var c = e.Cached;
                    if (c.IsOffscreen) continue;
                    int[] rect = RectOf(c.BoundingRectangle);
                    if (rect == null) continue;
                    string role = (c.ControlType != null ? c.ControlType.ProgrammaticName : "").Replace("ControlType.", "");
                    string name = Cut(c.Name, 80);
                    if (name == "" && !INTERACTIVE.Contains(role)) continue;
                    if (role == "Text" && name == "") continue;
                    id++;
                    els[id] = e;
                    var item = O("id", id, "role", role, "name", name, "rect", rect);
                    if (!c.IsEnabled) item["disabled"] = true;
                    if (c.HasKeyboardFocus) item["focused"] = true;
                    if (c.IsPassword) item["password"] = true;
                    else if (true.Equals(e.GetCachedPropertyValue(AutomationElement.IsValuePatternAvailableProperty)))
                    {
                        var v = e.GetCachedPropertyValue(ValuePattern.ValueProperty) as string;
                        if (!string.IsNullOrEmpty(v) && v != name) item["value"] = Cut(v, 80);
                    }
                    if (true.Equals(e.GetCachedPropertyValue(AutomationElement.IsTogglePatternAvailableProperty)))
                    {
                        var ts = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty);
                        if (ts is ToggleState) item["checked"] = (ToggleState)ts == ToggleState.On;
                    }
                    outList.Add(item);
                    if (id >= max) break;
                }
                catch { }
            }
            return O("window", info, "elements", outList, "truncated", id >= max, "scanned", total);
        }

        // ---- acting -----------------------------------------------------------------------------------------------
        static string FrontApp() { return AppOf((int)GLNative.ProcessOf(GLNative.GetForegroundWindow())); }

        static AutomationElement Element(int id)
        {
            AutomationElement e;
            if (!els.TryGetValue(id, out e)) throw new Fail("There's no control " + id + ". Read the window again.");
            return e;
        }
        static int[] Center(AutomationElement e)
        {
            var r = e.Current.BoundingRectangle;
            if (r.IsEmpty || double.IsInfinity(r.Width)) throw new Fail("That control is not on screen.");
            return new[] { (int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2) };
        }
        static void CheckPoint(int x, int y)
        {
            IntPtr h = GLNative.TopWindowAt(x, y);
            string off = OffLimits(AppOf((int)GLNative.ProcessOf(h)));
            if (off != null) throw new Fail("That spot is in " + off + ", which Ava doesn't control.");
        }
        static ushort[] ModKeys(List<object> list)
        {
            var outList = new List<ushort>();
            foreach (var m in list)
            {
                string k = (m == null ? "" : m.ToString()).ToLowerInvariant().Trim();
                if (k == "") continue;
                if (k != "ctrl" && k != "control" && k != "shift" && k != "alt") throw new Fail("Only ctrl, shift and alt can be held while using the mouse (not \"" + k + "\").");
                outList.Add(VK[k]);
            }
            return outList.ToArray();
        }
        static string Button(Req s)
        {
            string b = s.Str("button").ToLowerInvariant();
            if (b == "") return "left";
            if (b != "left" && b != "right" && b != "middle") throw new Fail("Unknown mouse button \"" + b + "\".");
            return b;
        }
        static int[] PointOf(Req s, string prefix)
        {
            if (s.Has(prefix + "id") && s.Int(prefix + "id", 0) > 0) return Center(Element(s.Int(prefix + "id", 0)));
            if (s.Has(prefix + "x") && s.Has(prefix + "y")) return new[] { s.Int(prefix + "x", 0), s.Int(prefix + "y", 0) };
            return null;
        }

        static string Step(string target, Req s)
        {
            string what = s.Str("do");
            bool screen = target == "@screen";
            Dictionary<string, object> info = null;
            if (screen)
            {
                if (!MOUSE_STEPS.Contains(what)) throw new Fail("On the whole screen only mouse steps work (click, move, drag, scroll, wait), not " + what + ".");
            }
            else
            {
                var w = FindWindow(target);
                info = WinInfo(w);
                if (info["offLimits"] != null) throw new Fail("Ava doesn't control " + info["offLimits"] + ".");
                if (what != "wait" && what != "move") GLNative.Focus(new IntPtr((long)info["hwnd"]));
                string front = OffLimits(FrontApp());
                if (front != null && what != "wait" && what != "move") throw new Fail(front + " is in front, and Ava doesn't control it.");
            }
            int[] restore = GLNative.Cursor();
            bool putBack = (what == "click" || what == "double_click" || what == "right_click" || what == "scroll" || what == "invoke" || what == "drag") && !s.Bool("keep_cursor");
            try
            {
                switch (what)
                {
                    case "move":
                        {
                            int[] p = PointOf(s, "");
                            if (p == null) throw new Fail("move needs an id or x, y.");
                            CheckPoint(p[0], p[1]);
                            GLNative.Glide(p[0], p[1], 220);
                            return "pointer at (" + p[0] + ", " + p[1] + "), left there (hovering)";
                        }
                    case "drag":
                        {
                            var pts = new List<int[]>();
                            int[] a = PointOf(s, "");
                            if (a != null) pts.Add(a);
                            foreach (var q in s.List("path")) { var r = new Req(q); if (r.Has("x") && r.Has("y")) pts.Add(new[] { r.Int("x", 0), r.Int("y", 0) }); }
                            int[] b = PointOf(s, "to_");
                            if (b != null) pts.Add(b);
                            if (pts.Count < 2) throw new Fail("drag needs a start (id or x, y) and an end (to_id or to_x, to_y), or a path of points.");
                            if (pts.Count > 60) pts = pts.Take(60).ToList();
                            foreach (var q in pts) CheckPoint(q[0], q[1]);
                            int ms = s.Has("ms") ? Math.Max(150, Math.Min(4000, s.Int("ms", 500))) : 500;
                            GLNative.Drag(pts.Select(q => q[0]).ToArray(), pts.Select(q => q[1]).ToArray(), Button(s), ModKeys(s.List("mods")), ms);
                            return "dragged from (" + pts[0][0] + ", " + pts[0][1] + ") to (" + pts[pts.Count - 1][0] + ", " + pts[pts.Count - 1][1] + ")";
                        }
                    case "focus":
                        if (s.Has("id")) Element(s.Int("id", 0)).SetFocus();
                        return "focused";
                    case "wait":
                        Thread.Sleep(Math.Max(0, Math.Min(s.Int("ms", 500), 5000)));
                        return "waited";
                    case "invoke":
                        {
                            var e = Element(s.Int("id", 0));
                            object o;
                            if (e.TryGetCurrentPattern(InvokePattern.Pattern, out o)) { ((InvokePattern)o).Invoke(); return "pressed [" + s.Int("id", 0) + "]"; }
                            if (e.TryGetCurrentPattern(TogglePattern.Pattern, out o)) { ((TogglePattern)o).Toggle(); return "toggled [" + s.Int("id", 0) + "]"; }
                            if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out o)) { ((SelectionItemPattern)o).Select(); return "selected [" + s.Int("id", 0) + "]"; }
                            if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out o))
                            {
                                var ec = (ExpandCollapsePattern)o;
                                if (ec.Current.ExpandCollapseState == ExpandCollapseState.Expanded) ec.Collapse(); else ec.Expand();
                                return "expanded/collapsed [" + s.Int("id", 0) + "]";
                            }
                            int[] p = Center(e); CheckPoint(p[0], p[1]); GLNative.Click(p[0], p[1], "left", 1);
                            return "clicked [" + s.Int("id", 0) + "]";
                        }
                    case "click":
                    case "double_click":
                    case "right_click":
                        {
                            string button = Button(s); int count = 1;
                            if (what == "right_click") button = "right";
                            if (what == "double_click") count = 2;
                            if (s.Has("clicks")) count = Math.Max(1, Math.Min(3, s.Int("clicks", 1)));
                            int hold = s.Has("hold_ms") ? Math.Max(0, Math.Min(3000, s.Int("hold_ms", 0))) : 0;
                            int[] p = PointOf(s, "");
                            if (p == null) throw new Fail(what + " needs an id or x, y.");
                            CheckPoint(p[0], p[1]);
                            ushort[] mods = ModKeys(s.List("mods"));
                            GLNative.ClickEx(p[0], p[1], button, count, mods, hold);
                            string how = button + " x" + count;
                            if (mods.Length > 0) how += " with " + string.Join("+", s.List("mods").Select(m => m.ToString()).ToArray());
                            if (hold > 0) how += " held " + hold + " ms";
                            return s.Has("id") ? "clicked [" + s.Int("id", 0) + "] (" + how + ")" : "clicked at (" + p[0] + ", " + p[1] + ") (" + how + ")";
                        }
                    case "set_value":
                        {
                            var e = Element(s.Int("id", 0));
                            if (e.Current.IsPassword) throw new Fail("That's a password field. Ava never types passwords.");
                            object o;
                            if (e.TryGetCurrentPattern(ValuePattern.Pattern, out o)) { ((ValuePattern)o).SetValue(s.Str("text")); return "set [" + s.Int("id", 0) + "]"; }
                            e.SetFocus(); Thread.Sleep(80); GLNative.Keys(new ushort[] { 0x11 }, 0x41); GLNative.Type(s.Str("text"));
                            return "typed into [" + s.Int("id", 0) + "]";
                        }
                    case "type":
                        {
                            if (s.Has("id")) { Element(s.Int("id", 0)).SetFocus(); Thread.Sleep(80); }
                            AutomationElement f = null;
                            try { f = AutomationElement.FocusedElement; } catch { }
                            if (f != null && f.Current.IsPassword) throw new Fail("The focused field is a password field. Ava never types passwords.");
                            GLNative.Type(s.Str("text"));
                            return "typed " + s.Str("text").Length + " characters";
                        }
                    case "key":
                        {
                            string combo = Regex.Replace(s.Str("keys").ToLowerInvariant(), @"\s", "");
                            if (BLOCKED_KEYS.Contains(combo)) throw new Fail("Ava doesn't press " + combo + ".");
                            var mods = new List<ushort>();
                            ushort key = 0; bool haveKey = false;
                            foreach (string k in combo.Split('+'))
                            {
                                if (!VK.ContainsKey(k)) throw new Fail("Unknown key \"" + k + "\".");
                                if (k == "ctrl" || k == "control" || k == "shift" || k == "alt" || k == "win" || k == "windows") mods.Add(VK[k]);
                                else { key = VK[k]; haveKey = true; }
                            }
                            if (!haveKey)
                            {
                                if (mods.Count == 1 && mods[0] == 0x5B) throw new Fail("Opening the Start menu is not allowed; use open for apps.");
                                if (mods.Count == 0) throw new Fail("No key given.");
                                key = mods[mods.Count - 1]; mods.RemoveAt(mods.Count - 1);
                            }
                            GLNative.Keys(mods.ToArray(), key);
                            return "pressed " + combo;
                        }
                    case "scroll":
                        {
                            int[] p = PointOf(s, "");
                            if (p == null)
                            {
                                if (info == null) throw new Fail("scroll on the screen needs x, y.");
                                var r = (int[])info["rect"];
                                if (r == null) throw new Fail("That window is not on screen.");
                                p = new[] { r[0] + r[2] / 2, r[1] + r[3] / 2 };
                            }
                            CheckPoint(p[0], p[1]);
                            int n = s.Has("amount") ? Math.Max(1, Math.Min(20, s.Int("amount", 5))) : 5;
                            string dir = s.Str("dir");
                            int amount = (dir == "down" || dir == "right") ? -n : n;
                            GLNative.Scroll(p[0], p[1], amount, dir == "left" || dir == "right");
                            return "scrolled " + dir;
                        }
                    default:
                        throw new Fail("Unknown step \"" + what + "\".");
                }
            }
            catch
            {
                if (what == "click" || what == "double_click" || what == "right_click" || what == "drag") GLNative.ReleaseAll();
                throw;
            }
            finally
            {
                // Give the cursor back where the user left it (unless the step was to hover, or keep_cursor was asked for).
                if (putBack) GLNative.SetCursorPos(restore[0], restore[1]);
            }
        }

        static object SpeechCheck()
        {
            try
            {
                int n = System.Speech.Recognition.SpeechRecognitionEngine.InstalledRecognizers().Count;
                return O("recognizers", n, "error", "");
            }
            catch (Exception e) { return O("recognizers", 0, "error", e.Message); }
        }

        /// <summary>Windows' built-in speech recognition on a recorded WAV ("hold Ctrl+Alt to talk").</summary>
        static object Transcribe(string file)
        {
            var all = System.Speech.Recognition.SpeechRecognitionEngine.InstalledRecognizers();
            if (all.Count == 0) throw new Fail("NO_RECOGNIZER");
            string ui = CultureInfo.CurrentUICulture.Name;
            var info = all.FirstOrDefault(r => r.Culture.Name == ui) ?? all.FirstOrDefault(r => r.Culture.Name.StartsWith("en-")) ?? all[0];
            var words = new List<string>();
            using (var eng = new System.Speech.Recognition.SpeechRecognitionEngine(info))
            {
                eng.LoadGrammar(new System.Speech.Recognition.DictationGrammar());
                eng.SetInputToWaveFile(file);
                while (true)
                {
                    System.Speech.Recognition.RecognitionResult res;
                    try { res = eng.Recognize(); } catch { break; }
                    if (res == null) break;
                    if (!string.IsNullOrEmpty(res.Text)) words.Add(res.Text);
                }
            }
            return string.Join(" ", words.ToArray());
        }

        static object Handle(Req req)
        {
            GLNative.DpiAware();
            switch (req.Str("cmd"))
            {
                case "ping": return "pong";
                case "windows": return TopWindows().Select(w => (object)WinJson(w)).ToList();
                case "read": return ReadWindow(req.Str("window"), req.Has("max") ? req.Int("max", 250) : 250);
                case "whois": return WinInfo(FindWindow(req.Str("window")));
                case "step": return Step(req.Str("window"), req.Obj("step"));
                case "at":
                    {
                        IntPtr h = GLNative.TopWindowAt(req.Int("x", 0), req.Int("y", 0));
                        if (h == IntPtr.Zero) throw new Fail("Nothing is at that spot.");
                        return WinInfo(AutomationElement.FromHandle(h));
                    }
                case "screen":
                    return O("awareness", GLNative.Awareness(), "virtual", GLNative.VirtualScreen(), "cursor", GLNative.Cursor(), "monitor", GLNative.MouseMonitor());
                case "cursortest":
                    {
                        int[] was = GLNative.Cursor();
                        GLNative.MoveTo(req.Int("x", 0), req.Int("y", 0)); Thread.Sleep(60);
                        int[] got = GLNative.Cursor();
                        GLNative.SetCursorPos(was[0], was[1]);
                        return O("got", got, "was", was);
                    }
                case "speechcheck": return SpeechCheck();
                case "transcribe": return Transcribe(req.Str("file"));
                default: throw new Fail("Unknown command " + req.Str("cmd"));
            }
        }

        static void Reply(object id, bool ok, object value)
        {
            var o = ok ? O("id", id, "ok", true, "result", value) : O("id", id, "ok", false, "error", value == null ? "" : value.ToString());
            Console.Out.WriteLine(Json.Write(o));
            Console.Out.Flush();
        }

        public static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            GLNative.DpiAware();
            Reply(0, true, "ready");
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                if (line.Trim() == "") continue;
                object id = 0;
                try
                {
                    var req = new Req(Json.Parse(line));
                    id = req.Raw("id") ?? 0;
                    if (id is double) id = (long)(double)id;
                    Reply(id, true, Handle(req));
                }
                catch (Exception e)
                {
                    var inner = e is AggregateException && e.InnerException != null ? e.InnerException : e;
                    Reply(id, false, inner is Fail ? inner.Message : inner.GetType().Name + ": " + inner.Message);
                }
            }
            return 0;
        }
    }
}

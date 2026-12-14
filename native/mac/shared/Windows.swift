// Windows on screen and their controls, for ava-hands on macOS: CGWindowList for which windows are where (front to
// back), the Accessibility API (AXUIElement) for titles, controls and actions. A window's "hwnd" here is its
// CGWindowID, so Ava's TypeScript side treats both systems alike.
import AppKit
import ApplicationServices
import Foundation

// Private but long-standing and widely used: the CGWindowID behind an AX window.
@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ wid: UnsafeMutablePointer<CGWindowID>) -> AXError

enum Wins {
    /// Apps Ava never reads or controls (lower-case owner names), like HANDS_OFF in the Windows helper: terminals,
    /// system tools, password managers and sign-in prompts.
    static let handsOff: [String: String] = [
        "terminal": "Terminal", "iterm2": "iTerm", "iterm": "iTerm", "warp": "Warp", "alacritty": "Alacritty", "kitty": "kitty",
        "wezterm": "WezTerm", "wezterm-gui": "WezTerm", "hyper": "Hyper", "ghostty": "Ghostty", "tabby": "Tabby",
        "system settings": "System Settings", "system preferences": "System Settings", "keychain access": "Keychain Access",
        "passwords": "Passwords", "activity monitor": "Activity Monitor", "console": "Console", "script editor": "Script Editor",
        "automator": "Automator", "securityagent": "macOS security prompt", "coreautha": "macOS security prompt",
        "loginwindow": "macOS sign-in", "universalaccessauthwarn": "macOS security prompt", "installer": "Installer",
        "1password": "1Password", "1password 7": "1Password", "bitwarden": "Bitwarden", "keepassxc": "KeePassXC",
        "lastpass": "LastPass", "dashlane": "Dashlane", "nordpass": "NordPass", "keeper password manager": "Keeper",
        "roboform": "RoboForm", "xcode": "Xcode", "spotlight": "Spotlight", "ava": "Ava", "ghostline": "Ava",
    ]
    /// Ava's own windows (the installed app, or Electron in a dev run): never the "front" window you mean.
    static let selfNames: Set<String> = ["ava", "ghostline", "electron", "ava helper", "ava helper (renderer)"]

    static func offLimits(_ app: String?) -> String? {
        guard let a = app?.lowercased() else { return nil }
        if let v = handsOff[a] { return v }
        if a.hasPrefix("ava helper") { return "Ava" }
        return nil
    }

    struct Win {
        let id: CGWindowID
        let pid: pid_t
        var title: String
        let app: String
        let rect: CGRect
        let layer: Int
    }

    static let myParent = getppid()

    /// On-screen windows, front to back. Normal windows only unless allLayers (then menus, the Dock... too).
    static func list(allLayers: Bool = false) -> [Win] {
        guard let raw = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        var out: [Win] = []
        for w in raw {
            let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
            if !allLayers && layer != 0 { continue }
            let alpha = (w[kCGWindowAlpha as String] as? Double) ?? 1
            if alpha <= 0.01 { continue }
            guard let id = w[kCGWindowNumber as String] as? CGWindowID,
                  let pid = w[kCGWindowOwnerPID as String] as? pid_t,
                  let bd = w[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bd) else { continue }
            if rect.width < 40 || rect.height < 24 { continue }
            let app = (w[kCGWindowOwnerName as String] as? String) ?? NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
            let title = (w[kCGWindowName as String] as? String) ?? ""
            out.append(Win(id: id, pid: pid, title: title, app: app, rect: rect, layer: layer))
        }
        return out
    }

    static func isSelf(_ w: Win) -> Bool { w.pid == myParent || w.pid == getpid() || selfNames.contains(w.app.lowercased()) }

    /// The AX element for a window, found through its app.
    static func axWindow(_ w: Win) -> AXUIElement? {
        let app = AXUIElementCreateApplication(w.pid)
        AXUIElementSetMessagingTimeout(app, 1.5)
        guard let wins = AX.attr(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        for aw in wins {
            var id: CGWindowID = 0
            if _AXUIElementGetWindow(aw, &id) == .success, id == w.id { return aw }
        }
        // Fallback: same frame (and title, when there is one).
        for aw in wins {
            if let f = AX.frame(aw), abs(f.minX - w.rect.minX) < 2, abs(f.minY - w.rect.minY) < 2, abs(f.width - w.rect.width) < 2 { return aw }
        }
        return wins.first
    }

    /// Titles need Screen Recording for CGWindowList; the Accessibility API has them too.
    static func titled(_ w: Win) -> Win {
        if !w.title.isEmpty { return w }
        var c = w
        if let ax = axWindow(w), let t = AX.attr(ax, kAXTitleAttribute) as? String { c.title = t }
        return c
    }

    static func json(_ w: Win, front: Bool? = nil, here: Bool? = nil) -> [String: Any] {
        var d: [String: Any] = ["hwnd": Int(w.id), "title": cut(w.title.isEmpty ? w.app : w.title, 100), "app": w.app,
                                "rect": rectArray(w.rect) as Any, "offLimits": offLimits(w.app) as Any]
        if let f = front { d["front"] = f }
        if let h = here { d["here"] = h }
        return d
    }

    static func onMonitor(_ r: CGRect, _ m: CGRect) -> Bool { m.contains(CGPoint(x: r.midX, y: r.midY)) }

    static func top() -> [[String: Any]] {
        let mon = monitorAt(cursor())
        let all = list().filter { !isSelf($0) }
        let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
        var frontDone = false
        return all.map { w0 in
            let w = titled(w0)
            let isFront = !frontDone && w.pid == frontPid
            if isFront { frontDone = true }
            return json(w, front: isFront, here: onMonitor(w.rect, mon))
        }
    }

    /// "front" (the top window on the monitor with the mouse), a window id, or part of a title / app name.
    static func find(_ target: String) throws -> Win {
        let all = list().filter { !isSelf($0) }
        if target.isEmpty || target == "front" {
            if all.isEmpty { throw Fail("No window is open.") }
            let mon = monitorAt(cursor())
            return titled(all.first(where: { onMonitor($0.rect, mon) }) ?? all[0])
        }
        if let n = Int(target), n > 0 {
            if let w = list().first(where: { Int($0.id) == n }) { return titled(w) }
            throw Fail("That window is no longer open.")
        }
        let t = target.lowercased()
        if let w = all.first(where: { $0.app.lowercased() == t }) { return titled(w) }
        for w0 in all {
            let w = titled(w0)
            if w.title.lowercased().contains(t) || w.app.lowercased().contains(t) { return w }
        }
        throw Fail("No open window matches \"\(target)\".")
    }

    /// The topmost window at a point (Ava's own overlay doesn't count). Menus and pop-ups above apps count; the
    /// invisible full-screen layers macOS keeps above everything (the Dock's, the window manager's) don't.
    static func at(_ p: CGPoint) -> Win? {
        let screens = screenRects()
        return list(allLayers: true).first { w in
            guard w.rect.contains(p), !isSelf(w), w.layer < 1000 else { return false }
            if w.layer != 0 && screens.contains(where: { abs($0.width - w.rect.width) < 2 && abs($0.height - w.rect.height) < 2 }) { return false }
            return true
        }
    }

    /// Bring a window to the front with keyboard focus.
    static func focus(_ w: Win) {
        // Through Accessibility (works from a helper, which macOS 14's cooperative activation would refuse).
        let appEl = AXUIElementCreateApplication(w.pid)
        AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        if NSWorkspace.shared.frontmostApplication?.processIdentifier != w.pid {
            _ = NSRunningApplication(processIdentifier: w.pid)?.activate(options: [])
        }
        if let ax = axWindow(w) {
            if (AX.attr(ax, kAXMinimizedAttribute) as? Bool) == true { AXUIElementSetAttributeValue(ax, kAXMinimizedAttribute as CFString, kCFBooleanFalse) }
            AXUIElementPerformAction(ax, kAXRaiseAction as CFString)
            AXUIElementSetAttributeValue(ax, kAXMainAttribute as CFString, kCFBooleanTrue)
        }
        usleep(80_000)
    }

    static func frontAppName() -> String { NSWorkspace.shared.frontmostApplication?.localizedName ?? "" }
}

// ---- Accessibility helpers ---------------------------------------------------------------------------------------
enum AX {
    static func attr(_ e: AXUIElement, _ name: String) -> AnyObject? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
    }

    static func point(_ v: AnyObject?) -> CGPoint? {
        guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
        var p = CGPoint.zero
        return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
    }
    static func size(_ v: AnyObject?) -> CGSize? {
        guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
        var s = CGSize.zero
        return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
    }
    static func frame(_ e: AXUIElement) -> CGRect? {
        guard let p = point(attr(e, kAXPositionAttribute)), let s = size(attr(e, kAXSizeAttribute)) else { return nil }
        return CGRect(origin: p, size: s)
    }

    static func actions(_ e: AXUIElement) -> [String] {
        var a: CFArray?
        return AXUIElementCopyActionNames(e, &a) == .success ? (a as? [String] ?? []) : []
    }

    static func settable(_ e: AXUIElement, _ name: String) -> Bool {
        var b: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(e, name as CFString, &b) == .success && b.boolValue
    }

    static func isPassword(_ e: AXUIElement) -> Bool {
        let role = attr(e, kAXRoleAttribute) as? String ?? ""
        let sub = attr(e, kAXSubroleAttribute) as? String ?? ""
        return sub == (kAXSecureTextFieldSubrole as String) || role == "AXSecureTextField"
    }

    /// Several attributes in one round trip (much faster than one by one on big windows).
    static func many(_ e: AXUIElement, _ names: [String]) -> [String: AnyObject] {
        var out: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(e, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &out) == .success,
              let arr = out as? [AnyObject] else { return [:] }
        var d: [String: AnyObject] = [:]
        for (i, n) in names.enumerated() where i < arr.count {
            let v = arr[i]
            if CFGetTypeID(v) == AXValueGetTypeID() {
                // Errors come back as AXValues of type .axError.
                if AXValueGetType(v as! AXValue) == .axError { continue }
            }
            d[n] = v
        }
        return d
    }

    /// Windows-style role names, so Ava's prompts read the same on both systems.
    static let roles: [String: String] = [
        "AXButton": "Button", "AXTextField": "Edit", "AXTextArea": "Edit", "AXSecureTextField": "Edit", "AXSearchField": "Edit",
        "AXComboBox": "ComboBox", "AXPopUpButton": "ComboBox", "AXCheckBox": "CheckBox", "AXRadioButton": "RadioButton",
        "AXLink": "Hyperlink", "AXMenuItem": "MenuItem", "AXMenuBarItem": "MenuItem", "AXMenuButton": "SplitButton",
        "AXTabGroup": "Tab", "AXSlider": "Slider", "AXIncrementor": "Spinner", "AXStaticText": "Text", "AXImage": "Image",
        "AXRow": "ListItem", "AXCell": "DataItem", "AXOutlineRow": "TreeItem", "AXList": "List", "AXTable": "Table",
        "AXOutline": "Tree", "AXGroup": "Group", "AXWebArea": "Document", "AXScrollBar": "ScrollBar", "AXToolbar": "ToolBar",
        "AXDisclosureTriangle": "Button", "AXColorWell": "Button", "AXSegmentedControl": "Tab", "AXHeading": "Text",
        "AXMenu": "Menu", "AXMenuBar": "MenuBar", "AXSplitter": "Thumb", "AXValueIndicator": "Thumb", "AXDateField": "Edit",
        "AXProgressIndicator": "ProgressBar", "AXScrollArea": "Pane", "AXSplitGroup": "Pane", "AXSheet": "Window",
        "AXDialog": "Window", "AXWindow": "Window", "AXBrowser": "Tree", "AXLevelIndicator": "Slider",
    ]
    static let interactive: Set<String> = [
        "Button", "Edit", "CheckBox", "RadioButton", "ComboBox", "Hyperlink", "MenuItem", "Tab", "ListItem", "TreeItem",
        "Slider", "Spinner", "SplitButton", "Document", "DataItem", "Thumb", "ScrollBar",
    ]
}

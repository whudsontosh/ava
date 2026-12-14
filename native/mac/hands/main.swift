// ava-hands (macOS): sees windows, reads their controls and works them, through the Accessibility API and CGEvent.
// The Mac twin of native/Hands.cs, with the same protocol: one JSON command per line on stdin, one JSON reply per
// line on stdout, and {"id":0,"ok":true,"result":"ready"} first.
//
//   {"id":1,"cmd":"windows"}                                   visible windows, front one marked
//   {"id":2,"cmd":"read","window":"front"}                     a window's controls, numbered (ids for act)
//   {"id":3,"cmd":"step","window":"front","step":{...}}        one action: click, invoke, set_value, type, key, scroll...
//   {"id":4,"cmd":"whois","window":"Safari"}                   which window/app a target means
//   {"id":5,"cmd":"at","x":100,"y":200}                        the window at a screen point
//   {"id":6,"cmd":"perm"}                                      Accessibility and Screen Recording permission
//
// Safety, as on Windows: never acts in terminals, system tools, password managers or security prompts (handsOff),
// never types into password fields, and Ava itself asks before it controls each app.
import AppKit
import ApplicationServices
import Foundation

var els: [Int: AXUIElement] = [:]

// Shortcuts that open a way to run commands or end the session aren't sent.
let blockedKeys: Set<String> = [
    "cmd+space", "ctrl+space", "cmd+alt+esc", "cmd+option+esc", "ctrl+cmd+q", "cmd+ctrl+q", "cmd+shift+q",
    "cmd+alt+shift+q", "cmd+option+shift+q", "cmd+shift+u", "ctrl+alt+delete", "ctrl+alt+del", "win+r", "win+l", "win+x",
]
let mouseSteps: Set<String> = ["click", "double_click", "right_click", "move", "drag", "scroll", "wait"]

func needTrust() throws {
    if !AXIsProcessTrusted() {
        throw Fail("ACCESSIBILITY: macOS hasn't let Ava control apps yet. Open System Settings → Privacy & Security → Accessibility and turn on Ava (if it's already on, turn it off and on again after an update).")
    }
}

func winInfo(_ w: Wins.Win) -> [String: Any] { Wins.json(w) }

func readWindow(_ target: String, _ maxN: Int) throws -> [String: Any] {
    try needTrust()
    let w = try Wins.find(target)
    let info = winInfo(w)
    if let off = Wins.offLimits(w.app) { throw Fail("Ava doesn't read or control \(off).") }
    guard let root = Wins.axWindow(w) else { throw Fail("Couldn't read that window (the app doesn't share its controls).") }
    els = [:]
    var out: [[String: Any]] = []
    var id = 0, scanned = 0
    let started = Date()
    let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
                 kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXChildrenAttribute,
                 kAXHelpAttribute, kAXPlaceholderValueAttribute as String] as [String]
    let wr = w.rect.insetBy(dx: -4, dy: -4)

    func add(_ e: AXUIElement, _ a: [String: AnyObject], inWindow: Bool = true) -> Bool {
        let axRole = a[kAXRoleAttribute] as? String ?? ""
        let sub = a[kAXSubroleAttribute] as? String ?? ""
        var role = AX.roles[axRole] ?? axRole.replacingOccurrences(of: "AX", with: "")
        if axRole == "AXButton" && sub == "AXCloseButton" { role = "Button" }
        let value = a[kAXValueAttribute]
        let valueText: String? = (value as? String) ?? (value as? NSNumber).map { $0.stringValue }
        var name = (a[kAXTitleAttribute] as? String) ?? ""
        if name.isEmpty { name = (a[kAXDescriptionAttribute] as? String) ?? "" }
        if name.isEmpty, axRole == "AXStaticText" || axRole == "AXHeading" { name = valueText ?? "" }
        if name.isEmpty { name = (a[kAXHelpAttribute] as? String) ?? "" }
        if name.isEmpty, role == "Edit" { name = (a[kAXPlaceholderValueAttribute as String] as? String) ?? "" }
        name = cut(name, 80)
        if name.isEmpty && !AX.interactive.contains(role) { return false }
        guard let p = AX.point(a[kAXPositionAttribute]), let s = AX.size(a[kAXSizeAttribute]) else { return false }
        let r = CGRect(origin: p, size: s)
        guard let ra = rectArray(r), !inWindow || wr.intersects(r) else { return false }
        id += 1
        els[id] = e
        var item: [String: Any] = ["id": id, "role": role, "name": name, "rect": ra]
        if let en = a[kAXEnabledAttribute] as? Bool, !en { item["disabled"] = true }
        if let f = a[kAXFocusedAttribute] as? Bool, f { item["focused"] = true }
        let password = sub == (kAXSecureTextFieldSubrole as String)
        if password { item["password"] = true }
        else if role == "CheckBox" || role == "RadioButton", let n = value as? NSNumber { item["checked"] = n.intValue == 1 }
        else if let v = valueText, !v.isEmpty, v != name, role != "Text" { item["value"] = cut(v, 80) }
        out.append(item)
        return true
    }

    // The app's menu bar first: on a Mac the File/Edit/View menus live there, not in the window.
    let appEl = AXUIElementCreateApplication(w.pid)
    AXUIElementSetMessagingTimeout(appEl, 1.5)
    if let barObj = AX.attr(appEl, kAXMenuBarAttribute), CFGetTypeID(barObj) == AXUIElementGetTypeID(),
       let items = AX.attr(barObj as! AXUIElement, kAXChildrenAttribute) as? [AXUIElement] {
        for it in items.dropFirst() { // the first is the Apple menu
            scanned += 1
            let a = AX.many(it, names)
            _ = add(it, a, inWindow: false)
        }
    }

    // Then the window, breadth first, so the big structure comes before deep detail when the list is cut short.
    var queue: [(AXUIElement, Int)] = [(root, 0)]
    var qi = 0
    while qi < queue.count && id < maxN {
        if Date().timeIntervalSince(started) > 12 { break }
        let (e, depth) = queue[qi]; qi += 1
        scanned += 1
        let a = AX.many(e, names)
        if depth > 0 { _ = add(e, a) }
        if depth < 40, let kids = a[kAXChildrenAttribute] as? [AXUIElement] {
            for k in kids { queue.append((k, depth + 1)) }
        }
        if scanned > 6000 { break }
    }
    return ["window": info, "elements": out, "truncated": id >= maxN, "scanned": scanned]
}

func element(_ id: Int) throws -> AXUIElement {
    guard let e = els[id] else { throw Fail("There's no control \(id). Read the window again.") }
    return e
}

func center(_ e: AXUIElement) throws -> CGPoint {
    guard let f = AX.frame(e), f.width > 0 else { throw Fail("That control is not on screen.") }
    return CGPoint(x: f.midX, y: f.midY)
}

func checkPoint(_ p: CGPoint) throws {
    if let w = Wins.at(p), let off = Wins.offLimits(w.app) { throw Fail("That spot is in \(off), which Ava doesn't control.") }
}

func modNames(_ list: [Any]) throws -> [String] {
    var out: [String] = []
    for m in list {
        let k = "\(m)".lowercased().trimmingCharacters(in: .whitespaces)
        if k.isEmpty { continue }
        if !["ctrl", "control", "shift", "alt", "option", "cmd", "command"].contains(k) {
            throw Fail("Only ctrl, shift, alt (option) and cmd can be held while using the mouse (not \"\(k)\").")
        }
        out.append(k)
    }
    return out
}

func buttonOf(_ s: Req) throws -> String {
    let b = s.str("button").lowercased()
    if b.isEmpty { return "left" }
    if !["left", "right", "middle"].contains(b) { throw Fail("Unknown mouse button \"\(b)\".") }
    return b
}

func pointOf(_ s: Req, _ prefix: String) throws -> CGPoint? {
    if s.has(prefix + "id"), s.int(prefix + "id") > 0 { return try center(try element(s.int(prefix + "id"))) }
    if s.has(prefix + "x") && s.has(prefix + "y") { return CGPoint(x: s.int(prefix + "x"), y: s.int(prefix + "y")) }
    return nil
}

func focusedIsPassword() -> Bool {
    let sys = AXUIElementCreateSystemWide()
    guard let f = AX.attr(sys, kAXFocusedUIElementAttribute), CFGetTypeID(f) == AXUIElementGetTypeID() else { return false }
    return AX.isPassword(f as! AXUIElement)
}

func step(_ target: String, _ s: Req) throws -> String {
    try needTrust()
    let what = s.str("do")
    let screen = target == "@screen"
    var win: Wins.Win? = nil
    if screen {
        if !mouseSteps.contains(what) { throw Fail("On the whole screen only mouse steps work (click, move, drag, scroll, wait), not \(what).") }
    } else {
        let w = try Wins.find(target)
        win = w
        if let off = Wins.offLimits(w.app) { throw Fail("Ava doesn't control \(off).") }
        if what != "wait" && what != "move" { Wins.focus(w) }
        if what != "wait" && what != "move", let off = Wins.offLimits(Wins.frontAppName()) { throw Fail("\(off) is in front, and Ava doesn't control it.") }
    }
    let restore = cursor()
    let putBack = ["click", "double_click", "right_click", "scroll", "invoke", "drag"].contains(what) && !s.bool("keep_cursor")
    defer { if putBack { Input.setCursor(restore) } }
    do {
        switch what {
        case "move":
            guard let p = try pointOf(s, "") else { throw Fail("move needs an id or x, y.") }
            try checkPoint(p)
            Input.glide(Int(p.x), Int(p.y), 220)
            return "pointer at (\(Int(p.x)), \(Int(p.y))), left there (hovering)"
        case "drag":
            var pts: [CGPoint] = []
            if let a = try pointOf(s, "") { pts.append(a) }
            for q in s.list("path") { let r = Req(q as? [String: Any]); if r.has("x") && r.has("y") { pts.append(CGPoint(x: r.int("x"), y: r.int("y"))) } }
            if let b = try pointOf(s, "to_") { pts.append(b) }
            if pts.count < 2 { throw Fail("drag needs a start (id or x, y) and an end (to_id or to_x, to_y), or a path of points.") }
            if pts.count > 60 { pts = Array(pts.prefix(60)) }
            for q in pts { try checkPoint(q) }
            let ms = s.has("ms") ? max(150, min(4000, s.int("ms", 500))) : 500
            Input.drag(pts, try buttonOf(s), try modNames(s.list("mods")), ms)
            return "dragged from (\(Int(pts[0].x)), \(Int(pts[0].y))) to (\(Int(pts.last!.x)), \(Int(pts.last!.y)))"
        case "focus":
            if s.has("id") { AXUIElementSetAttributeValue(try element(s.int("id")), kAXFocusedAttribute as CFString, kCFBooleanTrue) }
            return "focused"
        case "wait":
            usleep(useconds_t(max(0, min(s.int("ms", 500), 5000)) * 1000))
            return "waited"
        case "invoke":
            let id = s.int("id")
            let e = try element(id)
            let acts = AX.actions(e)
            if acts.contains(kAXPressAction as String), AXUIElementPerformAction(e, kAXPressAction as CFString) == .success { return "pressed [\(id)]" }
            if acts.contains(kAXPickAction as String), AXUIElementPerformAction(e, kAXPickAction as CFString) == .success { return "selected [\(id)]" }
            if acts.contains(kAXShowMenuAction as String), AXUIElementPerformAction(e, kAXShowMenuAction as CFString) == .success { return "opened [\(id)]" }
            if AX.settable(e, kAXSelectedAttribute), AXUIElementSetAttributeValue(e, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success { return "selected [\(id)]" }
            let p = try center(e); try checkPoint(p)
            Input.click(Int(p.x), Int(p.y), "left", 1)
            return "clicked [\(id)]"
        case "click", "double_click", "right_click":
            var button = try buttonOf(s)
            var count = 1
            if what == "right_click" { button = "right" }
            if what == "double_click" { count = 2 }
            if s.has("clicks") { count = max(1, min(3, s.int("clicks", 1))) }
            let hold = s.has("hold_ms") ? max(0, min(3000, s.int("hold_ms"))) : 0
            guard let p = try pointOf(s, "") else { throw Fail("\(what) needs an id or x, y.") }
            try checkPoint(p)
            let mods = try modNames(s.list("mods"))
            Input.click(Int(p.x), Int(p.y), button, count, mods, holdMs: hold)
            var how = "\(button) x\(count)"
            if !mods.isEmpty { how += " with " + mods.joined(separator: "+") }
            if hold > 0 { how += " held \(hold) ms" }
            return s.has("id") ? "clicked [\(s.int("id"))] (\(how))" : "clicked at (\(Int(p.x)), \(Int(p.y))) (\(how))"
        case "set_value":
            let id = s.int("id")
            let e = try element(id)
            if AX.isPassword(e) { throw Fail("That's a password field. Ava never types passwords.") }
            if AX.settable(e, kAXValueAttribute), AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, s.str("text") as CFString) == .success {
                return "set [\(id)]"
            }
            AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            usleep(80_000)
            Input.tap(Int(Input.keyCodes["a"]!), .maskCommand)
            Input.type(s.str("text"))
            return "typed into [\(id)]"
        case "type":
            if s.has("id") { AXUIElementSetAttributeValue(try element(s.int("id")), kAXFocusedAttribute as CFString, kCFBooleanTrue); usleep(80_000) }
            if focusedIsPassword() { throw Fail("The focused field is a password field. Ava never types passwords.") }
            Input.type(s.str("text"))
            return "typed \(s.str("text").count) characters"
        case "key":
            var combo = s.str("keys").lowercased().replacingOccurrences(of: "\\s", with: "", options: .regularExpression)
            combo = combo.replacingOccurrences(of: "command", with: "cmd").replacingOccurrences(of: "option", with: "alt")
            if blockedKeys.contains(combo) { throw Fail("Ava doesn't press \(combo).") }
            var mods: [String] = []
            var key: Int? = nil
            for k in combo.split(separator: "+").map(String.init) {
                if Input.modNames.contains(k) { mods.append(k) }
                else if let c = Input.keyCodes[k] { key = c }
                else { throw Fail("Unknown key \"\(k)\".") }
            }
            if key == nil {
                if mods.isEmpty { throw Fail("No key given.") }
                // Just a modifier (e.g. "shift"): tap it.
                let codes: [String: Int] = ["ctrl": 0x3B, "control": 0x3B, "shift": 0x38, "alt": 0x3A, "option": 0x3A, "opt": 0x3A, "cmd": 0x37, "command": 0x37, "meta": 0x37, "win": 0x37, "windows": 0x37, "super": 0x37]
                let last = mods.removeLast()
                key = codes[last] ?? 0x38
            }
            let f = Input.flags(mods)
            Input.mods(f, down: true)
            Input.tap(key!, f)
            Input.mods(f, down: false)
            return "pressed \(combo)"
        case "scroll":
            var p = try pointOf(s, "")
            if p == nil {
                guard let w = win else { throw Fail("scroll on the screen needs x, y.") }
                p = CGPoint(x: w.rect.midX, y: w.rect.midY)
            }
            try checkPoint(p!)
            let n = s.has("amount") ? max(1, min(20, s.int("amount", 5))) : 5
            let dir = s.str("dir")
            let amount = (dir == "down" || dir == "right") ? -n : n
            Input.scroll(Int(p!.x), Int(p!.y), amount, horizontal: dir == "left" || dir == "right")
            return "scrolled \(dir)"
        default:
            throw Fail("Unknown step \"\(what)\".")
        }
    } catch {
        if ["click", "double_click", "right_click", "drag"].contains(what) { Input.releaseAll() }
        throw error
    }
}

func handle(_ req: Req) throws -> Any {
    switch req.str("cmd") {
    case "ping": return "pong"
    case "windows": return Wins.top()
    case "read": return try readWindow(req.str("window"), req.has("max") ? req.int("max", 250) : 250)
    case "whois": return winInfo(try Wins.find(req.str("window")))
    case "step": return try step(req.str("window"), req.obj("step"))
    case "at":
        guard let w = Wins.at(CGPoint(x: req.int("x"), y: req.int("y"))) else { throw Fail("Nothing is at that spot.") }
        return winInfo(Wins.titled(w))
    case "screen":
        let c = cursor(), m = monitorAt(c), v = virtualScreen()
        // "awareness" 2 = coordinates are exact (always so on a Mac: everything is in points).
        return ["awareness": 2, "virtual": rectArray(v) ?? [0, 0, 0, 0], "cursor": [Int(c.x), Int(c.y)], "monitor": rectArray(m) ?? [0, 0, 0, 0],
                "trusted": AXIsProcessTrusted()]
    case "perm":
        return ["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess()]
    case "cursortest":
        let was = cursor()
        Input.moveTo(req.int("x"), req.int("y")); usleep(60_000)
        let got = cursor()
        Input.setCursor(was)
        return ["got": [Int(got.x), Int(got.y)], "was": [Int(was.x), Int(was.y)]]
    case "speechcheck": return SpeechKit.check()
    case "transcribe": return try SpeechKit.transcribe(req.str("file"))
    default: throw Fail("Unknown command \(req.str("cmd"))")
    }
}

func reply(_ id: Any, ok: Bool, _ value: Any) {
    emit(ok ? ["id": id, "ok": true, "result": value] : ["id": id, "ok": false, "error": "\(value)"])
}

// --- main --------------------------------------------------------------------------------------------------------
if CommandLine.arguments.contains("--version") { print("ava-hands mac 1"); exit(0) }
setvbuf(stdout, nil, _IOLBF, 0)
reply(0, ok: true, "ready")
let work = DispatchQueue(label: "ava.hands")
serveLines({ line in
    work.sync {
        guard let obj = parseJSON(line) else { return }
        let req = Req(obj)
        var id: Any = obj["id"] ?? 0
        if let n = id as? NSNumber { id = n.intValue }
        do { reply(id, ok: true, try handle(req)) }
        catch let f as Fail { reply(id, ok: false, f.message) }
        catch { reply(id, ok: false, "\(type(of: error)): \(error.localizedDescription)") }
    }
}, onEnd: { exit(0) })
RunLoop.main.run()

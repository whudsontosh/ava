// Mouse and keyboard for ava-hands on macOS, with CGEvent (needs Accessibility permission for Ava). The same
// gestures as the Windows helper (native/Native.cs): eased pointer moves, clicks with any button 1-3 times with
// held modifiers or a long press, drags along a path, scrolling, typing any text, and key combinations.
import AppKit
import Carbon.HIToolbox
import Foundation

enum Input {
    static let src = CGEventSource(stateID: .hidSystemState)

    static func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap) }

    // ---- pointer ------------------------------------------------------------------------------------------------
    static var heldButton: CGMouseButton? = nil
    static var heldFlags: CGEventFlags = []

    static func moveTo(_ x: Int, _ y: Int) {
        let p = CGPoint(x: x, y: y)
        let type: CGEventType
        let button: CGMouseButton
        switch heldButton {
        case .some(.left): type = .leftMouseDragged; button = .left
        case .some(.right): type = .rightMouseDragged; button = .right
        case .some(_): type = .otherMouseDragged; button = .center
        case .none: type = .mouseMoved; button = .left
        }
        let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: p, mouseButton: button)
        e?.flags = heldFlags
        post(e)
        // Some apps only follow real events; the warp makes sure the pointer is really there.
        if heldButton == nil { CGWarpMouseCursorPosition(p); CGAssociateMouseAndMouseCursorPosition(1) }
    }

    /// Ease the pointer from where it is to (x, y) over ms milliseconds, like a hand would.
    static func glide(_ x: Int, _ y: Int, _ ms: Int) {
        let c = cursor()
        let steps = max(6, min(90, ms / 12))
        for k in 1...steps {
            let t = Double(k) / Double(steps)
            let e = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2
            moveTo(Int((Double(c.x) + (Double(x) - Double(c.x)) * e).rounded()), Int((Double(c.y) + (Double(y) - Double(c.y)) * e).rounded()))
            usleep(useconds_t(max(1, ms / steps) * 1000))
        }
    }

    static func button(_ name: String) -> CGMouseButton { name == "right" ? .right : name == "middle" ? .center : .left }

    static func downType(_ b: CGMouseButton) -> CGEventType { b == .left ? .leftMouseDown : b == .right ? .rightMouseDown : .otherMouseDown }
    static func upType(_ b: CGMouseButton) -> CGEventType { b == .left ? .leftMouseUp : b == .right ? .rightMouseUp : .otherMouseUp }

    static func press(_ b: CGMouseButton, down: Bool, at p: CGPoint, clickState: Int = 1) {
        let e = CGEvent(mouseEventSource: src, mouseType: down ? downType(b) : upType(b), mouseCursorPosition: p, mouseButton: b)
        e?.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
        e?.flags = heldFlags
        post(e)
    }

    static func flags(_ mods: [String]) -> CGEventFlags {
        var f: CGEventFlags = []
        for m in mods {
            switch m {
            case "ctrl", "control": f.insert(.maskControl)
            case "shift": f.insert(.maskShift)
            case "alt", "option", "opt": f.insert(.maskAlternate)
            case "cmd", "command", "meta", "win", "super": f.insert(.maskCommand)
            default: break
            }
        }
        return f
    }

    /// Modifier keys down (so apps that watch the keys, not just the event flags, see them too).
    static func mods(_ f: CGEventFlags, down: Bool) {
        let pairs: [(CGEventFlags, Int)] = [(.maskCommand, kVK_Command), (.maskControl, kVK_Control), (.maskAlternate, kVK_Option), (.maskShift, kVK_Shift)]
        let list = down ? pairs : pairs.reversed()
        var now: CGEventFlags = down ? [] : f
        for (flag, key) in list where f.contains(flag) {
            if down { now.insert(flag) } else { now.remove(flag) }
            let e = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(key), keyDown: down)
            e?.flags = now
            post(e)
        }
        heldFlags = down ? f : []
    }

    /// Click with any button, 1 to 3 times, optionally holding modifier keys or holding the button down.
    static func click(_ x: Int, _ y: Int, _ buttonName: String, _ count: Int, _ modNames: [String] = [], holdMs: Int = 0) {
        let p = CGPoint(x: x, y: y)
        moveTo(x, y); usleep(30_000)
        let f = flags(modNames)
        mods(f, down: true)
        defer { mods(f, down: false) }
        let b = button(buttonName)
        for i in 1...max(1, count) {
            press(b, down: true, at: p, clickState: i)
            if holdMs > 0 { usleep(useconds_t(holdMs * 1000)) }
            press(b, down: false, at: p, clickState: i)
            usleep(count > 1 ? 45_000 : 60_000)
        }
    }

    /// Press at the first point, move through the rest, let go at the last.
    static func drag(_ pts: [CGPoint], _ buttonName: String, _ modNames: [String], _ ms: Int) {
        guard let first = pts.first, let last = pts.last else { return }
        moveTo(Int(first.x), Int(first.y)); usleep(40_000)
        let f = flags(modNames)
        mods(f, down: true)
        let b = button(buttonName)
        press(b, down: true, at: first)
        heldButton = b
        defer {
            heldButton = nil
            press(b, down: false, at: cursor() == .zero ? last : cursor())
            mods(f, down: false)
        }
        usleep(90_000)
        moveTo(Int(first.x) + 3, Int(first.y) + 3); usleep(30_000) // past the drag threshold
        let per = max(40, ms / max(1, pts.count - 1))
        for q in pts.dropFirst() { glide(Int(q.x), Int(q.y), per) }
        usleep(90_000)
    }

    /// If anything went wrong mid-gesture, make sure no button or modifier is left held down.
    static func releaseAll() {
        let p = cursor()
        heldButton = nil
        for b in [CGMouseButton.left, .right, .center] { press(b, down: false, at: p) }
        heldFlags = []
        for k in [kVK_Command, kVK_Control, kVK_Option, kVK_Shift] { post(CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(k), keyDown: false)) }
    }

    /// amount: positive = up/left, in "notches" (lines).
    static func scroll(_ x: Int, _ y: Int, _ amount: Int, horizontal: Bool) {
        moveTo(x, y); usleep(30_000)
        let lines = Int32(amount * 3)
        let e = horizontal
            ? CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 2, wheel1: 0, wheel2: lines, wheel3: 0)
            : CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 1, wheel1: lines, wheel2: 0, wheel3: 0)
        post(e)
    }

    static func setCursor(_ p: CGPoint) { CGWarpMouseCursorPosition(p); CGAssociateMouseAndMouseCursorPosition(1) }

    // ---- keyboard -----------------------------------------------------------------------------------------------
    static func tap(_ key: Int, _ f: CGEventFlags = []) {
        let d = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(key), keyDown: true)
        d?.flags = f
        post(d)
        let u = CGEvent(keyboardEventSource: src, virtualKey: CGKeyCode(key), keyDown: false)
        u?.flags = f
        post(u)
    }

    /// Any text, as typed characters (works for every layout and language): a few characters per event.
    static func type(_ text: String) {
        var chunk: [UniChar] = []
        func flush() {
            guard !chunk.isEmpty else { return }
            let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
            d?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            post(d)
            let u = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
            u?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            post(u)
            chunk = []
            usleep(6_000)
        }
        for ch in text {
            if ch == "\r" { continue }
            if ch == "\n" || ch == "\r\n" { flush(); tap(kVK_Return); usleep(6_000); continue }
            if ch == "\t" { flush(); tap(kVK_Tab); usleep(6_000); continue }
            let units = Array(String(ch).utf16)
            if chunk.count + units.count > 16 { flush() }
            chunk += units
        }
        flush()
    }

    static let keyCodes: [String: Int] = {
        var k: [String: Int] = [
            "enter": kVK_Return, "return": kVK_Return, "tab": kVK_Tab, "esc": kVK_Escape, "escape": kVK_Escape,
            "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_ForwardDelete, "del": kVK_ForwardDelete,
            "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
            "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow,
            "plus": kVK_ANSI_Equal, "=": kVK_ANSI_Equal, "minus": kVK_ANSI_Minus, "-": kVK_ANSI_Minus,
            "comma": kVK_ANSI_Comma, ",": kVK_ANSI_Comma, "period": kVK_ANSI_Period, ".": kVK_ANSI_Period,
            "/": kVK_ANSI_Slash, "slash": kVK_ANSI_Slash, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote,
            "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash, "`": kVK_ANSI_Grave,
            "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
            "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
            "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
            "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
            "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
            "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
            "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        ]
        let f = [kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12]
        for (i, c) in f.enumerated() { k["f\(i + 1)"] = c }
        return k
    }()

    static let modNames: Set<String> = ["ctrl", "control", "shift", "alt", "option", "opt", "cmd", "command", "meta", "win", "windows", "super"]
}

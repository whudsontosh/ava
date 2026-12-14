// Shared bits of Ava's macOS helpers (ava-hands, ava-ocr, ava-wake): JSON lines out, small utilities, and the
// screen geometry. Every coordinate the helpers use is in macOS "points" with the origin at the top-left of the
// main display (the same space as CGEvent, the Accessibility API, CGWindowList and Electron's screen module), so
// Ava's own code never converts between them.
import AppKit
import Foundation

struct Fail: Error, CustomStringConvertible {
    let message: String
    init(_ m: String) { message = m }
    var description: String { message }
}

private let outLock = NSLock()

/// One JSON object per line on stdout.
func emit(_ obj: [String: Any]) {
    let clean = jsonSafe(obj)
    guard let data = try? JSONSerialization.data(withJSONObject: clean, options: []),
          var line = String(data: data, encoding: .utf8) else { return }
    line += "\n"
    outLock.lock()
    FileHandle.standardOutput.write(line.data(using: .utf8)!)
    outLock.unlock()
}

/// JSONSerialization refuses NaN, infinities and nil-ish values: tidy them up.
func jsonSafe(_ v: Any?) -> Any {
    guard let v = v else { return NSNull() }
    // An Optional wrapped in Any (e.g. ["title": someOptional]): unwrap it, or null.
    let m = Mirror(reflecting: v)
    if m.displayStyle == .optional {
        guard let inner = m.children.first?.value else { return NSNull() }
        return jsonSafe(inner)
    }
    if let d = v as? [String: Any] { return d.mapValues { jsonSafe($0) } }
    if let a = v as? [Any] { return a.map { jsonSafe($0) } }
    if let x = v as? CGFloat { return x.isFinite ? Double(x) : 0 }
    if let x = v as? Double { return x.isFinite ? x : 0 }
    return v
}

func parseJSON(_ line: String) -> [String: Any]? {
    guard let d = line.data(using: .utf8), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return nil }
    return o
}

/// Accessors for a request object, forgiving about numbers sent as strings.
struct Req {
    let d: [String: Any]
    init(_ d: [String: Any]?) { self.d = d ?? [:] }
    func has(_ k: String) -> Bool { if let v = d[k], !(v is NSNull) { return true }; return false }
    func str(_ k: String) -> String {
        if let s = d[k] as? String { return s }
        if let n = d[k] as? NSNumber { return n.stringValue }
        return ""
    }
    func int(_ k: String, _ def: Int = 0) -> Int {
        if let n = d[k] as? NSNumber { return n.intValue }
        if let s = d[k] as? String, let n = Double(s) { return Int(n) }
        return def
    }
    func double(_ k: String, _ def: Double = 0) -> Double {
        if let n = d[k] as? NSNumber { return n.doubleValue }
        if let s = d[k] as? String, let n = Double(s) { return n }
        return def
    }
    func bool(_ k: String) -> Bool {
        if let b = d[k] as? Bool { return b }
        if let n = d[k] as? NSNumber { return n.boolValue }
        return false
    }
    func list(_ k: String) -> [Any] { d[k] as? [Any] ?? [] }
    func obj(_ k: String) -> Req { Req(d[k] as? [String: Any]) }
}

func cut(_ s: String?, _ n: Int) -> String {
    guard let s = s else { return "" }
    let t = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    return t.count > n ? String(t.prefix(n)) + "..." : t
}

func rectArray(_ r: CGRect) -> [Int]? {
    if r.isNull || r.isInfinite || r.width <= 0 || r.height <= 0 || !r.origin.x.isFinite || !r.origin.y.isFinite { return nil }
    return [Int(r.origin.x.rounded(.down)), Int(r.origin.y.rounded(.down)), Int(r.width.rounded()), Int(r.height.rounded())]
}

// ---- screens (top-left origin, points) --------------------------------------------------------------------------

/// The main display's height: AppKit's screen frames have their origin at the bottom-left of the main display.
func mainScreenHeight() -> CGFloat { NSScreen.screens.first?.frame.height ?? CGDisplayBounds(CGMainDisplayID()).height }

/// Every display, top-left origin.
func screenRects() -> [CGRect] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var n: UInt32 = 0
    if CGGetActiveDisplayList(16, &ids, &n) == .success, n > 0 { return ids.prefix(Int(n)).map { CGDisplayBounds($0) } }
    return [CGDisplayBounds(CGMainDisplayID())]
}

func cursor() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }

func monitorAt(_ p: CGPoint) -> CGRect {
    let all = screenRects()
    if let m = all.first(where: { $0.contains(p) }) { return m }
    // Nearest display.
    return all.min(by: { dist($0, p) < dist($1, p) }) ?? CGDisplayBounds(CGMainDisplayID())
}

private func dist(_ r: CGRect, _ p: CGPoint) -> CGFloat {
    let dx = max(r.minX - p.x, 0, p.x - r.maxX), dy = max(r.minY - p.y, 0, p.y - r.maxY)
    return dx * dx + dy * dy
}

func virtualScreen() -> CGRect { screenRects().reduce(CGRect.null) { $0.union($1) } }

/// Read stdin line by line on a background thread; the main thread keeps a run loop (Speech and AppKit need one).
func serveLines(_ handle: @escaping (String) -> Void, onEnd: @escaping () -> Void) {
    Thread.detachNewThread {
        while let line = readLine(strippingNewline: true) {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.isEmpty { continue }
            handle(t)
        }
        onEnd()
    }
}

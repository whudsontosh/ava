// ava-ocr (macOS): reads the text in a picture with Apple's Vision text recognition, on this Mac. Same output as
// the Windows ava-ocr.exe, so Ava reads both alike:
//   ava-ocr <image>   → {"ok":true,"language":"en-US","maxDim":..,"lines":[{"text":..,"words":[{"t":..,"r":[x,y,w,h]}]}]}
//   ava-ocr --check   → {"ok":true,"language":"en-US","maxDim":..}
// Word rectangles are in the image's pixels, top-left origin.
import AppKit
import Foundation
import Vision

let maxDim = 8192

func language() -> String {
    let pref = Locale.preferredLanguages.first ?? "en-US"
    return pref
}

func languages() -> [String] {
    var out: [String] = []
    if #available(macOS 12.0, *) {
        let supported = (try? VNRecognizeTextRequest().supportedRecognitionLanguages()) ?? []
        for p in Locale.preferredLanguages {
            if supported.contains(p) { out.append(p); continue }
            let base = String(p.prefix(2))
            if let m = supported.first(where: { $0.hasPrefix(base) }) { out.append(m) }
        }
    }
    if !out.contains(where: { $0.hasPrefix("en") }) { out.append("en-US") }
    var seen = Set<String>()
    return out.filter { seen.insert($0).inserted }
}

func run() throws -> [String: Any] {
    let args = Array(CommandLine.arguments.dropFirst())
    let langs = languages()
    if args.isEmpty || args[0] == "--check" { return ["ok": true, "language": langs.first ?? "en-US", "maxDim": maxDim] }
    let url = URL(fileURLWithPath: args[0])
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        throw Fail("Couldn't open the picture.")
    }
    let W = CGFloat(img.width), H = CGFloat(img.height)
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.usesLanguageCorrection = true
    req.recognitionLanguages = langs
    if #available(macOS 13.0, *) { req.automaticallyDetectsLanguage = langs.count > 1 }
    try VNImageRequestHandler(cgImage: img, options: [:]).perform([req])
    var lines: [[String: Any]] = []
    // Vision's boxes are normalised with the origin at the bottom-left.
    func px(_ b: CGRect) -> [Int] {
        let x = b.minX * W, y = (1 - b.maxY) * H
        return [Int(floor(x)), Int(floor(y)), Int(ceil(b.width * W)), Int(ceil(b.height * H))]
    }
    for obs in req.results ?? [] {
        guard let cand = obs.topCandidates(1).first else { continue }
        let text = cand.string
        var words: [[String: Any]] = []
        // Word boxes: split the line at spaces and ask Vision where each piece is.
        var idx = text.startIndex
        for part in text.split(separator: " ", omittingEmptySubsequences: true) {
            guard let r = text.range(of: part, range: idx..<text.endIndex) else { continue }
            idx = r.upperBound
            if let box = try? cand.boundingBox(for: r)?.boundingBox { words.append(["t": String(part), "r": px(box)]) }
        }
        if words.isEmpty { words.append(["t": text, "r": px(obs.boundingBox)]) }
        lines.append(["text": text, "words": words])
        if lines.count >= 400 { break }
    }
    // Reading order: top to bottom, then left to right.
    lines.sort { a, b in
        let ra = ((a["words"] as! [[String: Any]])[0]["r"] as! [Int]), rb = ((b["words"] as! [[String: Any]])[0]["r"] as! [Int])
        if abs(ra[1] - rb[1]) > min(ra[3], rb[3]) / 2 { return ra[1] < rb[1] }
        return ra[0] < rb[0]
    }
    return ["ok": true, "language": langs.first ?? "en-US", "maxDim": maxDim, "lines": lines]
}

do {
    emit(try run())
    exit(0)
} catch let f as Fail {
    emit(["ok": false, "error": f.message]); exit(1)
} catch {
    emit(["ok": false, "error": error.localizedDescription]); exit(1)
}

// Speech recognition built into macOS (the Speech framework), on this Mac when the language supports it.
// Used for "hold Ctrl+Option to talk" (a recorded WAV → words) and by the wake word listener.
import Foundation
import Speech

enum SpeechKit {
    /// Ask once; macOS shows its own permission prompt the first time (on behalf of Ava).
    static func authorized(timeout: Double = 60) -> SFSpeechRecognizerAuthorizationStatus {
        let now = SFSpeechRecognizer.authorizationStatus()
        if now != .notDetermined { return now }
        let sem = DispatchSemaphore(value: 0)
        var got = SFSpeechRecognizerAuthorizationStatus.notDetermined
        SFSpeechRecognizer.requestAuthorization { s in got = s; sem.signal() }
        _ = sem.wait(timeout: .now() + timeout)
        return got
    }

    /// "Ava" is an English name: an English recognizer hears it best, the one matching the system language first.
    static func recognizer(preferEnglish: Bool) -> SFSpeechRecognizer? {
        let pref = Locale.preferredLanguages.first ?? "en-US"
        var tries: [String] = []
        if preferEnglish {
            if pref.hasPrefix("en") { tries.append(pref) }
            tries += ["en-US", "en-GB", "en-CA", "en-AU"]
        } else {
            tries += [pref]
            if !pref.hasPrefix("en") { tries.append("en-US") }
        }
        for id in tries {
            if let r = SFSpeechRecognizer(locale: Locale(identifier: id)), r.isAvailable { return r }
        }
        return SFSpeechRecognizer()
    }

    static func check() -> [String: Any] {
        let r = recognizer(preferEnglish: false)
        let status = SFSpeechRecognizer.authorizationStatus()
        let statusText: String
        switch status {
        case .authorized: statusText = ""
        case .denied: statusText = "SPEECH_DENIED"
        case .restricted: statusText = "SPEECH_RESTRICTED"
        default: statusText = "SPEECH_NOT_ASKED"
        }
        let n = r == nil ? 0 : 1
        return ["recognizers": n, "error": statusText, "culture": r?.locale.identifier ?? "", "onDevice": r?.supportsOnDeviceRecognition ?? false]
    }

    /// The words in a recording. Throws NO_RECOGNIZER or SPEECH_DENIED for Ava to explain.
    static func transcribe(_ path: String) throws -> String {
        let st = authorized()
        if st == .denied || st == .restricted { throw Fail("SPEECH_DENIED") }
        guard let r = recognizer(preferEnglish: false), r.isAvailable else { throw Fail("NO_RECOGNIZER") }
        let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
        req.shouldReportPartialResults = false
        if r.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        let sem = DispatchSemaphore(value: 0)
        var text = ""
        var failure: Error?
        var done = false
        let task = r.recognitionTask(with: req) { res, err in
            if let res = res { text = res.bestTranscription.formattedString; if res.isFinal { done = true; sem.signal() } }
            if let err = err, !done { failure = err; done = true; sem.signal() }
        }
        if sem.wait(timeout: .now() + 50) == .timedOut { task.cancel() }
        if let f = failure, text.isEmpty {
            let ns = f as NSError
            // "No speech detected" is an empty answer, not a failure.
            if ns.code == 1110 || ns.localizedDescription.lowercased().contains("no speech") { return "" }
            throw Fail("Speech recognition failed: \(ns.localizedDescription)")
        }
        return text
    }
}

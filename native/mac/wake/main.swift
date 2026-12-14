// ava-wake (macOS): listens for "Hey Ava" with the speech recognition built into macOS, on this Mac (on-device when
// the language supports it, which English does). Same protocol as the Windows ava-wake.exe:
//   stdout  {"event":"ready","culture":"en-US"}   {"event":"wake","confidence":0.9,"text":"hey ava","audio":"/tmp/...wav"}
//           {"event":"paused"}  {"event":"listening"}  {"event":"error","error":"NO_MIC"|"NO_RECOGNIZER"|"SPEECH_DENIED"|...}
//   stdin   pause | resume | threshold 0.75 | quit        (closing stdin also quits, so it never outlives Ava)
// "audio" is only there when you kept talking after the wake phrase ("Hey Ava, what's on today?"): the whole
// utterance as a WAV in the temp folder, so the question isn't lost. Ava deletes it after use.
// Test modes: --check (recognizer and microphone), --file a.wav [--file b.wav] (recognize recordings, then exit).
import AVFoundation
import Foundation
import Speech

var threshold = 0.75
var paused = false, quitting = false

// Lower threshold = hears you more easily: more ways of saying it count.
func wakeMatch(_ text: String) -> (hit: Bool, after: String) {
    let t = text.lowercased().replacingOccurrences(of: "[^a-z' ]", with: " ", options: .regularExpression)
    var names = ["ava"]
    if threshold < 0.8 { names += ["avah", "eva"] }
    var greets = ["hey", "hi", "okay", "ok"]
    if threshold < 0.7 { greets += ["a", "hay", "hello"] }
    let pat = "\\b(\(greets.joined(separator: "|")))\\s+(\(names.joined(separator: "|")))\\b(.*)$"
    guard let re = try? NSRegularExpression(pattern: pat), let m = re.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) else { return (false, "") }
    let after = m.range(at: 3).location != NSNotFound ? String(t[Range(m.range(at: 3), in: t)!]).trimmingCharacters(in: .whitespaces) : ""
    return (true, after)
}

func confidence(_ after: String) -> Double { 0.9 }

// ---- live listening -----------------------------------------------------------------------------------------------
final class Listener {
    let rec: SFSpeechRecognizer
    let engine = AVAudioEngine()
    var req: SFSpeechAudioBufferRecognitionRequest? {
        get { reqLock.lock(); defer { reqLock.unlock() }; return _req }
        set { reqLock.lock(); _req = newValue; reqLock.unlock() }
    }
    private var _req: SFSpeechAudioBufferRecognitionRequest?
    private let reqLock = NSLock()
    var task: SFSpeechRecognitionTask?
    var running = false
    var startedAt = Date()
    let q = DispatchQueue(label: "ava.wake")
    // The current utterance's audio (mono float), for the question after the wake phrase.
    var audio: [Float] = []
    var rate: Double = 16000
    var woke: (at: Date, text: String, after: String)?
    var lastChange = Date()
    var lastText = ""
    var timer: DispatchSourceTimer?

    init(_ r: SFSpeechRecognizer) { rec = r }

    func start() {
        q.async { self.startNow() }
    }

    private func startNow() {
        if running || paused || quitting { return }
        let input = engine.inputNode
        let fmt = input.outputFormat(forBus: 0)
        if fmt.sampleRate <= 0 || fmt.channelCount == 0 {
            emit(["event": "error", "error": "NO_MIC", "detail": "No microphone input."]); retry(30); return
        }
        rate = fmt.sampleRate
        newRequest()
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 2048, format: fmt) { [weak self] buf, _ in
            guard let self = self else { return }
            self.req?.append(buf)
            if let ch = buf.floatChannelData?[0] {
                let n = Int(buf.frameLength)
                self.q.async {
                    self.audio.append(contentsOf: UnsafeBufferPointer(start: ch, count: n))
                    let cap = Int(self.rate * 20)
                    if self.audio.count > cap { self.audio.removeFirst(self.audio.count - cap) }
                }
            }
        }
        do {
            engine.prepare()
            try engine.start()
            running = true
            emit(["event": "listening"])
            tickTimer()
        } catch {
            input.removeTap(onBus: 0)
            emit(["event": "error", "error": "NO_MIC", "detail": error.localizedDescription]); retry(30)
        }
    }

    private func newRequest() {
        task?.cancel()
        let r = SFSpeechAudioBufferRecognitionRequest()
        r.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { r.requiresOnDeviceRecognition = true }
        if #available(macOS 13.0, *) { r.addsPunctuation = false }
        req = r
        startedAt = Date()
        lastText = ""
        lastChange = Date()
        audio.removeAll(keepingCapacity: true)
        woke = nil
        task = rec.recognitionTask(with: r) { [weak self] res, err in
            guard let self = self else { return }
            self.q.async {
                if let res = res { self.heard(res.bestTranscription.formattedString, final: res.isFinal) }
                if err != nil, self.running, !paused { self.restartRequest() }
            }
        }
    }

    private func heard(_ text: String, final: Bool) {
        if paused { return }
        if text != lastText { lastText = text; lastChange = Date() }
        if woke == nil {
            let m = wakeMatch(text)
            if m.hit { woke = (Date(), text, m.after) }
        } else {
            woke!.text = text
            woke!.after = wakeMatch(text).after
        }
        if final { finishWake(); restartRequest() }
    }

    /// Every 300 ms: a wake phrase followed by a pause ends the utterance; long requests are renewed (keeps memory
    /// and the recognizer's own limits in check).
    private func tickTimer() {
        timer?.cancel()
        let t = DispatchSource.makeTimerSource(queue: q)
        t.schedule(deadline: .now() + 0.3, repeating: 0.3)
        t.setEventHandler { [weak self] in
            guard let self = self, self.running else { return }
            let quiet = Date().timeIntervalSince(self.lastChange)
            if let w = self.woke {
                let waited = Date().timeIntervalSince(w.at)
                if (quiet > 1.3 && waited > 0.6) || waited > 15 { self.finishWake(); self.restartRequest() }
            } else if Date().timeIntervalSince(self.startedAt) > 50 || (quiet > 4 && !self.lastText.isEmpty) {
                self.restartRequest()
            }
        }
        t.resume()
        timer = t
    }

    private func finishWake() {
        guard let w = woke else { return }
        woke = nil
        var file = ""
        let words = w.after.split(separator: " ").count
        if words >= 2 { file = writeWav(audio, rate) ?? "" }
        emit(["event": "wake", "confidence": confidence(w.after), "text": w.text.lowercased(), "audio": file, "file": false])
    }

    private func restartRequest() {
        req?.endAudio()
        newRequest()
    }

    func stop() {
        q.sync {
            timer?.cancel(); timer = nil
            if !running { return }
            running = false
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            req?.endAudio(); task?.cancel(); req = nil; task = nil
            audio.removeAll()
        }
    }

    private func retry(_ secs: Double) {
        q.asyncAfter(deadline: .now() + secs) { [weak self] in self?.startNow() }
    }
}

func writeWav(_ samples: [Float], _ rate: Double) -> String? {
    if samples.isEmpty { return nil }
    let path = NSTemporaryDirectory() + "ava-wake-\(Int(Date().timeIntervalSince1970 * 1000)).wav"
    let settings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1,
                                   AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false]
    guard let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false),
          let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(samples.count)),
          let f = try? AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false) else { return nil }
    buf.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { src in buf.floatChannelData![0].update(from: src.baseAddress!, count: samples.count) }
    do { try f.write(from: buf) } catch { return nil }
    return path
}

// ---- permissions ----------------------------------------------------------------------------------------------------
func micAllowed() -> (Bool, String) {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: return (true, "")
    case .notDetermined:
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        AVCaptureDevice.requestAccess(for: .audio) { g in ok = g; sem.signal() }
        _ = sem.wait(timeout: .now() + 120)
        return (ok, ok ? "" : "Microphone access was not allowed.")
    default: return (false, "Microphone access is off for Ava: System Settings → Privacy & Security → Microphone.")
    }
}

// ---- modes ------------------------------------------------------------------------------------------------------------
func check() -> Int32 {
    let r = SpeechKit.recognizer(preferEnglish: true)
    let mic = AVCaptureDevice.default(for: .audio) != nil
    var err = ""
    let st = SFSpeechRecognizer.authorizationStatus()
    if st == .denied || st == .restricted { err = "SPEECH_DENIED" }
    else if AVCaptureDevice.authorizationStatus(for: .audio) == .denied { err = "MIC_DENIED" }
    emit(["event": "check", "recognizers": r == nil ? 0 : 1, "culture": r?.locale.identifier ?? "", "mic": mic, "error": err,
          "onDevice": r?.supportsOnDeviceRecognition ?? false])
    return 0
}

func files(_ list: [String]) -> Int32 {
    guard let r = SpeechKit.recognizer(preferEnglish: true) else { emit(["event": "error", "error": "NO_RECOGNIZER"]); return 2 }
    _ = r
    var wakes = 0
    for f in list {
        let text = (try? SpeechKit.transcribe(f)) ?? ""
        let m = wakeMatch(text)
        emit(["event": "heard", "file": (f as NSString).lastPathComponent, "grammar": m.hit ? "wake" : "noise", "text": text, "confidence": m.hit ? 0.9 : 0])
        if m.hit { wakes += 1; emit(["event": "wake", "confidence": 0.9, "text": text.lowercased(), "audio": "", "file": true]) }
    }
    emit(["event": "done", "wakes": wakes])
    return 0
}

setvbuf(stdout, nil, _IOLBF, 0)
var fileArgs: [String] = []
let argv = Array(CommandLine.arguments.dropFirst())
var i = 0
while i < argv.count {
    let a = argv[i]
    if a == "--check" { exit(check()) }
    if a == "--version" { print("ava-wake mac 1"); exit(0) }
    if a == "--file", i + 1 < argv.count { fileArgs.append(argv[i + 1]); i += 1 }
    if a == "--threshold", i + 1 < argv.count, let t = Double(argv[i + 1]) { threshold = t; i += 1 }
    i += 1
}
if !fileArgs.isEmpty { exit(files(fileArgs)) }

let st = SpeechKit.authorized()
if st == .denied || st == .restricted { emit(["event": "error", "error": "SPEECH_DENIED"]); exit(2) }
guard let recognizer = SpeechKit.recognizer(preferEnglish: true), recognizer.isAvailable else {
    emit(["event": "error", "error": "NO_RECOGNIZER"]); exit(2)
}
let (micOk, micWhy) = micAllowed()
if !micOk { emit(["event": "error", "error": "NO_MIC", "detail": micWhy]); exit(2) }

let listener = Listener(recognizer)
emit(["event": "ready", "culture": recognizer.locale.identifier, "threshold": threshold, "onDevice": recognizer.supportsOnDeviceRecognition])
listener.start()

serveLines({ line in
    let cmd = line.lowercased()
    if cmd == "quit" { quitting = true; listener.stop(); exit(0) }
    if cmd == "pause" { paused = true; listener.stop(); emit(["event": "paused"]) }
    else if cmd == "resume" { paused = false; listener.start() }
    else if cmd.hasPrefix("threshold "), let t = Double(cmd.dropFirst(10)), t > 0.2, t < 0.99 { threshold = t }
}, onEnd: { quitting = true; listener.stop(); exit(0) })
RunLoop.main.run()

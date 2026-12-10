// ava-wake.exe: listens for "Hey Ava" with the speech recognition built into Windows (System.Speech), on this PC
// only. Nothing is recorded or sent anywhere: the recognizer only knows a handful of wake phrases, and Ava starts a
// conversation when it hears one. Talks to Ava in JSON lines:
//   stdout  {"event":"ready","culture":"en-US"}   {"event":"wake","confidence":0.82,"text":"hey ava","audio":"C:\\...wav"}
//           {"event":"paused"}  {"event":"listening"}  {"event":"error","error":"NO_MIC"|"NO_RECOGNIZER"|...}
//   stdin   pause | resume | threshold 0.75 | quit        (closing stdin also quits, so it never outlives Ava)
// "audio" is only there when you kept talking after the wake phrase ("Hey Ava, what's on today?"): the whole
// utterance as a WAV in the temp folder, so that question isn't lost. Ava deletes it after use.
// Test modes: --check (recognizers and microphone), --file a.wav [--file b.wav] (recognize recordings, then exit).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Speech.Recognition;
using System.Text;
using System.Threading;

namespace AvaHands
{
    public static class Wake
    {
        static readonly string[] Phrases = { "hey ava", "hi ava", "okay ava", "ok ava" };
        static readonly object outLock = new object();
        static readonly object engLock = new object();
        static SpeechRecognitionEngine eng;
        static double threshold = 0.75;
        static bool paused, running, quitting;
        static Timer retry;

        static void Emit(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            lock (outLock) { Console.Out.WriteLine(Json.Write(d)); Console.Out.Flush(); }
        }

        static RecognizerInfo PickRecognizer()
        {
            var all = SpeechRecognitionEngine.InstalledRecognizers();
            if (all.Count == 0) return null;
            // "Ava" is an English name: an English recognizer hears it best, the one matching Windows' language first.
            string ui = CultureInfo.CurrentUICulture.Name;
            return all.FirstOrDefault(r => r.Culture.Name == ui && ui.StartsWith("en-"))
                ?? all.FirstOrDefault(r => r.Culture.Name == "en-US")
                ?? all.FirstOrDefault(r => r.Culture.Name.StartsWith("en-"))
                ?? all.FirstOrDefault(r => r.Culture.Name == ui) ?? all[0];
        }

        static void LoadGrammars(SpeechRecognitionEngine e, CultureInfo culture)
        {
            var wake = new GrammarBuilder(new Choices(Phrases)) { Culture = culture };
            e.LoadGrammar(new Grammar(wake) { Name = "wake" });
            // The wake phrase straight into a question, in one breath.
            var more = new GrammarBuilder(new Choices(Phrases)) { Culture = culture };
            more.AppendWildcard();
            e.LoadGrammar(new Grammar(more) { Name = "wake+" });
            // Everything else people say: soaks up other speech, so it isn't forced onto the wake phrase.
            try
            {
                var noise = new GrammarBuilder { Culture = culture };
                noise.AppendWildcard();
                e.LoadGrammar(new Grammar(noise) { Name = "noise", Priority = -1 });
            }
            catch { }
        }

        /// <summary>How sure the recognizer is that it heard "Ava" (the name, not the whole sentence).</summary>
        static double WakeConfidence(RecognitionResult r)
        {
            if (r == null || r.Grammar == null || (r.Grammar.Name != "wake" && r.Grammar.Name != "wake+")) return 0;
            var ava = r.Words.FirstOrDefault(w => string.Equals(w.Text, "ava", StringComparison.OrdinalIgnoreCase));
            if (ava == null) return 0;
            var first = r.Words.Count > 0 ? r.Words[0].Confidence : 0;
            return Math.Min(ava.Confidence, Math.Max(first, ava.Confidence - 0.1));
        }

        static void Report(RecognitionResult r, bool fromFile)
        {
            double c = WakeConfidence(r);
            if (c < threshold) return;
            string audio = "";
            bool more = r.Words.Count > 2 || (r.Text ?? "").Contains("...");
            if (r.Grammar.Name == "wake+" && more && r.Audio != null && r.Audio.Duration.TotalMilliseconds > 900)
            {
                try
                {
                    audio = Path.Combine(Path.GetTempPath(), "ava-wake-" + DateTime.Now.Ticks + ".wav");
                    using (var f = File.Create(audio)) r.Audio.WriteToWaveStream(f);
                }
                catch { audio = ""; }
            }
            Emit("event", "wake", "confidence", Math.Round(c, 3), "text", r.Text ?? "", "audio", audio, "file", fromFile);
        }

        static void Start()
        {
            lock (engLock)
            {
                if (running || paused || quitting) return;
                try
                {
                    eng.SetInputToDefaultAudioDevice();
                    eng.RecognizeAsync(RecognizeMode.Multiple);
                    running = true;
                    Emit("event", "listening");
                }
                catch (InvalidOperationException e)
                {
                    // No microphone (or Windows won't share it): try again in a while, it may be plugged in later.
                    Emit("event", "error", "error", "NO_MIC", "detail", e.Message);
                    RetryLater(30000);
                }
                catch (Exception e)
                {
                    Emit("event", "error", "error", e.GetType().Name + ": " + e.Message);
                    RetryLater(30000);
                }
            }
        }

        static void RetryLater(int ms)
        {
            if (retry != null) retry.Dispose();
            retry = new Timer(_ => Start(), null, ms, Timeout.Infinite);
        }

        static void Stop()
        {
            lock (engLock)
            {
                if (!running) return;
                running = false;
                try { eng.RecognizeAsyncCancel(); } catch { }
            }
            // Let go of the microphone while Ava is in a conversation.
            for (int i = 0; i < 40; i++)
            {
                try { lock (engLock) { eng.SetInputToNull(); } break; }
                catch (InvalidOperationException) { Thread.Sleep(25); }
            }
        }

        static int Check()
        {
            int n = 0; string culture = ""; bool mic = false; string err = "";
            try
            {
                n = SpeechRecognitionEngine.InstalledRecognizers().Count;
                var info = PickRecognizer();
                if (info != null)
                {
                    culture = info.Culture.Name;
                    using (var e = new SpeechRecognitionEngine(info))
                    {
                        try { e.SetInputToDefaultAudioDevice(); mic = true; e.SetInputToNull(); } catch (Exception x) { err = x.Message; }
                    }
                }
            }
            catch (Exception x) { err = x.Message; }
            Emit("event", "check", "recognizers", n, "culture", culture, "mic", mic, "error", err);
            return 0;
        }

        static int Files(List<string> files)
        {
            var info = PickRecognizer();
            if (info == null) { Emit("event", "error", "error", "NO_RECOGNIZER"); return 2; }
            int wakes = 0;
            foreach (var file in files)
            {
                using (var e = new SpeechRecognitionEngine(info))
                {
                    LoadGrammars(e, info.Culture);
                    e.SetInputToWaveFile(file);
                    while (true)
                    {
                        RecognitionResult r;
                        try { r = e.Recognize(); } catch { break; }
                        if (r == null) break;
                        Emit("event", "heard", "file", Path.GetFileName(file), "grammar", r.Grammar != null ? r.Grammar.Name : "", "text", r.Text ?? "", "confidence", Math.Round(WakeConfidence(r), 3));
                        if (WakeConfidence(r) >= threshold) { wakes++; Report(r, true); }
                    }
                }
            }
            Emit("event", "done", "wakes", wakes);
            return 0;
        }

        public static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            var files = new List<string>();
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--check") return Check();
                if (args[i] == "--file" && i + 1 < args.Length) files.Add(args[++i]);
                if (args[i] == "--threshold" && i + 1 < args.Length) double.TryParse(args[++i], NumberStyles.Float, CultureInfo.InvariantCulture, out threshold);
            }
            if (files.Count > 0) return Files(files);

            var info = PickRecognizer();
            if (info == null) { Emit("event", "error", "error", "NO_RECOGNIZER"); return 2; }
            eng = new SpeechRecognitionEngine(info);
            LoadGrammars(eng, info.Culture);
            eng.SpeechRecognized += (s, e) => { if (!paused) Report(e.Result, false); };
            eng.RecognizeCompleted += (s, e) =>
            {
                bool again;
                lock (engLock) { again = running && !paused && !quitting; running = false; }
                // The microphone went away mid-listen: start again shortly.
                if (again) { Emit("event", "error", "error", "MIC_LOST", "detail", e.Error != null ? e.Error.Message : ""); RetryLater(5000); }
            };
            Emit("event", "ready", "culture", info.Culture.Name, "threshold", threshold);
            Start();

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                var cmd = line.Trim().ToLowerInvariant();
                if (cmd == "quit") break;
                if (cmd == "pause") { paused = true; Stop(); Emit("event", "paused"); }
                else if (cmd == "resume") { paused = false; Start(); }
                else if (cmd.StartsWith("threshold "))
                {
                    double t;
                    if (double.TryParse(cmd.Substring(10), NumberStyles.Float, CultureInfo.InvariantCulture, out t) && t > 0.2 && t < 0.99) threshold = t;
                }
            }
            quitting = true;
            Stop();
            try { eng.Dispose(); } catch { }
            return 0;
        }
    }
}

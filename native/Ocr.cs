// ava-ocr.exe: reads the text in a picture with Windows' built-in text recognition (Windows.Media.Ocr).
// Ava saves the part of the screen to read as an image and runs this on it (a separate program, so the main helper
// doesn't depend on the Windows Runtime).
//   ava-ocr.exe <image>   → {"ok":true,"language":"en-US","maxDim":..,"lines":[{"text":..,"words":[{"t":..,"r":[x,y,w,h]}]}]}
//   ava-ocr.exe --check   → {"ok":true,"language":"en-US","maxDim":..}
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;
using Windows.Storage.Streams;

namespace AvaHands
{
    public static class OcrProgram
    {
        static T Wait<T>(IAsyncOperation<T> op) { return op.AsTask().GetAwaiter().GetResult(); }

        static Dictionary<string, object> O(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        public static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            try
            {
                var engine = OcrEngine.TryCreateFromUserProfileLanguages();
                if (engine == null) throw new Exception("Windows has no text-recognition language installed (Settings > Time & language > Language: add the language's optional OCR feature).");
                string lang = engine.RecognizerLanguage.LanguageTag;
                long maxDim = OcrEngine.MaxImageDimension;
                if (args.Length == 0 || args[0] == "--check") { Console.WriteLine(Json.Write(O("ok", true, "language", lang, "maxDim", maxDim))); return 0; }

                StorageFile file = Wait(StorageFile.GetFileFromPathAsync(Path.GetFullPath(args[0])));
                var lines = new List<object>();
                using (IRandomAccessStream stream = Wait(file.OpenAsync(FileAccessMode.Read)))
                {
                    BitmapDecoder dec = Wait(BitmapDecoder.CreateAsync(stream));
                    SoftwareBitmap bmp = Wait(dec.GetSoftwareBitmapAsync());
                    OcrResult res = Wait(engine.RecognizeAsync(bmp));
                    foreach (OcrLine ln in res.Lines)
                    {
                        var words = new List<object>();
                        foreach (OcrWord w in ln.Words)
                        {
                            Rect r = w.BoundingRect;
                            words.Add(O("t", w.Text, "r", new[] { (int)Math.Floor(r.X), (int)Math.Floor(r.Y), (int)Math.Ceiling(r.Width), (int)Math.Ceiling(r.Height) }));
                        }
                        if (words.Count > 0) lines.Add(O("text", ln.Text, "words", words));
                        if (lines.Count >= 400) break;
                    }
                }
                Console.WriteLine(Json.Write(O("ok", true, "language", lang, "maxDim", maxDim, "lines", lines)));
                return 0;
            }
            catch (Exception e)
            {
                var inner = e is AggregateException && e.InnerException != null ? e.InnerException : e;
                Console.WriteLine(Json.Write(O("ok", false, "error", inner.Message)));
                return 1;
            }
        }
    }
}

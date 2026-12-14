// Speech to text for "hold Ctrl+Alt to talk", with the speech recognition built into Windows (System.Speech):
// nothing to download, nothing sent anywhere. The overlay records while you hold the keys and hands over a 16 kHz
// mono WAV; Ava's Windows helper (ava-hands.exe) runs Windows' recognizer on it and returns the words.
// (Roamies uses a local Parakeet model instead: better accuracy, but a ~670 MB download.)
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { transcribeFile } from './hands';
import { helpersSupported, isMac, KEYS } from './platform';
// On a Mac the same WAV goes to ava-hands (native/mac), which runs macOS's own speech recognition (on this Mac for
// English and most major languages).



export async function transcribe(wav: Buffer): Promise<{ text: string; error?: string }> {
  if (!helpersSupported) return { text: '', error: 'Voice input uses the speech recognition built into Windows or macOS, so it only works there.' };
  if (wav.length < 16000) return { text: '', error: `Too short. Hold ${KEYS.hold} while you speak.` };
  const file = path.join(app.getPath('temp'), `ava-voice-${Date.now()}.wav`);
  fs.writeFileSync(file, wav);
  try {
    let text = '';
    try { text = (await transcribeFile(file)).trim(); }
    catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (m.includes('NO_RECOGNIZER')) return { text: '', error: isMac ? "macOS speech recognition isn't available for your language. Check System Settings → Keyboard → Dictation." : 'Windows has no speech recognizer installed. Add one in Settings → Time & language → Speech.' };
      if (m.includes('SPEECH_DENIED')) return { text: '', error: 'Speech recognition is off for Ava: System Settings → Privacy & Security → Speech Recognition, turn on Ava.' };
      return { text: '', error: `Speech recognition failed: ${m.slice(0, 200)}` };
    }
    if (!text) return { text: '', error: "Didn't catch that. Try again, a bit closer to the mic." };
    return { text };
  } finally {
    fs.rm(file, { force: true }, () => {});
  }
}

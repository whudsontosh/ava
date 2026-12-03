// Speech to text for "hold Ctrl+Alt to talk", with the speech recognition built into Windows (System.Speech):
// nothing to download, nothing sent anywhere. The overlay records while you hold the keys and hands over a 16 kHz
// mono WAV; this runs Windows' recognizer on it through PowerShell and returns the words.
// (Roamies uses a local Parakeet model instead: better accuracy, but a ~670 MB download.)
import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$all = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
if ($all.Count -eq 0) { [Console]::Error.WriteLine('NO_RECOGNIZER'); exit 3 }
$ui = [System.Globalization.CultureInfo]::CurrentUICulture.Name
$info = $all | Where-Object { $_.Culture.Name -eq $ui } | Select-Object -First 1
if (-not $info) { $info = $all | Where-Object { $_.Culture.Name -like 'en-*' } | Select-Object -First 1 }
if (-not $info) { $info = $all[0] }
$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info)
$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
$r.SetInputToWaveFile($env:GHOSTLINE_WAV)
$words = New-Object System.Collections.Generic.List[string]
while ($true) {
  try { $res = $r.Recognize() } catch { break }
  if ($res -eq $null) { break }
  if ($res.Text) { $words.Add($res.Text) }
}
$r.Dispose()
[Console]::Out.Write(($words -join ' '))
`;

export async function transcribe(wav: Buffer): Promise<{ text: string; error?: string }> {
  if (process.platform !== 'win32') return { text: '', error: 'Voice input uses Windows speech recognition, so it only works on Windows.' };
  if (wav.length < 16000) return { text: '', error: 'Too short. Hold Ctrl+Alt while you speak.' };
  const file = path.join(app.getPath('temp'), `ghostline-voice-${Date.now()}.wav`);
  fs.writeFileSync(file, wav);
  try {
    const out = await new Promise<{ code: number; out: string; err: string }>((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
        timeout: 30_000, windowsHide: true, env: { ...process.env, GHOSTLINE_WAV: file }, maxBuffer: 1 << 20,
      }, (e, so, se) => resolve({ code: e ? 1 : 0, out: String(so), err: String(se) }));
    });
    if (out.err.includes('NO_RECOGNIZER')) {
      return { text: '', error: 'Windows has no speech recognizer installed. Add one in Settings → Time & language → Speech.' };
    }
    const text = out.out.trim();
    if (!text) return { text: '', error: out.code ? `Speech recognition failed: ${out.err.trim().slice(0, 200)}` : "Didn't catch that. Try again, a bit closer to the mic." };
    return { text };
  } finally {
    fs.rm(file, { force: true }, () => {});
  }
}

// "Hey Ava": runs ava-wake.exe (native/Wake.cs), which listens for the wake phrase with Windows' own speech
// recognition, on this PC. Nothing leaves the computer until it hears "Hey Ava"; then Ava starts a conversation
// (gemini.ts / talk.ts). The listener pauses during a conversation, so Ava's own voice can't wake it, and stays
// off while the wake word is switched off or muted from the tray. One small process, idle until it hears speech.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import { helperPath } from './hands';
import { helperFile, helpersSupported, isMac, MACHINE } from './platform';
import { log } from './log';
import { getSettings } from './settings';

export type WakeState = 'off' | 'starting' | 'listening' | 'paused' | 'no-mic' | 'no-recognizer' | 'missing' | 'error';
export interface WakeEvent { confidence: number; text: string; audio: string }

/** How sure the recognizer must be that it heard "Ava": lower hears you more easily, higher wakes by mistake less. */
export const THRESHOLDS = { low: 0.85, normal: 0.75, high: 0.62 } as const;
export const wakeThreshold = () => THRESHOLDS[getSettings().wakeSensitivity] ?? THRESHOLDS.normal;

let proc: ChildProcessWithoutNullStreams | null = null;
let state: WakeState = 'off';
let detail = '';
let onWake: (e: WakeEvent) => void = () => {};
let onState: () => void = () => {};
let pauses = 0;
let restarts: number[] = [];
let quietUntil = 0;
let restartTimer: NodeJS.Timeout | null = null;

export const wakeState = () => ({ state, detail });
export const wakeAvailable = () => helpersSupported;

/** What to do when the wake phrase is heard, and when the listener's state changes (Home, tray). */
export function setWakeHandlers(wake: (e: WakeEvent) => void, changed: () => void) { onWake = wake; onState = changed; }

function set(s: WakeState, d = '') {
  if (s === state && d === detail) return;
  state = s; detail = d;
  onState();
}

/** One line from the helper. Exported for tests. */
export function handleLine(line: string, now = Date.now()): WakeEvent | null {
  let m: { event?: string; error?: string; detail?: string; confidence?: number; text?: string; audio?: string };
  try { m = JSON.parse(line); } catch { return null; }
  switch (m.event) {
    case 'ready': return null;
    case 'listening': set(pauses > 0 ? 'paused' : 'listening'); return null;
    case 'paused': set('paused'); return null;
    case 'error':
      if (m.error === 'NO_MIC' || m.error === 'MIC_LOST') set('no-mic', m.detail ?? '');
      else if (m.error === 'NO_RECOGNIZER') set('no-recognizer');
      else if (m.error === 'SPEECH_DENIED') set('error', 'Speech recognition is off for Ava: System Settings → Privacy & Security → Speech Recognition, turn on Ava.');
      else { set('error', String(m.error ?? '')); log('wake word:', m.error, m.detail ?? ''); }
      return null;
    case 'wake': {
      const ev = { confidence: Number(m.confidence) || 0, text: String(m.text ?? ''), audio: String(m.audio ?? '') };
      // Just after a conversation the room may still be echoing it; and never while paused.
      if (pauses > 0 || now < quietUntil) { dropAudio(ev.audio); return null; }
      return ev;
    }
  }
  return null;
}

const dropAudio = (file: string) => { if (file) fs.rm(file, { force: true }, () => {}); };

/** Start listening if the wake word is on (and not muted); stop if not. Call after any settings change. */
export function applyWake() {
  const s = getSettings();
  const want = wakeAvailable() && s.wakeWord && !s.wakeMuted;
  if (!want) { stopWake(); set('off'); return; }
  if (proc) { proc.stdin.write(`threshold ${wakeThreshold()}\n`); return; }
  startWake();
}

function startWake() {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  set('starting');
  let p: ChildProcessWithoutNullStreams;
  try {
    p = spawn(helperPath(helperFile('ava-wake')), ['--threshold', String(wakeThreshold())], { windowsHide: true });
  } catch (e) {
    set('error', e instanceof Error ? e.message : String(e));
    return;
  }
  proc = p;
  let buf = '';
  let err = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const ev = handleLine(line);
      if (ev) {
        log('wake word heard', ev.confidence, ev.audio ? '(with a question)' : '');
        onWake(ev);
      }
    }
  });
  p.stderr.setEncoding('utf8');
  p.stderr.on('data', (d: string) => { err = (err + d).slice(-1000); });
  p.on('error', (e: NodeJS.ErrnoException) => {
    log('wake word helper could not start:', e.code ?? '', e.message);
    set(e.code === 'ENOENT' ? 'missing' : 'error', e.message);
  });
  p.on('exit', (code) => {
    if (proc === p) proc = null;
    const s = getSettings();
    if (!s.wakeWord || s.wakeMuted || state === 'missing' || state === 'no-recognizer' || (isMac && /Speech recognition is off/.test(detail))) { if (state !== 'missing' && state !== 'no-recognizer') set('off'); return; }
    log('wake word helper stopped', code ?? '', err.trim().slice(-300));
    // Restart, but not in a loop: at most 3 times in 10 minutes.
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 10 * 60_000);
    if (restarts.length >= 3) { set('error', 'The wake word listener keeps stopping. Turn it off and on in Settings to try again.'); return; }
    restarts.push(now);
    restartTimer = setTimeout(startWake, 3000);
  });
}

export function stopWake() {
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  const p = proc;
  proc = null;
  if (!p) return;
  try { p.stdin.write('quit\n'); p.stdin.end(); } catch { /* already gone */ }
  setTimeout(() => { if (p.exitCode === null) p.kill(); }, 3000);
}

/** While Ava is in a conversation (or speaking): the listener lets go of the microphone. Nested calls are fine. */
export function pauseWake() {
  pauses++;
  if (pauses === 1 && proc) proc.stdin.write('pause\n');
}
export function resumeWake(quietMs = 1500) {
  if (pauses === 0) return;
  pauses--;
  if (pauses > 0) return;
  quietUntil = Date.now() + quietMs;
  if (proc) proc.stdin.write('resume\n');
}

/** For the self-test: recognizers and microphone, from the helper's --check. */
export function wakeCheck(): Promise<{ recognizers: number; culture: string; mic: boolean; error: string }> {
  return new Promise((resolve) => {
    if (!wakeAvailable()) return resolve({ recognizers: 0, culture: '', mic: false, error: 'Windows and macOS only.' });
    let out = '';
    let p: ChildProcessWithoutNullStreams;
    try { p = spawn(helperPath(helperFile('ava-wake')), ['--check'], { windowsHide: true }); }
    catch (e) { return resolve({ recognizers: 0, culture: '', mic: false, error: e instanceof Error ? e.message : String(e) }); }
    const timer = setTimeout(() => { p.kill(); resolve({ recognizers: 0, culture: '', mic: false, error: 'The wake word helper did not answer.' }); }, 20_000);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => { out += d; });
    p.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); resolve({ recognizers: 0, culture: '', mic: false, error: e.code === 'ENOENT' ? `Ava's wake word helper (${helperFile('ava-wake')}) is missing: reinstall Ava.` : e.message }); });
    p.on('exit', () => {
      clearTimeout(timer);
      try { const m = JSON.parse(out.trim().split('\n')[0]); resolve({ recognizers: Number(m.recognizers) || 0, culture: String(m.culture ?? ''), mic: !!m.mic, error: String(m.error ?? '') }); }
      catch { resolve({ recognizers: 0, culture: '', mic: false, error: out.trim().slice(0, 200) || 'No answer from the wake word helper.' }); }
    });
  });
}

/** Plain words for the state (Settings, Home, tray). */
export function wakeStateText(): string {
  const s = getSettings();
  if (!wakeAvailable()) return 'Windows and macOS only.';
  if (!s.wakeWord) return 'Off.';
  if (s.wakeMuted) return 'Muted from the tray.';
  switch (state) {
    case 'listening': return `Listening for "Hey Ava" (on this ${MACHINE} only).`;
    case 'paused': return 'Paused during a conversation.';
    case 'starting': return 'Starting…';
    case 'no-mic': return 'No microphone found. Ava will keep checking.';
    case 'no-recognizer': return isMac ? "macOS speech recognition isn't available: check System Settings → Keyboard → Dictation, and that English is a language on this Mac." : 'Windows has no speech recognizer: Settings → Time & language → Speech, add English.';
    case 'missing': return isMac ? 'The wake word helper (ava-wake) is missing: download Ava again.' : "The wake word helper (ava-wake.exe) is missing: an antivirus may have removed it. Reinstall Ava.";
    case 'error': return detail || 'Not working.';
    default: return 'Off.';
  }
}

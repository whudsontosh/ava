// Drives ava-hands.exe, the compiled Windows helper (UI Automation + SendInput; source in native/), like Roamies
// drives its hands-win helper: one long-lived process, one JSON request per line, one JSON reply per line. It starts
// on first use and restarts if it dies. Text on screen is read by ava-ocr.exe on a picture Ava captures itself.
// (Until 0.8 this was a PowerShell script, which Windows Security flagged and blocked.) On a Mac the same protocol
// is spoken by ava-hands built from native/mac (Accessibility API + CGEvent), with ava-ocr using Apple's Vision.
import { app } from 'electron';
import { helperFile, helpersSupported, isMac, OS } from './platform';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './log';
import { captureRect, mouseMonitor, type Capture } from './capture';
import { mapOcrLines, type OcrResult } from './textfind';

export interface WinInfo { hwnd: number; title: string; app: string; rect: [number, number, number, number] | null; front?: boolean; here?: boolean; offLimits?: string | null }
export interface Control { id: number; role: string; name: string; rect: [number, number, number, number]; value?: string; disabled?: boolean; focused?: boolean; password?: boolean; checked?: boolean }
export interface ReadResult { window: WinInfo; elements: Control[]; truncated: boolean; scanned: number }
type Button = 'left' | 'right' | 'middle';
type Mods = ('ctrl' | 'shift' | 'alt')[];
export type Step =
  | { do: 'click' | 'double_click' | 'right_click'; at_text?: string; id?: number; x?: number; y?: number; button?: Button; clicks?: number; mods?: Mods; hold_ms?: number; keep_cursor?: boolean }
  | { do: 'move'; id?: number; x?: number; y?: number }
  | { do: 'drag'; id?: number; x?: number; y?: number; to_id?: number; to_x?: number; to_y?: number; path?: { x: number; y: number }[]; button?: Button; mods?: Mods; ms?: number; keep_cursor?: boolean }
  | { do: 'invoke' | 'focus'; id?: number }
  | { do: 'set_value'; id: number; text: string }
  | { do: 'type'; text: string; id?: number }
  | { do: 'key'; keys: string }
  | { do: 'scroll'; dir: 'up' | 'down' | 'left' | 'right'; amount?: number; id?: number; x?: number; y?: number }
  | { do: 'wait'; ms: number };

let captureGuard: (() => Promise<() => void>) | null = null;
/** Ava's overlay hides itself while the screen is read, so its own cards and rings aren't read as text. */
export const setCaptureGuard = (fn: () => Promise<() => void>) => { captureGuard = fn; };

/** Text on screen: a window (brought to the front first), '@screen' (the monitor under the mouse), or a rect (real pixels). */
export async function readText(target: { window?: string | number; rect?: [number, number, number, number] }): Promise<OcrResult> {
  let rect: [number, number, number, number];
  let win: WinInfo | undefined;
  if (target.rect) {
    rect = target.rect;
    const at = await windowAt(rect[0] + rect[2] / 2, rect[1] + rect[3] / 2);
    if (at.offLimits) throw new Error(`That area is in ${at.offLimits}, which Ava doesn't read.`);
  } else if (target.window === '@screen') {
    const m = mouseMonitor();
    if (!m) throw new Error("Couldn't find the screen under the mouse.");
    rect = [m.x, m.y, m.w, m.h];
  } else {
    const t = target.window ?? 'front';
    win = await whois(t);
    if (win.offLimits) throw new Error(`Ava doesn't read or control ${win.offLimits}.`);
    await runStep(win.hwnd, { do: 'focus' });
    await new Promise((r) => setTimeout(r, 150));
    win = await whois(win.hwnd);
    if (!win.rect) throw new Error('That window is not on screen.');
    rect = win.rect;
  }
  const restore = captureGuard ? await captureGuard() : null;
  let cap: Capture | null;
  try { cap = await captureRect({ x: rect[0], y: rect[1], w: rect[2], h: rect[3] }); } finally { restore?.(); }
  if (!cap) throw new Error("Couldn't capture that part of the screen.");
  const r = await ocrBitmap(cap, rect[0], rect[1]);
  return { ...r, window: win };
}

/** The system's text recognition on a captured picture; word rectangles come back in screen units. */
async function ocrBitmap(cap: Capture, ox: number, oy: number): Promise<OcrResult> {
  // Small UI text reads better enlarged (the engine takes up to maxDim pixels a side; 10000 on current Windows).
  // A Retina capture is already twice the size, so it isn't enlarged again.
  const k = Math.min(cap.scale >= 2 ? 1 : 2, (ocrMaxDim || 10000) / Math.max(cap.width, cap.height));
  let img = cap.image;
  if (Math.abs(k - 1) > 0.01) img = img.resize({ width: Math.max(1, Math.round(cap.width * k)), height: Math.max(1, Math.round(cap.height * k)), quality: 'best' });
  const file = path.join(app.getPath('temp'), `ava-ocr-${process.pid}-${Date.now()}.png`);
  await fs.promises.writeFile(file, img.toPNG());
  try {
    const out = await runOcr([file]);
    if (!out.ok) throw new Error(out.error || 'Text recognition failed.');
    if (out.maxDim) ocrMaxDim = out.maxDim;
    return { area: [ox, oy, Math.round(cap.width / cap.scale), Math.round(cap.height / cap.scale)], language: out.language, lines: mapOcrLines(out.lines ?? [], ox, oy, k * cap.scale) };
  } finally { fs.promises.unlink(file).catch(() => {}); }
}

let ocrMaxDim = 0;
interface OcrOut { ok: boolean; error?: string; language?: string; maxDim?: number; lines?: { text: string; words: { t: string; r: [number, number, number, number] }[] }[] }
function runOcr(args: string[]): Promise<OcrOut> {
  return new Promise((resolve) => {
    execFile(helperPath(helperFile('ava-ocr')), args, { timeout: 30_000, windowsHide: true, maxBuffer: 8 << 20, encoding: 'utf8' }, (e, so, se) => {
      try { resolve(JSON.parse(String(so).trim()) as OcrOut); }
      catch {
        const missing = e && (e as NodeJS.ErrnoException).code === 'ENOENT';
        resolve({ ok: false, error: missing ? "Ava's text-reading helper is missing (an antivirus may have removed it); reinstall Ava." : `Text recognition didn't run: ${String(se || (e && e.message) || '').trim().slice(0, 200)}` });
      }
    });
  });
}
export const ocrCheck = async () => { const r = await runOcr(['--check']); return { ok: r.ok, language: r.language ?? '', error: r.error ?? '' }; };

export const cursorTest = (x: number, y: number) => call<{ got: [number, number]; was: [number, number] }>('cursortest', { x: Math.round(x), y: Math.round(y) });
export const speechCheck = () => call<{ recognizers: number; error: string }>('speechcheck', {}, 30_000);
export const transcribeFile = (file: string) => call<string>('transcribe', { file }, 60_000);
export const screenInfo = () => call<{ awareness: number; virtual: number[]; cursor: number[]; monitor?: number[] }>('screen');

/** The window at a screen point (physical pixels), for screen-wide mouse steps. */
export const windowAt = (x: number, y: number) => call<WinInfo>('at', { x: Math.round(x), y: Math.round(y) });

const ROOT = path.join(__dirname, '..', '..');
/** A helper program in assets/ (unpacked from the app archive, since programs can't run from inside it). */
export const helperPath = (name: string) => path.join(ROOT, 'assets', name).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

let proc: ChildProcessWithoutNullStreams | null = null;
let ready: Promise<void> | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

export const handsAvailable = () => helpersSupported;

function start(): Promise<void> {
  if (ready) return ready;
  ready = new Promise<void>((resolve, reject) => {
    const p = spawn(helperPath(helperFile('ava-hands')), [], { windowsHide: true });
    proc = p;
    let buf = '';
    let started = false;
    const boot = setTimeout(() => { if (!started) { reject(new Error(`The ${OS} automation helper took too long to start.`)); p.kill(); } }, 20_000);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg: { id: number; ok: boolean; result?: unknown; error?: string };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 0 && !started) {
          started = true; clearTimeout(boot); resolve();
          // Clicks only land right if the helper sees real screen pixels (per-monitor DPI awareness). Always so on a Mac.
          if (!isMac) call<{ awareness: number; virtual: number[] }>('screen').then((r) => {
            if (r.awareness !== 2) console.warn(`[ava] hands: DPI awareness is ${r.awareness}, not per-monitor; clicks may be off on scaled screens`);
          }).catch(() => {});
          continue;
        }
        const w = waiting.get(msg.id);
        if (!w) continue;
        waiting.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.ok) w.resolve(msg.result); else w.reject(new Error(macError(msg.error) || 'The automation helper failed.'));
      }
    });
    let err = '';
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d: string) => { err = (err + d).slice(-2000); });
    p.on('error', (e: NodeJS.ErrnoException) => {
      // The program is missing (an antivirus may have quarantined it) or Windows wouldn't start it.
      log('helper could not start:', e.code ?? '', e.message);
      proc = null; ready = null;
      if (!started) {
        clearTimeout(boot);
        reject(new Error(e.code === 'ENOENT'
          ? (isMac ? "Ava's helper (ava-hands) is missing from the app. Download Ava again." : "Ava's Windows helper (ava-hands.exe) is missing: an antivirus may have removed it. Reinstall Ava, or restore it in Windows Security → Protection history.")
          : `Ava's ${OS} helper didn't start: ${e.message}`));
      }
    });
    p.on('exit', () => {
      proc = null;
      ready = null;
      if (!started) { clearTimeout(boot); reject(new Error(`The ${OS} automation helper didn't start: ${err.trim().slice(0, 300) || 'no details'}`)); }
      log('helper exited', started ? '(was running)' : '(never started)', err.trim().slice(-500));
      for (const [, w] of waiting) { clearTimeout(w.timer); w.reject(new Error('The automation helper stopped.')); }
      waiting.clear();
    });
  });
  ready.catch(() => { ready = null; });
  return ready;
}

async function call<T>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  if (!handsAvailable()) throw new Error('Controlling apps only works on Windows and macOS.');
  await start();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`The automation helper didn't answer (${cmd}).`)); }, timeoutMs);
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    proc!.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
  });
}

/** The Mac helper starts permission problems with a code; the rest of its message is for people. */
function macError(e?: string) {
  if (!e) return e;
  if (e.startsWith('ACCESSIBILITY: ')) { onPermissionProblem?.('accessibility'); return e.slice(15); }
  return e;
}
let onPermissionProblem: ((what: 'accessibility') => void) | null = null;
/** Called when macOS refuses because Ava lacks a permission (main.ts opens the right Settings page). */
export const setPermissionProblemHandler = (fn: (what: 'accessibility') => void) => { onPermissionProblem = fn; };
/** Mac: whether Accessibility and Screen Recording are allowed, as the helper sees it. */
export const macPermissions = () => call<{ accessibility: boolean; screen: boolean }>('perm');

export const listWindows = () => call<WinInfo[]>('windows');
export const whois = (window: string | number) => call<WinInfo>('whois', { window });
export const readWindow = (window: string | number, max = 250) => call<ReadResult>('read', { window, max }, 45_000);
export const runStep = (window: string | number, step: Step) => call<string>('step', { window, step });
/** Start the helper early (it compiles a little code on start), so the first action isn't slow. */
export const warmHands = () => { if (handsAvailable()) start().catch(() => {}); };

app.on('before-quit', () => { proc?.kill(); });

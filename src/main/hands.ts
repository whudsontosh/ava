// Drives assets/hands.ps1, the Windows UI Automation helper, like Roamies drives its hands-win helper: one
// long-lived PowerShell process, one JSON request per line, one JSON reply per line. It starts on first use and
// restarts if it dies. Windows only.
import { app } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { log } from './log';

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

/** Text on screen via Windows OCR: a window (brought to front), '@screen' (the monitor under the mouse), or a rect. */
let captureGuard: (() => Promise<() => void>) | null = null;
/** Ava's overlay hides itself while the screen is read, so its own cards and rings aren't read as text. */
export const setCaptureGuard = (fn: () => Promise<() => void>) => { captureGuard = fn; };
export async function readText(target: { window?: string | number; rect?: [number, number, number, number] }) {
  const restore = captureGuard ? await captureGuard() : null;
  try { return await call<import('./textfind').OcrResult>('ocr', target, 45_000); } finally { restore?.(); }
}
export const ocrCheck = () => call<{ ok: boolean; language: string; error: string }>('ocrcheck', {}, 30_000);
/** A screenshot of the monitor containing a point (real pixels), JPEG base64, sized for Claude unless full. */
export const shot = (opts: { at?: [number, number]; full?: boolean }) =>
  call<{ file: string; bounds: [number, number, number, number]; imgW: number; imgH: number; cursor: [number, number]; byMouse: boolean }>('shot', opts, 20_000);
export const cursorTest = (x: number, y: number) => call<{ got: [number, number]; was: [number, number] }>('cursortest', { x: Math.round(x), y: Math.round(y) });
export const speechCheck = () => call<{ recognizers: number; error: string }>('speechcheck', {}, 30_000);
export const screenInfo = () => call<{ awareness: number; virtual: number[]; cursor: number[] }>('screen');

/** The window at a screen point (physical pixels), for screen-wide mouse steps. */
export const windowAt = (x: number, y: number) => call<WinInfo>('at', { x: Math.round(x), y: Math.round(y) });

const ROOT = path.join(__dirname, '..', '..');
const script = () => path.join(ROOT, 'assets', 'hands.ps1').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

let proc: ChildProcessWithoutNullStreams | null = null;
let ready: Promise<void> | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

export const handsAvailable = () => process.platform === 'win32';

function start(): Promise<void> {
  if (ready) return ready;
  ready = new Promise<void>((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script()], { windowsHide: true });
    proc = p;
    let buf = '';
    let started = false;
    const boot = setTimeout(() => { if (!started) { reject(new Error('The Windows automation helper took too long to start.')); p.kill(); } }, 20_000);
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
          // Clicks only land right if the helper sees real screen pixels (per-monitor DPI awareness).
          call<{ awareness: number; virtual: number[] }>('screen').then((r) => {
            if (r.awareness !== 2) console.warn(`[ava] hands: DPI awareness is ${r.awareness}, not per-monitor; clicks may be off on scaled screens`);
          }).catch(() => {});
          continue;
        }
        const w = waiting.get(msg.id);
        if (!w) continue;
        waiting.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.ok) w.resolve(msg.result); else w.reject(new Error(msg.error || 'The automation helper failed.'));
      }
    });
    let err = '';
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d: string) => { err = (err + d).slice(-2000); });
    p.on('exit', () => {
      proc = null;
      ready = null;
      if (!started) { clearTimeout(boot); reject(new Error(`The Windows automation helper didn't start: ${err.trim().slice(0, 300) || 'no details'}`)); }
      log('helper exited', started ? '(was running)' : '(never started)', err.trim().slice(-500));
      for (const [, w] of waiting) { clearTimeout(w.timer); w.reject(new Error('The automation helper stopped.')); }
      waiting.clear();
    });
  });
  ready.catch(() => { ready = null; });
  return ready;
}

async function call<T>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  if (!handsAvailable()) throw new Error('Controlling apps only works on Windows.');
  await start();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`The automation helper didn't answer (${cmd}).`)); }, timeoutMs);
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    proc!.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
  });
}

export const listWindows = () => call<WinInfo[]>('windows');
export const whois = (window: string | number) => call<WinInfo>('whois', { window });
export const readWindow = (window: string | number, max = 250) => call<ReadResult>('read', { window, max }, 45_000);
export const runStep = (window: string | number, step: Step) => call<string>('step', { window, step });
/** Start the helper early (it compiles a little code on start), so the first action isn't slow. */
export const warmHands = () => { if (handsAvailable()) start().catch(() => {}); };

app.on('before-quit', () => { proc?.kill(); });

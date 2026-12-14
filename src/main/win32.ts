// Small Windows (user32) helpers through koffi, a prebuilt FFI: no C++ toolchain needed to install.
// - Reading which keys are held (for the Ctrl+Shift tap, like Roamies' mods_down in src-tauri/src/main.rs).
// - Bringing the overlay to the front so it gets the keyboard. Windows stops background apps from stealing focus;
//   a tap noticed by polling isn't a registered hotkey, so it doesn't grant that right. The workaround is the one
//   Roamies uses (hands-win/src/win.rs force_front): briefly attach to the foreground window's input queue, and if
//   that still fails, tap Alt (which Windows treats as user intent) and try again.
// On a Mac the same questions are asked of CoreGraphics (CGEventSourceFlagsState and friends, also through koffi),
// which reads the keyboard's state without any permission; bringing a window forward is app.focus({ steal }).
// Elsewhere everything here is a no-op, so the app still runs (with a fallback hotkey).
import type { BrowserWindow } from 'electron';

interface MacCG { flags: (s: number) => bigint | number; key: (s: number, k: number) => boolean; button: (s: number, b: number) => boolean }
let cg: MacCG | null | undefined;
function macCG(): MacCG | null {
  if (cg !== undefined) return cg;
  if (process.platform !== 'darwin') return (cg = null);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const lib = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    cg = {
      flags: lib.func('uint64_t CGEventSourceFlagsState(int32_t stateID)'),
      key: lib.func('bool CGEventSourceKeyState(int32_t stateID, uint16_t key)'),
      button: lib.func('bool CGEventSourceButtonState(int32_t stateID, uint32_t button)'),
    };
  } catch (e) {
    console.error('[ava] CoreGraphics bindings unavailable:', e);
    cg = null;
  }
  return cg;
}
const COMBINED = 0; // kCGEventSourceStateCombinedSessionState
// Mac virtual key codes of modifiers and lock keys (Command, Shift, Caps Lock, Option, Control, right-hand ones, Fn).
const MAC_SKIP = new Set([0x36, 0x37, 0x38, 0x39, 0x3a, 0x3b, 0x3c, 0x3d, 0x3e, 0x3f]);

type Fn = (...args: any[]) => any;
interface User32 {
  GetAsyncKeyState: Fn; GetForegroundWindow: Fn; GetWindowThreadProcessId: Fn; AttachThreadInput: Fn;
  SetForegroundWindow: Fn; BringWindowToTop: Fn; keybd_event: Fn; GetCurrentThreadId: Fn;
}

let u: User32 | null | undefined;

function user32(): User32 | null {
  if (u !== undefined) return u;
  if (process.platform !== 'win32') return (u = null);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const lib = koffi.load('user32.dll');
    const k32 = koffi.load('kernel32.dll');
    u = {
      GetAsyncKeyState: lib.func('short __stdcall GetAsyncKeyState(int vKey)'),
      GetForegroundWindow: lib.func('intptr_t __stdcall GetForegroundWindow()'),
      GetWindowThreadProcessId: lib.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t hWnd, void *lpdwProcessId)'),
      AttachThreadInput: lib.func('int __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, int fAttach)'),
      SetForegroundWindow: lib.func('int __stdcall SetForegroundWindow(intptr_t hWnd)'),
      BringWindowToTop: lib.func('int __stdcall BringWindowToTop(intptr_t hWnd)'),
      keybd_event: lib.func('void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)'),
      GetCurrentThreadId: k32.func('uint32_t __stdcall GetCurrentThreadId()'),
    };
  } catch (e) {
    console.error('[ava] user32 bindings unavailable:', e);
    u = null;
  }
  return u;
}

export const available = () => user32() !== null || macCG() !== null;

// Modifier bits
export const CTRL = 1, ALT = 2, SHIFT = 4, WIN = 8;

const down = (vk: number) => (user32()!.GetAsyncKeyState(vk) & 0x8000) !== 0;

/** Which modifiers are held right now. Right Alt is AltGr on many layouts (reported as Ctrl+Alt), so it counts as Alt. */
export function modsDown(): number {
  const mac = macCG();
  if (mac) {
    const f = BigInt(mac.flags(COMBINED));
    let m = 0;
    if (f & 0x40000n) m |= CTRL;   // kCGEventFlagMaskControl
    if (f & 0x20000n) m |= SHIFT;  // kCGEventFlagMaskShift
    if (f & 0x80000n) m |= ALT;    // kCGEventFlagMaskAlternate (Option)
    if (f & 0x100000n) m |= WIN;   // kCGEventFlagMaskCommand
    return m;
  }
  if (!user32()) return 0;
  let m = 0;
  if (down(0x11)) m |= CTRL;                 // VK_CONTROL
  if (down(0x10)) m |= SHIFT;                // VK_SHIFT
  if (down(0x12)) m |= ALT;                  // VK_MENU
  if (down(0x5b) || down(0x5c)) m |= WIN;    // VK_LWIN / VK_RWIN
  return m;
}

// Modifier and lock keys, skipped when looking for "any other key".
const SKIP = new Set([0x10, 0x11, 0x12, 0x14, 0x5b, 0x5c, 0x90, 0x91, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5]);

/** Whether any non-modifier key or a mouse button is held. Only asked while a tap is under way (it's ~250 calls). */
export function otherInputDown(): boolean {
  const mac = macCG();
  if (mac) {
    for (let b = 0; b < 3; b++) if (mac.button(COMBINED, b)) return true;
    for (let k = 0; k < 0x7f; k++) if (!MAC_SKIP.has(k) && mac.key(COMBINED, k)) return true;
    return false;
  }
  if (!user32()) return false;
  for (let vk = 0x01; vk <= 0xfe; vk++) {
    if (vk === 0x07 || SKIP.has(vk)) continue;
    if (down(vk)) return true;
  }
  return false;
}

function hwndOf(win: BrowserWindow): bigint {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
}

/** Whether the left mouse button is down right now (for walkthroughs that wait for your click). */
export function leftButtonDown(): boolean {
  const mac = macCG();
  if (mac) return mac.button(COMBINED, 0);
  return user32() ? down(0x01) : false;
}

/** Put the window in front with keyboard focus, even when Windows would rather not. */
export function forceFront(win: BrowserWindow) {
  if (process.platform === 'darwin') {
    // Ava has no Dock icon (it lives in the menu bar), so it has to ask for the keyboard explicitly.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('electron') as typeof import('electron')).app.focus({ steal: true });
    win.show();
    win.focus();
    return;
  }
  const api = user32();
  win.show();
  win.focus();
  if (!api) return;
  try {
    const h = hwndOf(win);
    const fg = api.GetForegroundWindow();
    if (BigInt(fg) === h) return;
    const me = api.GetCurrentThreadId();
    const them = api.GetWindowThreadProcessId(fg, null);
    const attached = them !== 0 && them !== me && api.AttachThreadInput(me, them, 1) !== 0;
    let ok = api.SetForegroundWindow(h) !== 0;
    api.BringWindowToTop(h);
    if (attached) api.AttachThreadInput(me, them, 0);
    if (!ok || BigInt(api.GetForegroundWindow()) !== h) {
      api.keybd_event(0x12, 0, 0, 0);          // Alt down
      api.keybd_event(0x12, 0, 0x0002, 0);     // Alt up (KEYEVENTF_KEYUP)
      ok = api.SetForegroundWindow(h) !== 0;
    }
    win.focus();
  } catch (e) {
    console.error('[ava] forceFront failed:', e);
  }
}

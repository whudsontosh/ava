// Screenshots on Windows, taken inside Ava with Windows' own functions (user32 + gdi32 through koffi): which
// monitor the mouse is on comes from Windows itself (GetCursorPos + MonitorFromPoint, in real pixels; Ava's process
// is per-monitor DPI aware), and the pixels are copied straight off the screen (BitBlt). No helper process and no
// script that antivirus could block, and no guessing which of Electron's screen sources is which (that picked the
// wrong monitor on PCs with a portrait screen or mixed scaling).
type Fn = (...args: any[]) => any;
interface Api {
  koffi: any; GetCursorPos: Fn; MonitorFromPoint: Fn; GetMonitorInfoW: Fn; GetDC: Fn; ReleaseDC: Fn;
  CreateCompatibleDC: Fn; CreateCompatibleBitmap: Fn; SelectObject: Fn; BitBlt: Fn; GetDIBits: Fn; DeleteObject: Fn; DeleteDC: Fn;
}
let api: Api | null | undefined;

function load(): Api | null {
  if (api !== undefined) return api;
  if (process.platform !== 'win32') return (api = null);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi');
    const u = koffi.load('user32.dll'), g = koffi.load('gdi32.dll');
    const POINT = koffi.struct('AVA_POINT', { x: 'int32', y: 'int32' });
    const RECT = koffi.struct('AVA_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    koffi.struct('AVA_MONITORINFO', { cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32' });
    koffi.struct('AVA_BITMAPINFOHEADER', {
      biSize: 'uint32', biWidth: 'int32', biHeight: 'int32', biPlanes: 'uint16', biBitCount: 'uint16', biCompression: 'uint32',
      biSizeImage: 'uint32', biXPelsPerMeter: 'int32', biYPelsPerMeter: 'int32', biClrUsed: 'uint32', biClrImportant: 'uint32',
    });
    void POINT;
    api = {
      koffi,
      GetCursorPos: u.func('int __stdcall GetCursorPos(_Out_ AVA_POINT *p)'),
      MonitorFromPoint: u.func('intptr_t __stdcall MonitorFromPoint(AVA_POINT pt, uint32_t flags)'),
      GetMonitorInfoW: u.func('int __stdcall GetMonitorInfoW(intptr_t hMonitor, _Inout_ AVA_MONITORINFO *mi)'),
      GetDC: u.func('intptr_t __stdcall GetDC(intptr_t hWnd)'),
      ReleaseDC: u.func('int __stdcall ReleaseDC(intptr_t hWnd, intptr_t hDC)'),
      CreateCompatibleDC: g.func('intptr_t __stdcall CreateCompatibleDC(intptr_t hdc)'),
      CreateCompatibleBitmap: g.func('intptr_t __stdcall CreateCompatibleBitmap(intptr_t hdc, int cx, int cy)'),
      SelectObject: g.func('intptr_t __stdcall SelectObject(intptr_t hdc, intptr_t h)'),
      BitBlt: g.func('int __stdcall BitBlt(intptr_t hdc, int x, int y, int cx, int cy, intptr_t hdcSrc, int x1, int y1, uint32_t rop)'),
      GetDIBits: g.func('int __stdcall GetDIBits(intptr_t hdc, intptr_t hbm, uint32_t start, uint32_t lines, void *bits, _Inout_ AVA_BITMAPINFOHEADER *bmi, uint32_t usage)'),
      DeleteObject: g.func('int __stdcall DeleteObject(intptr_t h)'),
      DeleteDC: g.func('int __stdcall DeleteDC(intptr_t hdc)'),
    };
  } catch (e) {
    console.error('[ava] screen capture bindings unavailable:', e);
    api = null;
  }
  return api;
}

export const captureAvailable = () => load() !== null;

export type PhysRect = { x: number; y: number; w: number; h: number };

/** Where the mouse really is (real pixels). */
export function cursorPhysical(): { x: number; y: number } | null {
  const a = load(); if (!a) return null;
  const p = { x: 0, y: 0 };
  return a.GetCursorPos(p) ? { x: p.x, y: p.y } : null;
}

/** The monitor containing a point (real pixels), or the nearest one. */
export function monitorAt(pt: { x: number; y: number }): PhysRect | null {
  const a = load(); if (!a) return null;
  const h = a.MonitorFromPoint({ x: Math.round(pt.x), y: Math.round(pt.y) }, 2 /* MONITOR_DEFAULTTONEAREST */);
  if (!h) return null;
  const mi = { cbSize: 40, rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 }, rcWork: { left: 0, top: 0, right: 0, bottom: 0 }, dwFlags: 0 };
  if (!a.GetMonitorInfoW(h, mi)) return null;
  const r = mi.rcMonitor;
  return { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top };
}

/** The monitor the mouse is on (real pixels). */
export function mouseMonitor(): PhysRect | null {
  const c = cursorPhysical();
  return c ? monitorAt(c) : null;
}

/** Copy a screen rectangle (real pixels). Returns BGRA pixels with opaque alpha, top row first. */
export function captureRect(r: PhysRect): { width: number; height: number; bgra: Buffer } | null {
  const a = load(); if (!a) return null;
  const w = Math.max(1, Math.round(r.w)), h = Math.max(1, Math.round(r.h));
  const screenDC = a.GetDC(0);
  if (!screenDC) return null;
  const memDC = a.CreateCompatibleDC(screenDC);
  const bmp = a.CreateCompatibleBitmap(screenDC, w, h);
  const old = a.SelectObject(memDC, bmp);
  try {
    // SRCCOPY | CAPTUREBLT (include layered windows, i.e. what you actually see)
    if (!a.BitBlt(memDC, 0, 0, w, h, screenDC, Math.round(r.x), Math.round(r.y), 0x00cc0020 | 0x40000000)) return null;
    const bgra = Buffer.alloc(w * h * 4);
    const bmi = { biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0 };
    a.SelectObject(memDC, old); // GetDIBits wants the bitmap not selected into a DC
    const lines = a.GetDIBits(memDC, bmp, 0, h, bgra, bmi, 0 /* DIB_RGB_COLORS */);
    if (lines !== h) return null;
    for (let i = 3; i < bgra.length; i += 4) bgra[i] = 255; // BitBlt leaves alpha at 0
    return { width: w, height: h, bgra };
  } finally {
    a.SelectObject(memDC, old);
    a.DeleteObject(bmp);
    a.DeleteDC(memDC);
    a.ReleaseDC(0, screenDC);
  }
}

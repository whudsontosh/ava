// The companion: a small holographic ghost that keeps you company, like Roamies' characters. It sits in the corner
// above the clock or follows the cursor, never takes clicks, and shows what Ava is doing: idle, listening,
// thinking, talking, using an app, alert (a reminder or an error) and happy (done).
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import path from 'node:path';
import { getSettings } from './settings';

export type CompanionState = 'idle' | 'listening' | 'thinking' | 'talking' | 'acting' | 'alert' | 'happy';

const ROOT = path.join(__dirname, '..', '..');
const SIZE = 132;

let win: BrowserWindow | null = null;
let follow: NodeJS.Timeout | null = null;
let state: CompanionState = 'idle';
let back: NodeJS.Timeout | null = null;
let pos = { x: 0, y: 0 };

function create() {
  win = new BrowserWindow({
    width: SIZE, height: SIZE, show: false, frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, hasShadow: false, focusable: false, alwaysOnTop: true, fullscreenable: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(ROOT, 'dist', 'preload', 'companion-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true);
  win.loadFile(path.join(ROOT, 'ui', 'companion.html'));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-finish-load', () => win?.webContents.send('companion:state', state));
  win.on('closed', () => { win = null; });
}

function corner() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - SIZE - 18, y: wa.y + wa.height - SIZE - 6 };
}

/** Show it in the place the setting asks for (or hide it). */
export function applyCompanion() {
  const mode = getSettings().companion;
  if (follow) { clearInterval(follow); follow = null; }
  if (mode === 'off') { win?.hide(); return; }
  if (!win) create();
  const w = win!;
  if (mode === 'corner') {
    pos = corner();
    w.setBounds({ x: pos.x, y: pos.y, width: SIZE, height: SIZE });
  } else {
    // Float up and to the left of the cursor (the prompt opens down and to the right), easing after it.
    const c = screen.getCursorScreenPoint();
    pos = { x: c.x - SIZE - 6, y: c.y - SIZE - 6 };
    follow = setInterval(() => {
      if (!win) return;
      const p = screen.getCursorScreenPoint();
      const d = screen.getDisplayNearestPoint(p).workArea;
      const tx = Math.max(d.x, Math.min(d.x + d.width - SIZE, p.x - SIZE + 10));
      const ty = Math.max(d.y, Math.min(d.y + d.height - SIZE, p.y - SIZE + 4));
      const nx = pos.x + (tx - pos.x) * 0.18, ny = pos.y + (ty - pos.y) * 0.18;
      if (Math.abs(nx - pos.x) < 0.4 && Math.abs(ny - pos.y) < 0.4) return;
      pos = { x: nx, y: ny };
      win.setBounds({ x: Math.round(nx), y: Math.round(ny), width: SIZE, height: SIZE });
    }, 33);
  }
  w.showInactive();
}

/** Change what the companion is doing. Passing-moment states (happy, alert) fall back to idle by themselves. */
export function setCompanion(next: CompanionState, holdMs?: number) {
  state = next;
  if (win && !win.isDestroyed()) win.webContents.send('companion:state', next);
  if (back) { clearTimeout(back); back = null; }
  const hold = holdMs ?? (next === 'happy' ? 1800 : next === 'alert' ? 4000 : 0);
  if (hold) back = setTimeout(() => setCompanion('idle'), hold);
}

export function setupCompanion() {
  ipcMain.on('companion:ready', () => win?.webContents.send('companion:state', state));
  screen.on('display-metrics-changed', () => { if (getSettings().companion === 'corner') applyCompanion(); });
  applyCompanion();
  app.on('before-quit', () => { if (follow) clearInterval(follow); win?.destroy(); });
}

/** Hide for a moment (while the screen is being read); returns a function that puts it back. */
export function hideCompanionBriefly(): () => void {
  if (!win || win.isDestroyed() || !win.isVisible()) return () => {};
  win.setOpacity(0);
  return () => { if (win && !win.isDestroyed()) win.setOpacity(1); };
}

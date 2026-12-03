// The cursor overlay: one see-through, always-on-top window covering the screen under the cursor. Clicks pass
// through it except where a card or the prompt is (the page reports that, like Roamies' set_hit_rects). Tapping
// Ctrl+Shift opens a prompt at the cursor; answers come back as text plus visuals drawn around it.
import { app, BrowserWindow, desktopCapturer, ipcMain, screen, type Display } from 'electron';
import path from 'node:path';
import type { ChatEvent, OverlayOpen } from '../shared/api';
import { Agent, type Screenshot } from './agent';
import { claudeAuthStatus } from './claudecode';
import { getApiKey } from './secrets';
import { getSettings, updateSettings } from './settings';
import { checkVisuals, SHOW_VISUALS_DESCRIPTION, SHOW_VISUALS_NAME, showVisualsShape } from './visuals';
import { forceFront } from './win32';

const ROOT = path.join(__dirname, '..', '..');
/** Long edge of screenshots sent to Claude (larger images are scaled down server-side anyway). */
const SHOT_EDGE = 1568;

let win: BrowserWindow | null = null;
let displayId: number | null = null;
let pendingShot: Promise<Screenshot | null> | null = null;
let openPanel: () => void = () => {};

const send = (e: ChatEvent) => win?.webContents.send('overlay:chat', e);

function systemPrompt(): string {
  return [
    "You are Ghostline, an AI companion on the user's Windows desktop. They tapped Ctrl+Shift and typed a question into a small prompt at their mouse cursor; your answer appears as an overlay right there.",
    'Keep the written answer short: one to four sentences, or a few bullets. The visuals carry the detail.',
    'When a picture would explain better than words, call show_visuals once, before your short answer: a mindmap for a topic\'s parts, a flow for a process or decision, a chart for quantities, a timeline for order in time, a table to compare, steps for a how-to or demonstration, a model for a physical object or machine. Simple questions need no visuals.',
    'Never describe or repeat the visuals in your text; refer to them at most in a few words ("see the diagram").',
    'If a screenshot is attached, it is their screen at the moment they asked, and the note says where their cursor was. "This" or "here" usually means what is near the cursor.',
    "You can't yet click, type or open things on their computer; say what you'd do if asked.",
  ].join('\n');
}

export const overlayAgent = new Agent(send, {
  system: systemPrompt,
  tools: [{
    name: SHOW_VISUALS_NAME,
    description: SHOW_VISUALS_DESCRIPTION,
    shape: showVisualsShape,
    run(input, id) {
      const { visuals, problems } = checkVisuals(input);
      if (visuals.length) send({ type: 'visuals', id, visuals });
      if (!visuals.length) return { text: `Nothing was drawn: ${problems.join('; ')}`, isError: true };
      return { text: `Drawn ${visuals.length} visual(s) beside the cursor.${problems.length ? ` Skipped: ${problems.join('; ')}` : ''} Now give your short answer without repeating them.` };
    },
  }],
});

function createWindow() {
  win = new BrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(ROOT, 'dist', 'preload', 'overlay-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(ROOT, 'ui', 'overlay.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('blur', () => win?.webContents.send('overlay:blur'));
  win.on('closed', () => { win = null; });
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
}

/** A screenshot of one display, scaled so its long edge is at most SHOT_EDGE, with the cursor's place in it. */
async function capture(display: Display, cursor: { x: number; y: number }): Promise<Screenshot | null> {
  try {
    const { width, height } = display.size;
    const k = Math.min(1, SHOT_EDGE / Math.max(width * display.scaleFactor, height * display.scaleFactor)) * display.scaleFactor;
    const size = { width: Math.round(width * k), height: Math.round(height * k) };
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
    const src = sources.find((s) => s.display_id === String(display.id)) ?? (sources.length === 1 ? sources[0] : undefined);
    if (!src || src.thumbnail.isEmpty()) return null;
    const img = src.thumbnail;
    const s = img.getSize();
    const cx = Math.round(((cursor.x - display.bounds.x) / display.bounds.width) * s.width);
    const cy = Math.round(((cursor.y - display.bounds.y) / display.bounds.height) * s.height);
    return {
      data: img.toJPEG(80).toString('base64'),
      note: `[Screenshot of the user's screen, ${s.width}x${s.height} px. Their cursor was at (${cx}, ${cy}). Ghostline's own prompt box may show just below-right of it.]`,
    };
  } catch (e) {
    console.error('[ghostline] screenshot failed:', e);
    return null;
  }
}

/** Whether there's an account to answer with (the prompt suggests signing in when not). */
async function accountReadyQuick(): Promise<boolean> {
  if (getSettings().authMode === 'apikey') return !!(await getApiKey());
  return (await claudeAuthStatus()).loggedIn;
}

/** Open the prompt at the mouse cursor (the Ctrl+Shift tap). */
export async function openAtCursor() {
  if (!win) createWindow();
  const w = win!;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const reset = displayId !== null && displayId !== display.id;
  displayId = display.id;

  // Take the screenshot first (with our own window faded out) so it shows what the user was looking at.
  const wantShot = getSettings().screenContext;
  pendingShot = null;
  if (wantShot) {
    const visible = w.isVisible();
    if (visible) { w.setOpacity(0); await new Promise((r) => setTimeout(r, 60)); }
    pendingShot = capture(display, cursor);
    if (visible) { await pendingShot; w.setOpacity(1); }
  } else {
    // Start one anyway in the background, so toggling "screen" on with Tab still has a picture to send.
    pendingShot = capture(display, cursor);
  }

  w.setBounds(display.bounds);
  const open: OverlayOpen = {
    x: cursor.x - display.bounds.x,
    y: cursor.y - display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    reset,
    hasKey: await accountReadyQuick(),
    screen: getSettings().screenContext,
  };
  overlayAgent.warm();
  const show = () => {
    w.webContents.send('overlay:open', open);
    w.setIgnoreMouseEvents(false);
    forceFront(w);
  };
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', show);
  else show();
}

export function setupOverlay(opts: { openPanel: () => void }) {
  openPanel = opts.openPanel;
  createWindow();

  ipcMain.handle('overlay:ask', async (_e, text: unknown, withScreen: unknown) => {
    const t = String(text ?? '').trim().slice(0, 20_000);
    const shot = withScreen ? await (pendingShot ?? Promise.resolve(null)) : null;
    pendingShot = null;
    return overlayAgent.send(t, shot ?? undefined);
  });
  ipcMain.handle('overlay:stop', () => overlayAgent.stop());
  ipcMain.handle('overlay:reset', () => overlayAgent.clear());
  ipcMain.handle('overlay:screen', (_e, on: unknown) => { updateSettings({ screenContext: !!on }); });
  ipcMain.on('overlay:interactive', (_e, on: unknown) => {
    win?.setIgnoreMouseEvents(!on, { forward: true });
  });
  ipcMain.on('overlay:idle', () => {
    win?.setIgnoreMouseEvents(true, { forward: true });
    win?.hide();
  });
  ipcMain.on('overlay:panel', () => openPanel());

  app.on('before-quit', () => win?.destroy());
}

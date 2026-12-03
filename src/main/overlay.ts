// The cursor overlay: one see-through, always-on-top window covering the screen under the cursor. Clicks pass
// through it except where a card or the prompt is (the page reports that, like Roamies' set_hit_rects).
//  - Tap Ctrl+Shift: a prompt at the cursor. Answers come back as text plus visuals drawn around it.
//  - Ctrl+Shift+A: ask about an area. The screen freezes, you drag a rectangle, and its picture goes with the question.
//  - Hold Ctrl+Alt: talk instead of typing.
//  - Ctrl+Alt+S: hide or show what's drawn.
import { app, BrowserWindow, desktopCapturer, ipcMain, Notification, screen, session, type Display, type NativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ChatEvent, OverlayEvent, OverlayOpen } from '../shared/api';
import { accountReady, Agent, type Screenshot } from './agent';
import { memoryPrompt, startReminderClock } from './memory';
import { getSettings, updateSettings } from './settings';
import { makeTools, type ShotMeta } from './tools';
import { checkVisuals, SHOW_VISUALS_DESCRIPTION, SHOW_VISUALS_NAME, showVisualsShape } from './visuals';
import { transcribe } from './voice';
import { forceFront } from './win32';

const ROOT = path.join(__dirname, '..', '..');
/** Long edge of screenshots sent to Claude (larger images are scaled down server-side anyway). */
const SHOT_EDGE = 1568;

let win: BrowserWindow | null = null;
let displayId: number | null = null;
let hasContent = false;
let hiddenByUser = false;
let openPanel: () => void = () => {};

/** The screenshot taken when the prompt opened (sent only if SCREEN is on), and the last one actually sent. */
let pending: Promise<{ shot: Screenshot; meta: ShotMeta } | null> | null = null;
let lastSent: ShotMeta | null = null;
/** Ask-about-an-area in progress: the full-resolution frozen screen. */
let area: { image: NativeImage; display: Display } | null = null;
const confirms = new Map<string, (allow: boolean) => void>();

const chat = (e: ChatEvent) => win?.webContents.send('overlay:chat', e);
const event = (e: OverlayEvent) => win?.webContents.send('overlay:event', e);

function systemPrompt(): string {
  const mem = memoryPrompt();
  return [
    "You are Ghostline, an AI companion on the user's Windows desktop, like a sharp friend looking over their shoulder. They tapped Ctrl+Shift (or held Ctrl+Alt and spoke) and asked from a small prompt at their mouse cursor; your answer appears as an overlay right there.",
    'Be quick and direct. Keep the written answer short: one to four sentences, or a few bullets. Visuals carry the detail.',
    "When a picture would explain better than words, call show_visuals once, early: a mindmap for a topic's parts, a flow for a process or decision, a chart for quantities, a timeline for order in time, a table to compare, steps for a how-to or demonstration, a model for a physical object or machine. Simple questions need no visuals. Never repeat the visuals in your text.",
    'If a screenshot is attached it is their screen (or the area they selected) at that moment; the note says where their cursor was. "This" or "here" usually means what\'s near the cursor or inside the selected area. When they ask where something is or how to do something on screen, use point_at to ring the exact spots.',
    "Remember lasting things they tell you about themselves with remember; set reminders with set_reminder when they ask to be reminded; open sites, files or apps with open when they ask (they'll be asked to allow it).",
    'Your answer may be read aloud, so avoid long strings of symbols or URLs in the text.',
    mem,
  ].filter(Boolean).join('\n\n');
}

export const overlayAgent = new Agent(chat, {
  system: systemPrompt,
  tools: [
    {
      name: SHOW_VISUALS_NAME,
      description: SHOW_VISUALS_DESCRIPTION,
      shape: showVisualsShape,
      run(input, id) {
        const { visuals, problems } = checkVisuals(input);
        if (visuals.length) chat({ type: 'visuals', id, visuals });
        if (!visuals.length) return { text: `Nothing was drawn: ${problems.join('; ')}`, isError: true };
        return { text: `Drawn ${visuals.length} visual(s) beside the cursor.${problems.length ? ` Skipped: ${problems.join('; ')}` : ''} Now give your short answer without repeating them.` };
      },
    },
    ...makeTools({ event, confirm: askUser, lastShot: () => lastSent }),
  ],
});

function askUser(title: string, detail: string): Promise<boolean> {
  const id = randomUUID();
  return new Promise((resolve) => {
    const done = (allow: boolean) => { confirms.delete(id); resolve(allow); };
    confirms.set(id, done);
    event({ type: 'confirm', id, title, detail });
    setTimeout(() => { if (confirms.has(id)) done(false); }, 90_000);
  });
}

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

const ensureWindow = () => win ?? (createWindow(), win!);

/** Run fn once the overlay page has loaded. */
function whenLoaded(fn: () => void) {
  const w = ensureWindow();
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', fn);
  else fn();
}

/** Move the overlay onto a display. True when it moved from another one (so old drawings should go). */
function onDisplay(display: Display): boolean {
  const w = ensureWindow();
  const moved = displayId !== null && displayId !== display.id;
  displayId = display.id;
  const b = w.getBounds();
  if (b.x !== display.bounds.x || b.y !== display.bounds.y || b.width !== display.bounds.width || b.height !== display.bounds.height) w.setBounds(display.bounds);
  return moved;
}

/** Screenshot of one display. edge: the long edge in pixels (0 = full resolution). */
async function grab(display: Display, edge: number): Promise<NativeImage | null> {
  try {
    const pw = display.size.width * display.scaleFactor, ph = display.size.height * display.scaleFactor;
    const k = edge ? Math.min(1, edge / Math.max(pw, ph)) : 1;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(pw * k), height: Math.round(ph * k) } });
    const src = sources.find((s) => s.display_id === String(display.id)) ?? (sources.length === 1 ? sources[0] : undefined);
    return src && !src.thumbnail.isEmpty() ? src.thumbnail : null;
  } catch (e) {
    console.error('[ghostline] screenshot failed:', e);
    return null;
  }
}

function toShot(img: NativeImage, rect: ShotMeta['rect'], cursor: { x: number; y: number } | null, what: string) {
  const s = img.getSize();
  const cx = cursor ? Math.round(((cursor.x - rect.x) / rect.w) * s.width) : null;
  const cy = cursor ? Math.round(((cursor.y - rect.y) / rect.h) * s.height) : null;
  return {
    shot: {
      data: img.toJPEG(82).toString('base64'),
      note: `[${what}, ${s.width}x${s.height} px.${cx !== null ? ` Their cursor was at (${cx}, ${cy}).` : ''} Ghostline's own prompt box may show near the cursor; ignore it.]`,
    },
    meta: { imgW: s.width, imgH: s.height, rect },
  };
}

/** Screenshot of the display under the cursor, taken with our own window faded out so it shows what the user sees. */
function screenshotAround(display: Display, local: { x: number; y: number }) {
  const w = ensureWindow();
  const wasVisible = w.isVisible();
  if (wasVisible) w.setOpacity(0);
  return (async () => {
    if (wasVisible) await new Promise((r) => setTimeout(r, 50));
    const img = await grab(display, SHOT_EDGE);
    if (wasVisible) w.setOpacity(1);
    return img ? toShot(img, { x: 0, y: 0, w: display.bounds.width, h: display.bounds.height }, local, "Screenshot of the user's screen") : null;
  })();
}

const hasAccount = async () => !(await accountReady());

function openMessage(display: Display, moved: boolean, hasKey: boolean, extra: Partial<OverlayOpen> & { x: number; y: number }): OverlayOpen {
  const s = getSettings();
  return { width: display.bounds.width, height: display.bounds.height, reset: moved, hasKey, screen: s.screenContext, speak: s.speak, voice: s.voice, ...extra };
}

/** Open the prompt at the mouse cursor (the Ctrl+Shift tap). Opens at once; the screenshot is taken alongside. */
export async function openAtCursor() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  overlayAgent.warm();
  pending = screenshotAround(display, local);
  const moved = onDisplay(display);
  const msg = openMessage(display, moved, await hasAccount(), local);
  hasContent = true; hiddenByUser = false;
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    w.setIgnoreMouseEvents(false);
    forceFront(w);
  });
}

/** Ctrl+Shift+A: freeze the screen and let the user drag a rectangle to ask about. */
export async function openAreaSelect() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const w = ensureWindow();
  overlayAgent.warm();
  if (w.isVisible()) { w.setOpacity(0); await new Promise((r) => setTimeout(r, 60)); }
  const img = await grab(display, 0);
  w.setOpacity(1);
  if (!img) return;
  area = { image: img, display };
  onDisplay(display);
  hasContent = true; hiddenByUser = false;
  // The frozen screen at screen size (a smaller JPEG keeps it quick; the crop uses the full picture).
  const preview = img.resize({ width: display.bounds.width }).toJPEG(80).toString('base64');
  whenLoaded(() => {
    event({ type: 'select', image: `data:image/jpeg;base64,${preview}` });
    w.setIgnoreMouseEvents(false);
    forceFront(w);
  });
}

async function areaChosen(rect: { x: number; y: number; w: number; h: number } | null) {
  const a = area;
  area = null;
  if (!a || !rect || rect.w < 8 || rect.h < 8) return;
  const full = a.image.getSize();
  const k = full.width / a.display.bounds.width;
  let crop = a.image.crop({ x: Math.round(rect.x * k), y: Math.round(rect.y * k), width: Math.round(rect.w * k), height: Math.round(rect.h * k) });
  const cs = crop.getSize();
  if (Math.max(cs.width, cs.height) > SHOT_EDGE) crop = crop.resize(cs.width >= cs.height ? { width: SHOT_EDGE } : { height: SHOT_EDGE });
  pending = Promise.resolve(toShot(crop, rect, null, 'The area of their screen the user selected to ask about'));
  // The prompt opens beside the selected area, with SCREEN on so the picture goes with the question.
  const msg = openMessage(a.display, false, await hasAccount(), { x: rect.x + rect.w, y: rect.y, region: rect, screen: true });
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    forceFront(w);
  });
}

/** Hold Ctrl+Alt: start listening at the cursor. */
export async function voiceStart() {
  if (!getSettings().holdToTalk) return;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  overlayAgent.warm();
  pending = screenshotAround(display, local);
  const moved = onDisplay(display);
  const msg = openMessage(display, moved, await hasAccount(), { ...local, listening: true });
  hasContent = true; hiddenByUser = false;
  whenLoaded(() => {
    const w = ensureWindow();
    w.showInactive();
    w.webContents.send('overlay:open', msg);
    event({ type: 'voice', state: 'listening' });
  });
}
export const voiceStop = () => event({ type: 'voice', state: 'transcribing' });
export const voiceCancel = () => event({ type: 'voice', state: 'idle' });

/** Ctrl+Alt+S: hide what's drawn, or bring it back. */
export function toggleVisible() {
  if (!win) return;
  if (win.isVisible()) { win.hide(); hiddenByUser = true; }
  else if (hasContent && hiddenByUser) { win.showInactive(); hiddenByUser = false; }
}

/** The panel's quick ask: answer at the top of the main screen. */
export async function askFromPanel(text: string) {
  const d = screen.getPrimaryDisplay();
  const moved = onDisplay(d);
  const msg = openMessage(d, moved, await hasAccount(), { x: Math.round(d.bounds.width / 2 - 210), y: 120, text, submit: true, screen: false });
  hasContent = true; hiddenByUser = false;
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    forceFront(w);
  });
}

export function setupOverlay(opts: { openPanel: () => void }) {
  openPanel = opts.openPanel;
  createWindow();

  // Microphone for "hold Ctrl+Alt to talk": only Ghostline's own pages can ask, and only for audio.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const own = wc.getURL().startsWith('file://');
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    cb(own && permission === 'media' && types.length > 0 && types.every((t) => t === 'audio'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && !!wc?.getURL().startsWith('file://'));

  ipcMain.handle('overlay:ask', async (_e, text: unknown, withScreen: unknown) => {
    const t = String(text ?? '').trim().slice(0, 20_000);
    const p = withScreen ? await (pending ?? Promise.resolve(null)) : null;
    pending = null;
    if (p) lastSent = p.meta;
    return overlayAgent.send(t, p?.shot);
  });
  ipcMain.handle('overlay:stop', () => overlayAgent.stop());
  ipcMain.handle('overlay:reset', () => { lastSent = null; overlayAgent.clear(); overlayAgent.warm(); });
  ipcMain.handle('overlay:screen', (_e, on: unknown) => { updateSettings({ screenContext: !!on }); });
  ipcMain.on('overlay:confirm', (_e, id: unknown, allow: unknown) => confirms.get(String(id))?.(!!allow));
  ipcMain.on('overlay:area', (_e, rect: unknown) => {
    const r = rect as { x?: unknown; y?: unknown; w?: unknown; h?: unknown } | null;
    const okRect = r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n));
    void areaChosen(okRect ? { x: r.x as number, y: r.y as number, w: r.w as number, h: r.h as number } : null);
  });
  ipcMain.on('overlay:voice', async (_e, wav: unknown) => {
    const bytes = wav instanceof ArrayBuffer ? new Uint8Array(wav) : ArrayBuffer.isView(wav) ? new Uint8Array((wav as Uint8Array).buffer) : null;
    if (!bytes) return event({ type: 'voice', state: 'idle', error: 'No audio was recorded.' });
    const r = await transcribe(Buffer.from(bytes));
    event({ type: 'voice', state: 'idle', text: r.text, error: r.error });
  });
  ipcMain.on('overlay:interactive', (_e, on: unknown) => {
    win?.setIgnoreMouseEvents(!on, { forward: true });
  });
  ipcMain.on('overlay:idle', () => {
    hasContent = false;
    win?.setIgnoreMouseEvents(true, { forward: true });
    win?.hide();
  });
  ipcMain.on('overlay:panel', () => openPanel());

  // Reminders: a Windows notification, plus a card at the cursor.
  startReminderClock((r) => {
    new Notification({ title: 'Ghostline reminder', body: r.text }).show();
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    if (!ensureWindow().isVisible()) onDisplay(display);
    hasContent = true;
    whenLoaded(() => { ensureWindow().showInactive(); event({ type: 'reminder', id: r.id, text: r.text }); });
  });

  // Start Claude Code now, so the first question doesn't wait for it.
  setTimeout(() => overlayAgent.warm(), 1500);
  app.on('before-quit', () => { overlayAgent.clear(); win?.destroy(); });
}

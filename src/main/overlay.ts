// The cursor overlay: one see-through, always-on-top window covering the screen under the cursor. Clicks pass
// through it except where a card or the prompt is (the page reports that, like Roamies' set_hit_rects).
//  - Tap Ctrl+Shift: a prompt at the cursor. Answers come back as text plus visuals drawn around it.
//  - Ctrl+Shift+A: ask about an area. The screen freezes, you drag a rectangle, and its picture goes with the question.
//  - Hold Ctrl+Alt: talk instead of typing.
//  - Ctrl+Alt+S: hide or show what's drawn.
import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, Notification, screen, session, type Display, type NativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ChatEvent, OverlayEvent, OverlayOpen } from '../shared/api';
import { accountReady, Agent, type Screenshot } from './agent';
import { addHistory } from './history';
import { memoryPrompt, startReminderClock } from './memory';
import { sdkServers } from './mcp';
import { getSettings, updateSettings } from './settings';
import { setCompanion } from './companion';
import { controlRect, forgetControls, makeControlTools } from './control';
import { warmHands } from './hands';
import { makeTools, type ShotMeta, type ToolContext } from './tools';
import { getSchedule } from './calendar';
import { applyOps, createMap, deleteMap, findMap, getMap, listMaps, outline, saveMap, type MapOp } from './mindmaps';
import { onExpand, openMindmaps } from './mindmapWindow';
import { checkVisuals, SHOW_VISUALS_DESCRIPTION, SHOW_VISUALS_NAME, showVisualsShape } from './visuals';
import { transcribe } from './voice';
import { forceFront, leftButtonDown, available as win32Available } from './win32';

const ROOT = path.join(__dirname, '..', '..');
/** Long edge of screenshots sent to Claude (larger images are scaled down server-side anyway). */
import { fitScale, SHOT_EDGE } from './shots';

let win: BrowserWindow | null = null;
let displayId: number | null = null;
let hasContent = false;
let hiddenByUser = false;
let openPanel: () => void = () => {};

/** The screenshot taken when the prompt opened (sent only if SCREEN is on), and the last one actually sent. */
let pending: Promise<{ shot: Screenshot; meta: ShotMeta } | null> | null = null;
let lastSent: ShotMeta | null = null;
/** Where the prompt opened, so a screenshot can be taken later if SCREEN is switched on with Tab. */
let promptSpot: { display: Display; local: { x: number; y: number } } | null = null;
/** Ask-about-an-area in progress: the full-resolution frozen screen. */
let area: { image: NativeImage; display: Display } | null = null;
const confirms = new Map<string, (allow: boolean) => void>();
/** Esc during the current answer; apps allowed in this conversation; where the latest look was taken (physical). */
let stoppedFlag = false;
const allowedApps = new Set<string>();
let lastPhys: { x: number; y: number; w: number; h: number; imgW: number; imgH: number } | null = null;

/** The question and answer so far, per reply, for the history. */
const transcript = new Map<string, { q: string; a: string; visuals: number }>();
let pendingQuestion = '';

const chat = (e: ChatEvent) => {
  let tr = transcript.get(e.id);
  if (!tr && pendingQuestion) { tr = { q: pendingQuestion, a: '', visuals: 0 }; transcript.set(e.id, tr); pendingQuestion = ''; }
  if (tr) {
    if (e.type === 'delta') tr.a += e.text;
    else if (e.type === 'visuals') tr.visuals += e.visuals.length;
    else { if (e.type === 'done') addHistory(tr.q, tr.a.trim(), tr.visuals); transcript.delete(e.id); }
  }
  // The companion follows along: talking while text arrives, happy when done, alert on errors.
  if (e.type === 'delta') setCompanion(actingNow ? 'acting' : 'talking');
  else if (e.type === 'done') setCompanion(e.stopped ? 'idle' : 'happy');
  else if (e.type === 'error') setCompanion('alert');
  if (win && !win.isDestroyed()) win.webContents.send('overlay:chat', e);
};
const event = (e: OverlayEvent) => {
  if (e.type === 'voice') setCompanion(e.state === 'listening' ? 'listening' : e.state === 'transcribing' ? 'thinking' : 'idle');
  else if (e.type === 'status') { actingNow = !!e.text; setCompanion(e.text ? 'acting' : 'thinking'); }
  else if (e.type === 'reminder') setCompanion('alert');
  if (win && !win.isDestroyed()) win.webContents.send('overlay:event', e);
};
let actingNow = false;

function systemPrompt(): string {
  const mem = memoryPrompt();
  return [
    "You are Ghostline, an AI companion on the user's Windows desktop, like a sharp friend looking over their shoulder. They tapped Ctrl+Shift (or held Ctrl+Alt and spoke) and asked from a small prompt at their mouse cursor; your answer appears as an overlay right there.",
    'Be quick and direct. Keep the written answer short: one to four sentences, or a few bullets. Visuals carry the detail.',
    "When a picture would explain better than words, call show_visuals once, early: a mindmap for a topic's parts, a flow for a process or decision, a chart for quantities, a timeline for order in time, a table to compare, steps for a how-to or demonstration, a model for a physical object or machine. Simple questions need no visuals. Never repeat the visuals in your text.",
    "When they ask about their schedule, calendar or plans, call show_schedule (not show_visuals) with the dates they mean. When they want a mind map they can keep, edit or add to later, use mind_map instead of a show_visuals mindmap.",
    'If a screenshot is attached it is their screen (or the area they selected) at that moment; the note says where their cursor was. "This" or "here" usually means what\'s near the cursor or inside the selected area. When they ask where something is or how to do something on screen, use point_at to ring the exact spots.',
    "Remember lasting things they tell you about themselves with remember; set reminders with set_reminder when they ask to be reminded; open sites, files or apps with open when they ask (they'll be asked to allow it).",
    'Your answer may be read aloud, so avoid long strings of symbols or URLs in the text.',
    getSettings().allowControl ? [
      "You can also use the user's apps when they ask you to do something on their computer: windows to see what's open, read_window to get a window's controls (with ids), act to invoke, fill, click, type, press keys and scroll, and look for a screenshot. act also has full mouse control: any button, double/triple clicks, ctrl/shift/alt+click, long press, hover (move), and drag (drag and drop, sliders, selecting, moving or resizing windows, drawing along a path); window: screen uses the mouse anywhere (taskbar, desktop, between windows). Prefer control ids (invoke, set_value) over coordinates; for coordinates, look first. Work in small batches and check the screenshot each act returns. Ghostline asks the user before you use each app.",
      'Before anything that sends a message, posts, buys, pays, deletes or changes account settings, stop and ask the user in your answer instead of doing it. Never type passwords or payment details.',
      'When they want to learn how to do something rather than have it done, guide them: point_at with wait_for_click, one step at a time.',
    ].join(' ') : 'If they ask you to click or type in an app for them, tell them they can turn on "Control apps" in Ghostline\'s Settings (it asks before each app). You can still guide them with point_at when a screenshot is attached.',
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
    {
      name: 'show_schedule',
      description: "Show the user's schedule in its own large display: a table of their days (date, time, event, place). Use whenever they ask about their schedule, calendar, agenda, plans or what's on (today, tomorrow, this week, next month, specific dates). from and to are local dates YYYY-MM-DD, inclusive (up to 62 days). FIRST fetch their events with any calendar tool you have (for example Google Calendar's list_events from their Claude account; cover the whole range, all their calendars), then pass every event in events with ISO 8601 start/end including the UTC offset (all_day true for all-day events). Ghostline adds its own reminders and tasks, and any calendar links saved in its Settings. The result lists the events so you can answer questions; keep your text to one or two sentences (highlights, clashes, free time) and don't repeat the table.",
      shape: (z) => ({
        from: z.string().describe('First day, YYYY-MM-DD'),
        to: z.string().describe('Last day, YYYY-MM-DD (inclusive)'),
        title: z.string().optional(),
        events: z.array(z.object({ title: z.string(), start: z.string(), end: z.string().optional(), all_day: z.boolean().optional(), location: z.string().optional(), calendar: z.string().optional() })).optional(),
      }),
      async run(input, id) {
        const i = input as { from: string; to: string; title?: string; events?: { title: string; start: string; end?: string; all_day?: boolean; location?: string; calendar?: string }[] };
        const extra = (i.events ?? []).slice(0, 300).map((e) => ({ title: String(e.title ?? '').slice(0, 140), start: e.start, end: e.end ?? e.start, allDay: !!e.all_day, location: e.location?.slice(0, 120), calendar: e.calendar?.slice(0, 40) }));
        const data = await getSchedule(i.from, i.to, extra);
        chat({ type: 'visuals', id, visuals: [{ kind: 'schedule', title: (i.title ?? '').slice(0, 80) || undefined, ...data }] });
        const fmt = (e: (typeof data.events)[number]) => {
          const s = new Date(e.start), en = new Date(e.end);
          const day = s.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
          const t = e.allDay ? 'all day' : `${s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}-${en.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
          return `${day} ${t}: ${e.title}${e.location ? ` @ ${e.location}` : ''}${e.calendar ? ` [${e.calendar}]` : ''}`;
        };
        return {
          text: [
            `Shown the schedule ${data.from} to ${data.to}: ${data.events.length} event(s).`,
            data.connected || extra.length ? '' : 'No events were passed in and no calendar links are saved. If you have a calendar tool, fetch the events and call show_schedule again with them; otherwise tell them to connect Google Calendar in their Claude account (or add a calendar link in Ghostline Settings > Calendars).',
            data.problems.length ? `Problems: ${data.problems.join('; ')}` : '',
            data.events.slice(0, 120).map(fmt).join('\n'),
          ].filter(Boolean).join('\n'),
        };
      },
    },
    {
      name: 'mind_map',
      description: `The user's saved mind maps: interactive maps they keep, edit by hand in Ghostline's Mind Maps window, and grow over time. Use for "make a mind map I can keep/add to", "add X to my <name> map", "open my maps". (For a one-off picture, show_visuals' mindmap is enough.)
Actions:
- list: their maps.
- create: title (the centre) and nodes, a nested tree [{text, color?, note?, children: [...]}], 3 to 8 main branches. Opens it.
- view: map (id or title; default most recent) → the outline with node ids. Do this before editing a map you haven't seen.
- edit: map, ops: [{op: add, parent (node id or text; omit for the centre), text, children?, color?, note?} | {op: rename, node, text} | {op: move, node, parent} | {op: delete, node} | {op: color, node, color} | {op: note, node, text} | {op: collapse, node, collapsed}]. The window updates live.
- open: show a map in the Mind Maps window.
- delete: map (only when they clearly ask).
color: amber, teal, blue, pink, white, rust.`,
      shape: (z) => {
        const node: import('zod').ZodType<unknown> = z.lazy(() => z.object({ text: z.string(), color: z.string().optional(), note: z.string().optional(), children: z.array(node).optional() }));
        return {
          action: z.enum(['list', 'create', 'view', 'edit', 'open', 'delete']),
          map: z.string().optional().describe('Map id or title'),
          title: z.string().optional(),
          nodes: z.array(node).optional(),
          ops: z.array(z.object({
            op: z.enum(['add', 'rename', 'move', 'delete', 'color', 'note', 'collapse']),
            node: z.string().optional(), parent: z.string().optional(), text: z.string().optional(),
            color: z.string().optional(), note: z.string().optional(), collapsed: z.boolean().optional(), children: z.array(node).optional(),
          })).optional(),
          open: z.boolean().optional().describe('Also show it in the Mind Maps window (default true for create)'),
        };
      },
      run(input) {
        const i = input as { action: string; map?: string; title?: string; nodes?: unknown[]; ops?: MapOp[]; open?: boolean };
        const need = () => { const m = findMap(i.map); if (!m) throw new Error(i.map ? `No map called "${i.map}". Use list.` : 'They have no mind maps yet.'); return m; };
        try {
          switch (i.action) {
            case 'list': {
              const l = listMaps();
              return { text: l.length ? l.map((m) => `${m.title} [${m.id}] — ${m.nodes} nodes, edited ${new Date(m.updated).toLocaleDateString('en-US')}`).join('\n') : 'No mind maps yet.' };
            }
            case 'create': {
              const m = createMap(i.title ?? 'New map', i.nodes ?? [], 'claude');
              if (i.open !== false) openMindmaps(m.id);
              return { text: `Created and opened "${m.title}" [${m.id}]:\n${outline(m)}\nTell them briefly; don't repeat the map.` };
            }
            case 'view': return { text: outline(need()) };
            case 'edit': {
              const m = need();
              const { root, problems } = applyOps(m.root, i.ops ?? []);
              const saved = saveMap({ id: m.id, root }, 'claude');
              if (i.open) openMindmaps(m.id);
              return { text: `Saved "${saved.title}".${problems.length ? ` Not done: ${problems.join('; ')}.` : ''}\n${outline(saved)}` };
            }
            case 'open': { const m = need(); openMindmaps(m.id); return { text: `Opened "${m.title}".` }; }
            case 'delete': { const m = need(); deleteMap(m.id, 'claude'); return { text: `Deleted "${m.title}".` }; }
          }
          return { text: 'Unknown action.', isError: true };
        } catch (e) {
          return { text: e instanceof Error ? e.message : String(e), isError: true };
        }
      },
    },
    ...makeTools(toolContext()),
    ...makeControlTools(toolContext()),
  ],
  mcpServers: sdkServers,
  // Your MCP servers: asked once per server per conversation.
  async allowMcp(server, tool) {
    const key = `mcp:${server.toLowerCase()}`;
    if (allowedApps.has(key)) return true;
    // Reading your calendar (for the schedule display) doesn't ask; creating, changing or deleting events still does.
    if (/calendar/i.test(server) && /^(list|get|search)_|^suggest_time$/i.test(tool)) return true;
    const name = server.replace(/^claude_ai_/i, '').replace(/_/g, ' ');
    const yes = await askUser(`Let Ghostline use ${name}?`, `Claude wants to use "${tool.replace(/_/g, ' ')}" from your ${name} connection. Allowed until this conversation ends.`);
    if (yes) allowedApps.add(key);
    return yes;
  },
});

function toolContext(): ToolContext {
  return {
    event,
    confirm: askUser,
    lastShot: () => lastSent,
    look: lookNow,
    toPhysical: (x, y) => {
      if (!lastPhys) return null;
      // Pixel centres, kept inside the picture (a point just off the edge would land on another screen).
      const cx = Math.min(Math.max(x, 0), lastPhys.imgW - 1) + 0.5, cy = Math.min(Math.max(y, 0), lastPhys.imgH - 1) + 0.5;
      return { x: Math.floor(lastPhys.x + (cx / lastPhys.imgW) * lastPhys.w), y: Math.floor(lastPhys.y + (cy / lastPhys.imgH) * lastPhys.h) };
    },
    physToOverlay,
    controlRect,
    waitForClick,
    stopped: () => stoppedFlag,
    status: (text) => {
      event({ type: 'status', text });
      holdEscape(!!text);
      // While acting, every click must reach the app underneath, even where a card is drawn.
      if (text) win?.setIgnoreMouseEvents(true);
      else win?.setIgnoreMouseEvents(true, { forward: true });
    },
    allowedApps,
  };
}

/** A display's position and size in real screen pixels. */
function physicalBounds(d: Display) {
  const o = process.platform === 'win32' ? screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y }) : { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor };
  return { x: o.x, y: o.y, w: Math.round(d.bounds.width * d.scaleFactor), h: Math.round(d.bounds.height * d.scaleFactor) };
}

/** Screen pixels → DIP rectangle. */
function physToDip(r: [number, number, number, number]) {
  if (process.platform === 'win32') {
    const d = screen.screenToDipRect(null, { x: r[0], y: r[1], width: r[2], height: r[3] });
    return { x: d.x, y: d.y, w: d.width, h: d.height };
  }
  const k = screen.getPrimaryDisplay().scaleFactor;
  return { x: r[0] / k, y: r[1] / k, w: r[2] / k, h: r[3] / k };
}

/** A screenshot now, for the look tool and after actions. Our own window is faded out while it's taken. */
async function lookNow(near?: [number, number, number, number] | null) {
  const display = near ? (() => { const d = physToDip(near); return screen.getDisplayNearestPoint({ x: d.x + d.w / 2, y: d.y + d.h / 2 }); })() : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const w = ensureWindow();
  const visible = w.isVisible();
  if (visible) { w.setOpacity(0); await new Promise((r) => setTimeout(r, 60)); }
  const img = await grab(display, SHOT_EDGE);
  if (visible) w.setOpacity(1);
  if (!img) return null;
  const cursor = screen.getCursorScreenPoint();
  const onThis = displayId === display.id;
  const rect = { x: 0, y: 0, w: display.bounds.width, h: display.bounds.height };
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  const r = toShot(img, rect, local, "Screenshot of the user's screen");
  if (onThis || !visible) lastSent = r.meta;
  const pb = physicalBounds(display);
  lastPhys = { ...pb, imgW: r.meta.imgW, imgH: r.meta.imgH };
  return { data: r.shot.data, meta: r.meta };
}

/** Real screen rectangle → overlay coordinates, bringing the overlay to that screen if it's elsewhere. */
function physToOverlay(r: [number, number, number, number]) {
  const d = physToDip(r);
  const display = screen.getDisplayNearestPoint({ x: d.x + d.w / 2, y: d.y + d.h / 2 });
  const w = ensureWindow();
  if (displayId !== display.id) { onDisplay(display); }
  if (!w.isVisible()) { hasContent = true; w.showInactive(); }
  const b = w.getBounds();
  return { x: d.x - b.x, y: d.y - b.y, w: d.w, h: d.h };
}

/** Wait until the user clicks inside an overlay rectangle (the click still goes to the app underneath). */
function waitForClick(r: { x: number; y: number; w: number; h: number }, timeoutMs: number): Promise<'clicked' | 'timeout' | 'stopped' | 'unsupported'> {
  if (!win32Available()) return Promise.resolve('unsupported');
  const b = ensureWindow().getBounds();
  const pad = 10;
  const box = { x: b.x + r.x - pad, y: b.y + r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
  holdEscape(true);
  return new Promise<'clicked' | 'timeout' | 'stopped' | 'unsupported'>((resolve) => {
    const until = Date.now() + timeoutMs;
    let was = leftButtonDown();
    let pressedInside = false;
    const t = setInterval(() => {
      if (stoppedFlag) { clearInterval(t); return resolve('stopped'); }
      if (Date.now() > until) { clearInterval(t); return resolve('timeout'); }
      const down = leftButtonDown();
      if (down && !was) {
        const p = screen.getCursorScreenPoint();
        pressedInside = p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
      }
      if (!down && was && pressedInside) { clearInterval(t); return resolve('clicked'); }
      was = down;
    }, 25);
  }).finally(() => holdEscape(false));
}

/**
 * While Ghostline is acting in another app (or waiting for a click), that app has the keyboard, so Esc is claimed
 * system-wide to stop it, and given back as soon as it's done.
 */
let escHeld = 0;
function holdEscape(on: boolean) {
  escHeld = Math.max(0, escHeld + (on ? 1 : -1));
  const want = escHeld > 0;
  const has = globalShortcut.isRegistered('Escape');
  if (want && !has) globalShortcut.register('Escape', () => { stoppedFlag = true; overlayAgent.stop(); event({ type: 'status', text: null }); });
  else if (!want && has) globalShortcut.unregister('Escape');
}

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
    paintWhenInitiallyHidden: false,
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
    const k = edge ? fitScale(pw, ph, edge) : 1;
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
  // Only take a screenshot when it may be sent (SCREEN on). Turning SCREEN on with Tab takes one then.
  promptSpot = { display, local };
  pending = getSettings().screenContext ? screenshotAround(display, local) : null;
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
  const ck = fitScale(cs.width, cs.height);
  if (ck < 1) crop = crop.resize({ width: Math.max(1, Math.round(cs.width * ck)), height: Math.max(1, Math.round(cs.height * ck)), quality: 'best' });
  pending = Promise.resolve(toShot(crop, rect, null, 'The area of their screen the user selected to ask about'));
  // The prompt opens beside the selected area, with SCREEN on so the picture goes with the question.
  const msg = openMessage(a.display, false, await hasAccount(), { x: rect.x + rect.w, y: rect.y, region: rect, screen: true });
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    forceFront(w);
  });
}

/** Forget the conversation: Claude's memory of it, apps allowed in it, screenshots and control ids. */
export function resetConversation() {
  lastSent = null; lastPhys = null; stoppedFlag = false;
  allowedApps.clear();
  forgetControls();
  overlayAgent.clear();
}

/** Hold Ctrl+Alt: start listening at the cursor. */
export async function voiceStart() {
  if (!getSettings().holdToTalk) return;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  overlayAgent.warm();
  promptSpot = { display, local };
  pending = getSettings().screenContext ? screenshotAround(display, local) : null;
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
/** The schedule display for the next 7 days: Claude fetches it from your calendar connection. */
export function showScheduleNow() {
  void askFromPanel('Show my schedule for the next 7 days.');
}

/** The schedule straight from saved calendar links and reminders (no Claude). */
export async function showScheduleOffline() {
  const today = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const data = await getSchedule(iso(today), iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6)));
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (!ensureWindow().isVisible()) onDisplay(display);
  hasContent = true;
  whenLoaded(() => { ensureWindow().show(); event({ type: 'visual', visual: { kind: 'schedule', title: 'Next 7 days', ...data } }); });
}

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
    pendingQuestion = t;
    const p = withScreen ? await (pending ?? Promise.resolve(null)) : null;
    pending = null;
    stoppedFlag = false;
    setCompanion('thinking');
    if (p) {
      lastSent = p.meta;
      const d = screen.getDisplayNearestPoint({ x: (ensureWindow().getBounds().x) + 5, y: ensureWindow().getBounds().y + 5 });
      const pb = physicalBounds(d);
      // The picture covers the whole screen (or the selected area): map its pixels back to real screen pixels.
      const k = pb.w / d.bounds.width;
      lastPhys = { x: pb.x + p.meta.rect.x * k, y: pb.y + p.meta.rect.y * k, w: p.meta.rect.w * k, h: p.meta.rect.h * k, imgW: p.meta.imgW, imgH: p.meta.imgH };
    }
    return overlayAgent.send(t, p?.shot);
  });
  ipcMain.handle('overlay:stop', () => { stoppedFlag = true; overlayAgent.stop(); });
  ipcMain.handle('overlay:reset', () => { resetConversation(); overlayAgent.warm(); });
  ipcMain.handle('overlay:schedule', (_e, from: string, to: string) => getSchedule(String(from), String(to)));
  ipcMain.handle('overlay:screen', (_e, on: unknown) => {
    updateSettings({ screenContext: !!on });
    // Switched on in the prompt: take the screenshot now (our own window fades out for a moment while it's taken).
    if (on && !pending && promptSpot) pending = screenshotAround(promptSpot.display, promptSpot.local);
  });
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
    if (actingNow) return; // stays click-through while Ghostline is using an app
    win?.setIgnoreMouseEvents(!on, { forward: true });
  });
  ipcMain.on('overlay:idle', () => {
    hasContent = false;
    win?.setIgnoreMouseEvents(true, { forward: true });
    win?.hide();
  });
  ipcMain.on('overlay:panel', () => openPanel());

  // "Expand with Claude" in the Mind Maps window.
  onExpand((mapId, nodeId) => {
    const m = getMap(mapId);
    const find = (n: import('../shared/api').MindNode): import('../shared/api').MindNode | null => (n.id === nodeId ? n : n.children.map(find).find(Boolean) ?? null);
    const n = m && find(m.root);
    if (!m || !n) return;
    void askFromPanel(`In my mind map "${m.title}" [${m.id}], add 3 to 6 fresh ideas under the node "${n.text}" [${n.id}] with mind_map edit (view it first if you need context; don't duplicate what's there). Then answer in one short sentence.`);
  });

  // Reminders: a Windows notification, plus a card at the cursor.
  startReminderClock((r) => {
    if (r.task) {
      // A scheduled task: answer it now, at the top of the main screen.
      new Notification({ title: 'Ghostline', body: `Working on: ${r.text}` }).show();
      void askFromPanel(r.task);
      return;
    }
    new Notification({ title: 'Ghostline reminder', body: r.text }).show();
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    if (!ensureWindow().isVisible()) onDisplay(display);
    hasContent = true;
    whenLoaded(() => { ensureWindow().showInactive(); event({ type: 'reminder', id: r.id, text: r.text }); });
  });

  // Start Claude Code (and the app-control helper, if it's on) now, so the first question doesn't wait for them.
  setTimeout(() => { overlayAgent.warm(); if (getSettings().allowControl) warmHands(); }, 1500);
  app.on('before-quit', () => { overlayAgent.clear(); win?.destroy(); });
}

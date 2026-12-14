// Home: one window with everything at a glance — the weather, this week, the inbox, what's next, notes, workflows,
// mind maps, the state of Ava, and every tool (including ones in development). The panel's Home button and the tray
// open it.
//
// Nothing here asks Claude except "Sync": a separate, short-lived Claude session reads this week's calendar and the
// inbox through the connections on your Claude account (read-only; it can't send or change anything) and stores
// the result for Home and the meeting heads-ups.
import { app, BrowserWindow, ipcMain, screen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { HomeData, HomeEvent, HomeTool, SelfTestItem, ShortcutName } from '../shared/api';
import { Agent } from './agent';
import { getSchedule } from './calendar';
import { refreshClaudeAuth } from './claudecode';
import { handsAvailable, helperPath } from './hands';
import { helperFile } from './platform';
import { listHistory, onHistoryChange } from './history';
import { listMemory, onMemoryChange } from './memory';
import { findMap, listMaps, onMapsChanged } from './mindmaps';
import { NOTES_TITLE } from './notes';
import { mcpRule } from './permissions';
import { isoDay, knownEvents, rememberEvents } from './routine';
import { runSelfTest } from './selftest';
import { currentModel, getSettings, updateSettings } from './settings';
import { updateState } from './updater';
import { getWeather, type Weather } from './weather';
import { describeStep, listWorkflows, onWorkflowsChange } from './workflows';
import { wakeAvailable } from './wake';
import { geminiKeyStatus } from './gemini';

const ROOT = path.join(__dirname, '..', '..');

// ---- the tools Home lists -------------------------------------------------------------------------------------
// Add new tools here; Home shows them by themselves. status 'soon' = in development (shown, not clickable).
function tools(gemini = false): HomeTool[] {
  const s = getSettings();
  const sc = s.shortcuts;
  const k = (a: string) => a.replace(/Control/g, 'Ctrl').replace(/Super/g, 'Win').replace(/\+/g, ' + ');
  return [
    { id: 'ask', name: 'Ask at your cursor', desc: 'Type a question wherever you are; the answer appears right there.', keys: s.tapToAsk ? 'Tap Ctrl + Shift' : undefined, group: 'Ask', status: s.tapToAsk ? 'ready' : 'off' },
    { id: 'area', name: 'Ask about part of the screen', desc: 'Drag over anything on screen and ask about it.', keys: sc.area ? k(sc.area) : undefined, group: 'Ask', status: 'ready' },
    { id: 'talk', name: 'Talk to Ava', desc: 'Hold the keys, speak, let go.', keys: 'Hold Ctrl + Alt', group: 'Ask', status: s.holdToTalk ? 'ready' : 'off' },
    { id: 'wake', name: 'Wake word', desc: 'Say "Hey Ava", then ask. Listened for on this computer only.', keys: '"Hey Ava"', group: 'Ask', status: s.wakeWord && !s.wakeMuted && wakeAvailable() ? 'ready' : 'off' },
    { id: 'voice2', name: 'Conversation voice', desc: 'Talk back and forth with Gemini Live; Claude does the work.', group: 'Ask', status: gemini && s.geminiVoice ? 'ready' : 'off' },
    { id: 'web', name: 'Web search', desc: 'News, prices, opening hours, docs: anything current.', group: 'Ask', status: s.webSearch ? 'ready' : 'off' },
    { id: 'schedule', name: 'My schedule', desc: 'Your days as a table, from your calendar.', group: 'Plan', status: 'ready' },
    { id: 'briefing', name: 'Morning briefing', desc: `Schedule, reminders, weather and email${s.briefingOn ? ` every day at ${s.briefingTime}` : ''}.`, group: 'Plan', status: 'ready' },
    { id: 'email', name: 'Check email', desc: 'What in your inbox needs you, as a table.', group: 'Plan', status: 'ready' },
    { id: 'remind', name: 'Remind me', desc: 'Reminders and repeating tasks, in plain words.', group: 'Plan', status: 'ready' },
    { id: 'note', name: 'Quick note', desc: 'Saved instantly to the Notes map.', keys: sc.note ? k(sc.note) : undefined, group: 'Capture', status: 'ready' },
    { id: 'clipboard', name: 'Clipboard actions', desc: 'Summarize, rewrite, fix, translate or reply to what you copied.', keys: sc.clipboard ? k(sc.clipboard) : undefined, group: 'Capture', status: 'ready' },
    { id: 'storage', name: 'Pi storage', desc: s.vaultAddress ? `Files on ${s.vaultName || 'your Pi'}: ask Ava to find, read, save or sort them. Opens the From Pi folder.` : 'Keep files on a Raspberry Pi at home that Ava can find, read and organize. Set it up in Settings → Storage.', group: 'Capture', status: s.vaultAddress ? 'ready' : 'off' },
    { id: 'workspace', name: 'Workspace', desc: 'Maths working-out you can watch: Ava puts in the question, the engine does each step exactly, with graphs and sliders.', group: 'Capture', status: 'ready' },
    { id: 'projects', name: 'Projects', desc: 'Long chats with their own instructions, notes, files and memory. They pick up where you left off.', group: 'Capture', status: 'ready' },
    { id: 'maps', name: 'Mind maps', desc: 'Maps you keep, edit and grow with Ava.', group: 'Capture', status: 'ready' },
    { id: 'apps', name: 'Use my apps', desc: 'Ava clicks, types and drags in your apps (asks first, Esc stops).', group: 'Automate', status: s.allowControl && handsAvailable() ? 'ready' : 'off' },
    { id: 'screentext', name: 'Read text on screen', desc: 'Finds and clicks things by the words you see.', group: 'Automate', status: handsAvailable() ? 'ready' : 'off' },
    { id: 'workflows', name: 'Mods', desc: 'Your own routines: buttons, hotkeys, phrases, schedules. Build one or ask Ava to.', group: 'Automate', status: 'ready' },
    { id: 'phone', name: 'Ava on my phone', desc: 'Home, questions, notifications, files and PC controls on your Android phone, from anywhere.', group: 'System', status: s.phoneOn ? 'ready' : 'off' },
    { id: 'sharefolder', name: 'Phone files', desc: 'The Ava Share folder: what you sent from your phone, and what Ava sent to it.', group: 'System', status: s.phoneOn ? 'ready' : 'off' },
    { id: 'selftest', name: 'Self-test', desc: 'Checks sign-in, screenshots, mouse, text reading and speech.', group: 'System', status: 'ready' },
    { id: 'settings', name: 'Settings', desc: 'Account, speed, voice, shortcuts, daily.', keys: s.hotkey ? k(s.hotkey) : undefined, group: 'System', status: 'ready' },
    // In development
    { id: 'local', name: 'Offline answers', desc: 'Quick answers from a model on your PC.', group: 'Ask', status: 'soon' },
    { id: 'voice3', name: 'Natural reading voice', desc: 'Answers read aloud in a more natural voice.', group: 'Ask', status: 'soon' },
    { id: 'looks', name: 'Companion looks', desc: 'More original companions and moods.', group: 'System', status: 'soon' },
  ];
}

// ---- remembered sync results ----------------------------------------------------------------------------------
interface Cache { syncedAt: number | null; inbox: HomeData['inbox'] }
const cacheFile = () => path.join(app.getPath('userData'), 'home.json');
let cache: Cache | null = null;
function loadCache(): Cache {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(cacheFile(), 'utf8')); } catch { cache = { syncedAt: null, inbox: null }; }
  return cache!;
}
function saveCache(c: Cache) { cache = c; try { fs.writeFileSync(cacheFile(), JSON.stringify(c)); } catch { /* best effort */ } }

let weather: Weather | null = null;
let weatherError = '';
let weatherBusy = false;
let syncing = false;
let syncError = '';

async function refreshWeather(force = false) {
  const city = getSettings().briefingCity;
  if (!city) { weather = null; weatherError = ''; changed(); return; }
  if (weatherBusy) return;
  weatherBusy = true;
  try { weather = await getWeather(city, force); weatherError = ''; }
  catch (e) { weatherError = e instanceof Error ? e.message : String(e); }
  finally { weatherBusy = false; changed(); }
}

/** This week: events from syncs and schedules, calendar links and reminders, without duplicates. */
async function week(): Promise<HomeEvent[]> {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const end = new Date(today.getTime() + 7 * 86_400_000);
  const map = new Map<string, HomeEvent>();
  const add = (e: HomeEvent) => {
    const s = Date.parse(e.start), en = Date.parse(e.end || e.start);
    if (Number.isNaN(s) || en < today.getTime() || s >= end.getTime()) return;
    map.set(`${new Date(s).toISOString()}|${e.title.toLowerCase()}`, e);
  };
  for (const e of knownEvents()) add({ title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, calendar: 'Calendar' });
  try {
    const sc = await getSchedule(isoDay(today), isoDay(new Date(end.getTime() - 1)));
    for (const e of sc.events) add({ title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, calendar: e.calendar });
  } catch { /* links can be offline */ }
  return [...map.values()].sort((a, b) => a.start.localeCompare(b.start));
}

let signedIn: boolean | null = null;

export async function homeData(): Promise<HomeData> {
  const s = getSettings();
  const mem = listMemory();
  const notesMap = listMaps().find((m) => m.title.toLowerCase() === NOTES_TITLE.toLowerCase());
  const nm = notesMap ? findMap(notesMap.id) : null;
  const inbox = nm?.root.children.find((c) => c.text.toLowerCase() === 'inbox');
  const c = loadCache();
  const helper: HomeData['system']['helper'] = !handsAvailable() ? 'n/a' : !fs.existsSync(helperPath(helperFile('ava-hands'))) ? 'missing' : s.allowControl ? 'ready' : 'off';
  return {
    version: app.getVersion(), model: currentModel(), speed: s.speed, signedIn, city: s.briefingCity,
    weather, weatherError,
    week: await week(), syncedAt: c.syncedAt, syncing, syncError,
    inbox: c.inbox,
    reminders: mem.reminders.slice(0, 8),
    notes: (inbox?.children ?? []).slice(-8).reverse().map((n) => n.text),
    maps: listMaps().filter((m) => m.title.toLowerCase() !== NOTES_TITLE.toLowerCase()).slice(0, 6),
    workflows: listWorkflows().map((w) => ({ id: w.id, name: `${w.icon} ${w.name}`, description: w.description, steps: w.steps.map(describeStep) })),
    history: listHistory().slice(0, 6).map((h) => ({ q: h.q, at: h.at })),
    facts: mem.facts.length, skills: mem.skills.map((k) => ({ name: k.name, description: k.description })),
    tools: tools((await geminiKeyStatus()) !== 'none'),
    system: {
      helper, control: s.allowControl, web: s.webSearch, screen: s.screenContext,
      monitors: screen.getAllDisplays().map((d) => `${Math.round(d.bounds.width * d.scaleFactor)}×${Math.round(d.bounds.height * d.scaleFactor)}${d.rotation ? ' portrait' : ''}`),
      update: updateState(), briefing: s.briefingOn ? s.briefingTime : '', headsUp: s.headsUpMinutes,
      shortcuts: { ...s.shortcuts, panel: s.hotkey } as Record<ShortcutName, string>,
    },
  };
}

// ---- sync: this week's calendar and the inbox, through Claude ----------------------------------------------------
let syncAgent: Agent | null = null;
let syncTimer: NodeJS.Timeout | null = null;
let idleTimer: NodeJS.Timeout | null = null;

function syncPrompt(): string {
  const now = new Date();
  const end = new Date(now.getTime() + 7 * 86_400_000);
  return [
    `Now: ${now.toString()}. Sync the user's Home screen.`,
    `1. With the calendar tool, list ALL events from ${isoDay(now)} through ${isoDay(end)} on all their calendars.`,
    '2. With the email tool, search unread email from the last 3 days, skipping promotions, social and newsletters. Read only what you need to tell what each one needs.',
    '3. Call sync_home exactly once with the events (ISO 8601 start/end with UTC offset; all_day for all-day events) and the inbox (total unread count and up to 6 that need the user: from, subject, when, needs = reply / decide / pay / read / FYI).',
    'If you have no calendar or email tool, call sync_home with what you have and say which is missing in note. Never send, reply, delete or change anything. Then answer with one word: done.',
  ].join('\n');
}

const syncTool = {
  name: 'sync_home',
  description: "Store this week's calendar events and the inbox summary for the user's Home screen.",
  shape: (z: typeof import('zod')['z']) => ({
    events: z.array(z.object({ title: z.string(), start: z.string(), end: z.string().optional(), all_day: z.boolean().optional(), location: z.string().optional(), calendar: z.string().optional() })).optional(),
    unread: z.number().optional(),
    inbox: z.array(z.object({ from: z.string(), subject: z.string(), when: z.string().optional(), needs: z.string().optional() })).optional(),
    note: z.string().optional(),
  }),
  run(input: unknown) {
    const i = (input ?? {}) as { events?: { title: string; start: string; end?: string; all_day?: boolean; location?: string; calendar?: string }[]; unread?: number; inbox?: { from: string; subject: string; when?: string; needs?: string }[]; note?: string };
    const events = (i.events ?? []).slice(0, 300).map((e) => ({ title: String(e.title ?? '').slice(0, 140), start: e.start, end: e.end ?? e.start, allDay: !!e.all_day, location: e.location?.slice(0, 120), calendar: e.calendar?.slice(0, 40) || 'Calendar' }));
    rememberEvents(events);
    const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
    const hasInbox = typeof i.unread === 'number' || Array.isArray(i.inbox);
    saveCache({
      syncedAt: Date.now(),
      inbox: hasInbox ? { unread: Math.max(0, Math.round(i.unread ?? (i.inbox?.length ?? 0))), items: (i.inbox ?? []).slice(0, 6).map((m) => ({ from: clip(m.from, 60), subject: clip(m.subject, 120), when: clip(m.when, 40), needs: clip(m.needs, 20) })), note: i.note ? clip(i.note, 200) : undefined } : (loadCache().inbox ? { ...loadCache().inbox!, note: i.note ? clip(i.note, 200) : loadCache().inbox!.note } : (i.note ? { unread: 0, items: [], note: clip(i.note, 200) } : null)),
    });
    changed();
    return { text: `Stored ${events.length} events${hasInbox ? ' and the inbox' : ''}.` };
  },
};

export function syncHome() {
  if (syncing) return;
  syncing = true; syncError = ''; changed();
  if (idleTimer) clearTimeout(idleTimer);
  syncAgent ??= new Agent((e) => {
    if (e.type !== 'done' && e.type !== 'error') return;
    if (e.type === 'error') syncError = e.message;
    finish();
  }, {
    system: () => 'You quietly gather calendar events and email summaries for a dashboard. Use tools, then call sync_home once. No commentary.',
    tools: [syncTool],
    // Reading calendar and mail only; anything else is refused without asking.
    allowMcp: async (server, tool) => mcpRule(server, tool) === 'allow',
  });
  syncTimer = setTimeout(() => { syncError = 'Sync took too long; try again.'; syncAgent?.stop(); finish(); }, 180_000);
  void syncAgent.send(syncPrompt());
}
function finish() {
  if (!syncing) return;
  syncing = false;
  if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
  changed();
  // Close the helper session after a while, so it isn't left running.
  idleTimer = setTimeout(() => { syncAgent?.clear(); }, 60_000);
}

// ---- window -----------------------------------------------------------------------------------------------------
let win: BrowserWindow | null = null;
const changed = () => { if (win && !win.isDestroyed()) win.webContents.send('home:changed'); };

export function openHome() {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1360, area.width - 60), h = Math.min(900, area.height - 60);
  win = new BrowserWindow({
    width: w, height: h, minWidth: 900, minHeight: 600,
    x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2),
    frame: false, show: false, backgroundColor: '#061113', title: 'Ava · Home',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'dist', 'preload', 'home-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(ROOT, 'ui', 'home.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => { win = null; });
  void refreshWeather();
  void refreshClaudeAuth(15_000).then((a) => { signedIn = getSettings().authMode === 'apikey' ? true : a.loggedIn; changed(); });
  // Calendar and inbox: refresh through Claude when the last sync is over two hours old.
  const c = loadCache();
  if (!c.syncedAt || Date.now() - c.syncedAt > 2 * 3_600_000) setTimeout(() => { if (signedIn !== false) syncHome(); }, 2500);
}

export function setupHome(actions: Record<string, (arg?: string) => void>) {
  const fromWin = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!win && e.sender === win.webContents;
  ipcMain.handle('home:data', (e) => (fromWin(e) ? homeData() : null));
  ipcMain.handle('home:action', async (e, id: unknown): Promise<SelfTestItem[] | null> => {
    if (!fromWin(e)) return null;
    const s = String(id ?? '');
    if (s === 'selftest') return runSelfTest();
    const [kind, ...rest] = s.split(':');
    const arg = rest.join(':');
    const fn = actions[kind];
    if (fn) fn(arg || undefined);
    return null;
  });
  ipcMain.handle('home:city', async (e, city: unknown) => {
    if (!fromWin(e)) return;
    updateSettings({ briefingCity: String(city ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) });
    await refreshWeather(true);
  });
  ipcMain.on('home:sync', (e) => { if (fromWin(e)) syncHome(); });
  ipcMain.on('home:weather', (e) => { if (fromWin(e)) void refreshWeather(true); });
  ipcMain.on('home:close', (e) => { if (fromWin(e)) win?.close(); });
  ipcMain.on('home:min', (e) => { if (fromWin(e)) win?.minimize(); });
  ipcMain.on('home:max', (e) => { if (fromWin(e)) { if (win?.isMaximized()) win.unmaximize(); else win?.maximize(); } });
  onMemoryChange(changed); onHistoryChange(changed); onWorkflowsChange(changed); onMapsChanged(() => changed());
  // Weather every 15 minutes while Home is open.
  setInterval(() => { if (win && !win.isDestroyed()) void refreshWeather(); }, 15 * 60_000);
}

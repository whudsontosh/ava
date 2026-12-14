// What starts a mod by itself: its hotkey, its time of day, or an event (Ava starting, study mode starting or
// ending, a break starting, an app opening). Phrases are matched where you type (overlay.ts); buttons are on Home,
// the tray and the Mods window.
import { globalShortcut } from 'electron';
import { dueScheduled, listMods, onModsChange, type Mod, type ModEvent } from './mods';
import { onStudyChange, runningApps, studyState } from './study';

type Run = (id: string, source: 'hotkey' | 'schedule' | 'event') => void;
let run: Run = () => {};
const claimed = new Map<string, string>(); // accelerator → mod id
const problems = new Map<string, string>(); // mod id → why its hotkey isn't working
let fired = new Set<string>();
let timers: NodeJS.Timeout[] = [];
let lastApps: Set<string> | null = null;

/** Electron's spelling of a mod's keys (Ctrl → Control, Cmd → Command, Option → Alt). */
export const accel = (k: string) => k.replace(/\bCtrl\b/gi, 'Control').replace(/\bCmd\b/gi, 'Command').replace(/\bOption\b/gi, 'Alt');

export const hotkeyProblem = (id: string) => problems.get(id) ?? null;

function claimHotkeys(mods: Mod[]) {
  for (const a of claimed.keys()) { try { globalShortcut.unregister(a); } catch { /* fine */ } }
  claimed.clear(); problems.clear();
  for (const m of mods) {
    if (!m.enabled) continue;
    for (const t of m.triggers) {
      if (t.on !== 'hotkey') continue;
      const a = accel(t.keys);
      const other = claimed.get(a);
      if (other) { problems.set(m.id, `${t.keys} is already used by another mod.`); continue; }
      try {
        if (globalShortcut.isRegistered(a)) { problems.set(m.id, `${t.keys} is one of Ava's own shortcuts.`); continue; }
        if (globalShortcut.register(a, () => run(m.id, 'hotkey'))) claimed.set(a, m.id);
        else problems.set(m.id, `Another app already uses ${t.keys}.`);
      } catch { problems.set(m.id, `${t.keys} can't be used as a shortcut.`); }
    }
  }
}

function fireEvent(ev: ModEvent, app?: string) {
  for (const m of listMods()) {
    if (!m.enabled) continue;
    if (m.triggers.some((t) => t.on === 'event' && t.event === ev && (ev !== 'app_open' || (t.app && app && sameApp(t.app, app))))) run(m.id, 'event');
  }
}
/** "Spotify" matches Spotify, spotify.exe, Spotify.app. */
export const sameApp = (want: string, got: string) => {
  const n = (s: string) => s.toLowerCase().replace(/\.(exe|app)$/, '').replace(/[^a-z0-9]/g, '');
  return n(want) === n(got);
};

async function checkApps() {
  const mods = listMods().filter((m) => m.enabled && m.triggers.some((t) => t.on === 'event' && t.event === 'app_open'));
  if (!mods.length) { lastApps = null; return; }
  const now = new Set(await runningApps().catch(() => [] as string[]));
  if (lastApps) for (const a of now) if (![...lastApps].some((b) => sameApp(a, b))) fireEvent('app_open', a);
  lastApps = now;
}

export function setupModTriggers(r: Run) {
  run = r;
  claimHotkeys(listMods());
  onModsChange(() => claimHotkeys(listMods()));
  // Schedules: checked twice a minute; each mod fires once per minute it's due.
  timers.push(setInterval(() => {
    for (const { mod, key } of dueScheduled(listMods())) { if (!fired.has(key)) { fired.add(key); run(mod.id, 'schedule'); } }
    if (fired.size > 500) fired = new Set([...fired].slice(-100));
  }, 20_000));
  // Study mode: started, ended, a break started.
  let was = studyState();
  onStudyChange((s) => {
    if (s.active && !was.active) fireEvent('study_start');
    if (!s.active && was.active) fireEvent('study_end');
    if (s.active && s.phase === 'break' && was.phase !== 'break') fireEvent('break_start');
    was = s;
  });
  timers.push(setInterval(() => void checkApps(), 8_000));
  setTimeout(() => fireEvent('ava_start'), 8_000);
}

export function stopModTriggers() {
  for (const t of timers) clearInterval(t);
  timers = [];
  for (const a of claimed.keys()) { try { globalShortcut.unregister(a); } catch { /* fine */ } }
  claimed.clear();
}

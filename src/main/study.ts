// Study mode: for a set time, blocked apps and sites are shut out on every device with Ava (this PC, and the Android
// app, which enforces it itself). Started by a button, by asking Ava, or on a schedule; Pomodoro breaks unlock
// everything for a few minutes; ending early takes a delay (to get past the impulse). This PC is the hub: the phone
// and tablet get the session over the event stream and keep its end time, so they stay locked offline.
//
// On Windows, blocked apps are closed as they open, and blocked sites are turned away in every browser through a
// proxy auto-config file that Ava serves (per user, no admin needed), set only while the session locks.
// On a Mac the same: apps are quit as they open (by app name, e.g. "discord"), and the proxy auto-config address is
// set on every network service with networksetup (an administrator account can do that without a password).
import { app } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export interface StudySchedule { id: string; days: number[]; start: string; end: string; on: boolean }
export interface StudySettings {
  sites: string[];
  /** Program names: Windows steam.exe, or Mac app names like discord */
  apps: string[];
  /** Android apps, blocked on the phone and tablet */
  android: { pkg: string; label: string }[];
  /** Minutes between asking to stop early and the lock ending */
  delayMin: number;
  pomodoro: { on: boolean; work: number; brk: number };
  schedule: StudySchedule[];
  /** Do Not Disturb on the phone and tablet during a session */
  mute: boolean;
}
export interface StudySession {
  id: string; start: number; end: number; source: 'button' | 'ava' | 'schedule';
  pomodoro: { work: number; brk: number } | null;
  /** Asked to stop early: the lock ends at this time */
  endAt?: number;
  scheduleKey?: string;
}
interface Day { minutes: number; attempts: number; sessions: number }
interface Stored {
  settings: StudySettings;
  session: StudySession | null;
  days: Record<string, Day>;
  recent: { at: number; what: string; device: string }[];
  scheduled: string[];
  /** The user's own proxy auto-config address, put back after a session */
  prevPac?: string | null;
}

export const DEFAULTS: StudySettings = {
  sites: ['youtube.com', 'instagram.com', 'tiktok.com', 'reddit.com', 'x.com', 'twitter.com', 'facebook.com', 'netflix.com', 'twitch.tv'],
  apps: [],
  android: [],
  delayMin: 5,
  pomodoro: { on: false, work: 50, brk: 10 },
  schedule: [],
  mute: true,
};

// ---- storage ----------------------------------------------------------------------------------------------------------
const file = () => path.join(app.getPath('userData'), 'study.json');
let data: Stored | null = null;
function load(): Stored {
  if (data) return data;
  let raw: Partial<Stored> = {};
  try { raw = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { /* first time */ }
  data = {
    settings: cleanSettings({ ...DEFAULTS, ...(raw.settings ?? {}) }),
    session: raw.session ?? null,
    days: raw.days ?? {},
    recent: raw.recent ?? [],
    scheduled: raw.scheduled ?? [],
    prevPac: raw.prevPac,
  };
  return data;
}
function save() { try { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(load())); } catch { /* next time */ } }

const ymd = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hm = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** Domains: lower case, no scheme, path or www. */
export function cleanSite(s: string): string {
  let d = String(s ?? '').trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/^\*\./, '').replace(/\.$/, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) && d.length <= 120 ? d : '';
}
/** Which system's rules apply (tests switch it). */
let studyOs: string = process.platform;
export function cleanApp(s: string): string {
  if (studyOs === 'darwin') {
    let m = path.posix.basename(String(s ?? '').trim().replace(/\/+$/, '')).toLowerCase().replace(/\.app$/, '');
    m = m.replace(/\.exe$/, '');
    return /^[a-z0-9 ._()+&'-]+$/.test(m) && m.length <= 80 ? m : '';
  }
  let a = path.win32.basename(String(s ?? '').trim()).toLowerCase();
  if (!a) return '';
  if (!a.endsWith('.exe')) a += '.exe';
  return /^[a-z0-9 ._()+-]+\.exe$/.test(a) && a.length <= 80 ? a : '';
}
/** Ava herself, Windows and the tools to get out of a jam are never blocked. */
const NEVER = new Set(['ava.exe', 'explorer.exe', 'taskmgr.exe', 'winlogon.exe', 'csrss.exe', 'dwm.exe', 'svchost.exe', 'lsass.exe', 'services.exe', 'system', 'smss.exe', 'wininit.exe', 'sihost.exe', 'ctfmon.exe', 'searchhost.exe', 'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'logonui.exe', 'electron.exe']);
// The Mac's own: Ava, Finder, the Dock and the parts of macOS that keep it running, and the way out of a jam.
const NEVER_MAC = new Set(['ava', 'electron', 'finder', 'dock', 'systemuiserver', 'loginwindow', 'windowserver', 'controlcenter', 'notificationcenter', 'activity monitor', 'system settings', 'system preferences', 'spotlight', 'universalcontrol', 'window manager']);
const NEVER_PKG = /^(io\.github\.whudsontosh\.ava|com\.android\.(systemui|settings|phone|dialer|server\.telecom)|com\.google\.android\.(dialer|apps\.messaging|deskclock)|com\.samsung\.android\.(dialer|incallui|app\.clockpackage)|com\.sec\.android\.app\.clockpackage)$/;

function cleanSettings(s: StudySettings): StudySettings {
  const uniq = <T>(a: T[]) => [...new Set(a)];
  const n = (v: unknown, lo: number, hi: number, d: number) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
  return {
    sites: uniq((s.sites ?? []).map(cleanSite).filter(Boolean)).slice(0, 300),
    apps: uniq((s.apps ?? []).map(cleanApp).filter((a) => a && !NEVER.has(a) && !NEVER_MAC.has(a))).slice(0, 200),
    android: (s.android ?? []).filter((a) => a && /^[a-zA-Z][\w]*(\.[\w]+)+$/.test(a.pkg) && !NEVER_PKG.test(a.pkg))
      .filter((a, i, all) => all.findIndex((b) => b.pkg === a.pkg) === i).slice(0, 200).map((a) => ({ pkg: a.pkg, label: String(a.label ?? a.pkg).slice(0, 60) })),
    delayMin: n(s.delayMin, 0, 60, 5),
    pomodoro: { on: !!s.pomodoro?.on, work: n(s.pomodoro?.work, 10, 120, 50), brk: n(s.pomodoro?.brk, 3, 30, 10) },
    schedule: (s.schedule ?? []).filter((x) => x && hm.test(x.start) && hm.test(x.end)).slice(0, 20).map((x) => ({
      id: String(x.id || Math.random().toString(36).slice(2, 10)).slice(0, 20),
      days: uniq((x.days ?? []).map(Number).filter((d) => d >= 0 && d <= 6)).sort(),
      start: x.start, end: x.end, on: x.on !== false,
    })),
    mute: s.mute !== false,
  };
}

// ---- the session's clock ---------------------------------------------------------------------------------------------
/** Studying or on a Pomodoro break at time t, and when that phase ends. */
export function phaseAt(s: StudySession, t: number): { phase: 'study' | 'break'; until: number } {
  const stop = Math.min(s.end, s.endAt ?? Infinity);
  if (!s.pomodoro) return { phase: 'study', until: stop };
  const cycle = (s.pomodoro.work + s.pomodoro.brk) * 60_000;
  const into = Math.max(0, t - s.start) % cycle;
  const cycleStart = t - into;
  if (into < s.pomodoro.work * 60_000) return { phase: 'study', until: Math.min(stop, cycleStart + s.pomodoro.work * 60_000) };
  return { phase: 'break', until: Math.min(stop, cycleStart + cycle) };
}
/** Minutes spent studying (not on breaks) between the session's start and t. */
export function studiedMinutes(s: StudySession, t: number): number {
  const stop = Math.min(t, s.end, s.endAt ?? Infinity);
  if (stop <= s.start) return 0;
  if (!s.pomodoro) return (stop - s.start) / 60_000;
  const w = s.pomodoro.work, c = w + s.pomodoro.brk;
  const m = (stop - s.start) / 60_000;
  return Math.floor(m / c) * w + Math.min(w, m % c);
}

export function active(t = Date.now()): StudySession | null {
  const s = load().session;
  return s && t < Math.min(s.end, s.endAt ?? Infinity) ? s : null;
}
/** Blocked apps and sites are shut out right now. */
export function locked(t = Date.now()): boolean { const s = active(t); return !!s && phaseAt(s, t).phase === 'study'; }

// ---- what the phone, the panel and Ava see ---------------------------------------------------------------------------
export function studyState(t = Date.now()) {
  const d = load();
  const s = active(t);
  const ph = s ? phaseAt(s, t) : null;
  const week: { day: string; minutes: number; attempts: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const key = ymd(t - i * 86_400_000);
    const day = d.days[key] ?? { minutes: 0, attempts: 0, sessions: 0 };
    week.push({ day: key, minutes: Math.round(day.minutes + (i === 0 && s ? studiedMinutes(s, t) : 0)), attempts: day.attempts });
  }
  return {
    now: t,
    active: !!s,
    locked: !!s && ph!.phase === 'study',
    phase: ph?.phase ?? null,
    phaseEnds: ph?.until ?? null,
    session: s ? { ...s } : null,
    settings: d.settings,
    stats: { today: week[6], week, recent: d.recent.slice(-20).reverse() },
    nextScheduled: nextScheduled(t),
    /** Scheduled windows already done or ended early (the phone won't start them again offline). */
    skipped: d.scheduled.slice(-20),
  };
}
export type StudyState = ReturnType<typeof studyState>;

// ---- changes ---------------------------------------------------------------------------------------------------------
const listeners = new Set<(s: StudyState) => void>();
export const onStudyChange = (fn: (s: StudyState) => void) => { listeners.add(fn); return () => listeners.delete(fn); };
function changed() { save(); const st = studyState(); for (const fn of listeners) { try { fn(st); } catch { /* fine */ } } void enforce(); }

export function startStudy(o: { minutes: number; pomodoro?: boolean; source?: StudySession['source']; end?: number; scheduleKey?: string }, t = Date.now()): StudyState {
  const d = load();
  const minutes = Math.min(600, Math.max(5, Math.round(Number(o.minutes) || 50)));
  const cur = active(t);
  const end = o.end ?? t + minutes * 60_000;
  if (cur) {
    // Already studying: a longer session extends it (and cancels an early stop); a shorter one changes nothing.
    if (end > cur.end) cur.end = end;
    delete cur.endAt;
  } else {
    const pom = o.pomodoro ?? d.settings.pomodoro.on;
    d.session = { id: Math.random().toString(36).slice(2, 10), start: t, end, source: o.source ?? 'button', pomodoro: pom ? { work: d.settings.pomodoro.work, brk: d.settings.pomodoro.brk } : null, scheduleKey: o.scheduleKey };
    day(t).sessions++;
  }
  changed();
  return studyState(t);
}

/** Asks to stop early: the lock ends after the delay (straight away when the delay is 0). */
export function requestStop(t = Date.now()): StudyState {
  const s = active(t);
  if (s) { const at = t + load().settings.delayMin * 60_000; if (!s.endAt || at < s.endAt) s.endAt = at; if (load().settings.delayMin === 0) finish(t); }
  changed();
  return studyState(t);
}
export function cancelStop(t = Date.now()): StudyState { const s = active(t); if (s) delete s.endAt; changed(); return studyState(t); }

function day(t: number): Day { const d = load(); const k = ymd(t); return (d.days[k] ??= { minutes: 0, attempts: 0, sessions: 0 }); }

function finish(t: number) {
  const d = load();
  const s = d.session;
  if (!s) return;
  day(s.start).minutes += studiedMinutes(s, t);
  if (s.scheduleKey) d.scheduled = [...d.scheduled.filter((k) => k !== s.scheduleKey), s.scheduleKey].slice(-50);
  d.session = null;
  // Keep 90 days.
  const cut = ymd(t - 90 * 86_400_000);
  for (const k of Object.keys(d.days)) if (k < cut) delete d.days[k];
}

/** Settings from the panel, the phone or Ava. While a session locks, nothing can be unblocked and the delay can't change. */
export function setStudySettings(p: Partial<StudySettings>, t = Date.now()): { state: StudyState; error?: string } {
  const d = load();
  const next = cleanSettings({ ...d.settings, ...p, pomodoro: { ...d.settings.pomodoro, ...(p.pomodoro ?? {}) } });
  let error: string | undefined;
  if (active(t)) {
    const lost = d.settings.sites.some((x) => !next.sites.includes(x)) || d.settings.apps.some((x) => !next.apps.includes(x)) || d.settings.android.some((x) => !next.android.some((y) => y.pkg === x.pkg));
    if (lost || next.delayMin !== d.settings.delayMin) {
      error = 'Study mode is on: you can add to the blocklist now, and remove things after the session.';
      next.sites = [...new Set([...d.settings.sites, ...next.sites])];
      next.apps = [...new Set([...d.settings.apps, ...next.apps])];
      next.android = [...d.settings.android, ...next.android.filter((a) => !d.settings.android.some((b) => b.pkg === a.pkg))];
      next.delayMin = d.settings.delayMin;
    }
  }
  d.settings = next;
  changed();
  return { state: studyState(t), error };
}

/** Something blocked was tried (counted in the stats). */
export function noteAttempt(what: string, device: string, t = Date.now()) {
  const d = load();
  const w = String(what).slice(0, 80), dev = String(device).slice(0, 40);
  const last = d.recent[d.recent.length - 1];
  if (last && last.what === w && last.device === dev && t - last.at < 30_000) return; // a retry, not a new try
  day(t).attempts++;
  d.recent.push({ at: t, what: w, device: dev });
  if (d.recent.length > 100) d.recent.splice(0, d.recent.length - 100);
  changed();
}

// ---- schedule --------------------------------------------------------------------------------------------------------
const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
/** The scheduled window containing t, if any: its key and end. */
export function scheduledWindow(t: number, sched: StudySchedule[] = load().settings.schedule): { key: string; end: number } | null {
  const now = new Date(t);
  for (const x of sched) {
    if (!x.on) continue;
    const a = toMin(x.start), b = toMin(x.end);
    for (const back of [0, 1]) {
      const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
      if (!x.days.includes(d0.getDay())) continue;
      const s = d0.getTime() + a * 60_000;
      const e = d0.getTime() + (b > a ? b : b + 1440) * 60_000;
      if (t >= s && t < e) return { key: `${x.id}@${ymd(s)}`, end: e };
    }
  }
  return null;
}
function nextScheduled(t: number): number | null {
  const sched = load().settings.schedule.filter((x) => x.on && x.days.length);
  let best: number | null = null;
  for (const x of sched) for (let i = 0; i < 8; i++) {
    const d0 = new Date(new Date(t).getFullYear(), new Date(t).getMonth(), new Date(t).getDate() + i);
    if (!x.days.includes(d0.getDay())) continue;
    const s = d0.getTime() + toMin(x.start) * 60_000;
    if (s > t && (best === null || s < best)) best = s;
  }
  return best;
}

let lastPhase = '';
/** Every few seconds: ends sessions, starts scheduled ones, notices Pomodoro phase changes. */
export function tick(t = Date.now()) {
  const d = load();
  if (d.session && !active(t)) { finish(t); changed(); }
  const w = scheduledWindow(t);
  if (w && !active(t) && !d.scheduled.includes(w.key)) startStudy({ minutes: 5, end: w.end, source: 'schedule', scheduleKey: w.key }, t);
  const s = active(t);
  const ph = s ? `${s.id}:${phaseAt(s, t).phase}` : '';
  if (ph !== lastPhase) {
    const was = lastPhase; lastPhase = ph;
    if (was && ph) { const p = phaseAt(s!, t).phase; platform.notify(p === 'break' ? 'Break time' : 'Back to studying', p === 'break' ? `Everything is unlocked for ${s!.pomodoro?.brk} minutes.` : 'Blocked apps and sites are locked again.'); }
    changed();
  }
}

// ---- Windows enforcement ---------------------------------------------------------------------------------------------
export interface StudyPlatform {
  processes(): Promise<string[]>;
  kill(name: string): Promise<void>;
  getPac(): Promise<string | null>;
  setPac(url: string | null): Promise<void>;
  notify(title: string, body: string): void;
}
/** How this computer shows in the stats ("this PC" / "this Mac"). */
const here = () => (studyOs === 'darwin' ? 'this Mac' : 'this PC');
const run = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (_e, out) => resolve(String(out ?? ''))));
const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

// ---- Mac ----
/** "/Applications/Discord.app/Contents/Frameworks/Discord Helper.app/…" → "discord" (the outermost app). */
export function macAppOf(exePath: string): string | null {
  const m = /\/([^/]+)\.app\//.exec(exePath);
  return m ? m[1].toLowerCase() : null;
}
async function macProcs(): Promise<{ pid: number; app: string; path: string }[]> {
  const out = await run('/bin/ps', ['-axo', 'pid=,comm=']);
  const list: { pid: number; app: string; path: string }[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const app = macAppOf(m[2]);
    if (app) list.push({ pid: Number(m[1]), app, path: m[2] });
  }
  return list;
}
const NETSETUP = '/usr/sbin/networksetup';
async function macServices(): Promise<string[]> {
  const out = await run(NETSETUP, ['-listallnetworkservices']);
  // The first line is a note; disabled services start with *.
  return out.split('\n').slice(1).map((l) => l.trim()).filter((l) => l && !l.startsWith('*'));
}
/** Each service's own auto-proxy setting, as one string (kept to put back after the session). */
async function macGetPac(): Promise<string | null> {
  const prev: Record<string, { url: string; on: boolean }> = {};
  let ours: string | null = null;
  for (const svc of await macServices()) {
    const out = await run(NETSETUP, ['-getautoproxyurl', svc]);
    const url = /URL:\s*(.*)/.exec(out)?.[1]?.trim() ?? '';
    const on = /Enabled:\s*Yes/i.test(out);
    if (on && isOurs(url)) ours = url;
    prev[svc] = { url: url === '(null)' ? '' : url, on };
  }
  if (ours) return ours;
  return Object.values(prev).some((p) => p.on || p.url) ? 'mac:' + JSON.stringify(prev) : null;
}
async function macSetPac(v: string | null) {
  const svcs = await macServices();
  if (v && !v.startsWith('mac:')) {
    for (const svc of svcs) { await run(NETSETUP, ['-setautoproxyurl', svc, v]); await run(NETSETUP, ['-setautoproxystate', svc, 'on']); }
    return;
  }
  const prev: Record<string, { url: string; on: boolean }> = v ? JSON.parse(v.slice(4)) : {};
  for (const svc of svcs) {
    const p = prev[svc];
    if (p?.url && !isOurs(p.url)) await run(NETSETUP, ['-setautoproxyurl', svc, p.url]);
    await run(NETSETUP, ['-setautoproxystate', svc, p?.on && !isOurs(p.url) ? 'on' : 'off']);
  }
}
/** Synchronous version for quitting. */
function macLiftSync(prevPac: string | null | undefined) {
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
  const sh = (args: string[]) => { try { return execFileSync(NETSETUP, args, { timeout: 4000 }).toString(); } catch { return ''; } };
  const svcs = sh(['-listallnetworkservices']).split('\n').slice(1).map((l) => l.trim()).filter((l) => l && !l.startsWith('*'));
  const prev: Record<string, { url: string; on: boolean }> = prevPac?.startsWith('mac:') ? JSON.parse(prevPac.slice(4)) : {};
  let changed = false;
  for (const svc of svcs) {
    const url = /URL:\s*(.*)/.exec(sh(['-getautoproxyurl', svc]))?.[1]?.trim() ?? '';
    if (!isOurs(url)) continue;
    changed = true;
    const p = prev[svc];
    if (p?.url && !isOurs(p.url)) sh(['-setautoproxyurl', svc, p.url]);
    sh(['-setautoproxystate', svc, p?.on && !isOurs(p.url) ? 'on' : 'off']);
  }
  return changed;
}

const macPlatform: Partial<StudyPlatform> = {
  async processes() { return [...new Set((await macProcs()).map((p) => p.app))]; },
  async kill(name) {
    for (const p of await macProcs()) if (p.app === name) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone, or not ours to stop */ } }
  },
  getPac: macGetPac,
  setPac: macSetPac,
};

let platform: StudyPlatform = {
  async processes() { return process.platform !== 'win32' ? [] : (await run('tasklist', ['/fo', 'csv', '/nh'])).split(/\r?\n/).map((l) => l.split('","')[0]?.replace(/^"/, '').toLowerCase()).filter(Boolean); },
  async kill(name) { if (process.platform === 'win32') await run('taskkill', ['/f', '/t', '/im', name]); },
  async getPac() {
    if (process.platform !== 'win32') return null;
    const m = (await run('reg', ['query', KEY, '/v', 'AutoConfigURL'])).match(/AutoConfigURL\s+REG_SZ\s+(.+)/);
    return m ? m[1].trim() : null;
  },
  async setPac(url) {
    if (process.platform !== 'win32') return;
    if (url) await run('reg', ['add', KEY, '/v', 'AutoConfigURL', '/t', 'REG_SZ', '/d', url, '/f']);
    else await run('reg', ['delete', KEY, '/v', 'AutoConfigURL', '/f']);
  },
  notify(title, body) { try { const { Notification } = require('electron'); new Notification({ title, body, silent: true }).show(); } catch { /* fine */ } },
};
if (process.platform === 'darwin') platform = { ...platform, ...macPlatform };
/** For tests: stand-ins for the system, and which system's rules (os: 'win32' or 'darwin'). */
export function setStudyPlatform(p: Partial<StudyPlatform> & { os?: string }) {
  const { os, ...rest } = p;
  if (os) studyOs = os;
  platform = { ...platform, ...rest };
}

// The proxy auto-config file and the "proxy" that turns blocked sites away, on this PC only.
let server: http.Server | null = null;
let port = 0;
const isOurs = (u: string | null | undefined) => !!u && /^http:\/\/127\.0\.0\.1:\d+\/study\.pac/.test(u);
export function pacFile(sites: string[], p: number): string {
  return `// Ava study mode: blocked sites go to Ava, which turns them away. Everything else goes direct.
var blocked = ${JSON.stringify(sites)};
function FindProxyForURL(url, host) {
  host = host.toLowerCase();
  for (var i = 0; i < blocked.length; i++) {
    var d = blocked[i];
    if (host === d || dnsDomainIs(host, "." + d)) return "PROXY 127.0.0.1:${p}";
  }
  return "DIRECT";
}
`;
}
const PAGE = (host: string, left: string) => `<!doctype html><meta charset="utf-8"><title>Study mode</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#061113;color:#bfede6;font:16px system-ui"><div style="text-align:center"><div style="font:12px monospace;letter-spacing:4px;color:#5fd3e0">AVA · STUDY MODE</div><h1 style="font-weight:400">${host.replace(/[<>&"]/g, '')} is blocked</h1><p>${left}</p></div>`;

function leftText(t = Date.now()) {
  const s = active(t); if (!s) return '';
  const m = Math.ceil((phaseAt(s, t).until - t) / 60_000);
  return s.pomodoro ? `Break in ${m} min.` : `${m} min left.`;
}

async function ensureServer(): Promise<number> {
  if (server && port) return port;
  server = http.createServer((req, res) => {
    const u = req.url ?? '';
    if (u.startsWith('/study.pac')) {
      res.writeHead(200, { 'Content-Type': 'application/x-ns-proxy-autoconfig', 'Cache-Control': 'no-store' });
      return res.end(locked() ? pacFile(load().settings.sites, port) : 'function FindProxyForURL(u, h) { return "DIRECT"; }\n');
    }
    // A blocked site asked for through the "proxy".
    let host = '';
    try { host = new URL(u).hostname; } catch { host = String(req.headers.host ?? '').replace(/:\d+$/, ''); }
    if (host) { noteAttempt(host.replace(/^www\./, ''), here()); }
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE(host, leftText()));
  });
  server.on('connect', (req, socket) => {
    const host = String(req.url ?? '').replace(/:\d+$/, '');
    if (host) { noteAttempt(host.replace(/^www\./, ''), here()); maybeToast(host); }
    socket.end('HTTP/1.1 403 Blocked by Ava study mode\r\n\r\n');
  });
  await new Promise<void>((resolve, reject) => {
    const tryPort = (p: number, left: number) => {
      server!.once('error', (e) => (left > 0 ? tryPort(p + 1, left - 1) : reject(e)));
      server!.listen(p, '127.0.0.1', () => { port = p; resolve(); });
    };
    tryPort(47131, 10);
  });
  return port;
}

const toastAt = new Map<string, number>();
/** Tells the user something was blocked (once per thing every 20 s: browsers retry). */
function maybeToast(what: string) {
  if (Date.now() - (toastAt.get(what) ?? 0) < 20_000) return;
  toastAt.set(what, Date.now());
  platform.notify('Study mode', `${what.replace(/^www\./, '')} is blocked. ${leftText()}`);
}

let pacOn = false;
let chain: Promise<void> = Promise.resolve();
let pending: { t: number; p: Promise<void> } | null = null;
/** Puts the PC's lock in line with the session: sets or removes the proxy file, closes blocked apps. Runs one at a
 * time; calls made while one runs share the next run (with the latest time). */
export function enforce(t = Date.now()): Promise<void> {
  if (pending) { pending.t = t; return pending.p; }
  const me: { t: number; p: Promise<void> } = { t, p: Promise.resolve() };
  me.p = chain.then(() => { pending = null; return enforceNow(me.t); }).catch(() => {});
  pending = me;
  chain = me.p;
  return me.p;
}
let stopped = false;
async function enforceNow(t: number) {
  if (stopped) return;
  {
    const d = load();
    const lock = locked(t);
    const want = lock && d.settings.sites.length > 0;
    const cur = await platform.getPac();
    if (want && !isOurs(cur)) {
      const p = await ensureServer();
      if (d.prevPac === undefined) { d.prevPac = cur; save(); }
      await platform.setPac(`http://127.0.0.1:${p}/study.pac?v=${Date.now()}`);
      pacOn = true;
    } else if (!want && isOurs(cur)) {
      await platform.setPac(d.prevPac ?? null);
      d.prevPac = undefined; save();
      pacOn = false;
    }
    if (lock && d.settings.apps.length) {
      const running = new Set(await platform.processes());
      for (const a of d.settings.apps) if (running.has(a)) { await platform.kill(a); noteAttempt(a.replace(/\.exe$/, ''), here()); maybeToast(a.replace(/\.exe$/, '')); }
    }
  }
}
export const pacActive = () => pacOn;

/** Running Windows programs with a window, for the panel's "add a running app". */
export async function runningApps(): Promise<string[]> {
  if (process.platform === 'darwin') {
    // Apps from the usual app folders (not macOS's own background parts).
    const list = (await macProcs()).filter((p) => /^\/(Applications|Users\/[^/]+\/Applications)\//.test(p.path) || /^\/System\/Applications\//.test(p.path)).map((p) => p.app);
    return [...new Set(list.filter((a) => !NEVER_MAC.has(a)))].sort();
  }
  if (process.platform !== 'win32') return [];
  const out = await run('powershell', ['-NoProfile', '-Command', 'Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.ProcessName + ".exe" }']);
  return [...new Set(out.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter((s) => s && !NEVER.has(s)))].sort();
}

let timers: NodeJS.Timeout[] = [];
/** Starts the clock (Ava's start-up). Puts back a proxy setting left by a crash. */
export function startStudyClock() {
  stopped = false;
  void enforce();
  timers.push(setInterval(() => tick(), 5_000));
  timers.push(setInterval(() => { if (locked()) void enforce(); }, 2_000));
}
/** Ava is quitting: the lock is lifted on this PC (the session carries on on other devices). */
export async function stopStudyClock() {
  stopped = true;
  await chain;
  for (const t of timers) clearInterval(t);
  timers = [];
  const d = load();
  if (isOurs(await platform.getPac())) { await platform.setPac(d.prevPac ?? null); d.prevPac = undefined; save(); }
  server?.closeAllConnections?.(); server?.close(); server = null; port = 0;
}
/** Ava is quitting (synchronous, so it finishes): lifts this PC's site block. */
export function liftPcLockSync() {
  stopped = true;
  for (const t of timers) clearInterval(t);
  timers = [];
  if (process.platform === 'darwin') {
    try { const d = load(); if (macLiftSync(d.prevPac)) { d.prevPac = undefined; save(); } } catch { /* nothing set */ }
    return;
  }
  if (process.platform !== 'win32') return;
  try {
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    const out = execFileSync('reg', ['query', KEY, '/v', 'AutoConfigURL'], { windowsHide: true, timeout: 4000 }).toString();
    const m = out.match(/AutoConfigURL\s+REG_SZ\s+(.+)/);
    if (m && isOurs(m[1].trim())) {
      const d = load();
      if (d.prevPac) execFileSync('reg', ['add', KEY, '/v', 'AutoConfigURL', '/t', 'REG_SZ', '/d', d.prevPac, '/f'], { windowsHide: true, timeout: 4000 });
      else execFileSync('reg', ['delete', KEY, '/v', 'AutoConfigURL', '/f'], { windowsHide: true, timeout: 4000 });
      d.prevPac = undefined; save();
    }
  } catch { /* nothing set */ }
}
/** For tests: forget the loaded state. */
export function resetStudyForTests() { data = null; lastPhase = ''; }

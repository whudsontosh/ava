// The Mods window: your mods on the left; the selected one on the right as a form (name, triggers, inputs, steps),
// or its raw .avamod file; run it and watch each step; import and export; ask Ava to make one.
import { BrowserWindow, dialog, ipcMain, screen, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ModRunEvent, ModView } from '../shared/api';
import { cleanMod, deleteMod, describeTrigger, exportMod, getMod, importMod, listMods, needsOf, needsText, onModsChange, saveMod, scriptHash, scriptsApproved, setModEnabled, type Mod } from './mods';
import { dryRun } from './modRun';
import { hotkeyProblem } from './modTriggers';
import { isMac } from './platform';
import { getSettings } from './settings';

const ROOT = path.join(__dirname, '..', '..');
let win: BrowserWindow | null = null;
let ready = false;
let pending: { show?: string; run?: string } | null = null;

const send = (channel: string, ...args: unknown[]) => { if (win && !win.isDestroyed() && ready) win.webContents.send(channel, ...args); };

/** Steps' progress, for the window's run log. */
export function modRunEvent(e: ModRunEvent) { send('mods:run-event', e); }

// Questions while a mod runs from this window (Yes/No steps, script approval) appear in the window.
const confirms = new Map<string, (yes: boolean) => void>();
export function askModsWindow(title: string, detail: string): Promise<boolean> {
  if (!win || win.isDestroyed()) return Promise.resolve(false);
  const id = randomUUID();
  return new Promise((resolve) => {
    confirms.set(id, (yes) => { confirms.delete(id); resolve(yes); });
    send('mods:confirm', { id, title, detail });
    if (!win?.isFocused()) win?.flashFrame(true);
    setTimeout(() => confirms.get(id)?.(false), 180_000);
  });
}

export function viewOf(m: Mod): ModView {
  return {
    mod: m,
    triggers: m.triggers.map(describeTrigger),
    needs: needsText(needsOf(m)),
    scripts: !!scriptHash(m),
    approved: scriptsApproved(m),
    hotkeyProblem: m.enabled ? hotkeyProblem(m.id) : null,
  };
}

/** Open (or focus) the Mods window: on a mod (show), or on a mod's run form (run). */
export function openMods(what: { show?: string; run?: string } = {}) {
  if (what.show || what.run) pending = what;
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (ready && pending) { send('mods:show', pending); pending = null; }
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1180, area.width - 60), h = Math.min(820, area.height - 60);
  ready = false;
  win = new BrowserWindow({
    width: w, height: h, minWidth: 760, minHeight: 480,
    x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2),
    frame: false, show: false, backgroundColor: '#061113', title: 'Ava · Mods',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'dist', 'preload', 'mods-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(ROOT, 'ui', 'mods.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.on('focus', () => win?.flashFrame(false));
  win.webContents.on('did-finish-load', () => { ready = true; if (pending) { send('mods:show', pending); pending = null; } });
  win.on('closed', () => { win = null; ready = false; for (const c of [...confirms.values()]) c(false); });
}

export interface ModsWindowDeps {
  run(id: string, inputs: Record<string, string>, confirm: (t: string, d: string) => Promise<boolean>): Promise<string>;
  stop(): void;
  running(): string | null;
  ask(text: string, full: string): void;
  tools(): string[];
}

export function setupMods(deps: ModsWindowDeps) {
  const fromWin = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!win && e.sender === win.webContents;
  const guard = <A extends unknown[], R>(fn: (...a: A) => R) => (e: Electron.IpcMainInvokeEvent, ...a: A): R => { if (!fromWin(e)) throw new Error('not allowed'); return fn(...a); };
  const unknownTools = (m: Mod) => needsOf(m).tools.filter((t) => !deps.tools().includes(t));

  ipcMain.handle('mods:list', guard(() => listMods().map(viewOf)));
  ipcMain.handle('mods:save', guard((raw: unknown) => {
    const r = saveMod(raw);
    if (typeof r === 'string') return { ok: false, error: r };
    return { ok: true, view: viewOf(r) };
  }));
  ipcMain.handle('mods:check', guard((raw: unknown) => {
    const o = (raw && typeof raw === 'object' ? raw : {}) as { id?: unknown };
    const m = cleanMod(raw, typeof o.id === 'string' ? o.id : undefined);
    if (typeof m === 'string') return { ok: false, error: m };
    const bad = unknownTools(m);
    if (bad.length) return { ok: false, error: `Ava has no tool called ${bad.join(', ')}.` };
    return { ok: true, lines: dryRun(m), needs: needsText(needsOf(m)) };
  }));
  ipcMain.handle('mods:remove', guard((id: unknown) => { deleteMod(String(id)); }));
  ipcMain.handle('mods:enable', guard((id: unknown, on: unknown) => { setModEnabled(String(id), !!on); }));
  ipcMain.handle('mods:run', guard(async (id: unknown, inputs: unknown) => {
    const m = getMod(String(id));
    if (!m) return 'That mod is gone.';
    const vals: Record<string, string> = {};
    if (inputs && typeof inputs === 'object') for (const [k, v] of Object.entries(inputs)) vals[k] = String(v ?? '').slice(0, 20_000);
    return deps.run(m.id, vals, askModsWindow);
  }));
  ipcMain.handle('mods:stop', guard(() => deps.stop()));
  ipcMain.handle('mods:import', guard(async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import a mod', filters: [{ name: 'Ava mod', extensions: ['avamod', 'json'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    let text = '';
    try { if (fs.statSync(r.filePaths[0]).size > 1_000_000) return { ok: false, error: 'That file is too big to be a mod.' }; text = fs.readFileSync(r.filePaths[0], 'utf8'); } catch { return { ok: false, error: "Couldn't read that file." }; }
    const m = importMod(text);
    if (typeof m === 'string') return { ok: false, error: m };
    return { ok: true, view: viewOf(m) };
  }));
  ipcMain.handle('mods:export', guard(async (id: unknown) => {
    const m = getMod(String(id));
    if (!m) return { ok: false, error: 'That mod is gone.' };
    const safe = m.name.replace(/[^\p{L}\p{N} _.-]+/gu, '').trim() || 'mod';
    const r = await dialog.showSaveDialog(win!, { title: 'Export mod', defaultPath: `${safe}.avamod`, filters: [{ name: 'Ava mod', extensions: ['avamod'] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    try { fs.writeFileSync(r.filePath, exportMod(m)); return { ok: true }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }));
  ipcMain.handle('mods:ask', guard((text: unknown) => {
    const t = String(text ?? '').trim().slice(0, 4000);
    if (!t) return;
    deps.ask(`Make a mod: ${t}`, `Make me a mod with the mod tool (action write, open: true): ${t}\nPick sensible triggers, inputs and steps from what I said; ask me only if something essential is missing. Prefer Ava's own tools and visible-text clicks over scripts.`);
  }));
  ipcMain.handle('mods:tools', guard(() => deps.tools()));
  ipcMain.handle('mods:info', guard(() => ({ mac: isMac, running: deps.running(), control: !!getSettings().allowControl })));
  ipcMain.on('mods:confirmed', (e, id: unknown, yes: unknown) => { if (fromWin(e)) confirms.get(String(id))?.(!!yes); });
  ipcMain.on('mods:close', (e) => { if (fromWin(e)) win?.close(); });
  ipcMain.on('mods:min', (e) => { if (fromWin(e)) win?.minimize(); });
  ipcMain.on('mods:max', (e) => { if (fromWin(e)) { if (win?.isMaximized()) win.unmaximize(); else win?.maximize(); } });

  let timer: NodeJS.Timeout | null = null;
  onModsChange(() => { timer ??= setTimeout(() => { timer = null; send('mods:changed'); }, 120); });
}

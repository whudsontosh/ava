// The Workspace window: maths working-out you watch happen. Pages on the left, step cards in the middle (each comes
// from the one before; branches show as indents), the graph and sliders on the right, and an ask box at the bottom
// with its own conversation with Claude. Claude also reaches it from the cursor prompt, voice or the phone, through
// the workspace_ tools.
import { BrowserWindow, ipcMain, screen, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ChatEvent } from '../shared/api';
import { Agent, type Screenshot } from './agent';
import { sdkServers } from './mcp';
import { avaTools, makeAllowMcp, shotOfDisplay, systemPromptText, toolContext } from './overlay';
import { getSettings } from './settings';
import {
  createWorkspace, currentWorkspace, deleteWorkspace, describeWorkspace, getWorkspace, listWorkspaces, onWorkspaceChange, removeStep,
  renameWorkspace, setCurrent, setSliders, updateGraph,
} from './workspaces';

const ROOT = path.join(__dirname, '..', '..');
let win: BrowserWindow | null = null;
let ready = false;
let pendingShow: string | null = null;
const send = (channel: string, ...args: unknown[]) => { if (win && !win.isDestroyed() && ready) win.webContents.send(channel, ...args); };

/** Open (or bring up) the Workspace on a page. Doesn't steal focus if it's already showing. */
export function openWorkspace(id?: string) {
  if (id) { setCurrent(id); pendingShow = id; }
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    if (ready && pendingShow) { send('ws:show', pendingShow); pendingShow = null; }
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1400, area.width - 40), h = Math.min(900, area.height - 40);
  ready = false;
  win = new BrowserWindow({
    width: w, height: h, minWidth: 760, minHeight: 480,
    x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2),
    frame: false, show: false, backgroundColor: '#061113', title: 'Ava · Workspace',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'dist', 'preload', 'workspace-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(ROOT, 'ui', 'workspace.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.webContents.on('did-finish-load', () => { ready = true; send('ws:show', pendingShow ?? currentWorkspace().id); pendingShow = null; });
  win.on('closed', () => { win = null; ready = false; for (const c of [...confirms.values()]) c(false); agent?.clear(); agent = null; allowed.clear(); });
}

// ---- the ask box's conversation ------------------------------------------------------------------------------------
const confirms = new Map<string, (yes: boolean) => void>();
function askWindow(title: string, detail: string): Promise<boolean> {
  if (!win || win.isDestroyed()) return Promise.resolve(false);
  const id = randomUUID();
  return new Promise((resolve) => {
    confirms.set(id, (yes) => { confirms.delete(id); resolve(yes); });
    send('ws:confirm', { id, title, detail });
    setTimeout(() => confirms.get(id)?.(false), 180_000);
  });
}
const allowed = new Set<string>();
let stopped = false;
let agent: Agent | null = null;

const WORKSPACE_RULES = [
  "Right now the user is in Ava's Workspace window: a page of maths working-out they watch. Do the work IN the workspace with the workspace_ tools, one step per card, so they can follow it: put the question in (workspace_put), let the engine do every step it can (workspace_do), and put steps it can't do (integration by parts, substitutions, clever rearrangements) with workspace_put plus after and relation so they get checked. Give each step a short plain-words why.",
  'Graph things when it helps understanding (workspace_graph): the function, its derivative, a tangent, the area of an integral, roots and turning points as points, and sliders for letters like a, b, k.',
  'Your text reply is shown in a small strip under the cards: one or two sentences (the answer in words, or what to try next). Don\'t repeat the maths there.',
  'If a step comes back ✗ looks wrong, rethink it and put a corrected step; never leave a wrong step as the answer.',
  'If they say "the equation on screen" or "this question", a screenshot of their other screen is attached when they turned on SCREEN; otherwise ask them to turn it on (the 📷 button by the ask box) or to type it.',
].join(' ');

function wsAgent(): Agent {
  if (agent) return agent;
  const base = toolContext();
  const out = (e: ChatEvent) => send('ws:chat', e);
  agent = new Agent(out, {
    system: () => `${systemPromptText()}\n\n${WORKSPACE_RULES}`,
    builtinTools: () => (getSettings().webSearch ? ['WebSearch', 'WebFetch'] : []),
    tools: avaTools(out, { ...base, confirm: askWindow, stopped: () => stopped || base.stopped(), allowedApps: allowed, status: (t) => { base.status(t); send('ws:status', t); } }),
    mcpServers: sdkServers,
    allowMcp: makeAllowMcp(askWindow, allowed),
  });
  return agent;
}

/** A screenshot of the screen the question is on: another monitor than the Workspace's, or this one with the
 *  Workspace hidden for a moment. */
async function questionShot(): Promise<Screenshot | null> {
  if (!win) return null;
  const mine = screen.getDisplayMatching(win.getBounds());
  const others = screen.getAllDisplays().filter((d) => d.id !== mine.id);
  if (others.length) {
    const cursor = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const target = others.find((d) => d.id === cursor.id) ?? others.find((d) => d.id === screen.getPrimaryDisplay().id) ?? others[0];
    return shotOfDisplay(target, 'Their other screen (where the question probably is)');
  }
  const wasFocused = win.isFocused();
  win.hide();
  await new Promise((r) => setTimeout(r, 280));
  try { return await shotOfDisplay(mine, 'Their screen, with the Workspace hidden'); } finally { win?.showInactive(); if (wasFocused) win?.focus(); }
}

export function setupWorkspace() {
  const fromWin = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!win && e.sender === win.webContents;
  const guard = <A extends unknown[], R>(fn: (...a: A) => R) => (e: Electron.IpcMainInvokeEvent, ...a: A): R => { if (!fromWin(e)) throw new Error('not allowed'); return fn(...a); };

  ipcMain.handle('ws:list', guard(() => listWorkspaces()));
  ipcMain.handle('ws:get', guard((id: unknown) => getWorkspace(id)));
  ipcMain.handle('ws:current', guard(() => currentWorkspace()));
  ipcMain.handle('ws:open', guard((id: unknown) => { const w = getWorkspace(id); if (w) setCurrent(w.id); return w; }));
  ipcMain.handle('ws:create', guard((title: unknown) => createWorkspace(String(title ?? ''))));
  ipcMain.handle('ws:rename', guard((id: unknown, title: unknown) => renameWorkspace(id, title)));
  ipcMain.handle('ws:remove', guard((id: unknown) => { deleteWorkspace(id); return currentWorkspace(); }));
  ipcMain.handle('ws:removeStep', guard((id: unknown, step: unknown) => { const w = getWorkspace(id); if (w) removeStep(w, String(step)); return getWorkspace(id); }));
  ipcMain.handle('ws:slider', guard((id: unknown, name: unknown, value: unknown) => { const w = getWorkspace(id); if (w && Number.isFinite(Number(value))) setSliders(w, [{ name: String(name), value: Number(value) }]); }));
  ipcMain.handle('ws:view', guard((id: unknown, x: unknown, y: unknown) => {
    const w = getWorkspace(id);
    const ok = (r: unknown): r is [number, number] => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite) && r[1] > r[0];
    if (w && ok(x)) updateGraph(w, { x, y: ok(y) ? y : null });
  }));
  ipcMain.handle('ws:ask', guard(async (text: unknown, withScreen: unknown) => {
    const t = String(text ?? '').trim().slice(0, 20_000);
    if (!t) return { error: 'Type a question first.' };
    stopped = false;
    const w = currentWorkspace();
    const shot = withScreen ? await questionShot() : null;
    if (withScreen && !shot) send('ws:status', null);
    const context = `(The Workspace now:\n${describeWorkspace(w)})\n\n`;
    return wsAgent().send(`${context}${t}`, shot ?? undefined);
  }));
  ipcMain.handle('ws:stop', guard(() => { stopped = true; agent?.stop(); }));
  ipcMain.on('ws:confirmed', (e, id: unknown, yes: unknown) => { if (fromWin(e)) confirms.get(String(id))?.(!!yes); });
  ipcMain.on('ws:close', (e) => { if (fromWin(e)) win?.close(); });
  ipcMain.on('ws:min', (e) => { if (fromWin(e)) win?.minimize(); });
  ipcMain.on('ws:max', (e) => { if (fromWin(e)) { if (win?.isMaximized()) win.unmaximize(); else win?.maximize(); } });

  let timer: NodeJS.Timeout | null = null;
  const dirty = new Set<string>();
  onWorkspaceChange((id) => {
    dirty.add(id);
    timer ??= setTimeout(() => { timer = null; for (const d of dirty) send('ws:changed', d); dirty.clear(); }, 60);
  });
}

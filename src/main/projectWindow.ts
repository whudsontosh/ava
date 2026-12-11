// The Projects window: your projects and their chats on the left, the open chat in the middle, and the project's
// context (instructions, pinned notes, files, memory) on the right.
import { BrowserWindow, ipcMain, screen, shell } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ChatEvent } from '../shared/api';
import { avaTools, makeAllowMcp, systemPromptText, toolContext } from './overlay';
import { ProjectChat } from './projectChat';
import {
  addProjectFile, createProject, createThread, deleteProject, deleteThread, forgetProjectFact, getProject, getThread, latestThread,
  listProjects, onProjectsChange, projectSummary, removeProjectFile, threadMessages, updateProject, updateThread,
} from './projects';

const ROOT = path.join(__dirname, '..', '..');
let win: BrowserWindow | null = null;
let ready = false;
let pendingShow: { project: string; thread?: string } | null = null;

const send = (channel: string, ...args: unknown[]) => { if (win && !win.isDestroyed() && ready) win.webContents.send(channel, ...args); };

// Questions Ava asks while working in this window (allow an app or a connection) appear in the chat.
const confirms = new Map<string, (yes: boolean) => void>();
function askWindow(title: string, detail: string): Promise<boolean> {
  if (!win || win.isDestroyed()) return Promise.resolve(false);
  const id = randomUUID();
  return new Promise((resolve) => {
    confirms.set(id, (yes) => { confirms.delete(id); resolve(yes); });
    send('projects:confirm', { id, title, detail });
    if (win?.isMinimized()) win.flashFrame(true);
    setTimeout(() => confirms.get(id)?.(false), 180_000);
  });
}

const allowed = new Set<string>();
let stopped = false;
let chat: ProjectChat | null = null;
function windowChat(): ProjectChat {
  if (chat) return chat;
  const base = toolContext();
  chat = new ProjectChat({
    out: (e: ChatEvent) => send('projects:chat', e),
    system: () => `${systemPromptText()}\n\nRight now the user is in Ava's Projects window on their PC, a full-size window, so the overlay rules about short answers don't apply here; visuals you draw appear in the chat.`,
    tools: avaTools,
    ctx: { ...base, confirm: askWindow, stopped: () => stopped || base.stopped(), allowedApps: allowed, status: (t) => { base.status(t); send('projects:status', t); } },
    allowMcp: makeAllowMcp(askWindow, allowed),
    from: 'pc',
  });
  return chat;
}

/** Open (or focus) the Projects window, optionally on one project or chat. */
export function openProjects(project?: string, thread?: string) {
  if (project) pendingShow = { project, thread };
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (ready && pendingShow) { send('projects:show', pendingShow); pendingShow = null; }
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1320, area.width - 60), h = Math.min(860, area.height - 60);
  ready = false;
  win = new BrowserWindow({
    width: w, height: h, minWidth: 720, minHeight: 460,
    x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2),
    frame: false, show: false, backgroundColor: '#061113', title: 'Ava · Projects',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'dist', 'preload', 'projects-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(ROOT, 'ui', 'projects.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.on('focus', () => win?.flashFrame(false));
  win.webContents.on('did-finish-load', () => {
    ready = true;
    if (pendingShow) { send('projects:show', pendingShow); pendingShow = null; }
  });
  win.on('closed', () => {
    win = null; ready = false;
    for (const c of [...confirms.values()]) c(false);
    // The chat's Claude Code session ends with the window; it's saved, so it resumes next time.
    chat?.release();
    allowed.clear();
  });
}

export function setupProjects() {
  const fromWin = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!win && e.sender === win.webContents;
  const guard = <A extends unknown[], R>(fn: (...a: A) => R) => (e: Electron.IpcMainInvokeEvent, ...a: A): R => { if (!fromWin(e)) throw new Error('not allowed'); return fn(...a); };
  const info = (id: unknown) => { const p = getProject(id); return p ? projectSummary(p) : null; };

  ipcMain.handle('projects:list', guard(() => listProjects().map(projectSummary)));
  ipcMain.handle('projects:get', guard((id: unknown) => info(id)));
  ipcMain.handle('projects:create', guard((name: unknown) => { const p = createProject(name); createThread(p.id); return info(p.id); }));
  ipcMain.handle('projects:update', guard((id: unknown, patch: Record<string, unknown>) => { updateProject(id, patch ?? {}); return info(id); }));
  ipcMain.handle('projects:remove', guard((id: unknown) => {
    if (chat && chat.projectId === id) chat.release();
    return deleteProject(id);
  }));
  ipcMain.handle('projects:forget', guard((id: unknown, factId: unknown) => { forgetProjectFact(id, factId); return info(id); }));
  ipcMain.handle('projects:addFile', guard((id: unknown, name: unknown, text: unknown) => {
    const r = addProjectFile(id, name, text);
    return typeof r === 'string' ? { error: r } : { name: r.name, project: info(id) };
  }));
  ipcMain.handle('projects:removeFile', guard((id: unknown, name: unknown) => { removeProjectFile(id, name); return info(id); }));
  ipcMain.handle('projects:newThread', guard((id: unknown) => createThread(id)?.id ?? null));
  ipcMain.handle('projects:renameThread', guard((id: unknown, tid: unknown, title: unknown) => { updateThread(id, tid, { title: String(title ?? '') }); return info(id); }));
  ipcMain.handle('projects:removeThread', guard((id: unknown, tid: unknown) => {
    if (chat && chat.threadId === tid) chat.release();
    deleteThread(id, tid);
    return info(id);
  }));
  ipcMain.handle('projects:messages', guard((id: unknown, tid: unknown) => threadMessages(id, tid)));
  ipcMain.handle('projects:latestThread', guard((id: unknown) => latestThread(id)?.id ?? null));
  ipcMain.handle('projects:open', guard((id: unknown, tid: unknown) => {
    if (!getThread(id, tid)) return false;
    windowChat().open(String(id), String(tid));
    allowed.clear();
    return true;
  }));
  ipcMain.handle('projects:ask', guard(async (text: unknown) => {
    const t = String(text ?? '').trim().slice(0, 50_000);
    if (!t) return { error: 'Type a question first.' };
    stopped = false;
    return windowChat().send(t);
  }));
  ipcMain.handle('projects:stop', guard(() => { stopped = true; chat?.stop(); }));
  ipcMain.on('projects:confirmed', (e, id: unknown, yes: unknown) => { if (fromWin(e)) confirms.get(String(id))?.(!!yes); });
  ipcMain.on('projects:close', (e) => { if (fromWin(e)) win?.close(); });
  ipcMain.on('projects:min', (e) => { if (fromWin(e)) win?.minimize(); });
  ipcMain.on('projects:max', (e) => { if (fromWin(e)) { if (win?.isMaximized()) win.unmaximize(); else win?.maximize(); } });

  // Changes made elsewhere (Claude's tools, the phone) show up live.
  let timer: NodeJS.Timeout | null = null;
  const dirty = new Set<string>();
  onProjectsChange((id) => {
    dirty.add(id);
    timer ??= setTimeout(() => { timer = null; for (const d of dirty) send('projects:changed', d); dirty.clear(); }, 120);
  });
}

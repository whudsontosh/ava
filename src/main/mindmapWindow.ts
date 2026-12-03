// The Mind Maps window: a normal (framed by our own title bar) window you can keep open beside your work.
import { BrowserWindow, ipcMain, screen, shell } from 'electron';
import path from 'node:path';
import type { MindNode } from '../shared/api';
import { createMap, deleteMap, getMap, listMaps, onMapsChanged, saveMap } from './mindmaps';

const ROOT = path.join(__dirname, '..', '..');
let win: BrowserWindow | null = null;
let pendingShow: string | null = null;
let ready = false;

/** Open (or focus) the Mind Maps window, optionally on one map. */
export function openMindmaps(id?: string) {
  if (id) pendingShow = id;
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
    if (ready && id) { win.webContents.send('maps:show', id); pendingShow = null; }
    return;
  }
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(1180, area.width - 80), h = Math.min(760, area.height - 80);
  ready = false;
  win = new BrowserWindow({
    width: w, height: h, minWidth: 640, minHeight: 420,
    x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + (area.height - h) / 2),
    frame: false, show: false, backgroundColor: '#04080b', title: 'Ghostline · Mind maps',
    icon: path.join(ROOT, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(ROOT, 'dist', 'preload', 'mindmap-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(ROOT, 'ui', 'mindmap.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith('https://')) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  win.webContents.on('did-finish-load', () => {
    ready = true;
    if (pendingShow) { win?.webContents.send('maps:show', pendingShow); pendingShow = null; }
  });
  win.on('closed', () => { win = null; ready = false; });
}

let expandHandler: ((mapId: string, nodeId: string) => void) | null = null;
/** What "Expand with Claude" does (set by the overlay, which owns the conversation). */
export function onExpand(fn: (mapId: string, nodeId: string) => void) { expandHandler = fn; }

export function setupMindmaps() {
  const fromWin = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!win && e.sender === win.webContents;
  ipcMain.handle('maps:list', (e) => (fromWin(e) ? listMaps() : []));
  ipcMain.handle('maps:get', (e, id: unknown) => (fromWin(e) ? getMap(String(id)) : null));
  ipcMain.handle('maps:save', (e, m: { id: string; root: MindNode }) => {
    if (!fromWin(e)) throw new Error('not allowed');
    return saveMap({ id: String(m?.id ?? ''), root: m?.root }, 'window');
  });
  ipcMain.handle('maps:create', (e, title: unknown) => { if (!fromWin(e)) throw new Error('not allowed'); return createMap(String(title ?? 'New map')); });
  ipcMain.handle('maps:remove', (e, id: unknown) => { if (fromWin(e)) deleteMap(String(id)); });
  ipcMain.on('maps:expand', (e, mapId: unknown, nodeId: unknown) => { if (fromWin(e)) expandHandler?.(String(mapId), String(nodeId)); });
  ipcMain.on('maps:close', (e) => { if (fromWin(e)) win?.close(); });
  ipcMain.on('maps:min', (e) => { if (fromWin(e)) win?.minimize(); });
  ipcMain.on('maps:max', (e) => { if (fromWin(e)) { if (win?.isMaximized()) win.unmaximize(); else win?.maximize(); } });
  // Claude's edits show up live.
  onMapsChanged((id, source) => { if (source === 'claude' && win && !win.isDestroyed()) win.webContents.send('maps:changed', id); });
}

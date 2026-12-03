// Ghostline's app process. Like Roamies, it's a small button in the tray next to the clock (no taskbar button):
// click it for the panel (account, memory, settings). Everything else happens at the cursor:
//   tap Ctrl+Shift      ask at the cursor          Ctrl+Shift+A   ask about an area
//   hold Ctrl+Alt       talk                       Ctrl+Alt+S     hide / show what's drawn
//   Ctrl+Alt+Space      open the panel             Esc            stop / clear
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron';
import path from 'node:path';
import type { AppInfo, AuthStatus, PanelSettings } from '../shared/api';
import { claudeBinary, claudeLogin, claudeLogout, onClaudeAuthChange, refreshClaudeAuth } from './claudecode';
import { forget, listMemory, onMemoryChange } from './memory';
import { askFromPanel, openAreaSelect, openAtCursor, overlayAgent, setupOverlay, toggleVisible, voiceCancel, voiceStart, voiceStop } from './overlay';
import { clearApiKey, keyStatus, saveApiKey } from './secrets';
import { currentModel, getSettings, updateSettings } from './settings';
import { watchKeys } from './tap';
import { checkNow, installNow, onUpdateChange, startUpdater, updateState } from './updater';
import { available as win32Available } from './win32';
import { promoteTrayIcon } from './wintray';

const DEV = process.argv.includes('--dev');
const ROOT = path.join(__dirname, '..', '..'); // project root: dist/main → ../..
const asset = (name: string) => path.join(ROOT, 'assets', name);

const W = 372;
const H = 560;
const MARGIN = 10;

let tray: Tray | null = null;
let panel: BrowserWindow | null = null;
let lastHidden = 0;
let stopKeys: (() => void) | null = null;

// One copy only: launching it again just opens the panel.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showPanel());
  app.whenReady().then(start);
}

// It lives in the tray: closing windows never quits the app.
app.on('window-all-closed', () => {});
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopKeys?.(); });

function start() {
  app.setAppUserModelId('com.ghostline.app');
  console.log(`[ghostline] v${app.getVersion()} · Claude Code: ${claudeBinary() ?? 'MISSING'}`);
  void refreshClaudeAuth(); // in the background; nothing waits on it
  createPanel();
  createTray();
  setupOverlay({ openPanel: () => showPanel() });
  registerShortcuts();
  startKeys();
  wireIpc();
  startUpdater();
  onUpdateChange(() => rebuildTrayMenu());
  onClaudeAuthChange(() => panel?.webContents.send('auth:changed'));
  onMemoryChange(() => panel?.webContents.send('memory:changed'));

  if (!getSettings().trayPromoted) promoteTrayIcon(() => updateSettings({ trayPromoted: true }));
  if (!getSettings().welcomed) {
    new Notification({
      title: 'Ghostline is online',
      body: 'Tap Ctrl+Shift anywhere to ask at your cursor. The Ghostline button next to the clock has your settings.',
      icon: asset('icon.png'),
    }).show();
    updateSettings({ welcomed: true });
    setTimeout(() => showPanel(), 600);
  }
  // Dev aids: `electron . --test-overlay` / `--test-panel` open them right away.
  if (process.argv.includes('--test-overlay')) setTimeout(() => void openAtCursor(), 1500);
  if (process.argv.includes('--test-panel')) setTimeout(() => showPanel(), 1500);
}

// ---- the panel -------------------------------------------------------------------------------------------------

function createPanel() {
  panel = new BrowserWindow({
    width: W,
    height: H,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    backgroundColor: '#00000000',
    icon: asset('icon.png'),
    webPreferences: {
      preload: path.join(ROOT, 'dist', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  panel.loadFile(path.join(ROOT, 'ui', 'panel.html'));
  panel.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  panel.webContents.on('will-navigate', (e) => e.preventDefault());
  panel.on('blur', () => { if (!DEV && !panel?.webContents.isDevToolsOpened()) hidePanel(); });
  if (DEV) panel.webContents.openDevTools({ mode: 'detach' });
}

/** Put the panel right above (or beside) the tray button, wherever the taskbar is. */
function positionPanel() {
  if (!panel) return;
  const tb = tray?.getBounds();
  const at = tb && tb.width ? { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 } : screen.getCursorScreenPoint();
  const { bounds: b, workArea: w } = screen.getDisplayNearestPoint(at);
  let x: number, y: number;
  if (w.y > b.y) { x = at.x - W / 2; y = w.y + MARGIN; }                                         // taskbar on top
  else if (w.x > b.x) { x = w.x + MARGIN; y = at.y - H / 2; }                                    // left
  else if (w.width < b.width) { x = w.x + w.width - W - MARGIN; y = at.y - H / 2; }              // right
  else { x = at.x - W / 2; y = w.y + w.height - H - MARGIN; }                                    // bottom (usual)
  x = Math.max(w.x + MARGIN, Math.min(w.x + w.width - W - MARGIN, x));
  y = Math.max(w.y + MARGIN, Math.min(w.y + w.height - H - MARGIN, y));
  panel.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H });
}

function showPanel() {
  if (!panel) createPanel();
  positionPanel();
  panel!.show();
  panel!.focus();
  panel!.webContents.send('panel:shown');
}

function hidePanel() {
  if (!panel?.isVisible()) return;
  panel.hide();
  lastHidden = Date.now();
}

function togglePanel() {
  // Clicking the tray button blurs the panel first (which hides it); don't immediately re-open it.
  if (panel?.isVisible()) hidePanel();
  else if (Date.now() - lastHidden > 250) showPanel();
}

// ---- tray ------------------------------------------------------------------------------------------------------

function createTray() {
  tray = new Tray(nativeImage.createFromPath(asset('tray.png')));
  tray.setToolTip('Ghostline · tap Ctrl+Shift to ask');
  tray.on('click', () => togglePanel());
  rebuildTrayMenu();
}

function rebuildTrayMenu() {
  const u = updateState();
  const updateItem: Electron.MenuItemConstructorOptions =
    u.status === 'ready' ? { label: `Restart to update (v${u.version})`, click: () => installNow() }
    : u.status === 'downloading' ? { label: `Downloading update… ${u.percent ?? 0}%`, enabled: false }
    : u.status === 'checking' ? { label: 'Checking for updates…', enabled: false }
    : u.status === 'disabled' ? { label: `Version ${app.getVersion()}`, enabled: false }
    : { label: `Check for updates  (v${app.getVersion()})`, click: () => void checkNow() };
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Ghostline', click: () => showPanel() },
    { label: 'Ask at cursor  (tap Ctrl+Shift)', click: () => void openAtCursor() },
    { label: 'Ask about an area  (Ctrl+Shift+A)', click: () => void openAreaSelect() },
    { type: 'separator' },
    updateItem,
    { label: 'Open data folder', click: () => void shell.openPath(app.getPath('userData')) },
    { type: 'separator' },
    { label: 'Quit Ghostline', click: () => app.quit() },
  ]));
}

// ---- keys ------------------------------------------------------------------------------------------------------

const TAP_FALLBACK = 'Control+Shift+Space';

function registerShortcuts() {
  const reg = (accel: string, fn: () => void, what: string) => {
    if (!globalShortcut.register(accel, fn)) console.warn(`[ghostline] couldn't claim ${accel} (${what}); another app may use it`);
  };
  reg('Control+Shift+A', () => void openAreaSelect(), 'ask about an area');
  reg('Control+Alt+S', () => toggleVisible(), 'hide/show');
  reg(getSettings().hotkey, () => togglePanel(), 'panel');
}

/** The Ctrl+Shift tap and the Ctrl+Alt hold (polled; see tap.ts). Off Windows: Ctrl+Shift+Space instead of the tap. */
function startKeys() {
  stopKeys?.();
  stopKeys = null;
  if (globalShortcut.isRegistered(TAP_FALLBACK)) globalShortcut.unregister(TAP_FALLBACK);
  const s = getSettings();
  if (win32Available()) {
    stopKeys = watchKeys({
      tap: s.tapToAsk ? () => void openAtCursor() : undefined,
      holdStart: s.holdToTalk ? () => void voiceStart() : undefined,
      holdStop: () => voiceStop(),
      holdCancel: () => voiceCancel(),
    });
  } else if (s.tapToAsk) {
    globalShortcut.register(TAP_FALLBACK, () => void openAtCursor());
  }
}

// ---- IPC -------------------------------------------------------------------------------------------------------

function panelSettings(): PanelSettings {
  const s = getSettings();
  return {
    speed: s.speed, speak: s.speak, voice: s.voice, holdToTalk: s.holdToTalk, tapToAsk: s.tapToAsk,
    screenContext: s.screenContext, allowOpen: s.allowOpen, openAtLogin: app.getLoginItemSettings().openAtLogin,
  };
}

async function authStatus(): Promise<AuthStatus> {
  const mode = getSettings().authMode;
  const [claude, key] = await Promise.all([refreshClaudeAuth(), keyStatus()]);
  return { mode, claude, key, ready: mode === 'apikey' ? key.hasKey : claude.loggedIn };
}

/** The account or model changed: restart the conversation so the next answer uses it. */
function restartAgent() {
  overlayAgent.clear();
  overlayAgent.warm();
  panel?.webContents.send('auth:changed');
}

function wireIpc() {
  ipcMain.handle('app:info', (): AppInfo => ({ version: app.getVersion(), model: currentModel(), tapAvailable: win32Available() }));
  ipcMain.handle('auth:status', () => authStatus());
  ipcMain.handle('auth:signin', async () => {
    const ok = await claudeLogin();
    restartAgent();
    return ok ? { ok } : { ok, error: "Didn't finish signing in. Try again, or use an API key." };
  });
  ipcMain.handle('auth:signout', async () => { await claudeLogout(); restartAgent(); });
  ipcMain.handle('auth:mode', (_e, mode: unknown) => {
    updateSettings({ authMode: mode === 'apikey' ? 'apikey' : 'claude' });
    restartAgent();
  });
  ipcMain.handle('key:set', async (_e, key: unknown) => {
    const r = await saveApiKey(String(key ?? ''));
    if (r.ok) { updateSettings({ authMode: 'apikey' }); restartAgent(); }
    return r;
  });
  ipcMain.handle('key:clear', () => { clearApiKey(); restartAgent(); });

  ipcMain.handle('settings:get', () => panelSettings());
  ipcMain.handle('settings:set', (_e, key: unknown, value: unknown) => {
    switch (key) {
      case 'speed':
        if (value === 'fast' || value === 'balanced' || value === 'best') { updateSettings({ speed: value }); restartAgent(); }
        break;
      case 'voice': updateSettings({ voice: String(value ?? '').slice(0, 200) }); break;
      case 'speak': case 'holdToTalk': case 'tapToAsk': case 'screenContext': case 'allowOpen':
        updateSettings({ [key]: !!value });
        if (key === 'holdToTalk' || key === 'tapToAsk') startKeys();
        break;
      case 'openAtLogin':
        // Only the installed copy registers itself (a dev run would register Electron).
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!value });
        break;
    }
    return panelSettings();
  });

  ipcMain.handle('memory:list', () => listMemory());
  ipcMain.handle('memory:forget', (_e, id: unknown) => { forget(String(id ?? '')); });
  ipcMain.on('panel:ask', (_e, text: unknown) => {
    const t = String(text ?? '').trim().slice(0, 5000);
    if (!t) return;
    hidePanel();
    void askFromPanel(t);
  });
  ipcMain.on('panel:area', () => { hidePanel(); setTimeout(() => void openAreaSelect(), 200); });
  ipcMain.handle('update:state', () => updateState());
  ipcMain.handle('update:check', () => checkNow());
  ipcMain.handle('update:install', () => installNow());
  ipcMain.on('panel:hide', () => hidePanel());
  ipcMain.on('app:quit', () => app.quit());
}

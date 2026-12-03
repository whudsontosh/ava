// Ghostline's app process: one tray icon, one global hotkey, one popup window. No taskbar button, like Roamies.
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron';
import path from 'node:path';
import type { AppInfo, AuthStatus, ChatEvent } from '../shared/api';
import { Agent, forgetAuthCheck } from './agent';
import { claudeAuthStatus, claudeBinary, claudeLogin, claudeLogout } from './claudecode';
import { openAtCursor, overlayAgent, setupOverlay } from './overlay';
import { checkNow, installNow, onUpdateChange, startUpdater, updateState } from './updater';
import { clearApiKey, keyStatus, saveApiKey } from './secrets';
import { getSettings, updateSettings } from './settings';
import { CTRL_SHIFT, watchTap } from './tap';
import { available as win32Available } from './win32';
import os from 'node:os';

const DEV = process.argv.includes('--dev');
const ROOT = path.join(__dirname, '..', '..'); // project root: dist/main → ../..
const asset = (name: string) => path.join(ROOT, 'assets', name);

const WIDTH = 440;
const HEIGHT = 640;
const MARGIN = 12;

let tray: Tray | null = null;
let win: BrowserWindow | null = null;
let lastHidden = 0;

// One copy only: launching it again just shows the window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => show());
  app.whenReady().then(start);
}

// It lives in the tray: closing the window never quits the app.
app.on('window-all-closed', () => {});
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopTap?.(); });
// End the Claude Code processes behind both conversations, so none are left running after Ghostline quits.
app.on('before-quit', () => { agent.clear(); overlayAgent.clear(); });

function start() {
  app.setAppUserModelId('com.ghostline.app');
  console.log(`[ghostline] v${app.getVersion()} · Claude Code: ${claudeBinary() ?? 'MISSING'}`);
  createWindow();
  createTray();
  registerHotkey();
  wireIpc();
  setupOverlay({ openPanel: () => show() });
  startTapToAsk();
  startUpdater();
  onUpdateChange(() => rebuildTrayMenu());
  // Dev aid: `electron . --test-overlay` opens the cursor prompt right away.
  if (process.argv.includes('--test-overlay')) setTimeout(() => void openAtCursor(), 1500);

  if (!getSettings().welcomed) {
    // Windows 11 hides new tray icons behind the ^ arrow (Roamies works around this in sidecar/wintray.mjs);
    // for now, just tell the user where to find us and how to summon us.
    new Notification({
      title: 'Ghostline is online',
      body: `Tap Ctrl+Shift anywhere to ask at your cursor. ${pretty(getSettings().hotkey)} opens the chat panel. I live in the tray (check the ^ arrow).`,
      icon: asset('icon.png'),
    }).show();
    updateSettings({ welcomed: true });
    show();
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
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
  win.loadFile(path.join(ROOT, 'ui', 'index.html'));

  // The page can't navigate away or open windows; https links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('blur', () => {
    if (getSettings().hideOnBlur && !DEV && !win?.webContents.isDevToolsOpened()) hide();
  });
  if (DEV) win.webContents.openDevTools({ mode: 'detach' });
}

function createTray() {
  const icon = nativeImage.createFromPath(asset('tray.png'));
  tray = new Tray(icon);
  tray.setToolTip('Ghostline');
  tray.on('click', () => toggle());
  rebuildTrayMenu();
}

function rebuildTrayMenu() {
  const login = app.getLoginItemSettings().openAtLogin;
  const u = updateState();
  const updateItem: Electron.MenuItemConstructorOptions =
    u.status === 'ready' ? { label: `Restart to update (v${u.version})`, click: () => installNow() }
    : u.status === 'downloading' ? { label: `Downloading update… ${u.percent ?? 0}%`, enabled: false }
    : u.status === 'checking' ? { label: 'Checking for updates…', enabled: false }
    : u.status === 'disabled' ? { label: `Version ${app.getVersion()}`, enabled: false }
    : { label: `Check for updates  (v${app.getVersion()})`, click: () => void checkNow() };
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      updateItem,
      { type: 'separator' },
      { label: `Open  (${pretty(getSettings().hotkey)})`, click: () => show() },
      { label: 'Ask at cursor  (tap Ctrl+Shift)', click: () => openAtCursor() },
      { label: 'Clear conversation', click: () => agent.clear() },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: login,
        enabled: app.isPackaged, // only the installed copy should register itself
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked });
          rebuildTrayMenu();
        },
      },
      {
        label: 'Tap Ctrl+Shift to ask',
        type: 'checkbox',
        checked: getSettings().tapToAsk,
        click: (item) => { updateSettings({ tapToAsk: item.checked }); startTapToAsk(); },
      },
      {
        label: 'Hide when I click away',
        type: 'checkbox',
        checked: getSettings().hideOnBlur,
        click: (item) => updateSettings({ hideOnBlur: item.checked }),
      },
      { label: 'Open data folder', click: () => shell.openPath(app.getPath('userData')) },
      { type: 'separator' },
      { label: 'Quit Ghostline', click: () => app.quit() },
    ]),
  );
}

function registerHotkey() {
  const accel = getSettings().hotkey;
  const ok = globalShortcut.register(accel, () => toggle());
  if (!ok) {
    // Another app owns it. Say so instead of failing silently.
    new Notification({ title: 'Ghostline', body: `Couldn't claim ${pretty(accel)}. Another app may be using it. Use the tray icon instead.` }).show();
  }
}

/** Put the window in the corner next to the taskbar, wherever the taskbar is, on the screen in use. */
function position() {
  if (!win) return;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { bounds: b, workArea: w } = display;
  const taskbarLeft = w.x > b.x;
  const taskbarTop = w.y > b.y;
  const x = taskbarLeft ? w.x + MARGIN : w.x + w.width - WIDTH - MARGIN;
  const y = taskbarTop ? w.y + MARGIN : w.y + w.height - HEIGHT - MARGIN;
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: WIDTH, height: HEIGHT });
}

function show() {
  if (!win) return;
  position();
  win.show();
  win.focus();
  win.webContents.send('win:shown');
}

function hide() {
  if (!win?.isVisible()) return;
  win.hide();
  lastHidden = Date.now();
}

function toggle() {
  // Clicking the tray icon blurs the window first (which hides it); don't immediately re-open it.
  if (win?.isVisible()) hide();
  else if (Date.now() - lastHidden > 250) show();
}

const send = (e: ChatEvent) => win?.webContents.send('chat:event', e);
const agent = new Agent(send, { system: chatPrompt });

function chatPrompt(): string {
  const now = new Date().toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
  return [
    `You are Ghostline, a desktop AI companion living in the system tray of ${os.userInfo().username}'s Windows PC. This is the chat panel.`,
    'You are quick, sharp and practical. Answer directly; keep replies short unless asked for depth.',
    'Use Markdown for code (with a language tag), lists and emphasis when it helps.',
    "You can't yet act on the computer (open apps or read files); if asked, say what you would do.",
    `It is now ${now}.`,
  ].join('\n');
}

// Tap Ctrl+Shift → prompt at the cursor. Off Windows (or if the key reader can't load), Ctrl+Shift+Space instead.
let stopTap: (() => void) | null = null;
const FALLBACK = 'Control+Shift+Space';
function startTapToAsk() {
  stopTap?.();
  stopTap = null;
  if (globalShortcut.isRegistered(FALLBACK)) globalShortcut.unregister(FALLBACK);
  if (!getSettings().tapToAsk) return;
  if (win32Available()) stopTap = watchTap(CTRL_SHIFT, () => void openAtCursor());
  else globalShortcut.register(FALLBACK, () => void openAtCursor());
}

function wireIpc() {
  ipcMain.handle('app:info', (): AppInfo => ({ version: app.getVersion(), model: getSettings().model, hotkey: pretty(getSettings().hotkey) }));
  ipcMain.handle('auth:status', () => authStatus());
  ipcMain.handle('auth:signin', async () => {
    const ok = await claudeLogin();
    accountChanged();
    return ok ? { ok } : { ok, error: "Didn't finish signing in. Try again, or use an API key." };
  });
  ipcMain.handle('auth:signout', async () => { await claudeLogout(); accountChanged(); });
  ipcMain.handle('auth:mode', (_e, mode: unknown) => {
    updateSettings({ authMode: mode === 'apikey' ? 'apikey' : 'claude' });
    accountChanged();
  });
  ipcMain.handle('key:set', async (_e, key: unknown) => {
    const r = await saveApiKey(String(key ?? ''));
    if (r.ok) { updateSettings({ authMode: 'apikey' }); accountChanged(); }
    return r;
  });
  ipcMain.handle('key:clear', () => { clearApiKey(); accountChanged(); });
  ipcMain.handle('update:state', () => updateState());
  ipcMain.handle('update:install', () => installNow());
  ipcMain.handle('chat:send', (_e, text: unknown) => {
    const t = String(text ?? '').trim().slice(0, 50_000);
    return agent.send(t);
  });
  ipcMain.handle('chat:stop', () => agent.stop());
  ipcMain.handle('chat:clear', () => agent.clear());
  ipcMain.handle('win:hide', () => hide());
}

async function authStatus(): Promise<AuthStatus> {
  const mode = getSettings().authMode;
  const [claude, key] = await Promise.all([claudeAuthStatus(), keyStatus()]);
  return { mode, claude, key, ready: mode === 'apikey' ? key.hasKey : claude.loggedIn };
}

/** The account changed: restart both conversations so the next answer uses it. */
function accountChanged() {
  forgetAuthCheck();
  agent.clear();
  overlayAgent.clear();
}

/** "Control+Alt+Space" → "Ctrl+Alt+Space" for display. */
function pretty(accel: string) {
  return accel.replace(/Control|CommandOrControl|CmdOrCtrl/g, 'Ctrl');
}

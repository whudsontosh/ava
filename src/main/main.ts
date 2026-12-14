// Ava's app process. Like Roamies, it's a small button in the tray next to the clock (no taskbar button):
// click it for the panel (account, memory, settings). Everything else happens at the cursor:
//   tap Ctrl+Shift      ask at the cursor          Ctrl+Shift+A   ask about an area
//   hold Ctrl+Alt       talk                       Ctrl+Alt+S     hide / show what's drawn
//   Ctrl+Alt+Space      open the panel             Esc            stop / clear
import './migrate-first'; // Ghostline → Ava: must run before any other module touches the data folder
import os from 'node:os';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, Notification, screen, shell, systemPreferences, Tray } from 'electron';
import path from 'node:path';
import { finishRename } from './rename';
import { runSelfTest } from './selftest';
import { openHome, setupHome } from './home';
import { deleteWorkflow, describeStep, listWorkflows, onWorkflowsChange } from './workflows';
import { getMod } from './mods';
import { openMods, setupMods } from './modWindow';
import { setupModTriggers, stopModTriggers } from './modTriggers';
import type { AppInfo, AuthStatus, PanelSettings, PhoneState, ShortcutName, VoiceState } from '../shared/api';
import { claudeBinary, claudeLogin, claudeLogout, onClaudeAuthChange, refreshClaudeAuth } from './claudecode';
import { clearHistory, listHistory, onHistoryChange } from './history';
import { forget, listMemory, onMemoryChange } from './memory';
import { addCalendar, listCalendars, removeCalendar } from './calendar';
import { openMindmaps, setupMindmaps } from './mindmapWindow';
import { openProjects, setupProjects } from './projectWindow';
import { openWorkspace, setupWorkspace } from './workspaceWindow';
import { importFromClaudeDesktop, listServers, openMcpFile, setServerEnabled } from './mcp';
import { askFromPanel, openAreaSelect, openAtCursor, overlayAgent, resetConversation, setupOverlay, showScheduleNow, showCard, openClipboardPrompt, openNotePrompt, runWorkflowFromUi, runModFromUi, runMod, stopMod, modRunning, modToolNames, runBriefingNow, triageInbox, toggleVisible, voiceCancel, voiceStart, voiceStop } from './overlay';
import { setPermissionProblemHandler, warmHands } from './hands';
import { runSmokeIfAsked } from './smoke';
import { isMac, KEYS } from './platform';
import { applyCompanion, setupCompanion } from './companion';
import { clearApiKey, keyStatus, saveApiKey } from './secrets';
import { currentModel, getSettings, updateSettings } from './settings';
import { watchKeys } from './tap';
import { checkNow, installNow, onUpdateChange, startUpdater, updateState } from './updater';
import { available as win32Available } from './win32';
import { promoteTrayIcon } from './wintray';
import QRCode from 'qrcode';
import { connectedPhones, newPairCode, onConnectionsChange, phoneServerUp, serverNonce, startPhoneServer, stopPhoneServer } from './phone';
import { forgetVault, pairVault, vaultStatus } from './vault';
import { cleanUrl, forgetTunnelToken, onTunnelChange, saveTunnelToken, startTunnel, stopTunnel, tunnelState } from './cloudflare';
import { listDevices, notifyPhone, onDevicesChange, openShareFolder, removeDevice, shareDir } from './phonePush';
import { tailscaleFunnel, tailscaleFunnelOff, tailscaleState, tailscaleServe, type TailscaleState } from './tailscale';
import { applyWake, setWakeHandlers, stopWake, wakeAvailable, wakeStateText } from './wake';
import { lastGemini, startTalk, stopTalk } from './talk';
import { cancelStop, liftPcLockSync, onStudyChange, requestStop, runningApps, setStudySettings, startStudy, startStudyClock, studyState } from './study';
import { clearGeminiKey, geminiKey, geminiKeyStatus, saveGeminiKey, testGemini } from './gemini';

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

/** Send to the panel page, unless the window is gone (e.g. while quitting). */
function toPanel(channel: string) {
  if (panel && !panel.isDestroyed()) panel.webContents.send(channel);
}

// One copy only: launching it again just opens the panel.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showPanel());
  app.whenReady().then(start);
}

// It lives in the tray: closing windows never quits the app.
app.on('window-all-closed', () => {});
app.on('will-quit', () => { stopModTriggers(); globalShortcut.unregisterAll(); stopKeys?.(); });

function start() {
  // Kept from the Ghostline days: Windows ties notifications, the installer's upgrade and the start-with-Windows entry to it.
  app.setAppUserModelId('com.ghostline.app');
  // On a Mac Ava lives in the menu bar, with no Dock icon (also set in Info.plist as LSUIElement).
  const smoke = runSmokeIfAsked();
  if (isMac) {
    app.dock?.hide();
    setupMacPermissions();
    // Run from the disk image or Downloads, macOS moves Ava to a hidden temporary place each launch (and permissions
    // don't stick): offer to move it into Applications first.
    if (app.isPackaged && !smoke && !app.isInApplicationsFolder()) {
      const r = dialog.showMessageBoxSync({ type: 'question', buttons: ['Move to Applications', 'Not now'], defaultId: 0, cancelId: 1,
        message: 'Move Ava to your Applications folder?', detail: "Ava works best from Applications: macOS remembers its permissions there, and updates replace it in place." });
      if (r === 0) { try { app.moveToApplicationsFolder(); return; } catch (e) { console.error('[ava] move to Applications failed:', e); } }
    }
  }
  finishRename();
  console.log(`[ava] v${app.getVersion()} · Claude Code: ${claudeBinary() ?? 'MISSING'}`);
  void refreshClaudeAuth(); // in the background; nothing waits on it
  createPanel();
  createTray();
  setupOverlay({ openPanel: () => showPanel() });
  setupMindmaps();
  setupProjects();
  setupWorkspace();
  setupHome({
    ask: (text) => { if (text) void askFromPanel(text); else void openAtCursor(); },
    area: () => void openAreaSelect(),
    talk: () => showCard(`Hold ${KEYS.hold.replace('+', ' + ')}, speak, then let go. Your words appear as a question.`, 'Ava', undefined, false, 'TALK'),
    wake: () => { if (getSettings().wakeWord) void startTalk(); else showPanel(); },
    voice2: () => void startTalk(),
    web: () => void openAtCursor(),
    schedule: () => showScheduleNow(),
    briefing: () => runBriefingNow(),
    email: () => triageInbox(),
    remind: () => void openAtCursor({ text: 'Remind me to ' }),
    note: () => void openNotePrompt(),
    clipboard: () => void openClipboardPrompt(),
    maps: () => openMindmaps(),
    projects: (id) => openProjects(id),
    workspace: () => openWorkspace(),
    storage: () => { if (getSettings().vaultAddress) void shell.openPath(shareDir('From Pi')); else showPanel(); },
    map: (id) => openMindmaps(id),
    apps: () => { if (getSettings().allowControl) void openAtCursor(); else showPanel(); },
    screentext: () => void openAtCursor(),
    workflow: (id) => { if (id) void runWorkflowFromUi(id); },
    workflows: () => openMods(),
    settings: () => showPanel(),
    phone: () => showPanel(),
    sharefolder: () => void openShareFolder(),
  });
  setupCompanion();
  setupMods({
    run: async (id, inputs, confirm) => { const m = getMod(id); return m ? runMod(m, { source: 'window', inputs, confirm }) : 'That mod is gone.'; },
    stop: () => stopMod(),
    running: () => modRunning(),
    ask: (text, full) => void askFromPanel(text, full),
    tools: () => modToolNames(),
  });
  registerShortcuts();
  // Mods' own hotkeys come after Ava's, so Ava's shortcuts always win.
  setupModTriggers((id, source) => void runModFromUi(id, source));
  startKeys();
  wireIpc();
  startUpdater();
  onUpdateChange(() => rebuildTrayMenu());
  onClaudeAuthChange(() => toPanel('auth:changed'));
  onMemoryChange(() => toPanel('memory:changed'));
  onHistoryChange(() => toPanel('history:changed'));
  onWorkflowsChange(() => { toPanel('wf:changed'); rebuildTrayMenu(); });
  onDevicesChange(() => toPanel('phone:changed'));
  onConnectionsChange(() => toPanel('phone:changed'));
  if (getSettings().phoneOn) { startPhoneServer(); if (getSettings().phoneVia === 'cloudflare') void startTunnel(); }
  onTunnelChange(() => toPanel('phone:changed'));
  // "Hey Ava": a conversation starts when the listener hears it.
  setWakeHandlers((e) => void startTalk(e), () => { rebuildTrayMenu(); toPanel('voice:changed'); });
  applyWake();
  app.on('before-quit', () => { stopTalk(); stopWake(); liftPcLockSync(); });
  startStudyClock();
  onStudyChange(() => toPanel('study:changed'));

  if (!getSettings().trayPromoted) promoteTrayIcon(() => updateSettings({ trayPromoted: true }));
  if (!getSettings().welcomed && !smoke) {
    new Notification({
      title: 'Ava is online',
      body: isMac
        ? 'Tap Control+Shift anywhere to ask at your cursor. The Ava icon in the menu bar has your settings.'
        : 'Tap Ctrl+Shift anywhere to ask at your cursor. The Ava button next to the clock has your settings.',
      icon: asset('icon.png'),
    }).show();
    updateSettings({ welcomed: true });
    setTimeout(() => showPanel(), 600);
  }
  // Dev aid: which OS process each window's page runs in (to see who is using CPU).
  if (DEV || process.env.GHOSTLINE_PIDS) setTimeout(() => {
    for (const w of BrowserWindow.getAllWindows()) console.log(`[ava] pid ${w.webContents.getOSProcessId()} → ${w.webContents.getURL().split('/').pop()}`);
  }, 5000);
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
    // Don't paint (or run the rain/smoke animations) while nobody can see the panel.
    paintWhenInitiallyHidden: false,
    webPreferences: {
      preload: path.join(ROOT, 'dist', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // Mac: the panel opens on whichever Space you're on (it hangs from the menu bar icon there).
  if (isMac) panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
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
  if (isMac) {
    // A template image: macOS draws it black or white to match the menu bar.
    const img = nativeImage.createFromPath(asset('trayTemplate.png'));
    img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Ava · tap Control+Shift to ask');
    // On a Mac a tray with a menu opens the menu on every click; Ava wants click = panel, right-click = menu.
    tray.on('click', () => togglePanel());
    tray.on('right-click', () => { if (trayMenu) tray?.popUpContextMenu(trayMenu); });
  } else {
    tray = new Tray(nativeImage.createFromPath(asset('tray.png')));
    tray.setToolTip('Ava · tap Ctrl+Shift to ask');
    tray.on('click', () => togglePanel());
  }
  rebuildTrayMenu();
}
let trayMenu: Menu | null = null;

function rebuildTrayMenu() {
  const u = updateState();
  const updateItem: Electron.MenuItemConstructorOptions =
    u.status === 'ready' ? { label: u.manual ? `Download update (v${u.version})…` : `Restart to update (v${u.version})`, click: () => installNow() }
    : u.status === 'downloading' ? { label: `Downloading update… ${u.percent ?? 0}%`, enabled: false }
    : u.status === 'checking' ? { label: 'Checking for updates…', enabled: false }
    : u.status === 'disabled' ? { label: `Version ${app.getVersion()}`, enabled: false }
    : { label: `Check for updates  (v${app.getVersion()})`, click: () => void checkNow() };
  trayMenu = Menu.buildFromTemplate([
    { label: 'Open Ava', click: () => showPanel() },
    { label: `Ask at cursor  (tap ${KEYS.tap})`, click: () => void openAtCursor() },
    { label: 'Ask about an area  (Ctrl+Shift+A)', click: () => void openAreaSelect() },
    { label: 'My schedule', click: () => showScheduleNow() },
    { label: 'Projects', click: () => openProjects() },
    { label: 'Workspace (maths)', click: () => openWorkspace() },
    { label: 'Mind maps', click: () => openMindmaps() },
    {
      label: 'Mods', submenu: [
        { label: 'Open Mods…', click: () => openMods() },
        ...(listWorkflows().length ? [{ type: 'separator' as const }] : []),
        ...listWorkflows().slice(0, 20).map((m) => ({ label: `${m.icon}  ${m.name}`, click: () => void runModFromUi(m.id, 'button') })),
      ],
    },
    { label: 'Talk to Ava now', click: () => void startTalk() },
    ...(wakeAvailable() && getSettings().wakeWord ? [{
      label: 'Listen for "Hey Ava"', type: 'checkbox' as const, checked: !getSettings().wakeMuted, toolTip: wakeStateText(),
      click: () => { updateSettings({ wakeMuted: !getSettings().wakeMuted }); applyWake(); rebuildTrayMenu(); toPanel('voice:changed'); },
    }] : []),
    { type: 'separator' },
    updateItem,
    { label: 'Open data folder', click: () => void shell.openPath(app.getPath('userData')) },
    ...(isMac ? [{ label: 'Mac permissions…', click: () => openMacPrivacy('Privacy_Accessibility') }] : []),
    { type: 'separator' },
    { label: 'Quit Ava', accelerator: isMac ? 'Command+Q' : undefined, click: () => app.quit() },
  ]);
  if (!isMac) tray?.setContextMenu(trayMenu);
}

// ---- macOS permissions -------------------------------------------------------------------------------------------
// macOS asks once per app for Accessibility (to click and type in other apps), Screen Recording (to see the screen),
// the microphone and speech recognition. The last three pop up by themselves the first time they're used; for
// Accessibility Ava adds itself to the list with macOS's own prompt when "Control apps" is turned on, and opens the
// right Settings page if an action is refused.

const PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?';
function openMacPrivacy(pane: 'Privacy_Accessibility' | 'Privacy_ScreenCapture' | 'Privacy_Microphone' | 'Privacy_SpeechRecognition') {
  void shell.openExternal(PRIVACY + pane);
}

/** Accessibility: true if allowed. prompt shows macOS's own "Ava would like to control this computer" dialog. */
export function macAccessibility(prompt: boolean): boolean {
  if (!isMac) return true;
  try { return systemPreferences.isTrustedAccessibilityClient(prompt); } catch { return false; }
}

let lastPermNudge = 0;
function setupMacPermissions() {
  setPermissionProblemHandler(() => {
    if (Date.now() - lastPermNudge < 10 * 60_000) return;
    lastPermNudge = Date.now();
    macAccessibility(true);
    new Notification({ title: 'Ava needs Accessibility', body: 'To click and type in your apps, turn on Ava in System Settings → Privacy & Security → Accessibility.' }).show();
    openMacPrivacy('Privacy_Accessibility');
  });
  if (getSettings().allowControl) setTimeout(() => { if (!macAccessibility(false)) macAccessibility(true); }, 3000);
}

// ---- keys ------------------------------------------------------------------------------------------------------

const TAP_FALLBACK = 'Control+Shift+Space';

const SHORTCUT_ACTIONS: Record<ShortcutName, () => void> = {
  panel: () => togglePanel(),
  area: () => void openAreaSelect(),
  overlay: () => toggleVisible(),
  clipboard: () => void openClipboardPrompt(),
  note: () => void openNotePrompt(),
};
let claimed: string[] = [];
const currentShortcuts = (): Record<ShortcutName, string> => ({ ...getSettings().shortcuts, panel: getSettings().hotkey });

/** (Re)claim the global shortcuts from settings. Returns the ones another app already had. */
function registerShortcuts(): ShortcutName[] {
  for (const a of claimed) globalShortcut.unregister(a);
  claimed = [];
  const failed: ShortcutName[] = [];
  for (const [name, accel] of Object.entries(currentShortcuts()) as [ShortcutName, string][]) {
    if (!accel) continue;
    try {
      if (globalShortcut.register(accel, SHORTCUT_ACTIONS[name])) claimed.push(accel);
      else { failed.push(name); console.warn(`[ava] couldn't claim ${accel} (${name}); another app may use it`); }
    } catch { failed.push(name); }
  }
  return failed;
}

function setShortcut(name: ShortcutName, accel: string): { ok: boolean; error?: string } {
  if (!(name in SHORTCUT_ACTIONS)) return { ok: false, error: 'Unknown shortcut.' };
  const a = accel.trim();
  if (a && !/^((Control|Alt|Shift|Super)\+)+[A-Za-z0-9]$|^((Control|Alt|Shift|Super)\+)+(F([1-9]|1[0-9]|2[0-4])|Space|Tab|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Plus|Minus|[`\-=\[\];',./\\])$|^F([1-9]|1[0-9]|2[0-4])$/.test(a)) return { ok: false, error: 'Use at least one of Ctrl, Alt, Shift or Win plus a key.' };
  const taken = (Object.entries(currentShortcuts()) as [ShortcutName, string][]).find(([n, v]) => n !== name && v && v.toLowerCase() === a.toLowerCase());
  if (taken) return { ok: false, error: `Already used for ${taken[0]}.` };
  if (a === 'Control+Shift+Space' && process.platform === 'win32') { /* fine on Windows (the tap is polled) */ }
  const before = currentShortcuts();
  if (name === 'panel') updateSettings({ hotkey: a }); else updateSettings({ shortcuts: { ...getSettings().shortcuts, [name]: a } });
  const failed = registerShortcuts();
  if (a && failed.includes(name)) {
    if (name === 'panel') updateSettings({ hotkey: before.panel }); else updateSettings({ shortcuts: { ...getSettings().shortcuts, [name]: before[name] } });
    registerShortcuts();
    return { ok: false, error: 'Another app already uses that shortcut.' };
  }
  return { ok: true };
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
    screenContext: s.screenContext, allowOpen: s.allowOpen, allowControl: s.allowControl, companion: s.companion,
    openAtLogin: app.getLoginItemSettings().openAtLogin,
    webSearch: s.webSearch, briefingOn: s.briefingOn, briefingTime: s.briefingTime, briefingCity: s.briefingCity,
    headsUpMinutes: s.headsUpMinutes, shortcuts: currentShortcuts(),
    wakeWord: s.wakeWord, wakeMuted: s.wakeMuted, wakeSensitivity: s.wakeSensitivity, geminiVoice: s.geminiVoice, talkPatience: s.talkPatience,
  };
}

/** The address the phone uses: the Cloudflare one you set, or Tailscale's. '' until it's ready. */
function phoneAddress(): string {
  const s = getSettings();
  if (s.phoneVia === 'cloudflare') return s.phoneUrl;
  if (s.phoneVia === 'funnel') return tsCache?.state.funnel ? tsCache.state.url : '';
  return tsCache?.state.serving ? tsCache.state.url : '';
}

/** Check that the public address really leads to this Ava (through Cloudflare and back). */
let lastCheck: { ok: boolean; message: string; at: number } | null = null;
async function checkAddress(): Promise<{ ok: boolean; message: string; at: number }> {
  const u = getSettings().phoneUrl;
  if (!u) return (lastCheck = { ok: false, message: 'Type your address first (the hostname you gave the tunnel in Cloudflare).', at: Date.now() });
  try {
    const r = await net.fetch(`${u}/api/ping`, { cache: 'no-store', signal: AbortSignal.timeout(12_000) } as RequestInit);
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.nonce === serverNonce) lastCheck = { ok: true, message: `Working: ${u} leads to this Ava.`, at: Date.now() };
    else if (r.ok && j.ava) lastCheck = { ok: false, message: `${u} leads to a different Ava (another PC?).`, at: Date.now() };
    else if (r.status === 502 || r.status === 530) lastCheck = { ok: false, message: `Cloudflare answered ${r.status}: the tunnel isn't connected, or the route's service URL isn't http://localhost:${getSettings().phonePort}.`, at: Date.now() };
    else lastCheck = { ok: false, message: `${u} answered ${r.status}. Check the route in Cloudflare points to http://localhost:${getSettings().phonePort}.`, at: Date.now() };
  } catch (e) {
    lastCheck = { ok: false, message: `Couldn't reach ${u} (${e instanceof Error ? e.message : String(e)}). New addresses can take a few minutes to work.`, at: Date.now() };
  }
  return lastCheck;
}

// Tailscale's state is read by running its command line, so it is reused for a few seconds.
let tsCache: { at: number; state: TailscaleState } | null = null;
async function phoneState(fresh = false): Promise<PhoneState> {
  const s = getSettings();
  // Tailscale is only asked when it's the chosen way (running tailscale.exe isn't free).
  if (s.phoneVia !== 'cloudflare' && (fresh || !tsCache || Date.now() - tsCache.at > 5000)) tsCache = { at: Date.now(), state: await tailscaleState(s.phonePort) };
  tsCache ??= { at: 0, state: { installed: false, running: false, dnsName: '', serving: false, url: '', message: '' } };
  const live = new Set(connectedPhones());
  const tunnel = await tunnelState();
  return {
    on: s.phoneOn, notify: s.phoneNotify, up: phoneServerUp(), port: s.phonePort, tailscale: tsCache.state, folder: shareDir(),
    via: s.phoneVia, url: phoneAddress(), tunnel: { ...tunnel, url: s.phoneUrl, check: lastCheck },
    devices: listDevices().map((d) => ({ id: d.id, name: d.name, created: d.created, lastSeen: d.lastSeen, push: !!d.push, connected: live.has(d.id) })),
  };
}

/** Settings → Voice: the wake word listener and the Gemini key (never the key itself). */
async function voiceState(): Promise<VoiceState> {
  const g = lastGemini();
  return { wake: wakeStateText(), wakeAvailable: wakeAvailable(), gemini: await geminiKeyStatus(), lastModel: g.model, lastError: g.error };
}

async function authStatus(): Promise<AuthStatus> {
  const mode = getSettings().authMode;
  // Reuse a check from the last 15 s: each one starts Claude Code (a large program Windows scans when it starts).
  const [claude, key] = await Promise.all([refreshClaudeAuth(15_000), keyStatus()]);
  return { mode, claude, key, ready: mode === 'apikey' ? key.hasKey : claude.loggedIn };
}

/** The account or model changed: restart the conversation so the next answer uses it. */
function restartAgent() {
  resetConversation();
  overlayAgent.warm();
  toPanel('auth:changed');
}

function wireIpc() {
  ipcMain.handle('study:state', () => studyState());
  ipcMain.handle('study:start', (_e, minutes: unknown, pomodoro: unknown) => startStudy({ minutes: Number(minutes) || 50, pomodoro: typeof pomodoro === 'boolean' ? pomodoro : undefined, source: 'button' }));
  ipcMain.handle('study:stop', () => requestStop());
  ipcMain.handle('study:cancelStop', () => cancelStop());
  ipcMain.handle('study:settings', (_e, p: unknown) => { const r = setStudySettings((p ?? {}) as never); return { ...r.state, error: r.error }; });
  ipcMain.handle('study:apps', () => runningApps());
  ipcMain.handle('app:info', (): AppInfo => ({ version: app.getVersion(), model: currentModel(), tapAvailable: win32Available(), platform: process.platform }));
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
      case 'companion':
        if (value === 'off' || value === 'corner' || value === 'cursor') { updateSettings({ companion: value }); applyCompanion(); }
        break;
      case 'speak': case 'holdToTalk': case 'tapToAsk': case 'screenContext': case 'allowOpen': case 'allowControl':
        updateSettings({ [key]: !!value });
        if (key === 'holdToTalk' || key === 'tapToAsk') startKeys();
        // Claude's instructions mention what it may do, so a new permission starts a fresh conversation.
        if (key === 'allowControl' || key === 'allowOpen') restartAgent();
        if (key === 'allowControl' && value) { warmHands(); if (isMac && !macAccessibility(false)) macAccessibility(true); }
        break;
      case 'webSearch': updateSettings({ webSearch: !!value }); restartAgent(); break;
      case 'wakeWord': case 'wakeMuted':
        updateSettings(key === 'wakeWord' ? { wakeWord: !!value, wakeMuted: false } : { wakeMuted: !!value });
        applyWake(); rebuildTrayMenu();
        break;
      case 'wakeSensitivity':
        if (value === 'low' || value === 'normal' || value === 'high') { updateSettings({ wakeSensitivity: value }); applyWake(); }
        break;
      case 'geminiVoice': updateSettings({ geminiVoice: !!value }); break;
      case 'talkPatience': if (value === 'short' || value === 'normal' || value === 'long') updateSettings({ talkPatience: value }); break;
      case 'briefingOn': updateSettings({ briefingOn: !!value }); break;
      case 'briefingTime': if (/^\d{1,2}:\d{2}$/.test(String(value))) updateSettings({ briefingTime: String(value) }); break;
      case 'briefingCity': updateSettings({ briefingCity: String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) }); break;
      case 'headsUpMinutes': updateSettings({ headsUpMinutes: Math.max(0, Math.min(60, Math.round(Number(value) || 0))) }); break;
      case 'openAtLogin':
        // Only the installed copy registers itself (a dev run would register Electron).
        if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!value });
        break;
    }
    return panelSettings();
  });

  ipcMain.handle('voice:state', () => voiceState());
  ipcMain.handle('gemini:set', async (_e, key: unknown) => ({ ...(await saveGeminiKey(String(key ?? ''))), state: await voiceState() }));
  ipcMain.handle('gemini:clear', async () => { clearGeminiKey(); return voiceState(); });
  ipcMain.handle('gemini:test', async () => {
    const key = await geminiKey();
    if (!key) return { ok: false, error: 'Save a Gemini API key first.' };
    return testGemini(key);
  });
  ipcMain.on('talk:now', () => { hidePanel(); setTimeout(() => void startTalk(), 200); });
  ipcMain.handle('memory:list', () => listMemory());
  ipcMain.handle('memory:forget', (_e, id: unknown) => { forget(String(id ?? '')); });
  ipcMain.handle('mcp:list', () => listServers());
  ipcMain.handle('mcp:enable', (_e, name: unknown, on: unknown) => { setServerEnabled(String(name), !!on); restartAgent(); return listServers(); });
  ipcMain.handle('mcp:import', () => { const r = importFromClaudeDesktop(); if (r.added.length) restartAgent(); return r; });
  ipcMain.on('mcp:open', () => openMcpFile());
  ipcMain.handle('phone:state', () => phoneState());
  ipcMain.handle('vault:state', (_e, fresh: unknown) => vaultStatus(!!fresh));
  ipcMain.handle('vault:pair', async (_e, address: unknown, code: unknown) => {
    const r = await pairVault(String(address ?? ''), String(code ?? ''), `Ava on ${os.hostname()}`);
    if (!r.ok) return { ...(await vaultStatus(true)), error: r.error };
    return vaultStatus(true);
  });
  ipcMain.handle('vault:forget', async () => { await forgetVault(); return vaultStatus(true); });
  ipcMain.on('vault:openFolder', () => { void shell.openPath(shareDir('From Pi')); });
  ipcMain.handle('phone:set', async (_e, key: unknown, value: unknown) => {
    if (key === 'on') {
      updateSettings({ phoneOn: !!value });
      if (value) { startPhoneServer(); if (getSettings().phoneVia === 'cloudflare') void startTunnel(); }
      else { stopPhoneServer(); stopTunnel(); }
    }
    if (key === 'via') {
      const via = value === 'tailscale' || value === 'funnel' ? value : 'cloudflare';
      const was = getSettings().phoneVia;
      updateSettings({ phoneVia: via });
      // Leaving Funnel closes the public address (back to your own devices only).
      if (was === 'funnel' && via !== 'funnel' && tsCache?.state.funnel) tsCache = { at: Date.now(), state: await tailscaleFunnelOff(getSettings().phonePort) };
      if (via === 'cloudflare' && getSettings().phoneOn) void startTunnel(); else stopTunnel();
    }
    if (key === 'notify') updateSettings({ phoneNotify: !!value });
    return phoneState(true);
  });
  ipcMain.handle('phone:funnel', async () => {
    const r = await tailscaleFunnel(getSettings().phonePort);
    tsCache = { at: Date.now(), state: r };
    return { ...(await phoneState()), output: r.output };
  });
  ipcMain.handle('phone:serve', async () => {
    const r = await tailscaleServe(getSettings().phonePort);
    tsCache = { at: Date.now(), state: r };
    return { ...(await phoneState()), output: r.output };
  });
  ipcMain.handle('phone:tunnel', async (_e, token: unknown, address: unknown) => {
    const url = cleanUrl(String(address ?? ''));
    if (address !== undefined && address !== null && String(address).trim() && !url) return { ...(await phoneState()), error: "That address doesn't look right. It's like ava.yourdomain.com." };
    if (url !== null) updateSettings({ phoneUrl: url });
    if (typeof token === 'string' && token.trim()) {
      const r = await saveTunnelToken(token);
      if (!r.ok) return { ...(await phoneState()), error: r.error };
      stopTunnel();
    }
    if (getSettings().phoneOn) await startTunnel();
    return phoneState();
  });
  ipcMain.handle('phone:tunnelForget', async () => { forgetTunnelToken(); return phoneState(); });
  ipcMain.handle('phone:check', async () => { await checkAddress(); return phoneState(); });
  ipcMain.handle('phone:pair', async () => {
    if (!phoneServerUp()) return { error: 'Turn on "Use Ava on my phone" first.' };
    let base = '';
    if (getSettings().phoneVia === 'cloudflare') {
      const t = await tunnelState();
      if (t.status !== 'connected') return { error: t.message || 'Connect the tunnel first.' };
      const c = await checkAddress();
      if (!c.ok) return { error: c.message };
      base = getSettings().phoneUrl;
    } else {
      const ts = await tailscaleState(getSettings().phonePort);
      if (!ts.serving || !ts.url) return { error: ts.message || 'Set up the phone address first.' };
      if (getSettings().phoneVia === 'funnel' && !ts.funnel) return { error: 'Turn on the public address (Funnel) first.' };
      base = ts.url;
    }
    const url = `${base}/#pair=${newPairCode()}`;
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 280, color: { dark: '#0a0f14', light: '#e8f6ff' } });
    return { url, qr, until: Date.now() + 10 * 60_000 };
  });
  ipcMain.handle('phone:remove', (_e, id: unknown) => { removeDevice(String(id ?? '')); return phoneState(); });
  ipcMain.handle('phone:test', () => notifyPhone('Ava', 'Notifications work. You will hear from me here.', { tag: 'test' }));
  ipcMain.on('phone:folder', () => void openShareFolder());
  ipcMain.handle('cal:list', () => listCalendars());
  ipcMain.handle('cal:add', (_e, name: unknown, url: unknown) => addCalendar(String(name ?? '').slice(0, 60), String(url ?? '').slice(0, 2000)));
  ipcMain.handle('cal:remove', (_e, id: unknown) => { removeCalendar(String(id ?? '')); return listCalendars(); });
  ipcMain.on('cal:show', () => { hidePanel(); showScheduleNow(); });
  ipcMain.on('maps:open', () => { hidePanel(); openMindmaps(); });
  ipcMain.on('projects:openFromPanel', () => { hidePanel(); openProjects(); });
  ipcMain.on('workspace:openFromPanel', () => { hidePanel(); openWorkspace(); });
  ipcMain.handle('shortcut:set', (_e, name: unknown, accel: unknown) => ({ ...setShortcut(String(name) as ShortcutName, String(accel ?? '').slice(0, 60)), settings: panelSettings() }));
  const wfInfo = () => listWorkflows().map((w) => ({ id: w.id, name: `${w.icon} ${w.name}`, description: w.description, steps: w.steps.map(describeStep) }));
  ipcMain.handle('wf:list', () => wfInfo());
  ipcMain.on('mods:open', () => { hidePanel(); openMods(); });
  ipcMain.on('wf:run', (_e, id: unknown) => { hidePanel(); setTimeout(() => void runWorkflowFromUi(String(id)), 250); });
  ipcMain.handle('wf:delete', (_e, id: unknown) => { deleteWorkflow(String(id)); return wfInfo(); });
  ipcMain.on('briefing:now', () => { hidePanel(); runBriefingNow(); });
  ipcMain.on('home:open', () => { hidePanel(); openHome(); });
  ipcMain.on('email:check', () => { hidePanel(); triageInbox(); });
  ipcMain.handle('selftest:run', () => runSelfTest());
  ipcMain.handle('history:list', () => listHistory());
  ipcMain.handle('history:clear', () => clearHistory());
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

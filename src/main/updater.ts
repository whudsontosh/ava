// Automatic updates from GitHub Releases (electron-updater). The installed app checks a few seconds after it
// starts and every few hours, downloads a new version quietly, then offers "Restart to update" (it also installs
// itself the next time you quit).
//
// The repo is private, so the updater needs a read-only token to see its releases. The release build writes it to
// resources/update-token (from the UPDATE_TOKEN secret in GitHub Actions); it's never in the source code. Use a
// fine-grained token limited to this one repo with read-only "Contents" access, so even if someone pulled it out of
// the installed app it couldn't change anything.
import { app, BrowserWindow, Notification } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../shared/api';

const OWNER = 'whudsontosh';
const REPO = 'ghostline';
const EVERY_MS = 4 * 60 * 60 * 1000;

let state: UpdateState = { status: app.isPackaged ? 'idle' : 'disabled', message: app.isPackaged ? undefined : 'Updates only run in the installed app.' };
let listeners: Array<(u: UpdateState) => void> = [];
let updater: typeof import('electron-updater').autoUpdater | null = null;

export const updateState = () => state;
export const onUpdateChange = (cb: (u: UpdateState) => void) => { listeners.push(cb); };

function set(next: UpdateState) {
  state = next;
  for (const cb of listeners) cb(state);
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('update:state', state);
}

function readToken(): string | null {
  try {
    return fs.readFileSync(path.join(process.resourcesPath, 'update-token'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

export function startUpdater() {
  if (!app.isPackaged) return;
  const token = readToken();
  if (!token) {
    set({ status: 'disabled', message: 'This build has no update token, so it can\'t check the private repo for updates.' });
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
  updater = autoUpdater;
  autoUpdater.setFeedURL({ provider: 'github', owner: OWNER, repo: REPO, private: true, token });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }));
  autoUpdater.on('update-available', (i) => set({ status: 'available', version: i.version }));
  autoUpdater.on('update-not-available', () => set({ status: 'none' }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', version: state.version, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => {
    set({ status: 'ready', version: i.version });
    new Notification({ title: 'Ghostline update ready', body: `Version ${i.version} is downloaded. Restart from the tray menu, or it installs next time you quit.` }).show();
  });
  autoUpdater.on('error', (e) => set({ status: 'error', message: String(e?.message ?? e).slice(0, 300) }));
  setTimeout(() => void checkNow(), 8000);
  setInterval(() => void checkNow(), EVERY_MS);
}

export async function checkNow() {
  if (!updater) return;
  try {
    await updater.checkForUpdates();
  } catch (e) {
    set({ status: 'error', message: String((e as Error)?.message ?? e).slice(0, 300) });
  }
}

export function installNow() {
  if (state.status === 'ready') updater?.quitAndInstall(false, true);
}

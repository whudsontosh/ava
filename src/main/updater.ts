// Automatic updates from GitHub Releases (electron-updater). The installed app checks a few seconds after it
// starts and every few hours, downloads a new version quietly, then offers "Restart to update" (it also installs
// itself the next time you quit).
//
// The repo is public, so updates need no token. (A build with resources/update-token, from an UPDATE_TOKEN secret in
// GitHub Actions, still reads a private repo's releases with it; anything baked into an installer can be pulled out of
// it, so only ever use a fine-grained, read-only token limited to the one repo.)
// On a Mac, automatic installs need an app signed with an Apple Developer ID, which Ava isn't. So the Mac version
// checks the same releases and, when there's a newer one, offers its download (the .dmg for this Mac's processor);
// you drag the new Ava into Applications over the old one.
import { app, BrowserWindow, net, Notification, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { UpdateState } from '../shared/api';

const OWNER = 'whudsontosh';
const REPO = 'ava';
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
  if (process.platform === 'darwin') { startMacChecks(); return; }
  const token = readToken();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater');
  updater = autoUpdater;
  autoUpdater.setFeedURL(token ? { provider: 'github', owner: OWNER, repo: REPO, private: true, token } : { provider: 'github', owner: OWNER, repo: REPO });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }));
  autoUpdater.on('update-available', (i) => set({ status: 'available', version: i.version }));
  autoUpdater.on('update-not-available', () => set({ status: 'none' }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', version: state.version, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => {
    set({ status: 'ready', version: i.version });
    new Notification({ title: 'Ava update ready', body: `Version ${i.version} is downloaded. Restart from the tray menu, or it installs next time you quit.` }).show();
  });
  autoUpdater.on('error', (e) => set({ status: 'error', message: String(e?.message ?? e).slice(0, 300) }));
  setTimeout(() => void checkNow(), 8000);
  setInterval(() => void checkNow(), EVERY_MS);
}

export async function checkNow() {
  if (process.platform === 'darwin') { if (app.isPackaged) await macCheck(true); return; }
  if (!updater) return;
  try {
    await updater.checkForUpdates();
  } catch (e) {
    set({ status: 'error', message: String((e as Error)?.message ?? e).slice(0, 300) });
  }
}

export function installNow() {
  if (process.platform === 'darwin') { if (macDownload) void shell.openExternal(macDownload); return; }
  if (state.status === 'ready') updater?.quitAndInstall(false, true);
}

// ---- Mac: check, then offer the download ---------------------------------------------------------------------------
let macDownload: string | null = null;
let macNotified = '';

/** "1.10.2" > "1.9.0"? Exported for tests. */
export function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0), pb = b.replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0); }
  return false;
}

/** The disk image for this Mac among a release's files (Ava-1.10.0-arm64.dmg / Ava-1.10.0-x64.dmg). Exported for tests. */
export function pickDmg(assets: { name: string; browser_download_url: string }[], arch: string): string | null {
  const dmgs = assets.filter((a) => /\.dmg$/i.test(a.name));
  const mine = dmgs.find((a) => a.name.includes(arch === 'arm64' ? 'arm64' : 'x64'));
  return (mine ?? null)?.browser_download_url ?? null;
}

async function macCheck(byHand: boolean) {
  set({ status: 'checking', manual: true });
  try {
    const r = await net.fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Ava' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const j = await r.json() as { tag_name: string; html_url: string; assets: { name: string; browser_download_url: string }[] };
    const v = j.tag_name.replace(/^v/, '');
    const dmg = pickDmg(j.assets ?? [], process.arch);
    if (newer(v, app.getVersion()) && dmg) {
      macDownload = dmg;
      set({ status: 'ready', version: v, manual: true, message: 'Download the new version, open it and drag Ava into Applications (replace the old one).' });
      if (macNotified !== v) {
        macNotified = v;
        const n = new Notification({ title: `Ava ${v} is out`, body: 'Click to download it. Open the file and drag Ava into Applications to replace this version.' });
        n.on('click', () => installNow());
        n.show();
      }
    } else set({ status: 'none', manual: true });
  } catch (e) {
    set({ status: byHand ? 'error' : 'idle', manual: true, message: String((e as Error)?.message ?? e).slice(0, 300) });
  }
}

function startMacChecks() {
  setTimeout(() => void macCheck(false), 8000);
  setInterval(() => void macCheck(false), EVERY_MS);
}

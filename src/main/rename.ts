// Ghostline was renamed Ava (0.6.0). Electron keeps app data in a folder named after the app, so the first time Ava
// starts it copies everything from %APPDATA%\Ghostline (settings, memory, history, mind maps, calendars, MCP list,
// and "Local State", which holds the key that decrypts the saved API key and calendar links). The old folder is
// left alone as a backup. Runs before anything else touches the data folder.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const OLD_NAME = 'Ghostline';
// Browser caches and crash dumps aren't worth copying (they rebuild themselves).
const SKIP = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Crashpad', 'blob_storage', 'Service Worker', 'Shared Dictionary', 'logs']);

let migrated = false;

/** Copy the old Ghostline data across if Ava has none yet. True when it did. Exported for tests (folders injectable). */
export function migrateData(oldDir = path.join(app.getPath('appData'), OLD_NAME), newDir = app.getPath('userData')): boolean {
  try {
    if (path.resolve(oldDir).toLowerCase() === path.resolve(newDir).toLowerCase()) return false;
    if (!fs.existsSync(path.join(oldDir, 'settings.json')) || fs.existsSync(path.join(newDir, 'settings.json'))) return false;
    fs.mkdirSync(newDir, { recursive: true });
    fs.cpSync(oldDir, newDir, {
      recursive: true, force: false, errorOnExist: false,
      filter: (src) => !(path.dirname(path.resolve(src)) === path.resolve(oldDir) && SKIP.has(path.basename(src))),
    });
    // The tray icon is pinned next to the clock per program path, and Ava.exe is a new path: pin it again.
    const sf = path.join(newDir, 'settings.json');
    try { const s = JSON.parse(fs.readFileSync(sf, 'utf8')); s.trayPromoted = false; fs.writeFileSync(sf, JSON.stringify(s, null, 2)); } catch { /* defaults */ }
    migrated = true;
    console.log(`[ava] moved your data from ${oldDir}`);
    return true;
  } catch (e) {
    console.error('[ava] could not copy the old Ghostline data:', e);
    return false;
  }
}

/** After the app is ready: if Ghostline started with Windows, Ava does now (same entry, new program path). */
export function finishRename() {
  if (!migrated || process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const exe = app.getPath('exe');
    const oldExe = path.join(path.dirname(path.dirname(exe)), OLD_NAME, `${OLD_NAME}.exe`);
    if (app.getLoginItemSettings({ path: oldExe }).openAtLogin) {
      app.setLoginItemSettings({ openAtLogin: false, path: oldExe });
      app.setLoginItemSettings({ openAtLogin: true });
    }
  } catch (e) { console.error('[ava] start-with-Windows move failed:', e); }
}

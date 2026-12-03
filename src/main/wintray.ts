// Windows 11 puts a new tray icon behind the ^ arrow, so the Ghostline button wouldn't sit next to the clock.
// There's no API for it; Windows keeps the choice per program under HKCU\Control Panel\NotifyIconSettings\<id>
// (ExecutablePath, and IsPromoted = 1 to show it on the taskbar). Explorer creates that entry a little after the icon
// first appears, so this looks for it for a while, promotes it once, and never touches it again (if you hide it
// later, that's your choice). Same approach as Roamies (sidecar/wintray.mjs). Undocumented, so failures are quiet.
import { execFile } from 'node:child_process';
import path from 'node:path';

const ROOT = 'HKCU\\Control Panel\\NotifyIconSettings';

const reg = (args: string[]) => new Promise<string>((resolve) => {
  execFile('reg.exe', args, { windowsHide: true, timeout: 10_000 }, (_e, out) => resolve(String(out ?? '')));
});

/** `reg query ROOT /s /v ExecutablePath` output → [{ key, exe }]. Exported for tests. */
export function parseEntries(out: string): { key: string; exe: string }[] {
  const list: { key: string; exe: string }[] = [];
  let key: string | null = null;
  for (const line of out.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { key = line.trim(); continue; }
    const m = /^\s+ExecutablePath\s+REG_SZ\s+(.+)$/i.exec(line);
    if (m && key) list.push({ key, exe: m[1].trim() });
  }
  return list;
}

/** Windows may store the path with a known-folder GUID in front ({GUID}\Programs\Ghostline\Ghostline.exe). */
export function matches(stored: string, exePath: string): boolean {
  const a = stored.toLowerCase().replace(/\//g, '\\'), b = exePath.toLowerCase().replace(/\//g, '\\');
  if (a === b) return true;
  const tail = (p: string) => p.split('\\').slice(-3).join('\\');
  return a.startsWith('{') && tail(a) === tail(b);
}

export function promoteTrayIcon(onDone: () => void) {
  if (process.platform !== 'win32') return;
  const exe = process.execPath;
  if (path.basename(exe).toLowerCase() === 'electron.exe') return; // a dev run: don't promote Electron itself
  let tries = 0;
  const attempt = async () => {
    tries++;
    const entry = parseEntries(await reg(['query', ROOT, '/s', '/v', 'ExecutablePath'])).find((e) => matches(e.exe, exe));
    if (entry) {
      await reg(['add', entry.key, '/v', 'IsPromoted', '/t', 'REG_DWORD', '/d', '1', '/f']);
      onDone();
      return;
    }
    if (tries < 12) setTimeout(attempt, 5000); // Explorer writes the entry within a minute
  };
  setTimeout(attempt, 2500);
}

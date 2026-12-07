// A small diagnostics log at %APPDATA%\Ava\ava.log (last ~500 KB), for problems that would otherwise be silent:
// which way a screenshot was taken, helper failures. Settings → System → Self-test shows the recent lines.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const file = () => path.join(app.getPath('userData'), 'ava.log');
const recent: string[] = [];

export function log(...parts: unknown[]) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  console.log('[ava]', line);
  recent.push(line);
  if (recent.length > 50) recent.shift();
  try {
    const f = file();
    try { if (fs.statSync(f).size > 512_000) fs.renameSync(f, f + '.old'); } catch { /* new file */ }
    fs.appendFileSync(f, line + '\n');
  } catch { /* logging must never break anything */ }
}

export const recentLog = (n = 12) => recent.slice(-n);
export const logPath = () => file();

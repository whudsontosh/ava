// The last 100 questions and answers, kept in %APPDATA%\Ghostline\history.json on this PC, for the panel's History
// tab (so an answer isn't lost once its card is cleared).
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface HistoryItem { q: string; a: string; at: string; visuals?: number }
const MAX = 100;
const file = () => path.join(app.getPath('userData'), 'history.json');
let items: HistoryItem[] | null = null;
const listeners: Array<() => void> = [];
export const onHistoryChange = (cb: () => void) => { listeners.push(cb); };

function load(): HistoryItem[] {
  if (items) return items;
  try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); items = Array.isArray(j) ? j : []; } catch { items = []; }
  return items!;
}
function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(load(), null, 1));
  for (const cb of listeners) cb();
}

export function addHistory(q: string, a: string, visuals = 0) {
  if (!q.trim() || (!a.trim() && !visuals)) return;
  const list = load();
  list.unshift({ q: q.slice(0, 2000), a: a.slice(0, 8000), at: new Date().toISOString(), ...(visuals ? { visuals } : {}) });
  list.length = Math.min(list.length, MAX);
  save();
}
export const listHistory = () => [...load()];
export function clearHistory() { items = []; save(); }

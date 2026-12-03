// What Ghostline remembers: facts about you ("I'm learning Rust", "my manager is Sam") and reminders with a time,
// like Roamies' commitments and notes (sidecar/store.mjs, snooze.mjs). Kept in %APPDATA%\Ghostline\memory.json on
// this computer only. Facts and upcoming reminders go into Claude's instructions each conversation; reminders fire
// as a Windows notification plus a card at the cursor.
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Fact { id: string; text: string; at: string }
export type Repeat = 'daily' | 'weekdays' | 'weekly';
export interface Reminder { id: string; text: string; due: string; repeat?: Repeat }
interface Store { facts: Fact[]; reminders: Reminder[] }

export const LIMITS = { facts: 60, reminders: 40, text: 300 };
const file = () => path.join(app.getPath('userData'), 'memory.json');
let store: Store | null = null;
const listeners: Array<() => void> = [];
export const onMemoryChange = (cb: () => void) => { listeners.push(cb); };

function load(): Store {
  if (store) return store;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    store = { facts: Array.isArray(j.facts) ? j.facts : [], reminders: Array.isArray(j.reminders) ? j.reminders : [] };
  } catch {
    store = { facts: [], reminders: [] };
  }
  return store;
}
function save() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(load(), null, 2));
  fs.renameSync(tmp, file());
  for (const cb of listeners) cb();
}
const newId = (p: string) => p + randomBytes(3).toString('hex');
const clean = (t: unknown) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.text);

export const listMemory = () => ({ facts: [...load().facts], reminders: [...load().reminders].sort((a, b) => a.due.localeCompare(b.due)) });

export function addFact(text: unknown): Fact | string {
  const t = clean(text);
  if (!t) return 'Nothing to remember.';
  const s = load();
  const same = s.facts.find((f) => f.text.toLowerCase() === t.toLowerCase());
  if (same) return same;
  const f = { id: newId('f'), text: t, at: new Date().toISOString() };
  s.facts.push(f);
  if (s.facts.length > LIMITS.facts) s.facts.shift(); // oldest goes first
  save();
  return f;
}

export function forget(id: unknown): boolean {
  const s = load();
  const before = s.facts.length + s.reminders.length;
  s.facts = s.facts.filter((f) => f.id !== id);
  s.reminders = s.reminders.filter((r) => r.id !== id);
  if (s.facts.length + s.reminders.length === before) return false;
  save();
  return true;
}

/** `when` is a local date-time like "2026-12-03T09:30" (Claude knows the local time from each message). */
export function addReminder(text: unknown, when: unknown, repeat?: unknown): Reminder | string {
  const t = clean(text);
  if (!t) return 'The reminder needs some text.';
  const due = parseLocal(String(when ?? ''));
  if (!due) return `Couldn't read the time "${String(when)}". Use local time like 2026-12-03T09:30.`;
  if (due.getTime() < Date.now() - 60_000 && !repeat) return 'That time has already passed.';
  const s = load();
  if (s.reminders.length >= LIMITS.reminders) return `Too many reminders (${LIMITS.reminders}). Cancel some first.`;
  const r: Reminder = { id: newId('r'), text: t, due: due.toISOString(), ...(isRepeat(repeat) ? { repeat } : {}) };
  s.reminders.push(r);
  save();
  return r;
}

const isRepeat = (v: unknown): v is Repeat => v === 'daily' || v === 'weekdays' || v === 'weekly';

function parseLocal(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/.exec(v.trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]); // local time
  return Number.isNaN(d.getTime()) ? null : d;
}

function nextTime(r: Reminder): string | null {
  if (!r.repeat) return null;
  const d = new Date(r.due);
  do {
    d.setDate(d.getDate() + (r.repeat === 'weekly' ? 7 : 1));
    while (r.repeat === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6)) d.setDate(d.getDate() + 1);
  } while (d.getTime() <= Date.now());
  return d.toISOString();
}

/** Check every 20 s; due reminders are handed to onDue, then rescheduled (repeating) or removed. */
export function startReminderClock(onDue: (r: Reminder) => void) {
  const tick = () => {
    const s = load();
    const now = Date.now();
    let changed = false;
    for (const r of [...s.reminders]) {
      if (new Date(r.due).getTime() > now) continue;
      onDue(r);
      const next = nextTime(r);
      if (next) r.due = next;
      else s.reminders = s.reminders.filter((x) => x.id !== r.id);
      changed = true;
    }
    if (changed) save();
  };
  setTimeout(tick, 3000);
  setInterval(tick, 20_000);
}

/** For Claude's instructions: what it knows about you and what's coming up. */
export function memoryPrompt(): string {
  const { facts, reminders } = listMemory();
  const lines: string[] = [];
  if (facts.length) lines.push('What you remember about the user (ids for forget):', ...facts.map((f) => `- [${f.id}] ${f.text}`));
  if (reminders.length) {
    lines.push('Their upcoming reminders:', ...reminders.slice(0, 20).map((r) =>
      `- [${r.id}] ${new Date(r.due).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}: ${r.text}${r.repeat ? ` (repeats ${r.repeat})` : ''}`));
  }
  return lines.join('\n');
}

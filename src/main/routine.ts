// Ava's daily routine: the morning briefing, and a heads-up before calendar events.
//
// Events for heads-ups come from every schedule Ava shows (so Google Calendar events fetched through your Claude
// account are remembered), plus calendar links saved in Settings, re-read every 15 minutes. Nothing here calls
// Claude except the briefing itself, once a day.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ScheduleEvent } from '../shared/visuals';
import { getSchedule, listCalendars } from './calendar';
import { getSettings, updateSettings } from './settings';

export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Is the briefing due now? From its time until 3 hours later (in case the PC was asleep), once a day. */
export function briefingDue(now: Date, time: string, last: string): boolean {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return false;
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.min(23, +m[1]), Math.min(59, +m[2]));
  return last !== isoDay(now) && now >= at && now.getTime() < at.getTime() + 3 * 3_600_000;
}

/** What the briefing asks Claude to do (the user sees "Morning briefing" as the question). */
export function briefingPrompt(city: string, now = new Date()): string {
  const day = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  return [
    `Morning briefing for ${day} (scheduled by the user; they didn't type this, so don't ask follow-up questions).`,
    '1. Today\'s schedule: get today\'s events from their calendar tools if you have any, then call show_schedule for today with them.',
    '2. Reminders and tasks due today (they are in the schedule too; mention anything important).',
    city ? `3. Today's weather in ${city}: search the web; give the high/low and anything notable (rain, snow, wind) in one line.` : '3. (No city set for weather; skip it.)',
    '4. If you have an email tool: how many unread emails from the last day, and up to 3 that look like they need a reply or action (sender + what it is). Only read; never send or delete.',
    'Answer in at most 5 short lines, warm and to the point, starting with a one-line "good morning" summary of the day.',
  ].join('\n');
}

// ---- heads-ups ------------------------------------------------------------------------------------------------
interface Known { title: string; start: string; end: string; allDay: boolean; location?: string }
const file = () => path.join(app.getPath('userData'), 'upcoming.json');
let known: Known[] | null = null;
const notified = new Set<string>();
const key = (e: Known) => `${e.start}|${e.title}`;
const fromAva = (e: ScheduleEvent) => /^Ava (task|reminder)$/.test(e.calendar ?? ''); // reminders notify by themselves

function load(): Known[] {
  if (known) return known;
  try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); known = Array.isArray(j) ? j : []; } catch { known = []; }
  return known!;
}

/** Events Ava has seen (from schedules and calendar syncs), for Home and heads-ups. */
export const knownEvents = () => [...load()];

/** Remember events Ava has seen (from any schedule), so it can give a heads-up before them. */
export function rememberEvents(events: ScheduleEvent[], now = Date.now()) {
  const map = new Map(load().map((e) => [key(e), e]));
  for (const e of events) {
    if (fromAva(e) || !e.start) continue;
    const k: Known = { title: e.title, start: new Date(e.start).toISOString(), end: new Date(e.end || e.start).toISOString(), allDay: !!e.allDay, location: e.location };
    if (Number.isNaN(Date.parse(k.start))) continue;
    map.set(key(k), k);
  }
  known = [...map.values()].filter((e) => Date.parse(e.end) > now - 86_400_000).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 500);
  try { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(known)); } catch { /* best effort */ }
}

/** Timed events starting within `minutes` that haven't had a heads-up yet. Exported for tests. */
export function dueHeadsUps(events: Known[], now: number, minutes: number, done: Set<string>): Known[] {
  if (minutes <= 0) return [];
  return events.filter((e) => {
    if (e.allDay || done.has(key(e))) return false;
    const t = Date.parse(e.start);
    return t > now - 60_000 && t <= now + minutes * 60_000;
  });
}

export function headsUpText(e: Known, now = Date.now()): string {
  const mins = Math.max(0, Math.round((Date.parse(e.start) - now) / 60_000));
  const at = new Date(e.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${mins <= 0 ? 'Starting now' : `In ${mins} min`}: ${e.title} (${at})${e.location ? ` · ${e.location}` : ''}`;
}

export function startRoutine(opts: { briefing: (prompt: string) => void; headsUp: (text: string) => void }) {
  let lastLinks = 0;
  const tick = async () => {
    const s = getSettings();
    const now = new Date();
    if (s.briefingOn && briefingDue(now, s.briefingTime, s.briefingLast)) {
      updateSettings({ briefingLast: isoDay(now) });
      opts.briefing(briefingPrompt(s.briefingCity, now));
    }
    if (s.headsUpMinutes > 0) {
      if (listCalendars().length && Date.now() - lastLinks > 15 * 60_000) {
        lastLinks = Date.now();
        try {
          const d = await getSchedule(isoDay(now), isoDay(new Date(now.getTime() + 86_400_000)));
          rememberEvents(d.events);
        } catch { /* the schedule display reports link problems */ }
      }
      for (const e of dueHeadsUps(load(), Date.now(), s.headsUpMinutes, notified)) {
        notified.add(key(e));
        opts.headsUp(headsUpText(e));
      }
    }
  };
  setTimeout(() => void tick(), 8000);
  setInterval(() => void tick(), 30_000);
}

/** Run the briefing now (the panel's button). */
export function briefingNow(run: (prompt: string) => void) {
  updateSettings({ briefingLast: isoDay(new Date()) });
  run(briefingPrompt(getSettings().briefingCity));
}

// Your schedule: events from calendars you connect by their private iCal link (Google Calendar, Outlook, iCloud
// all offer one), plus Ghostline's own reminders and scheduled tasks. Read with ical.js (Mozilla's calendar library),
// which handles time zones and repeating events with their exceptions.
//
// The links are secret (anyone with one can read that calendar), so they're encrypted like the API key
// (secrets.ts); calendars.json only keeps the names and colours.
import { app, net } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CalendarInfo } from '../shared/api';
import type { ScheduleData, ScheduleEvent } from '../shared/visuals';
import { listMemory } from './memory';
import { deleteSecret, getSecret, saveSecret } from './secrets';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ICAL = require('ical.js') as typeof import('ical.js').default;


const COLORS = ['teal', 'amber', 'blue', 'pink', 'white', 'rust'];
const MAX_DAYS = 62;
const CACHE_MS = 5 * 60_000;
const file = () => path.join(app.getPath('userData'), 'calendars.json');
const cache = new Map<string, { at: number; text: string }>();

export function listCalendars(): CalendarInfo[] {
  try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function writeCalendars(list: CalendarInfo[]) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(list, null, 2));
}

/** Add a calendar by its iCal link (checked by fetching and reading it once). */
export async function addCalendar(name: string, url: string): Promise<{ ok: boolean; error?: string; calendar?: CalendarInfo }> {
  const link = url.trim().replace(/^webcal:\/\//i, 'https://');
  if (!/^https:\/\//i.test(link)) return { ok: false, error: 'Paste the calendar\'s iCal link (it starts with https:// or webcal://).' };
  let text: string;
  try { text = await download(link); } catch (e) { return { ok: false, error: `Couldn't load it: ${e instanceof Error ? e.message : String(e)}` }; }
  try { ICAL.parse(text); } catch { return { ok: false, error: "That link didn't return a calendar (iCal) file." }; }
  const list = listCalendars();
  const cal: CalendarInfo = { id: 'c' + randomBytes(3).toString('hex'), name: (name.trim() || calendarName(text) || 'Calendar').slice(0, 40), color: COLORS[list.length % COLORS.length] };
  if (!(await saveSecret(`cal:${cal.id}`, link))) return { ok: false, error: "Windows encryption isn't available, so the link can't be stored safely." };
  writeCalendars([...list, cal]);
  return { ok: true, calendar: cal };
}

export function removeCalendar(id: string) {
  writeCalendars(listCalendars().filter((c) => c.id !== id));
  deleteSecret(`cal:${id}`);
}

function calendarName(text: string): string {
  const m = /^X-WR-CALNAME:(.+)$/m.exec(text);
  return m ? m[1].trim() : '';
}

async function download(url: string): Promise<string> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.text;
  const res = await net.fetch(url, { headers: { accept: 'text/calendar, */*' } });
  if (!res.ok) throw new Error(`the calendar server answered ${res.status}`);
  const text = await res.text();
  if (text.length > 20_000_000) throw new Error('the calendar file is too big');
  cache.set(url, { at: Date.now(), text });
  return text;
}

/** Events between two local days (inclusive), from one iCal file. Exported for tests. */
export function eventsFromIcs(text: string, from: Date, to: Date, calendar: string, color: string): ScheduleEvent[] {
  const root = new ICAL.Component(ICAL.parse(text));
  for (const tz of root.getAllSubcomponents('vtimezone')) {
    try { ICAL.TimezoneService.register(new ICAL.Timezone(tz)); } catch { /* already known */ }
  }
  const startT = ICAL.Time.fromJSDate(from, false), endT = ICAL.Time.fromJSDate(to, false);
  const masters = new Map<string, InstanceType<typeof ICAL.Event>>();
  const exceptions: InstanceType<typeof ICAL.Event>[] = [];
  for (const v of root.getAllSubcomponents('vevent')) {
    const ev = new ICAL.Event(v);
    if (ev.isRecurrenceException()) exceptions.push(ev); else masters.set(ev.uid || Math.random().toString(36), ev);
  }
  for (const ex of exceptions) masters.get(ex.uid)?.relateException(ex);

  const out: ScheduleEvent[] = [];
  const push = (title: string, s: InstanceType<typeof ICAL.Time>, e: InstanceType<typeof ICAL.Time> | null, location: string) => {
    const allDay = s.isDate;
    const start = s.toJSDate();
    const end = e ? e.toJSDate() : new Date(start.getTime() + (allDay ? 86_400_000 : 3_600_000));
    if (end <= from || start > to) return;
    out.push({ title: (title || '(no title)').slice(0, 140), start: start.toISOString(), end: end.toISOString(), allDay, location: location.slice(0, 120) || undefined, calendar, color });
  };
  for (const ev of masters.values()) {
    if (ev.component.getFirstPropertyValue('status') === 'CANCELLED') continue;
    if (!ev.startDate) continue;
    if (!ev.isRecurring()) { push(ev.summary, ev.startDate, ev.endDate, ev.location ?? ''); continue; }
    const it = ev.iterator();
    for (let i = 0, t = it.next(); t && i < 3000; i++, t = it.next()) {
      if (t.compare(endT) > 0) break;
      const d = ev.getOccurrenceDetails(t);
      if (d.endDate.compare(startT) < 0) continue;
      if (d.item.component.getFirstPropertyValue('status') === 'CANCELLED') continue;
      push(d.item.summary, d.startDate, d.endDate, d.item.location ?? '');
    }
  }
  return out;
}

/** "2026-12-03" → local midnight. */
function day(s: string, fallback: Date): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : fallback;
}
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * The schedule for a range of days: every connected calendar, plus reminders and scheduled tasks, plus any events
 * Claude passes in (e.g. from a calendar MCP connection).
 */
export async function getSchedule(fromS: string, toS: string, extra: ScheduleEvent[] = []): Promise<ScheduleData> {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const from = day(fromS, today);
  let to = day(toS, new Date(from.getTime() + 6 * 86_400_000));
  if (to < from) to = new Date(from);
  if ((to.getTime() - from.getTime()) / 86_400_000 > MAX_DAYS) to = new Date(from.getTime() + MAX_DAYS * 86_400_000);
  const toEnd = new Date(to.getTime() + 86_400_000 - 1);

  const events: ScheduleEvent[] = [];
  const problems: string[] = [];
  const cals = listCalendars();
  await Promise.all(cals.map(async (c) => {
    try {
      const url = await getSecret(`cal:${c.id}`);
      if (!url) throw new Error('its link could not be read');
      events.push(...eventsFromIcs(await download(url), from, toEnd, c.name, c.color));
    } catch (e) {
      problems.push(`${c.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }));
  for (const r of listMemory().reminders) {
    const t = new Date(r.due);
    if (t >= from && t <= toEnd) events.push({ title: r.text, start: t.toISOString(), end: new Date(t.getTime() + 15 * 60_000).toISOString(), allDay: false, calendar: r.task ? 'Ghostline task' : 'Ghostline reminder', color: 'amber' });
  }
  for (const e of extra) {
    const s = new Date(e.start), en = new Date(e.end || e.start);
    if (Number.isNaN(s.getTime())) continue;
    if ((Number.isNaN(en.getTime()) ? s : en) < from || s > toEnd) continue;
    events.push({ ...e, end: Number.isNaN(en.getTime()) ? s.toISOString() : en.toISOString(), calendar: e.calendar || 'Calendar', color: e.color || 'blue' });
  }
  events.sort((a, b) => (a.start === b.start ? Number(b.allDay) - Number(a.allDay) : a.start.localeCompare(b.start)));
  return { from: iso(from), to: iso(to), events: events.slice(0, 600), calendars: cals.map((c) => ({ name: c.name, color: c.color })), problems, connected: cals.length > 0 };
}

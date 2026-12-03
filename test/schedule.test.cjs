// Calendar parsing (repeats, time zones, exceptions, cancellations), the schedule merge, and saved mind maps.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.TZ = 'America/Edmonton';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-sched-'));
const stub = { app: { getPath: () => dir, getVersion: () => '0.0.0' }, net: { fetch: async () => { throw new Error('offline'); } },
  safeStorage: { isEncryptionAvailable: () => false } };
const load = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? stub : load.call(this, req, ...rest); };

const cal = require('../dist/main/calendar.js');
const ics = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'X-WR-CALNAME:Work',
  'BEGIN:VTIMEZONE', 'TZID:America/Toronto',
  'BEGIN:STANDARD', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'END:DAYLIGHT',
  'END:VTIMEZONE',
  // Weekday standup 10:00 Toronto = 08:00 Edmonton, one moved, one cancelled
  'BEGIN:VEVENT', 'UID:standup', 'SUMMARY:Standup', 'DTSTART;TZID=America/Toronto:20261130T100000', 'DTEND;TZID=America/Toronto:20261130T101500',
  'RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR', 'EXDATE;TZID=America/Toronto:20261204T100000', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:standup', 'RECURRENCE-ID;TZID=America/Toronto:20261203T100000', 'SUMMARY:Standup (moved)', 'DTSTART;TZID=America/Toronto:20261203T130000', 'DTEND;TZID=America/Toronto:20261203T131500', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:trip', 'SUMMARY:Banff trip', 'DTSTART;VALUE=DATE:20261205', 'DTEND;VALUE=DATE:20261207', 'LOCATION:Banff', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:x', 'SUMMARY:Cancelled thing', 'STATUS:CANCELLED', 'DTSTART:20261202T180000Z', 'DTEND:20261202T190000Z', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:old', 'SUMMARY:Last month', 'DTSTART:20261101T180000Z', 'DTEND:20261101T190000Z', 'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');
const from = new Date(2026, 10, 30), to = new Date(2026, 11, 6, 23, 59, 59);
const evs = cal.eventsFromIcs(ics, from, to, 'Work', 'teal');
// Timed events in UTC (10:00 Toronto in winter = 15:00Z); the all-day trip starts at local midnight.
const titles = evs.map((e) => (e.allDay ? `${new Date(e.start).getDate()} allday ${e.title}` : `${e.start.slice(8, 16)} ${e.title}`)).sort();
assert.deepEqual(titles, ['01T15:00 Standup', '02T15:00 Standup', '03T18:00 Standup (moved)', '30T15:00 Standup', '5 allday Banff trip'].sort(), titles.join(' | '));
const trip = evs.find((e) => e.title === 'Banff trip');
assert.equal(trip.allDay, true); assert.equal(trip.location, 'Banff');
assert.equal(new Date(trip.end).getDate(), 7);

(async () => {
  // Merge: events Claude passes in (e.g. from Google Calendar) plus reminders, sorted, range clamped.
  const s = await cal.getSchedule('2026-12-03', '2026-12-04', [
    { title: 'Dentist', start: '2026-12-03T15:00:00-07:00', end: '2026-12-03T16:00:00-07:00', allDay: false, calendar: 'Google' },
    { title: 'Way later', start: '2027-02-01T15:00:00-07:00', end: '2027-02-01T16:00:00-07:00', allDay: false },
    { title: 'Bad', start: 'not a date', end: '', allDay: false },
  ]);
  assert.equal(s.from, '2026-12-03'); assert.equal(s.to, '2026-12-04');
  assert.deepEqual(s.events.map((e) => e.title), ['Dentist']);
  assert.equal(s.connected, false);
  const long = await cal.getSchedule('2026-01-01', '2027-12-31');
  assert.equal(long.to, '2026-03-04', 'clamped to 62 days');
  const rev = await cal.getSchedule('2026-12-10', '2026-12-01');
  assert.equal(rev.to, '2026-12-10', 'backwards range becomes one day');
  const bad = await cal.addCalendar('x', 'http://insecure.example/cal.ics');
  assert.equal(bad.ok, false);

  // Mind maps
  const mm = require('../dist/main/mindmaps.js');
  const heard = [];
  mm.onMapsChanged((id, src) => heard.push(src));
  const m = mm.createMap('Garden', [{ text: 'Veg', children: [{ text: 'Tomatoes' }] }, { text: 'Flowers', color: 'pink' }], 'claude');
  assert.equal(m.title, 'Garden'); assert.equal(mm.countNodes(m.root), 4);
  assert.equal(mm.findMap('gard').id, m.id, 'found by part of the title');
  const veg = m.root.children[0];
  const r = mm.applyOps(m.root, [
    { op: 'add', parent: 'veg', text: 'Beans', color: 'teal' },
    { op: 'add', text: 'Tools', children: [{ text: 'Spade' }] },
    { op: 'rename', node: 'Tomatoes', text: 'Cherry tomatoes' },
    { op: 'move', node: 'Flowers', parent: 'Tools' },
    { op: 'move', node: 'Tools', parent: 'Spade' },
    { op: 'delete', node: m.root.id },
    { op: 'color', node: veg.id, color: 'neon' },
    { op: 'note', node: 'Beans', text: 'Plant after frost' },
    { op: 'delete', node: 'nope' },
  ]);
  assert.equal(r.problems.length, 3, r.problems.join('; '));
  assert.equal(r.added.length, 2);
  const out = mm.outline({ ...m, root: r.root });
  assert.match(out, /- Garden/); assert.match(out, /Cherry tomatoes/); assert.match(out, /Beans .*\(teal\) — note: Plant after frost/);
  assert.match(out, /- Tools[^\n]*\n\s+- Spade[^\n]*\n\s+- Flowers/);
  assert.equal(m.root.children.length, 2, 'original untouched');
  const ids = []; (function w(n) { ids.push(n.id); n.children.forEach(w); })(r.root);
  assert.equal(new Set(ids).size, ids.length, 'ids unique');
  mm.saveMap({ id: m.id, root: r.root }, 'window');
  assert.equal(mm.getMap(m.id).root.children.length, 2, 'Veg and Tools (Flowers moved under Tools)');
  assert.deepEqual(heard, ['claude', 'window']);
  // Hostile input is cleaned.
  const dirty = mm.cleanTree({ id: '../../x', text: 'A'.repeat(500), color: 'evil', children: [{ id: 'same' }, { id: 'same', text: 'b' }, 'junk'] });
  assert.equal(dirty.text.length, 120); assert.equal(dirty.color, undefined);
  assert.notEqual(dirty.children[0].id, dirty.children[1].id); assert.equal(dirty.children.length, 2);
  assert.ok(!/[./]/.test(dirty.id));
  assert.equal(mm.listMaps().length, 1);
  mm.deleteMap(m.id);
  assert.equal(mm.listMaps().length, 0);
  console.log('schedule + mind maps: ok');
})().catch((e) => { console.error(e); process.exit(1); });

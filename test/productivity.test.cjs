// 0.7 productivity features: briefing timing, meeting heads-ups, workflows, notes, MCP permission rules.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-prod-'));
const load = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? { app: { getPath: () => dir, getVersion: () => '0.0.0' }, net: { fetch: async () => { throw new Error('offline'); } }, safeStorage: { isEncryptionAvailable: () => false } } : load.call(this, req, ...rest);
};

// Briefing: from its time until 3 hours later, once a day.
const r = require('../dist/main/routine.js');
const at = (h, m) => new Date(2026, 11, 8, h, m);
assert.equal(r.briefingDue(at(8, 29), '08:30', ''), false);
assert.equal(r.briefingDue(at(8, 30), '08:30', ''), true);
assert.equal(r.briefingDue(at(11, 15), '08:30', ''), true, 'PC woke up late: still today');
assert.equal(r.briefingDue(at(11, 31), '08:30', ''), false, 'too late, skip today');
assert.equal(r.briefingDue(at(9, 0), '08:30', '2026-12-08'), false, 'already ran today');
assert.equal(r.briefingDue(at(9, 0), 'nonsense', ''), false);
assert.match(r.briefingPrompt('Edmonton', at(8, 30)), /weather in Edmonton/);
assert.match(r.briefingPrompt('', at(8, 30)), /No city set/);

// Heads-ups: timed events within N minutes, once each; all-day events never.
const now = at(9, 0).getTime();
const ev = (title, h, m, extra = {}) => ({ title, start: at(h, m).toISOString(), end: at(h, m + 30).toISOString(), allDay: false, ...extra });
const list = [ev('Standup', 9, 8), ev('Lunch', 12, 0), ev('Holiday', 9, 5, { allDay: true }), ev('Now', 9, 0), ev('Started a while ago', 8, 55)];
const done = new Set();
assert.deepEqual(r.dueHeadsUps(list, now, 10, done).map((e) => e.title), ['Standup', 'Now']);
done.add(`${list[0].start}|Standup`);
assert.deepEqual(r.dueHeadsUps(list, now, 10, done).map((e) => e.title), ['Now']);
assert.deepEqual(r.dueHeadsUps(list, now, 0, new Set()), [], 'off');
assert.match(r.headsUpText(list[0], now), /^In 8 min: Standup/);
r.rememberEvents([{ title: 'Dentist', start: at(15, 0).toISOString(), end: at(16, 0).toISOString(), allDay: false, calendar: 'Google' }, { title: 'Call mom', start: at(15, 0).toISOString(), end: at(15, 15).toISOString(), allDay: false, calendar: 'Ava reminder' }], now);
const saved = JSON.parse(fs.readFileSync(path.join(dir, 'upcoming.json'), 'utf8'));
assert.deepEqual(saved.map((e) => e.title), ['Dentist'], 'Ava reminders notify by themselves');

// Workflows
const wf = require('../dist/main/workflows.js');
assert.equal(typeof wf.cleanStep({ do: 'click' }), 'string');
assert.deepEqual(wf.cleanStep({ do: 'wait', ms: 999999 }), { do: 'wait', ms: 15000 });
assert.deepEqual(wf.cleanStep({ do: 'key', keys: 'CTRL+T', window: 'Chrome' }), { do: 'key', keys: 'ctrl+t', window: 'Chrome' });
assert.equal(typeof wf.saveWorkflow('x', '', [{ do: 'open', target: 'chrome' }, { do: 'bogus' }]), 'string', 'bad step refuses the save');
const w = wf.saveWorkflow('Work setup', 'Open my work apps', [{ do: 'open', target: 'https://mail.google.com' }, { do: 'wait', ms: 2000 }, { do: 'click', text: 'Compose' }, { do: 'type', text: 'hello' }]);
assert.equal(w.steps.length, 4);
assert.equal(wf.saveWorkflow('work setup', '', [{ do: 'wait', ms: 1 }]).id, w.id, 'same name replaces');
assert.equal(wf.listWorkflows().length, 1);
wf.saveWorkflow('Work setup', 'Open my work apps', [{ do: 'open', target: 'https://mail.google.com' }, { do: 'click', text: 'Compose', clicks: 2 }]);
assert.equal(wf.workflowFromPrompt('run work setup').name, 'Work setup');
assert.equal(wf.workflowFromPrompt('Run my work setup workflow.').name, 'Work setup');
assert.equal(wf.workflowFromPrompt('run a marathon'), null);
assert.equal(wf.workflowFromPrompt('what is work setup'), null);
assert.equal(wf.describeStep({ do: 'click', text: 'Compose', clicks: 2 }), 'double-click "Compose"');
assert.equal(wf.deleteWorkflow('work'), true);
assert.equal(wf.listWorkflows().length, 0);

// Notes go into the Notes map under Inbox.
const notes = require('../dist/main/notes.js');
const mm = require('../dist/main/mindmaps.js');
assert.equal(notes.saveNote('  call the   bank  '), 'call the bank');
notes.saveNote('buy milk');
const m = mm.findMap('Notes');
const inbox = m.root.children.find((c) => c.text === 'Inbox');
assert.deepEqual(inbox.children.map((c) => c.text), ['call the bank', 'buy milk']);
assert.throws(() => notes.saveNote('   '));
assert.equal(mm.listMaps().length, 1, 'one Notes map, reused');

// MCP permissions
const { mcpRule } = require('../dist/main/permissions.js');
assert.equal(mcpRule('claude_ai_Gmail', 'search_threads'), 'allow');
assert.equal(mcpRule('claude_ai_Gmail', 'get_thread'), 'allow');
assert.equal(mcpRule('claude_ai_Gmail', 'create_draft'), 'once');
assert.equal(mcpRule('claude_ai_Gmail', 'send_message'), 'every-time');
assert.equal(mcpRule('claude_ai_Gmail', 'trash_thread'), 'every-time');
assert.equal(mcpRule('claude_ai_Gmail', 'reply'), 'every-time');
assert.equal(mcpRule('claude_ai_Google_Calendar', 'list_events'), 'allow');
assert.equal(mcpRule('claude_ai_Google_Calendar', 'delete_event'), 'every-time');
assert.equal(mcpRule('claude_ai_Google_Calendar', 'create_event'), 'once');
assert.equal(mcpRule('claude_ai_Spotify', 'search'), 'once');
console.log('productivity features: ok');

// Weather (Open-Meteo) parsing, codes, moon.
{
  const w = require('../dist/main/weather.js');
  const a2 = require('node:assert');
  a2.equal(w.describeCode(0).kind, 'clear'); a2.equal(w.describeCode(71).text, 'Light snow'); a2.equal(w.describeCode(95).kind, 'storm');
  a2.equal(w.describeCode(48).text, 'Freezing fog'); a2.equal(w.describeCode(82).kind, 'rain'); a2.equal(w.describeCode(3).kind, 'cloudy');
  const hourly = { time: [], temperature_2m: [], precipitation_probability: [], weather_code: [] };
  for (let h = 0; h < 48; h++) { hourly.time.push(`2026-12-07T${String(h % 24).padStart(2, '0')}:00`.replace('2026-12-07', h < 24 ? '2026-12-07' : '2026-12-08')); hourly.temperature_2m.push(-5 + h / 10); hourly.precipitation_probability.push(h); hourly.weather_code.push(73); }
  const j = { timezone: 'America/Edmonton', current: { time: '2026-12-07T17:15', temperature_2m: -4.4, apparent_temperature: -9.1, relative_humidity_2m: 81, weather_code: 71, wind_speed_10m: 18, wind_direction_10m: 315, precipitation: 0.1, is_day: 0 },
    hourly, daily: { time: ['2026-12-07', '2026-12-08'], weather_code: [71, 3], temperature_2m_max: [-2, -6], temperature_2m_min: [-10, -15], precipitation_probability_max: [70, 10], sunrise: ['2026-12-07T08:39', '2026-12-08T08:40'], sunset: ['2026-12-07T16:15', '2026-12-08T16:15'], uv_index_max: [0.4, 0.5] } };
  const p = w.parseForecast(j, 'Edmonton, Alberta, CA', 1);
  a2.equal(p.now.text, 'Light snow'); a2.equal(p.now.isDay, false); a2.equal(p.now.kind, 'snow');
  a2.equal(p.hours.length, 24); a2.equal(p.hours[0].time, '2026-12-07T17:00', 'starts at the current hour');
  a2.equal(p.days.length, 2); a2.equal(p.days[1].text, 'Overcast'); a2.equal(p.days[0].sunset, '2026-12-07T16:15');
  a2.throws(() => w.parseForecast({ error: true, reason: 'bad lat' }, 'x'), /bad lat/);
  const full = w.moonPhase(new Date(Date.UTC(2026, 0, 3, 10)));
  a2.ok(Math.abs(full - 0.5) < 0.05, `3 Jan 2026 is a full moon (${full})`);
  a2.equal(w.moonName(0.5), 'Full moon'); a2.equal(w.moonName(0.01), 'New moon');
  console.log('weather: ok');
}

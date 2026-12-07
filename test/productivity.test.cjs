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

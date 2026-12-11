// 1.3 projects: the store (projects, chats, messages, memory, notes, files) and what Claude is told.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-projects-'));
const load = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? { app: { getPath: () => dir, getVersion: () => '0.0.0' } } : load.call(this, req, ...rest);
};
const P = require('../dist/main/projects.js');

let changes = 0;
P.onProjectsChange(() => { changes++; });

// Projects
assert.deepEqual(P.listProjects(), []);
const p = P.createProject('  Kitchen   renovation  ', 'Budget $25k.');
assert.equal(p.name, 'Kitchen renovation');
assert.ok(/^p[0-9a-f]{10}$/.test(p.id));
assert.ok(changes > 0, 'changes are announced');
assert.equal(P.createProject('').name, 'New project', 'a name is filled in');
assert.equal(P.findProject('kitchen')?.id, p.id);
assert.equal(P.findProject('KITCHEN RENOVATION')?.id, p.id);
assert.equal(P.findProject('nothing like it'), null);
assert.equal(P.getProject('../etc'), null, 'ids are checked');
assert.equal(P.getProject('p'), null);
P.updateProject(p.id, { name: 'Kitchen reno', notes: 'Cabinets: oak', speed: 'best' });
P.updateProject(p.id, { speed: 'ludicrous' });
assert.equal(P.getProject(p.id).speed, 'best', 'bad speeds are ignored');
assert.equal(P.getProject(p.id).name, 'Kitchen reno');
P.updateProject(p.id, { name: '   ' });
assert.equal(P.getProject(p.id).name, 'Kitchen reno', 'an empty name keeps the old one');

// Saved on disk (a fresh load reads the same thing)
const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'projects', p.id, 'project.json'), 'utf8'));
assert.equal(onDisk.notes, 'Cabinets: oak');

// Memory and notes
const f = P.addProjectFact(p.id, 'Decided   on quartz counters');
assert.equal(f.text, 'Decided on quartz counters');
assert.equal(P.addProjectFact(p.id, 'decided on quartz counters').id, f.id, 'no duplicates');
assert.equal(typeof P.addProjectFact(p.id, '   '), 'string');
assert.equal(typeof P.addProjectFact('pnope00000', 'x'), 'string');
const line = P.appendProjectNote(p.id, 'Ordered tiles');
assert.ok(/^\d{4}-\d{2}-\d{2}: Ordered tiles$/.test(line));
assert.ok(P.getProject(p.id).notes.startsWith('Cabinets: oak\n'));
assert.equal(P.forgetProjectFact(p.id, f.id), true);
assert.equal(P.forgetProjectFact(p.id, f.id), false);
P.addProjectFact(p.id, 'Contractor is Dana');

// Chats and messages
const t = P.createThread(p.id);
assert.equal(t.title, 'New chat');
assert.equal(t.started, false);
assert.ok(/^[0-9a-f-]{36}$/.test(t.sessionId), 'session ids are UUIDs');
assert.equal(P.latestThread(p.id).id, t.id);
P.addExchange(p.id, t.id, { role: 'user', text: 'What tile goes with oak cabinets and quartz?', at: new Date().toISOString() }, { role: 'ava', text: 'A warm white…', at: new Date().toISOString() });
assert.equal(P.getThread(p.id, t.id).turns, 1);
assert.equal(P.getThread(p.id, t.id).title, 'What tile goes with oak cabinets and quartz?', 'the first question names the chat');
assert.equal(P.threadMessages(p.id, t.id).length, 2);
assert.deepEqual(P.threadMessages(p.id, 'tnothere00'), []);
assert.ok(P.titleFrom('word '.repeat(40)).endsWith('…'));
assert.ok(P.titleFrom('word '.repeat(40)).length <= 49);
P.updateThread(p.id, t.id, { started: true });
assert.equal(P.getThread(p.id, t.id).started, true);
const before = P.getThread(p.id, t.id).sessionId;
P.restartThreadSession(p.id, t.id);
assert.notEqual(P.getThread(p.id, t.id).sessionId, before, 'a lost session gets a new id');
assert.equal(P.getThread(p.id, t.id).started, false);
assert.equal(P.getThread(p.id, t.id).recap, true);
const latest = P.latestThread(P.createProject('Empty').id);
assert.ok(latest && latest.title === 'New chat', 'a project with no chats gets one');

// Files
assert.equal(P.safeFileName('..\\..\\secret.txt'), 'secret.txt');
assert.equal(P.safeFileName('../../.bashrc'), 'bashrc');
assert.equal(P.safeFileName('a<b>:c?.md'), 'abc.md');
assert.equal(P.safeFileName(''), 'file.txt');
assert.deepEqual(P.addProjectFile(p.id, 'quotes.csv', 'item,price\ncabinets,9000'), { name: 'quotes.csv' });
assert.equal(typeof P.addProjectFile(p.id, 'pic.png', 'PNG\u0000\u0001'), 'string', 'binary files are refused');
assert.equal(typeof P.addProjectFile(p.id, 'empty.txt', '  '), 'string');
assert.equal(typeof P.addProjectFile(p.id, 'big.txt', 'x'.repeat(1_000_001)), 'string');
P.addProjectFile(p.id, 'spec.md', 'y'.repeat(30_000));
assert.ok(fs.existsSync(path.join(dir, 'projects', p.id, 'files', 'quotes.csv')));
assert.deepEqual(P.listProjectFiles(p.id).map((x) => x.name), ['quotes.csv', 'spec.md']);
const r1 = P.readProjectFile(p.id, 'spec');
assert.equal(r1.text.length, 20_000);
assert.equal(r1.next, 20_000);
const r2 = P.readProjectFile(p.id, 'spec.md', r1.next);
assert.equal(r2.text.length, 10_000);
assert.equal(r2.next, null);
assert.equal(typeof P.readProjectFile(p.id, 'nope'), 'string');

// What Claude is told
const prompt = P.projectPrompt(p.id, t.id);
assert.ok(prompt.includes('"Kitchen reno"'));
assert.ok(prompt.includes('Budget $25k.'), 'instructions');
assert.ok(prompt.includes('Contractor is Dana'), 'memory');
assert.ok(prompt.includes('Ordered tiles'), 'notes');
assert.ok(prompt.includes('<file name="quotes.csv">\nitem,price'), 'small files inline');
assert.ok(prompt.includes('spec.md (30 KB, read it with read_project_file)'), 'big files listed');
assert.ok(prompt.includes('What tile goes with oak'), 'a recap after a lost session');
P.updateThread(p.id, t.id, { recap: false });
assert.ok(!P.projectPrompt(p.id, t.id).includes('What tile goes with oak'), 'no recap normally');
assert.equal(P.getThread(p.id, t.id).recap, undefined);

// Summary for the window and the phone
const s = P.projectSummary(P.getProject(p.id));
assert.equal(s.threads.length, 1);
assert.equal(s.files.length, 2);
assert.ok(!('sessionId' in s.threads[0]), 'session ids stay in the main process');

// Deleting
assert.equal(P.removeProjectFile(p.id, 'quotes.csv'), true);
assert.equal(P.removeProjectFile(p.id, 'quotes.csv'), false);
assert.equal(P.deleteThread(p.id, t.id), true);
assert.ok(!fs.existsSync(path.join(dir, 'projects', p.id, 'threads', `${t.id}.json`)));
assert.equal(P.deleteProject(p.id), true);
assert.equal(P.getProject(p.id), null);
assert.ok(!fs.existsSync(path.join(dir, 'projects', p.id)));
assert.equal(P.listProjects().length, 2);

console.log('projects ok');

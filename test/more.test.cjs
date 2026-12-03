// Skills, scheduled tasks, MCP connections and history, with a stand-in for Electron.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-more-'));
const opened = [];
const stub = { app: { getPath: (k) => (k === 'home' ? dir : dir), getVersion: () => '0.0.0' }, shell: { openPath: async (p) => { opened.push(p); return ''; } } };
const load = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? stub : load.call(this, req, ...rest); };

// skills + tasks
const mem = require('../dist/main/memory.js');
const k = mem.saveSkill('Export a PDF', 'When asked to export a document as PDF', '1. File\n2. Export\n3. PDF');
assert.equal(k.name, 'Export a PDF');
assert.equal(mem.saveSkill('export a pdf', 'new desc', 'new steps').id, k.id, 'same name replaces');
assert.equal(mem.findSkill('export').steps, 'new steps', 'found by part of the name');
assert.equal(typeof mem.saveSkill('', '', ''), 'string');
const soon = new Date(Date.now() + 7200e3), pad = (n) => String(n).padStart(2, '0');
const at = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}T${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
const t = mem.addReminder('Morning brief', at, 'weekdays', 'Summarize my reminders for today');
assert.equal(t.task, 'Summarize my reminders for today'); assert.match(t.id, /^t/);
const p = mem.memoryPrompt();
assert.match(p, /Skills you saved/); assert.match(p, /scheduled task: Morning brief/);
assert.equal(mem.forget(k.id), true, 'forget removes skills too');

// MCP
process.env.APPDATA = path.join(dir, 'appdata');
fs.mkdirSync(path.join(process.env.APPDATA, 'Claude'), { recursive: true });
fs.writeFileSync(path.join(process.env.APPDATA, 'Claude', 'claude_desktop_config.json'), JSON.stringify({ mcpServers: {
  files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\\\notes'] },
  remote: { type: 'http', url: 'https://example.com/mcp' },
  'bad name!': { command: 'x' }, ghostline: { command: 'x' }, empty: {}, evil: { type: 'http', url: 'file:///C:/x' },
} }));
const mcp = require('../dist/main/mcp.js');
assert.deepEqual(mcp.listServers(), []);
const r = mcp.importFromClaudeDesktop();
assert.deepEqual(r.added.sort(), ['files', 'remote'], 'only valid servers imported');
assert.deepEqual(mcp.importFromClaudeDesktop().added, [], 'importing twice adds nothing');
mcp.setServerEnabled('remote', false);
assert.deepEqual(mcp.listServers().map((s) => [s.name, s.enabled]), [['files', true], ['remote', false]]);
const sdk = mcp.sdkServers();
assert.deepEqual(Object.keys(sdk), ['files'], 'disabled servers are not passed on');
assert.equal(sdk.files.type, 'stdio'); assert.deepEqual(sdk.files.args.slice(0, 1), ['-y']);
mcp.setServerEnabled('remote', true);
assert.equal(mcp.sdkServers().remote.type, 'http');

// history
const h = require('../dist/main/history.js');
h.addHistory('what is 2+2?', '4');
h.addHistory('', 'ignored');
h.addHistory('draw a map', '', 2);
const list = h.listHistory();
assert.equal(list.length, 2); assert.equal(list[0].q, 'draw a map'); assert.equal(list[0].visuals, 2);
for (let i = 0; i < 120; i++) h.addHistory('q' + i, 'a');
assert.equal(h.listHistory().length, 100, 'keeps the last 100');
h.clearHistory(); assert.equal(h.listHistory().length, 0);
console.log('more tests passed');

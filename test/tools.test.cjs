// Memory, reminders, the "open" safety checks and the tray-entry matching, with a stand-in for Electron.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gl-test-'));
const stub = { app: { getPath: () => dir, getVersion: () => '0.0.0' }, shell: {}, safeStorage: {} };
const load = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? stub : load.call(this, req, ...rest); };

const mem = require('../dist/main/memory.js');
const f = mem.addFact('  I am learning   Rust ');
assert.equal(f.text, 'I am learning Rust');
assert.equal(mem.addFact('i am learning rust').id, f.id, 'no duplicate facts');
assert.equal(typeof mem.addFact(''), 'string', 'empty fact refused');
const soon = new Date(Date.now() + 3600e3);
const pad = (n) => String(n).padStart(2, '0');
const local = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}T${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
const r = mem.addReminder('Stretch', local, 'daily');
assert.equal(typeof r, 'object'); assert.equal(r.repeat, 'daily');
assert.equal(Math.abs(new Date(r.due).getTime() - soon.getTime()) < 60e3, true, 'local time parsed as local');
assert.match(mem.addReminder('x', 'tomorrow-ish'), /Couldn't read/);
assert.match(mem.addReminder('x', '2001-01-01T09:00'), /already passed/);
assert.match(mem.memoryPrompt(), /learning Rust/); assert.match(mem.memoryPrompt(), /Stretch/);
assert.equal(mem.forget(f.id), true); assert.equal(mem.forget('nope'), false);
assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8')).reminders.length, 1, 'saved to disk');

const { classify } = require('../dist/main/tools.js');
assert.deepEqual(classify('https://youtube.com/watch?v=1'), { kind: 'url', value: 'https://youtube.com/watch?v=1', label: 'https://youtube.com/watch?v=1' });
assert.equal(classify('youtube.com').value, 'https://youtube.com');
assert.equal(classify('ms-settings:display').kind, 'url');
assert.equal(classify('notepad').kind, 'app');
assert.equal(classify('visual studio code').kind, 'app');
assert.equal(typeof classify('calc & del C:\\x'), 'string', 'shell tricks refused');
assert.equal(typeof classify('notepad | evil'), 'string');
assert.equal(typeof classify('file:///C:/Windows/system32/cmd.exe'), 'string', 'file: links refused');
assert.equal(typeof classify('javascript:alert(1)'), 'string');
assert.equal(classify(dir).kind, 'folder');
fs.writeFileSync(path.join(dir, 'run.bat'), 'echo hi');
assert.match(classify(path.join(dir, 'run.bat')), /only opens programs by name/, 'scripts by path refused');
assert.match(classify(path.join(dir, 'missing.txt')), /no file or folder/);

const tray = require('../dist/main/wintray.js');
const out = 'HKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\123\n    ExecutablePath    REG_SZ    {5CD7AEE2-2219-4A67-B85D-6C9CE15660CB}\\Programs\\Ghostline\\Ghostline.exe\n\nHKEY_CURRENT_USER\\Control Panel\\NotifyIconSettings\\456\n    ExecutablePath    REG_SZ    C:\\Windows\\explorer.exe\n';
const entries = tray.parseEntries(out);
assert.equal(entries.length, 2);
assert.equal(tray.matches(entries[0].exe, 'C:\\Users\\me\\AppData\\Local\\Programs\\Ghostline\\Ghostline.exe'), true, 'known-folder form matches');
assert.equal(tray.matches(entries[1].exe, 'C:\\Users\\me\\AppData\\Local\\Programs\\Ghostline\\Ghostline.exe'), false);
console.log('tools tests passed');

// Mouse steps: screenshot coordinates → screen pixels for x/y, to_x/to_y and path; every touched point listed.
{
  const Module2 = require('node:module');
  const load2 = Module2._load;
  Module2._load = function (req, ...rest) { return req === 'electron' ? { app: { on() {}, getPath: () => require('node:os').tmpdir() } } : load2.call(this, req, ...rest); };
  const { _test } = require('../dist/main/control.js');
  Module2._load = load2;
  const assert2 = require('node:assert');
  const dbl = (x, y) => ({ x: x * 2, y: y * 2 });
  const s = _test.convertStep({ do: 'drag', x: 10, y: 20, to_x: 30, to_y: 40, path: [{ x: 1, y: 2 }, { x: 'bad' }], mods: ['shift'] }, dbl);
  assert2.deepEqual([s.x, s.y, s.to_x, s.to_y], [20, 40, 60, 80]);
  assert2.deepEqual(s.path, [{ x: 2, y: 4 }]);
  assert2.deepEqual(_test.pointsOf(s), [{ x: 20, y: 40 }, { x: 2, y: 4 }, { x: 60, y: 80 }]);
  assert2.equal(typeof _test.convertStep({ do: 'move', x: 1, y: 1 }, () => null), 'string', 'no screenshot yet → explains');
  assert2.deepEqual(_test.convertStep({ do: 'click', id: 3 }, () => null), { do: 'click', id: 3 }, 'ids need no screenshot');
  console.log('mouse step tests passed');
}

// Screenshots sent to Claude must fit the API's limits exactly, or its coordinates come back scaled.
{
  const { fitScale } = require('../dist/main/shots.js');
  const assert3 = require('node:assert');
  for (const [w, h] of [[2560, 1600], [1920, 1080], [3840, 2160], [2560, 1440], [1366, 768], [5120, 1440], [1080, 1920]]) {
    const k = fitScale(w, h);
    const W = Math.round(w * k), H = Math.round(h * k);
    assert3.ok(W * H <= 1_150_000 && Math.max(W, H) <= 1568, `${w}x${h} → ${W}x${H}`);
  }
  assert3.equal(fitScale(800, 600), 1, 'small pictures stay as they are');
  console.log('screenshot size tests passed');
}

// Mods: the ava-mod/1 format, the store (incl. turning old workflows into mods), script approvals, finding a mod
// from what you typed, schedules, the runner (with a pretend computer), dry runs, and real scripts.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-mods-'));
const load = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? { app: { getPath: () => dir, getVersion: () => '0.0.0' }, globalShortcut: { register: () => true, unregister() {}, isRegistered: () => false } } : load.call(this, req, ...rest);
};

(async () => {
  // Old workflows become mods with a button, once.
  fs.writeFileSync(path.join(dir, 'workflows.json'), JSON.stringify([{ id: 'w1', name: 'Morning', description: 'Open mail', steps: [{ do: 'open', target: 'https://mail.google.com' }, { do: 'wait', ms: 1500 }] }, { id: 'w2', name: 'Broken', steps: [{ do: 'nope' }] }]));
  const mods = require('../dist/main/mods.js');
  const list0 = mods.listMods();
  assert.equal(list0.length, 1, 'the broken workflow is skipped');
  assert.equal(list0[0].name, 'Morning');
  assert.deepEqual(list0[0].triggers, [{ on: 'button' }]);
  assert.ok(fs.existsSync(path.join(dir, 'workflows.migrated.json')) && !fs.existsSync(path.join(dir, 'workflows.json')));

  // Checking a mod
  const C = mods.cleanMod;
  assert.match(C({ name: 'x', steps: [] }), /at least one step/);
  assert.match(C({ name: '', steps: [{ do: 'wait' }] }), /needs a name/);
  assert.match(C({ format: 'ava-mod/9', name: 'x', steps: [{ do: 'wait' }] }), /ava-mod\/1/);
  assert.match(C({ name: 'x', steps: [{ do: 'tool', name: 'mod' }] }), /can't run the mod tool/);
  assert.match(C({ name: 'x', steps: [{ do: 'ask', prompt: 'hi', save: 'Bad Name' }] }), /short name/);
  assert.match(C({ name: 'x', triggers: [{ on: 'hotkey', keys: 'M' }], steps: [{ do: 'wait' }] }), /hotkey/);
  assert.match(C({ name: 'x', triggers: [{ on: 'schedule', time: '25:00' }], steps: [{ do: 'wait' }] }), /HH:MM/);
  assert.match(C({ name: 'x', triggers: [{ on: 'event', event: 'app_open' }], steps: [{ do: 'wait' }] }), /needs the app/);
  assert.match(C({ name: 'x', inputs: [{ id: 'a', kind: 'choice' }], steps: [{ do: 'wait' }] }), /no choices/);
  assert.match(C({ name: 'x', steps: [{ do: 'read_clipboard' }] }), /needs save/);
  const deep = { do: 'if', when: { var: 'a', op: 'empty' }, then: [{ do: 'if', when: { var: 'a', op: 'empty' }, then: [{ do: 'if', when: { var: 'a', op: 'empty' }, then: [{ do: 'if', when: { var: 'a', op: 'empty' }, then: [] }] }] }] };
  assert.match(C({ name: 'x', steps: [deep] }), /3 deep/);
  assert.match(C({ name: 'x', steps: Array.from({ length: 81 }, () => ({ do: 'wait' })) }), /Too many steps/);
  const good = C({
    name: '  Study   prep ', icon: '📚📚📚', description: 'Get ready',
    triggers: [{ on: 'hotkey', keys: 'Ctrl + Alt + M' }, { on: 'phrase', text: 'Start STUDY prep!' }, { on: 'schedule', days: [1, 2, 9], time: '08:30' }, { on: 'button' }, { on: 'button' }],
    inputs: [{ id: 'course', label: 'Which course?', kind: 'choice', choices: ['Calc', 'Physics'], default: 'Calc' }],
    steps: [
      { do: 'tool', name: 'study_start', input: { minutes: 50, note: '{{course}}' } },
      { do: 'ask', prompt: 'Quiz me on {{course}}', save: 'quiz', screen: 'yes' },
      { do: 'if', when: { var: 'quiz', op: 'contains', value: 'derivative' }, then: [{ do: 'show', text: '{{quiz}}' }], else: [] },
      { do: 'script', code: 'echo hi', shell: 'weird', timeout: 99999 },
    ],
  });
  assert.equal(typeof good, 'object', good);
  assert.equal(good.name, 'Study prep');
  assert.equal(good.icon, '📚📚', 'two characters at most');
  assert.deepEqual(good.triggers.slice(0, 3), [{ on: 'hotkey', keys: 'Ctrl+Alt+M' }, { on: 'phrase', text: 'start study prep' }, { on: 'schedule', days: [1, 2], time: '08:30' }]);
  assert.equal(good.triggers.length, 4, 'duplicate button dropped');
  assert.equal(good.steps[1].screen, undefined, 'screen only when true');
  assert.equal(good.steps[2].else, undefined, 'empty else dropped');
  assert.deepEqual([good.steps[3].shell, good.steps[3].timeout], ['auto', 600]);

  // What it can do
  const needs = mods.needsOf(good);
  assert.deepEqual([needs.scripts, needs.claude, needs.control, needs.tools], [1, true, false, ['study_start']]);
  const words = mods.needsText(needs);
  assert.equal(words[0].level, 'danger');
  assert.match(words[0].text, /script/);

  // Store: save, same name replaces, rename keeps id, name clash refused
  const s1 = mods.saveMod(good);
  assert.equal(typeof s1, 'object');
  const s2 = mods.saveMod({ ...good, id: s1.id, name: 'Study prep 2' });
  assert.equal(s2.id, s1.id, 'renaming keeps the file');
  assert.equal(mods.listMods().length, 2);
  assert.match(mods.saveMod({ name: 'Morning', steps: [{ do: 'wait' }], id: s1.id }), /already a mod called/);
  assert.equal(mods.findMod('study').id, s1.id);

  // Script approvals live outside the mod file, and changing a script needs approval again.
  assert.equal(mods.scriptsApproved(s2), false);
  mods.approveScripts(s2);
  assert.equal(mods.scriptsApproved(mods.getMod(s1.id)), true);
  assert.ok(!fs.readFileSync(path.join(dir, 'mods', `${s1.id}.avamod`), 'utf8').includes('approv'));
  const changedScript = mods.saveMod({ ...s2, steps: s2.steps.map((s) => (s.do === 'script' ? { ...s, code: 'echo bye' } : s)) });
  assert.equal(mods.scriptsApproved(changedScript), false);
  assert.equal(mods.scriptsApproved(list0[0]), true, 'no scripts: nothing to approve');

  // Export → import: a new copy, turned off, never approved.
  mods.approveScripts(changedScript);
  const copy = mods.importMod(mods.exportMod(changedScript));
  assert.notEqual(copy.id, changedScript.id);
  assert.equal(copy.name, 'Study prep 2 (2)');
  assert.equal(copy.enabled, false);
  assert.equal(mods.scriptsApproved(copy), false);
  assert.match(mods.importMod('not json'), /not JSON/);

  // Finding a mod from what you typed: phrases (enabled mods only) and "run <name>".
  mods.saveMod({ ...changedScript, triggers: [{ on: 'phrase', text: 'focus time' }] });
  assert.equal(mods.modFromPrompt('Focus time!').id, changedScript.id);
  assert.equal(mods.modFromPrompt('hey Ava, focus time').id, changedScript.id);
  assert.equal(mods.modFromPrompt('run morning').name, 'Morning');
  assert.equal(mods.modFromPrompt('Run my morning workflow.').name, 'Morning');
  assert.equal(mods.modFromPrompt('what is focus time'), null);
  mods.setModEnabled(changedScript.id, false);
  assert.equal(mods.modFromPrompt('focus time'), null, 'off mods don\'t answer');

  // The old workflow names still work (panel, Home, phone, tray): enabled mods with a button.
  const wf = require('../dist/main/workflows.js');
  assert.deepEqual(wf.listWorkflows().map((w) => w.name), ['Morning']);
  const w = wf.saveWorkflow('Work setup', 'Open my work apps', [{ do: 'open', target: 'https://mail.google.com' }]);
  assert.deepEqual(w.triggers, [{ on: 'button' }]);
  assert.equal(wf.saveWorkflow('work setup', '', [{ do: 'wait', ms: 1 }]).id, w.id, 'same name replaces');
  assert.equal(wf.deleteWorkflow('work'), true);

  // Schedules: due once per matching minute and day.
  const sch = mods.saveMod({ name: 'Weekday 8:30', triggers: [{ on: 'schedule', days: [1, 2, 3, 4, 5], time: '08:30' }], steps: [{ do: 'wait' }] });
  const mon = new Date(2026, 11, 14, 8, 30); // a Monday
  assert.deepEqual(mods.dueScheduled(mods.listMods(), mon).map((d) => d.mod.id), [sch.id]);
  assert.deepEqual(mods.dueScheduled(mods.listMods(), new Date(2026, 11, 13, 8, 30)), [], 'Sunday');
  assert.deepEqual(mods.dueScheduled(mods.listMods(), new Date(2026, 11, 14, 8, 31)), []);

  // Values
  assert.equal(mods.fill('Hi {{name}}, {{ missing }}!', { name: 'Ava' }), 'Hi Ava, !');
  assert.ok(mods.holds({ var: 'a', op: 'yes' }, { a: 'Yes please' }));
  assert.ok(mods.holds({ var: 'a', op: 'contains', value: 'DERIV' }, { a: 'the derivative' }));
  assert.ok(!mods.holds({ var: 'a', op: 'not_empty' }, { a: '  ' }));

  // The runner, on a pretend computer.
  const { execMod, dryRun } = require('../dist/main/modRun.js');
  const did = [];
  let clip = 'copied text';
  const host = {
    open: async (t) => { did.push(`open ${t}`); return t === 'bad' ? 'no such app' : null; },
    act: async (w, s) => { did.push(`${s.do} ${w} ${s.text ?? s.keys ?? ''}`.trim()); },
    click: async (w, t) => { did.push(`click ${t}`); },
    ask: async (p) => { did.push(`ask ${p}`); return p.includes('quiz') ? 'Q1: what is a derivative?' : 'ok'; },
    tool: async (n, i) => { did.push(`tool ${n} ${JSON.stringify(i)}`); return n === 'fails' ? { text: 'nope', isError: true } : { text: 'Study mode on.' }; },
    confirm: async (t, d) => { did.push(`confirm ${d}`); return d.includes('Yes?'); },
    show: (t, x) => did.push(`show ${t}: ${x}`),
    notify: (t, x, p) => did.push(`notify ${x}${p ? ' +phone' : ''}`),
    copy: (t) => { clip = t; },
    paste: () => clip,
    script: async (code, shell, env) => { did.push(`script ${env.AVA_COURSE}`); return { code: 0, out: 'from script\n' }; },
    stopped: () => false,
    sleep: async () => {},
  };
  const m = C({
    name: 'Runner', inputs: [{ id: 'course', label: 'Course', default: 'Calc' }],
    steps: [
      { do: 'read_clipboard', save: 'clip' },
      { do: 'tool', name: 'study_start', input: { minutes: 50, about: '{{course}}' }, save: 'started' },
      { do: 'ask', prompt: 'quiz me on {{course}} using {{clip}}', save: 'quiz' },
      { do: 'if', when: { var: 'quiz', op: 'contains', value: 'derivative' }, then: [{ do: 'set', var: 'topic', value: 'calculus' }], else: [{ do: 'set', var: 'topic', value: 'other' }] },
      { do: 'type', text: '{{topic}}: {{quiz}}', window: 'Notes' },
      { do: 'script', code: 'echo $AVA_COURSE', save: 'out' },
      { do: 'confirm', text: 'Yes? {{out}}', save: 'ok' },
      { do: 'copy', text: '{{out}} / {{ok}}' },
      { do: 'notify', text: 'Done with {{course}}', phone: true },
    ],
  });
  const logs = [];
  const r = await execMod(m, { course: 'Physics' }, host, (l) => logs.push(l));
  assert.equal(r.ok, true, r.text);
  assert.deepEqual(did, [
    'tool study_start {"minutes":50,"about":"Physics"}',
    'ask quiz me on Physics using copied text',
    'type Notes calculus: Q1: what is a derivative?',
    'script Physics',
    'confirm Yes? from script',
    'notify Done with Physics +phone',
  ]);
  assert.equal(clip, 'from script / yes');
  assert.equal(r.vars.started, 'Study mode on.');
  assert.ok(logs.some((l) => l.state === 'note' && /yes$/.test(l.text)), 'the if says which way it went');
  assert.ok(logs.some((l) => l.at === '4.then.1' && l.state === 'ok'));

  // Failures stop the mod and say where; No stops it; a stop step ends it normally; Esc stops between steps.
  did.length = 0;
  let r2 = await execMod(C({ name: 'F', steps: [{ do: 'open', target: 'bad' }, { do: 'wait' }] }), {}, host);
  assert.equal(r2.ok, false);
  assert.match(r2.text, /stopped at step 1 \(open bad\): no such app/);
  r2 = await execMod(C({ name: 'F', steps: [{ do: 'tool', name: 'fails', input: {} }] }), {}, host);
  assert.match(r2.text, /step 1.*nope/);
  r2 = await execMod(C({ name: 'N', steps: [{ do: 'confirm', text: 'Really?' }, { do: 'show', text: 'never' }] }), {}, host);
  assert.equal(r2.ok, false); assert.match(r2.text, /you said no/); assert.ok(!did.some((d) => d.includes('never')));
  r2 = await execMod(C({ name: 'S', steps: [{ do: 'stop', text: 'Nothing to do today.' }, { do: 'show', text: 'never' }] }), {}, host);
  assert.equal(r2.ok, true); assert.equal(r2.text, 'Nothing to do today.');
  let n = 0;
  r2 = await execMod(C({ name: 'E', steps: [{ do: 'wait' }, { do: 'wait' }, { do: 'wait' }] }), {}, { ...host, stopped: () => n++ >= 2 });
  assert.equal(r2.ok, false); assert.match(r2.text, /step 3 \(Esc\)/);

  // Dry run fills in what it can.
  const dry = dryRun(m, { course: 'Physics' });
  assert.match(dry[1], /use study_start/);
  assert.match(dry[2], /ask Claude "quiz me on Physics using <clip>"/);
  assert.match(dry[3], /^4\. if quiz contains "derivative"/);
  assert.match(dry[4], /^ {3}4\.then\.1\. topic = "calculus"/);

  // A real script (zsh isn't everywhere: bash here), with values as environment variables, never in the code.
  const { runScript, shellFor } = require('../dist/main/modScript.js');
  assert.match(shellFor('cmd', 'darwin'), /only runs on Windows/);
  assert.match(shellFor('zsh', 'win32'), /can't run on Windows/);
  assert.equal(shellFor('auto', 'win32').ext, '.ps1');
  if (process.platform !== 'win32') {
    const out = await runScript('echo "hello $AVA_NAME"\nexit 3', 'bash', { AVA_NAME: '$(rm -rf nothing) "quoted"' }, 10_000);
    assert.equal(out.code, 3);
    assert.equal(out.out.trim(), 'hello $(rm -rf nothing) "quoted"', 'a value is data, never code');
    const slow = await runScript('sleep 5', 'bash', {}, 300);
    assert.match(slow.out, /stopped after/);
  } else {
    const out = await runScript('$x = "hello $env:AVA_NAME"\nWrite-Output $x\nWrite-Output "ünï"\nexit 3', 'powershell', { AVA_NAME: '$(Get-Date) "quoted"' }, 30_000);
    assert.equal(out.code, 3, out.out);
    assert.deepEqual(out.out.trim().split(/\r?\n/), ['hello $(Get-Date) "quoted"', 'ünï'], 'a value is data, never code');
    const c = await runScript('@echo off\necho %AVA_NAME%', 'cmd', { AVA_NAME: 'from cmd' }, 30_000);
    assert.equal(c.out.trim(), 'from cmd');
  }

  // The Ava guide documents every step and trigger kind the checker accepts.
  for (const k of ['open', 'wait', 'focus', 'key', 'type', 'click', 'scroll', 'ask', 'tool', 'set', 'confirm', 'show', 'notify', 'copy', 'read_clipboard', 'script', 'if', 'stop']) assert.ok(mods.MOD_GUIDE.includes(`"do":"${k}"`), k);
  for (const k of ['button', 'hotkey', 'phrase', 'schedule', 'event']) assert.ok(mods.MOD_GUIDE.includes(`"on":"${k}"`), k);

  console.log('mods: ok');
})().catch((e) => { console.error(e); process.exit(1); });

// 1.9 Study mode: the session clock (Pomodoro, ending early after the delay), schedules, the blocklist lock during a
// session, stats, and the PC's enforcement (proxy auto-config file, closing blocked programs) with a stand-in Windows.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const vm = require('node:vm');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-study-'));
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => dir, getVersion: () => '0.0.0', on() {} }, Notification: class { show() {} } };
  return load.call(this, req, ...rest);
};
const S = require('../dist/main/study.js');
const { makeStudyTools } = require('../dist/main/studyTools.js');
const tools = Object.fromEntries(makeStudyTools().map((t) => [t.name, t]));

// A stand-in Windows: running programs, the proxy setting, notifications.
let running = ['explorer.exe', 'steam.exe', 'code.exe'];
let pac = 'http://corp.example/proxy.pac';
const killed = [], notes = [];
S.setStudyPlatform({
  os: 'win32', // the Windows rules (program names end in .exe); the Mac's are checked at the end
  processes: async () => running,
  kill: async (n) => { killed.push(n); running = running.filter((x) => x !== n); },
  getPac: async () => pac,
  setPac: async (u) => { pac = u; },
  notify: (t, b) => notes.push(`${t}: ${b}`),
});

const MIN = 60_000;
// A Monday, 7pm, at least a day from now: the proxy file Ava serves is decided by the real clock, so the test's
// session must not be over yet in real time (a fixed date made this test fail once that date had passed).
const T0 = (() => { const d = new Date(Date.now() + 86_400_000); d.setHours(19, 0, 0, 0); while (d.getDay() !== 1) d.setDate(d.getDate() + 1); return d.getTime(); })();

(async () => {
  // ---- cleaning -------------------------------------------------------------------------------------------------------
  assert.equal(S.cleanSite('https://www.YouTube.com/watch?v=1'), 'youtube.com');
  assert.equal(S.cleanSite('*.reddit.com'), 'reddit.com');
  assert.equal(S.cleanSite('not a site'), '');
  assert.equal(S.cleanApp('C:\\Games\\Steam\\Steam.exe'), 'steam.exe');
  assert.equal(S.cleanApp('discord'), 'discord.exe');
  let r = S.setStudySettings({ apps: ['steam.exe', 'explorer.exe', 'Ava.exe', 'taskmgr'], android: [{ pkg: 'com.instagram.android', label: 'Instagram' }, { pkg: 'io.github.whudsontosh.ava', label: 'Ava' }, { pkg: 'com.android.dialer', label: 'Phone' }] }, T0);
  assert.deepEqual(r.state.settings.apps, ['steam.exe'], "Windows, Ava and Task Manager can't be blocked");
  assert.deepEqual(r.state.settings.android.map((a) => a.pkg), ['com.instagram.android'], "Ava and the phone app can't be blocked");
  assert.ok(r.state.settings.sites.includes('youtube.com'), 'starts with common distractions');

  // ---- the clock ------------------------------------------------------------------------------------------------------
  const pom = { id: 'x', start: T0, end: T0 + 180 * MIN, source: 'button', pomodoro: { work: 50, brk: 10 } };
  assert.deepEqual(S.phaseAt(pom, T0 + 10 * MIN), { phase: 'study', until: T0 + 50 * MIN });
  assert.deepEqual(S.phaseAt(pom, T0 + 55 * MIN), { phase: 'break', until: T0 + 60 * MIN });
  assert.equal(S.phaseAt(pom, T0 + 61 * MIN).phase, 'study');
  assert.equal(Math.round(S.studiedMinutes(pom, T0 + 125 * MIN)), 105, '50 + 50 + 5, breaks not counted');
  assert.equal(S.phaseAt({ ...pom, endAt: T0 + 20 * MIN }, T0 + 10 * MIN).until, T0 + 20 * MIN, 'stopping early cuts the phase');

  // ---- a session ------------------------------------------------------------------------------------------------------
  assert.equal(S.locked(T0), false);
  let st = S.startStudy({ minutes: 90, pomodoro: false }, T0);
  assert.ok(st.active && st.locked && st.phase === 'study');
  assert.equal(st.session.end, T0 + 90 * MIN);
  st = S.startStudy({ minutes: 30 }, T0 + MIN);
  assert.equal(st.session.end, T0 + 90 * MIN, 'a shorter start changes nothing');
  st = S.startStudy({ minutes: 120 }, T0 + MIN);
  assert.equal(st.session.end, T0 + 121 * MIN, 'a longer one extends');

  // During a session nothing can be unblocked, but more can be blocked.
  r = S.setStudySettings({ sites: ['youtube.com'], delayMin: 0 }, T0 + 2 * MIN);
  assert.match(r.error, /add to the blocklist now/);
  assert.ok(r.state.settings.sites.includes('reddit.com'), 'nothing removed');
  assert.equal(r.state.settings.delayMin, 5, "the delay can't be cut mid-session");
  r = S.setStudySettings({ sites: [...r.state.settings.sites, 'news.ycombinator.com'] }, T0 + 2 * MIN);
  assert.ok(!r.error && r.state.settings.sites.includes('news.ycombinator.com'));

  // ---- the PC's lock --------------------------------------------------------------------------------------------------
  await S.enforce(T0 + 3 * MIN);
  assert.match(pac, /^http:\/\/127\.0\.0\.1:\d+\/study\.pac/, 'the proxy file is set');
  assert.deepEqual(killed, ['steam.exe'], 'a blocked program is closed');
  const port = Number(pac.match(/:(\d+)\//)[1]);
  // The proxy file sends blocked sites (and their subdomains) to Ava, the rest direct.
  const pacText = await new Promise((res) => http.get(`http://127.0.0.1:${port}/study.pac`, (x) => { let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => res(b)); }));
  const ctx = { dnsDomainIs: (h, d) => h.endsWith(d) };
  vm.createContext(ctx); vm.runInContext(pacText, ctx);
  assert.equal(ctx.FindProxyForURL('https://m.youtube.com/', 'm.youtube.com'), `PROXY 127.0.0.1:${port}`);
  assert.equal(ctx.FindProxyForURL('https://youtube.com/', 'youtube.com'), `PROXY 127.0.0.1:${port}`);
  assert.equal(ctx.FindProxyForURL('https://notyoutube.com/', 'notyoutube.com'), 'DIRECT', 'not a suffix match on the bare name');
  assert.equal(ctx.FindProxyForURL('https://d2l.ucalgary.ca/', 'd2l.ucalgary.ca'), 'DIRECT');
  // A browser asking the "proxy" for a blocked site is turned away, and the try is counted.
  const reply = await new Promise((res) => { const s = net.connect(port, '127.0.0.1', () => s.write('CONNECT www.reddit.com:443 HTTP/1.1\r\nHost: www.reddit.com:443\r\n\r\n')); let b = ''; s.on('data', (c) => { b += c; }); s.on('end', () => res(b)); s.on('close', () => res(b)); });
  assert.match(reply, /^HTTP\/1\.1 403/);
  st = S.studyState();
  assert.ok(st.stats.recent.some((x) => x.what === 'reddit.com' && x.device === 'this PC'), 'the try is in the stats');
  assert.ok(notes.some((n) => /reddit\.com is blocked/.test(n)), 'and the user is told');
  S.noteAttempt('reddit.com', 'this PC'); // a retry within 30 s
  assert.equal(S.studyState().stats.recent.filter((x) => x.what === 'reddit.com').length, 1, 'retries count once');

  // ---- ending early ---------------------------------------------------------------------------------------------------
  st = S.requestStop(T0 + 10 * MIN);
  assert.equal(st.session.endAt, T0 + 15 * MIN, 'unlocks after the 5-minute delay');
  assert.ok(S.locked(T0 + 14 * MIN), 'still locked during the delay');
  st = S.cancelStop(T0 + 11 * MIN);
  assert.equal(st.session.endAt, undefined, 'changed their mind');
  S.requestStop(T0 + 12 * MIN);
  assert.ok(!S.locked(T0 + 17.5 * MIN), 'unlocked after the delay');
  S.tick(T0 + 18 * MIN);
  await new Promise((r) => setTimeout(r, 50));
  await S.enforce(T0 + 18 * MIN);
  assert.equal(pac, 'http://corp.example/proxy.pac', "the user's own proxy setting is put back");
  st = S.studyState(T0 + 18 * MIN);
  assert.ok(!st.active);
  assert.equal(st.stats.today.minutes, 17, 'minutes studied, to the early end');

  // ---- Pomodoro breaks unlock -----------------------------------------------------------------------------------------
  const T1 = T0 + 60 * MIN;
  S.startStudy({ minutes: 120, pomodoro: true }, T1);
  assert.ok(S.locked(T1 + 5 * MIN));
  assert.ok(!S.locked(T1 + 52 * MIN), 'a break unlocks everything');
  S.tick(T1 + 5 * MIN); S.tick(T1 + 52 * MIN);
  assert.ok(notes.some((n) => n.startsWith('Break time')), 'the break is announced');
  S.requestStop(T1 + 53 * MIN); S.tick(T1 + 60 * MIN);
  assert.ok(!S.studyState(T1 + 60 * MIN).active);

  // ---- schedule -------------------------------------------------------------------------------------------------------
  S.setStudySettings({ schedule: [{ id: 'eve', days: [1, 2, 3, 4], start: '21:30', end: '23:00', on: true }, { id: 'late', days: [5], start: '23:00', end: '01:00', on: true }] }, T1 + 61 * MIN);
  const mon2130 = new Date(2026, 11, 14, 21, 45).getTime();
  assert.equal(S.scheduledWindow(mon2130)?.key, 'eve@2026-12-14');
  assert.equal(S.scheduledWindow(new Date(2026, 11, 14, 23, 5).getTime()), null);
  assert.equal(S.scheduledWindow(new Date(2026, 11, 19, 0, 30).getTime())?.key, 'late@2026-12-18', 'a window past midnight belongs to the day it started');
  S.tick(mon2130);
  st = S.studyState(mon2130);
  assert.ok(st.active && st.session.source === 'schedule');
  assert.equal(st.session.end, new Date(2026, 11, 14, 23, 0).getTime(), 'until the window ends');
  // Ended early, it doesn't start again in the same window.
  S.requestStop(mon2130); S.tick(mon2130 + 6 * MIN); S.tick(mon2130 + 7 * MIN);
  assert.ok(!S.studyState(mon2130 + 7 * MIN).active, 'not restarted in the same window');
  assert.equal(S.studyState(new Date(2026, 11, 15, 12, 0).getTime()).nextScheduled, new Date(2026, 11, 15, 21, 30).getTime());

  // ---- saved --------------------------------------------------------------------------------------------------------
  S.resetStudyForTests();
  assert.ok(S.studyState().settings.sites.includes('news.ycombinator.com'), 'settings are kept on disk');

  // ---- Ava's tools ----------------------------------------------------------------------------------------------------
  S.setStudySettings({ schedule: [] });
  let t = await tools.study_start.run({ minutes: 45 });
  assert.match(t.text, /Study mode is ON until/);
  t = await tools.study_block.run({ add_sites: ['https://www.twitch.tv/x'], remove_sites: ['youtube.com'] });
  assert.match(t.text, /remove things after the session/, "Ava can't unblock mid-session either");
  assert.match(t.text, /youtube\.com/);
  t = await tools.study_stop.run({});
  assert.match(t.text, /unlocks at .*5-minute delay/, 'Ava asks to stop; the delay still applies');
  t = await tools.study_status.run({});
  assert.match(t.text, /stopping early/);

  // ---- the Mac's rules ---------------------------------------------------------------------------------------------------
  assert.equal(S.macAppOf('/Applications/Discord.app/Contents/Frameworks/Discord Helper.app/Contents/MacOS/Discord Helper'), 'discord');
  assert.equal(S.macAppOf('/usr/libexec/trustd'), null);
  S.setStudyPlatform({ os: 'darwin' });
  assert.equal(S.cleanApp('/Applications/Steam.app'), 'steam');
  assert.equal(S.cleanApp('Discord.app/'), 'discord');
  await tools.study_stop.run({}); // (already stopping)
  S.setStudyPlatform({ os: 'win32' });

  await S.stopStudyClock();
  console.log('study: ok');
})().catch((e) => { console.error(e); process.exit(1); });

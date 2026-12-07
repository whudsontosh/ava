// Settings → Self-test: checks the parts that only work on a real Windows PC, in a few seconds, with a hint for
// anything that fails. The panel adds the microphone check (it can see audio devices).
import { app, screen } from 'electron';
import fs from 'node:fs';
import type { SelfTestItem } from '../shared/api';
import { claudeBinary, refreshClaudeAuth } from './claudecode';
import { cursorTest, handsAvailable, ocrCheck, screenInfo, shot, speechCheck } from './hands';
import { getSettings } from './settings';
import { logPath, recentLog } from './log';
import { lastShotHow } from './overlay';
import { captureRect, cursorPhysical, monitorAt } from './capture';

const item = (name: string, ok: boolean | null, detail: string): SelfTestItem => ({ name, ok, detail });

export async function runSelfTest(): Promise<SelfTestItem[]> {
  const out: SelfTestItem[] = [];
  out.push(item('Ava', true, `Version ${app.getVersion()}, ${screen.getAllDisplays().length} monitor(s)`));

  // Claude
  if (!claudeBinary()) out.push(item('Claude Code', false, 'The bundled Claude Code is missing: reinstall Ava.'));
  else if (getSettings().authMode === 'apikey') out.push(item('Claude', null, 'Using an API key (sign-in not checked).'));
  else {
    const a = await refreshClaudeAuth(15_000);
    out.push(item('Claude sign-in', a.loggedIn, a.loggedIn ? `Signed in (${a.method}).` : 'Not signed in: Settings → Sign in with Claude.'));
  }

  if (!handsAvailable()) {
    out.push(item('Windows helper', null, 'Only checked on Windows.'));
    return out;
  }

  // Screenshots (inside Ava): which monitor Windows says the mouse is on, and whether it can be captured.
  try {
    const c = cursorPhysical();
    const mon = c ? monitorAt(c) : null;
    const cap = mon ? captureRect({ x: mon.x, y: mon.y, w: Math.min(64, mon.w), h: Math.min(64, mon.h) }) : null;
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const ew = Math.round(d.bounds.width * d.scaleFactor), eh = Math.round(d.bounds.height * d.scaleFactor);
    const agree = !!mon && Math.abs(mon.w - ew) <= 2 && Math.abs(mon.h - eh) <= 2;
    out.push(item('Screenshots of the screen you\'re on', !!(mon && cap) && agree,
      mon ? `Windows: mouse at ${c!.x},${c!.y}, on the ${mon.w}×${mon.h} monitor at ${mon.x},${mon.y}${cap ? ', captured fine' : ', but capturing it failed'}. Ava's windows: the ${ew}×${eh} monitor (${Math.round(d.scaleFactor * 100)}%).${agree ? '' : ' These disagree: send this line to Claude.'}`
        : 'Couldn\'t ask Windows where the mouse is.'));
  } catch (e) { out.push(item('Screenshots of the screen you\'re on', false, e instanceof Error ? e.message : String(e))); }
  out.push(item('Last screenshot taken', /^(Windows|helper)/.test(lastShotHow) ? true : lastShotHow === 'none yet' ? null : false, lastShotHow));

  // The helper: starts, sees real pixels.
  try {
    const s = await screenInfo();
    out.push(item('Windows helper', s.awareness === 2, s.awareness === 2 ? 'Running, using real screen pixels.' : `Running, but Windows reports DPI mode ${s.awareness} (should be 2): clicks may land off on scaled screens.`));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const av = /malicious|antivirus|blocked/i.test(msg);
    out.push(item('Windows helper', false, av ? 'Blocked by your antivirus (Windows Security). App control, text reading and workflows need it; screenshots don\'t.' : `Didn't start: ${msg}. App control, text reading and workflows need it.`));
    const problems = recentLog(30).filter((l) => /fail|differs|exited|couldn't|empty/i.test(l)).slice(-4);
    if (problems.length) out.push(item('Recent problems', false, problems.map((l) => l.slice(11, 19) + ' ' + l.slice(25)).join(' · ') + ` (full log: ${logPath()})`));
    return out;
  }

  // Screenshot of the monitor under the mouse, matched to Electron's idea of that monitor.
  let mon: [number, number, number, number] | null = null;
  try {
    const r = await shot({});
    mon = r.bounds;
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const k = d.scaleFactor;
    const o = process.platform === 'win32' ? screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y }) : { x: d.bounds.x, y: d.bounds.y };
    const same = Math.abs(r.bounds[2] - Math.round(d.bounds.width * k)) <= 2 && Math.abs(r.bounds[3] - Math.round(d.bounds.height * k)) <= 2;
    const all = screen.getAllDisplays().map((x) => `${Math.round(x.bounds.width * x.scaleFactor)}×${Math.round(x.bounds.height * x.scaleFactor)} @${Math.round(x.scaleFactor * 100)}%`).join(', ');
    out.push(item('Screenshot (monitor with the mouse)', same,
      `Helper sees the mouse at ${r.cursor[0]},${r.cursor[1]} on a ${r.bounds[2]}×${r.bounds[3]} monitor at ${r.bounds[0]},${r.bounds[1]}. ` +
      `Ava's windows think it's the ${Math.round(d.bounds.width * k)}×${Math.round(d.bounds.height * k)} monitor at ${o.x},${o.y} (${Math.round(k * 100)}%). Monitors: ${all}.` +
      (same ? '' : ' These disagree: send this line to Claude.')));
    fs.promises.unlink(r.file).catch(() => {});
  } catch (e) { out.push(item('Screenshot', false, e instanceof Error ? e.message : String(e))); }

  // Mouse: put it at the middle of this monitor; Windows and Electron must both agree where it is.
  if (mon) {
    try {
      const tx = mon[0] + Math.round(mon[2] / 2), ty = mon[1] + Math.round(mon[3] / 2);
      const r = await cursorTest(tx, ty);
      const off = Math.hypot(r.got[0] - tx, r.got[1] - ty);
      out.push(item('Mouse position', off <= 2, off <= 2 ? 'Lands exactly where it should.' : `Off by ${Math.round(off)} px (asked ${tx},${ty}, got ${r.got[0]},${r.got[1]}).`));
    } catch (e) { out.push(item('Mouse position', false, e instanceof Error ? e.message : String(e))); }
  }

  try {
    const o = await ocrCheck();
    out.push(item('Reading text on screen', o.ok, o.ok ? `Windows text recognition ready (${o.language}).` : o.error || 'Not available.'));
  } catch (e) { out.push(item('Reading text on screen', false, e instanceof Error ? e.message : String(e))); }

  try {
    const sp = await speechCheck();
    out.push(item('Speech recognition (hold Ctrl+Alt)', sp.recognizers > 0, sp.recognizers > 0 ? `${sp.recognizers} Windows speech recognizer(s) installed.` : 'No Windows speech recognizer: Settings → Time & language → Speech, add a speech language.'));
  } catch (e) { out.push(item('Speech recognition', false, e instanceof Error ? e.message : String(e))); }

  const problems = recentLog(30).filter((l) => /fail|differs|exited|couldn't|empty/i.test(l)).slice(-4);
  if (problems.length) out.push(item('Recent problems', false, problems.map((l) => l.slice(11, 19) + ' ' + l.slice(25)).join(' · ') + ` (full log: ${logPath()})`));
  out.push(item('App control', getSettings().allowControl ? true : null, getSettings().allowControl ? 'On (asks before each app).' : 'Off: turn on "Control apps" to let Ava click and type.'));
  return out;
}

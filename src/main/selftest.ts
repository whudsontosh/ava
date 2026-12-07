// Settings → Self-test: checks the parts that only work on a real Windows PC, in a few seconds, with a hint for
// anything that fails. The panel adds the microphone check (it can see audio devices).
import { app, screen } from 'electron';
import type { SelfTestItem } from '../shared/api';
import { claudeBinary, refreshClaudeAuth } from './claudecode';
import { cursorTest, handsAvailable, ocrCheck, screenInfo, shot, speechCheck } from './hands';
import { getSettings } from './settings';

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

  // The helper: starts, sees real pixels.
  try {
    const s = await screenInfo();
    out.push(item('Windows helper', s.awareness === 2, s.awareness === 2 ? 'Running, using real screen pixels.' : `Running, but Windows reports DPI mode ${s.awareness} (should be 2): clicks may land off on scaled screens.`));
  } catch (e) {
    out.push(item('Windows helper', false, `Didn't start: ${e instanceof Error ? e.message : String(e)}. App control, screenshots and text reading need it.`));
    return out;
  }

  // Screenshot of the monitor under the mouse, matched to Electron's idea of that monitor.
  let mon: [number, number, number, number] | null = null;
  try {
    const r = await shot({});
    mon = r.bounds;
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const k = d.scaleFactor;
    const same = Math.abs(r.bounds[2] - Math.round(d.bounds.width * k)) <= 2 && Math.abs(r.bounds[3] - Math.round(d.bounds.height * k)) <= 2;
    out.push(item('Screenshot (monitor with the mouse)', same, `${r.bounds[2]}×${r.bounds[3]} at ${r.bounds[0]},${r.bounds[1]}, ${Math.round(k * 100)}% scaling${same ? '' : `; Electron thinks this monitor is ${Math.round(d.bounds.width * k)}×${Math.round(d.bounds.height * k)}: tell Claude about this result`}.`));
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

  out.push(item('App control', getSettings().allowControl ? true : null, getSettings().allowControl ? 'On (asks before each app).' : 'Off: turn on "Control apps" to let Ava click and type.'));
  return out;
}

// Settings → Self-test: checks the parts that only work on a real Windows PC or Mac, in a few seconds, with a hint
// for anything that fails. The panel adds the microphone check (it can see audio devices). On a Mac it also checks
// the two permissions macOS asks for (Accessibility to control apps, Screen Recording for screenshots).
import { app, screen } from 'electron';
import fs from 'node:fs';
import type { SelfTestItem } from '../shared/api';
import { claudeBinary, refreshClaudeAuth } from './claudecode';
import { cursorTest, handsAvailable, macPermissions, ocrCheck, screenInfo, speechCheck } from './hands';
import { isMac, KEYS, OS } from './platform';
import { getSettings } from './settings';
import { logPath, recentLog } from './log';
import { lastShotHow } from './overlay';
import { captureRect, cursorPhysical, macCaptureError, monitorAt, screenAllowed } from './capture';
import { wakeCheck, wakeStateText } from './wake';
import { geminiKey, testGemini } from './gemini';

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
    out.push(item('Helper', null, 'Only checked on Windows and macOS.'));
    return out;
  }

  if (isMac) return [...out, ...(await macChecks())];

  // Screenshots (inside Ava): which monitor Windows says the mouse is on, and whether it can be captured.
  try {
    const c = cursorPhysical();
    const mon = c ? monitorAt(c) : null;
    const cap = mon ? await captureRect({ x: mon.x, y: mon.y, w: Math.min(64, mon.w), h: Math.min(64, mon.h) }) : null;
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
    out.push(item('Windows helper (ava-hands.exe)', s.awareness === 2, s.awareness === 2 ? 'Running, using real screen pixels.' : `Running, but Windows reports DPI mode ${s.awareness} (should be 2): clicks may land off on scaled screens.`));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    out.push(item('Windows helper (ava-hands.exe)', false, `${msg} App control, voice, text reading and workflows need it; screenshots don't.`));
    const problems = recentLog(30).filter((l) => /fail|differs|exited|couldn't|empty/i.test(l)).slice(-4);
    if (problems.length) out.push(item('Recent problems', false, problems.map((l) => l.slice(11, 19) + ' ' + l.slice(25)).join(' · ') + ` (full log: ${logPath()})`));
    return out;
  }

  const mon = ((): [number, number, number, number] | null => { const c = cursorPhysical(); const m = c ? monitorAt(c) : null; return m ? [m.x, m.y, m.w, m.h] : null; })();

  // Mouse: put it at the middle of this monitor; Windows and Electron must both agree where it is.
  if (mon) {
    try {
      const tx = mon[0] + Math.round(mon[2] / 2), ty = mon[1] + Math.round(mon[3] / 2);
      const r = await cursorTest(tx, ty);
      const off = Math.hypot(r.got[0] - tx, r.got[1] - ty);
      out.push(item('Mouse position', off <= 2, off <= 2 ? 'Lands exactly where it should.' : `Off by ${Math.round(off)} px (asked ${tx},${ty}, got ${r.got[0]},${r.got[1]}).`));
    } catch (e) { out.push(item('Mouse position', false, e instanceof Error ? e.message : String(e))); }
  }

  return [...out, ...(await sharedChecks())];
}

/** Mac: permissions, screenshots, mouse, then the shared checks. */
async function macChecks(): Promise<SelfTestItem[]> {
  const out: SelfTestItem[] = [];
  let perm = { accessibility: false, screen: screenAllowed() };
  try {
    perm = await macPermissions();
    out.push(item('Mac helper (ava-hands)', true, 'Running.'));
  } catch (e) {
    out.push(item('Mac helper (ava-hands)', false, `${e instanceof Error ? e.message : String(e)} App control, voice and text reading need it; screenshots don't.`));
  }
  out.push(item('Permission: Accessibility', perm.accessibility, perm.accessibility
    ? 'Allowed: Ava can click and type in your apps.'
    : 'Not allowed yet: System Settings → Privacy & Security → Accessibility, turn on Ava. After an update, turn it off and on again.'));
  out.push(item('Permission: Screen Recording', perm.screen, perm.screen
    ? 'Allowed: Ava can see your screen when you ask.'
    : 'Not allowed yet: System Settings → Privacy & Security → Screen & System Audio Recording, turn on Ava, then quit and reopen Ava.'));
  try {
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const b = d.bounds;
    const cap = await captureRect({ x: b.x, y: b.y, w: Math.min(64, b.width), h: Math.min(64, b.height) });
    out.push(item('Screenshots of the screen you\'re on', !!cap && perm.screen,
      cap ? `macOS: the ${b.width}×${b.height} display at ${b.x},${b.y} (${Math.round(d.scaleFactor * 100)}%), captured${perm.screen ? ' fine' : ', but only the desktop background until Screen Recording is allowed'}.` : `Capturing failed: ${macCaptureError() || 'no details'}.`));
  } catch (e) { out.push(item('Screenshots of the screen you\'re on', false, e instanceof Error ? e.message : String(e))); }
  out.push(item('Last screenshot taken', /^(macOS|helper)/.test(lastShotHow) ? true : lastShotHow === 'none yet' ? null : false, lastShotHow));
  if (perm.accessibility) {
    try {
      const b = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
      const tx = b.x + Math.round(b.width / 2), ty = b.y + Math.round(b.height / 2);
      const r = await cursorTest(tx, ty);
      const off = Math.hypot(r.got[0] - tx, r.got[1] - ty);
      out.push(item('Mouse position', off <= 2, off <= 2 ? 'Lands exactly where it should.' : `Off by ${Math.round(off)} points (asked ${tx},${ty}, got ${r.got[0]},${r.got[1]}).`));
    } catch (e) { out.push(item('Mouse position', false, e instanceof Error ? e.message : String(e))); }
  }
  return [...out, ...(await sharedChecks())];
}

/** Text recognition, speech, wake word, Gemini, recent problems, app control: the same on both systems. */
async function sharedChecks(): Promise<SelfTestItem[]> {
  const out: SelfTestItem[] = [];
  try {
    const o = await ocrCheck();
    out.push(item('Reading text on screen', o.ok, o.ok ? `${OS} text recognition ready (${o.language}).` : o.error || 'Not available.'));
  } catch (e) { out.push(item('Reading text on screen', false, e instanceof Error ? e.message : String(e))); }

  try {
    const sp = await speechCheck() as { recognizers: number; error: string; culture?: string };
    if (isMac) {
      const denied = /DENIED|RESTRICTED/.test(sp.error);
      out.push(item(`Speech recognition (hold ${KEYS.hold})`, sp.recognizers > 0 && !denied, denied
        ? 'Turned off for Ava: System Settings → Privacy & Security → Speech Recognition, turn on Ava.'
        : sp.recognizers > 0 ? `macOS speech recognition ready (${sp.culture ?? ''})${sp.error === 'SPEECH_NOT_ASKED' ? '; macOS will ask the first time you talk' : ''}.` : "macOS speech recognition isn't available for your language."));
    } else {
      out.push(item('Speech recognition (hold Ctrl+Alt)', sp.recognizers > 0, sp.recognizers > 0 ? `${sp.recognizers} Windows speech recognizer(s) installed.` : 'No Windows speech recognizer: Settings → Time & language → Speech, add a speech language.'));
    }
  } catch (e) { out.push(item('Speech recognition', false, e instanceof Error ? e.message : String(e))); }

  // "Hey Ava" and Gemini Live.
  if (getSettings().wakeWord) {
    const w = await wakeCheck();
    const ok = w.recognizers > 0 && w.mic;
    out.push(item('Wake word ("Hey Ava")', ok, ok ? `${wakeStateText()} Recognizer ${w.culture}.` : w.recognizers === 0 ? (w.error || (isMac ? "macOS speech recognition isn't available." : 'No Windows speech recognizer: Settings → Time & language → Speech, add English.')) : `No microphone Ava can use${w.error ? ` (${w.error})` : ''}.`));
  } else out.push(item('Wake word ("Hey Ava")', null, 'Off: Settings → Voice.'));
  const gk = await geminiKey();
  if (gk && getSettings().geminiVoice) {
    const g = await testGemini(gk);
    out.push(item('Gemini Live', g.ok, g.ok ? `Connects (${g.model}).` : g.error ?? 'Did not connect.'));
  } else out.push(item('Gemini Live', null, gk ? `Off: conversations use ${OS} speech.` : `No Gemini key: conversations use ${OS} speech.`));

  const problems = recentLog(30).filter((l) => /fail|differs|exited|couldn't|empty/i.test(l)).slice(-4);
  if (problems.length) out.push(item('Recent problems', false, problems.map((l) => l.slice(11, 19) + ' ' + l.slice(25)).join(' · ') + ` (full log: ${logPath()})`));
  out.push(item('App control', getSettings().allowControl ? true : null, getSettings().allowControl ? 'On (asks before each app).' : 'Off: turn on "Control apps" to let Ava click and type.'));
  return out;
}

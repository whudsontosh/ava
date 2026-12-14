// Ava's tools besides show_visuals (visuals.ts): memory, reminders, pointing at things on screen, and opening
// apps, sites and files. Same rules as Roamies (sidecar/tools.mjs + safety.mjs): anything that acts on the computer
// is off until you turn it on in Settings, and even then asks you first, every time.
import { shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Mark, OverlayEvent } from '../shared/api';
import type { ToolHandler } from './agent';
import { addFact, addReminder, findSkill, forget, saveSkill } from './memory';
import { getSettings } from './settings';

type Z = typeof import('zod')['z'];

/** Where the last screenshot sits on the overlay, so its pixels can be mapped back to the screen. */
export interface ShotMeta { imgW: number; imgH: number; rect: { x: number; y: number; w: number; h: number } }

export interface ToolContext {
  event(e: OverlayEvent): void;
  /** Ask the user (a card at the cursor); resolves true for Allow. */
  confirm(title: string, detail: string): Promise<boolean>;
  lastShot(): ShotMeta | null;
  /** Take a screenshot (of the screen with that physical rectangle, or under the cursor); it becomes the latest shot. */
  look(near?: [number, number, number, number] | null): Promise<{ data: string; meta: ShotMeta } | null>;
  /** Pixels of the latest screenshot → real screen pixels (for clicks). */
  toPhysical(x: number, y: number): { x: number; y: number } | null;
  /** Real screen pixels → overlay pixels (for rings), moving the overlay to that screen if needed. */
  physToOverlay(r: [number, number, number, number]): { x: number; y: number; w: number; h: number } | null;
  /** A control's screen rectangle from the last read_window. */
  controlRect(id: number): [number, number, number, number] | null;
  /** Wait for the user to click inside an overlay rectangle. */
  waitForClick(r: { x: number; y: number; w: number; h: number }, timeoutMs: number): Promise<'clicked' | 'timeout' | 'stopped' | 'unsupported'>;
  /** Esc was pressed during this answer. */
  stopped(): boolean;
  /** A banner on screen while Ava is acting (null hides it). */
  status(text: string | null): void;
  /** Apps the user allowed Ava to control in this conversation. */
  allowedApps: Set<string>;
  /** Where some visible text is on the screen under the mouse (real pixels), via Windows text recognition. */
  findText?(text: string, nth?: number): Promise<{ rect: [number, number, number, number]; text: string } | string>;
}

const ok = (text: string, images?: { data: string; mimeType: string }[]) => ({ text, ...(images ? { images } : {}) });
const err = (text: string) => ({ text, isError: true });

export function makeTools(ctx: ToolContext): ToolHandler[] {
  return [
    {
      name: 'remember',
      description: 'Remember a lasting fact about the user for future conversations (their name, job, projects, preferences, people in their life). Only when they share something worth keeping or ask you to remember it. One short sentence per fact.',
      shape: (z: Z) => ({ fact: z.string() }),
      run(input) {
        const r = addFact((input as { fact?: unknown })?.fact);
        return typeof r === 'string' ? err(r) : ok(`Remembered [${r.id}].`);
      },
    },
    {
      name: 'forget',
      description: 'Forget a remembered fact or cancel a reminder, by its id (shown in your instructions in [brackets]).',
      shape: (z: Z) => ({ id: z.string() }),
      run(input) {
        return forget((input as { id?: unknown })?.id) ? ok('Done.') : err('No fact or reminder has that id.');
      },
    },
    {
      name: 'set_reminder',
      description: 'Remind the user of something at a time: a notification plus a card at their cursor. when: local date and time as YYYY-MM-DDTHH:MM (work it out from the local time given with their message; "in 20 minutes" → now + 20 min). repeat: daily | weekdays | weekly (optional).',
      shape: (z: Z) => ({ text: z.string(), when: z.string(), repeat: z.enum(['daily', 'weekdays', 'weekly']).optional() }),
      run(input) {
        const i = input as { text?: unknown; when?: unknown; repeat?: unknown };
        const r = addReminder(i?.text, i?.when, i?.repeat);
        if (typeof r === 'string') return err(r);
        const at = new Date(r.due).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        return ok(`Reminder [${r.id}] set for ${at}${r.repeat ? `, repeating ${r.repeat}` : ''}.`);
      },
    },
    {
      name: 'schedule_task',
      description: 'Do something for the user later or regularly: at the time, Ava answers `prompt` on its own and shows the answer on screen (plus a notification). E.g. "every weekday at 8:00, summarize today\'s weather in Edmonton and my reminders". text: a short title. when: local YYYY-MM-DDTHH:MM. repeat: daily | weekdays | weekly (optional). Use set_reminder instead for a plain nudge.',
      shape: (z: Z) => ({ text: z.string(), prompt: z.string(), when: z.string(), repeat: z.enum(['daily', 'weekdays', 'weekly']).optional() }),
      run(input) {
        const i = input as { text?: unknown; prompt?: unknown; when?: unknown; repeat?: unknown };
        if (typeof i?.prompt !== 'string' || !i.prompt.trim()) return err('A scheduled task needs a prompt.');
        const r = addReminder(i.text, i.when, i.repeat, i.prompt);
        if (typeof r === 'string') return err(r);
        const at = new Date(r.due).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        return ok(`Scheduled [${r.id}] for ${at}${r.repeat ? `, repeating ${r.repeat}` : ''}.`);
      },
    },
    {
      name: 'save_skill',
      description: 'Save how to do something as a reusable skill, when the user says "remember how to do this" or after you worked out a multi-step job that will come up again. name: 2 to 5 words (the same name replaces it). description: one line on when to use it. steps: short numbered steps that worked, with exact app, menu and button names; no passwords or personal details.',
      shape: (z: Z) => ({ name: z.string(), description: z.string(), steps: z.string() }),
      run(input) {
        const i = input as { name?: unknown; description?: unknown; steps?: unknown };
        const k = saveSkill(i?.name, i?.description, i?.steps);
        return typeof k === 'string' ? err(k) : ok(`Saved skill [${k.id}] "${k.name}".`);
      },
    },
    {
      name: 'use_skill',
      description: 'Read the steps of a saved skill (listed in your instructions) before doing that job.',
      shape: (z: Z) => ({ name: z.string() }),
      run(input) {
        const k = findSkill((input as { name?: unknown })?.name);
        return k ? ok(`${k.name}: ${k.description}\n${k.steps}`) : err('No skill by that name.');
      },
    },
    {
      name: 'point_at',
      description: `Point at things on the user's real screen: a glowing ring (and an optional short label) over each spot. Each mark is {id} (a control from read_window), {text, nth?} (words visible on the screen, found with the system's text recognition: "Export PDF"), or {x, y, w?, h?} (pixels of the latest screenshot: one attached to their question, or from look). Up to 8 marks; number step labels ("1. Click File").
wait_for_click: true makes it a walkthrough step: only the first mark is shown, you wait until the user clicks it, then you get a fresh screenshot to point at the next step (or finish). Use this to teach someone how to do something one step at a time, instead of doing it for them.`,
      shape: (z: Z) => ({
        marks: z.array(z.object({ id: z.number().optional(), text: z.string().optional(), nth: z.number().optional(), x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(), label: z.string().optional() })).min(1).max(8),
        wait_for_click: z.boolean().optional(),
      }),
      async run(input) {
        const i = input as { marks?: unknown; wait_for_click?: unknown };
        const wait = i?.wait_for_click === true;
        const list = (Array.isArray(i?.marks) ? i.marks : []).slice(0, wait ? 1 : 8);
        const marks: Mark[] = [];
        const problems: string[] = [];
        for (const m of list) {
          const o = m as Record<string, unknown>;
          const label = typeof o.label === 'string' ? o.label.replace(/\s+/g, ' ').trim().slice(0, 60) : undefined;
          if (typeof o.id === 'number') {
            const r = ctx.controlRect(o.id);
            const local = r ? ctx.physToOverlay(r) : null;
            if (!local) { problems.push(`control ${o.id} isn't known or isn't on screen (read the window again)`); continue; }
            marks.push({ x: local.x + local.w / 2, y: local.y + local.h / 2, w: Math.max(18, local.w), h: Math.max(18, local.h), label });
            continue;
          }
          if (typeof o.text === 'string' && o.text.trim()) {
            const f = ctx.findText ? await ctx.findText(o.text, typeof o.nth === 'number' ? o.nth : 1) : 'reading text on screen only works on Windows and macOS';
            if (typeof f === 'string') { problems.push(f); continue; }
            const local = ctx.physToOverlay(f.rect);
            if (!local) { problems.push(`"${o.text}" isn't on screen`); continue; }
            marks.push({ x: local.x + local.w / 2, y: local.y + local.h / 2, w: Math.max(24, local.w + 12), h: Math.max(22, local.h + 10), label });
            continue;
          }
          const shot = ctx.lastShot();
          if (!shot) { problems.push('no screenshot to take x, y from (attach one with Tab, use look, or use control ids)'); continue; }
          const x = Number(o.x), y = Number(o.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) { problems.push('a mark needs an id or numeric x and y'); continue; }
          const sx = shot.rect.w / shot.imgW, sy = shot.rect.h / shot.imgH;
          marks.push({
            x: shot.rect.x + Math.max(0, Math.min(shot.imgW, x)) * sx,
            y: shot.rect.y + Math.max(0, Math.min(shot.imgH, y)) * sy,
            w: Math.max(18, Math.min(600, (Number(o.w) || 36) * sx)), h: Math.max(18, Math.min(600, (Number(o.h) || 36) * sy)),
            label,
          });
        }
        if (!marks.length) return err(`Nothing to point at: ${problems.join('; ')}.`);
        ctx.event({ type: 'marks', marks });
        if (!wait) return ok(`Pointed at ${marks.length} spot(s).${problems.length ? ` Skipped: ${problems.join('; ')}.` : ''} Don't describe where they are again; just say what to do.`);
        const m = marks[0];
        const r = await ctx.waitForClick({ x: m.x - m.w / 2, y: m.y - m.h / 2, w: m.w, h: m.h }, 180_000);
        ctx.event({ type: 'marks', marks: [] });
        if (r === 'stopped') return ok('The user stopped the walkthrough (Esc). Stop here.');
        if (r === 'timeout') return ok('The user didn\'t click it within 3 minutes. Stop the walkthrough and tell them they can ask again.');
        if (r === 'unsupported') return ok('Can\'t watch for clicks here; the ring was shown. Give the remaining steps in words.');
        await new Promise((res) => setTimeout(res, 700));
        const shot = await ctx.look(null);
        return ok('The user clicked it. Here is the screen now: point at the next step with wait_for_click, or finish with a short line if they\'re done.', shot ? [{ data: shot.data, mimeType: 'image/jpeg' }] : undefined);
      },
    },
    {
      name: 'open',
      description: 'Open a website, a file or folder, or an app on the user\'s computer, e.g. "https://youtube.com", "C:\\\\Users\\\\me\\\\Documents", "notepad", "spotify". The user is asked to allow it first. If it\'s switched off, tell them they can turn on "Open apps, sites and files" in Ava\'s Settings.',
      shape: (z: Z) => ({ target: z.string() }),
      async run(input) {
        if (!getSettings().allowOpen) return err('Opening things is switched off in Ava\'s Settings ("Open apps, sites and files"). Tell the user how to turn it on; don\'t retry.');
        const what = classify(String((input as { target?: unknown })?.target ?? ''));
        if (typeof what === 'string') return err(what);
        const allowed = await ctx.confirm(`Open ${what.kind === 'url' ? 'this site' : what.kind === 'app' ? 'this app' : 'this ' + what.kind}?`, what.label);
        if (!allowed) return ok('The user said no. Don\'t open it.');
        try {
          const e = await openTarget(what);
          if (e) return err(e);
          return ok(`Opened ${what.label}.`);
        } catch (e) {
          return err(`Couldn't open it: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    },
  ];
}

export type Target = { kind: 'url' | 'app' | 'file' | 'folder'; value: string; label: string };

/** Open a checked target; returns an error message, or null when it worked. */
export async function openTarget(what: Target): Promise<string | null> {
  if (what.kind === 'url') { await shell.openExternal(what.value); return null; }
  if (what.kind === 'app') {
    if (process.platform === 'darwin') {
      // `open -a` finds apps by name in /Applications and the other usual places. The name was checked to be plain words.
      return new Promise<string | null>((resolve) => {
        execFile('/usr/bin/open', ['-a', what.value], { timeout: 15_000 }, (e) => resolve(e ? `macOS couldn't find an app called "${what.value}".` : null));
      });
    }
    // `start` finds apps the way the Run box does (App Paths, PATH). The name was checked to be plain words.
    spawn('cmd.exe', ['/d', '/c', 'start', '""', what.value], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return null;
  }
  const e = await shell.openPath(what.value);
  return e ? `${process.platform === 'darwin' ? 'macOS' : 'Windows'} couldn't open it: ${e}` : null;
}

/** Decide what a target is, and refuse anything that isn't a plain link, existing path or app name. */
export function classify(raw: string): Target | string {
  const t = raw.trim().replace(/^["']|["']$/g, '');
  if (!t) return 'Nothing to open.';
  // Links: web, mail and Windows / macOS Settings pages only.
  if (/^(https?:|mailto:|ms-settings:|x-apple\.systempreferences:)/i.test(t)) {
    try {
      const u = new URL(t);
      return { kind: 'url', value: u.toString(), label: u.toString() };
    } catch { return 'That link isn\'t valid.'; }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && !/^[a-z]:[\\/]/i.test(t)) return 'Only web links (http/https) can be opened.';
  // A bare domain like "youtube.com/watch".
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) && !/\.(exe|bat|cmd|ps1|lnk|txt|pdf|docx?|xlsx?)$/i.test(t)) {
    return { kind: 'url', value: `https://${t}`, label: `https://${t}` };
  }
  // Paths.
  const p = t.startsWith('~') ? path.join(os.homedir(), t.slice(1)) : t;
  if (/^([a-z]:[\\/]|\\\\|~|\/)/i.test(t)) {
    if (!fs.existsSync(p)) return `There's no file or folder at ${t}.`;
    if (/\.(exe|bat|cmd|ps1|vbs|js|msi|scr|com|lnk|reg|app|command|sh|tool|pkg|scpt|workflow|terminal)$/i.test(p.replace(/\/+$/, ''))) return 'For safety, Ava only opens programs by name, not by path.';
    const isDir = fs.statSync(p).isDirectory();
    return { kind: isDir ? 'folder' : 'file', value: p, label: p };
  }
  // App names: plain words only, so nothing can sneak extra commands in.
  if (/^[\w .+-]{1,60}$/.test(t)) return { kind: 'app', value: t, label: t };
  return 'That doesn\'t look like a link, a path or an app name.';
}

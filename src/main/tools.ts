// Ghostline's tools besides show_visuals (visuals.ts): memory, reminders, pointing at things on screen, and opening
// apps, sites and files. Same rules as Roamies (sidecar/tools.mjs + safety.mjs): anything that acts on the computer
// is off until you turn it on in Settings, and even then asks you first, every time.
import { shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Mark, OverlayEvent } from '../shared/api';
import type { ToolHandler } from './agent';
import { addFact, addReminder, forget } from './memory';
import { getSettings } from './settings';

type Z = typeof import('zod')['z'];

/** Where the last screenshot sits on the overlay, so its pixels can be mapped back to the screen. */
export interface ShotMeta { imgW: number; imgH: number; rect: { x: number; y: number; w: number; h: number } }

export interface ToolContext {
  event(e: OverlayEvent): void;
  /** Ask the user (a card at the cursor); resolves true for Allow. */
  confirm(title: string, detail: string): Promise<boolean>;
  lastShot(): ShotMeta | null;
}

const ok = (text: string) => ({ text });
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
      description: 'Remind the user of something at a time: a Windows notification plus a card at their cursor. when: local date and time as YYYY-MM-DDTHH:MM (work it out from the local time given with their message; "in 20 minutes" → now + 20 min). repeat: daily | weekdays | weekly (optional).',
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
      name: 'point_at',
      description: 'Point at things on the user\'s screen: draws a glowing ring (and an optional short label) on the real screen over each spot. Only works when a screenshot is attached to this conversation; x, y = the centre of the thing in that screenshot\'s pixels, w, h = its size (optional). Up to 8 marks, numbered in order when label is a step ("1. Click File"). Use it when they ask where something is or how to do something on screen.',
      shape: (z: Z) => ({ marks: z.array(z.object({ x: z.number(), y: z.number(), w: z.number().optional(), h: z.number().optional(), label: z.string().optional() })).min(1).max(8) }),
      run(input) {
        const shot = ctx.lastShot();
        if (!shot) return err('No screenshot is attached, so you can\'t see the screen. Tell the user to press Tab in the prompt (SCREEN on) or use Ctrl+Shift+A, then ask again.');
        const raw = (input as { marks?: unknown })?.marks;
        const list = Array.isArray(raw) ? raw.slice(0, 8) : [];
        const marks: Mark[] = [];
        for (const m of list) {
          const o = m as Record<string, unknown>;
          const x = Number(o.x), y = Number(o.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
          const sx = shot.rect.w / shot.imgW, sy = shot.rect.h / shot.imgH;
          const w = Math.max(18, Math.min(600, (Number(o.w) || 36) * sx)), h = Math.max(18, Math.min(600, (Number(o.h) || 36) * sy));
          marks.push({
            x: shot.rect.x + Math.max(0, Math.min(shot.imgW, x)) * sx,
            y: shot.rect.y + Math.max(0, Math.min(shot.imgH, y)) * sy,
            w, h, label: typeof o.label === 'string' ? o.label.replace(/\s+/g, ' ').trim().slice(0, 60) : undefined,
          });
        }
        if (!marks.length) return err('No valid marks (each needs numeric x and y).');
        ctx.event({ type: 'marks', marks });
        return ok(`Pointed at ${marks.length} spot(s) on screen. Don't describe where they are again; just say what to do.`);
      },
    },
    {
      name: 'open',
      description: 'Open a website, a file or folder, or an app on the user\'s computer, e.g. "https://youtube.com", "C:\\\\Users\\\\me\\\\Documents", "notepad", "spotify". The user is asked to allow it first. If it\'s switched off, tell them they can turn on "Open apps, sites and files" in Ghostline\'s Settings.',
      shape: (z: Z) => ({ target: z.string() }),
      async run(input) {
        if (!getSettings().allowOpen) return err('Opening things is switched off in Ghostline\'s Settings ("Open apps, sites and files"). Tell the user how to turn it on; don\'t retry.');
        const what = classify(String((input as { target?: unknown })?.target ?? ''));
        if (typeof what === 'string') return err(what);
        const allowed = await ctx.confirm(`Open ${what.kind === 'url' ? 'this site' : what.kind === 'app' ? 'this app' : 'this ' + what.kind}?`, what.label);
        if (!allowed) return ok('The user said no. Don\'t open it.');
        try {
          if (what.kind === 'url') await shell.openExternal(what.value);
          else if (what.kind === 'app') {
            // `start` finds apps the way the Run box does (App Paths, PATH). The name was checked to be plain words.
            spawn('cmd.exe', ['/d', '/c', 'start', '""', what.value], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
          } else {
            const e = await shell.openPath(what.value);
            if (e) return err(`Windows couldn't open it: ${e}`);
          }
          return ok(`Opened ${what.label}.`);
        } catch (e) {
          return err(`Couldn't open it: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    },
  ];
}

type Target = { kind: 'url' | 'app' | 'file' | 'folder'; value: string; label: string };

/** Decide what a target is, and refuse anything that isn't a plain link, existing path or app name. */
export function classify(raw: string): Target | string {
  const t = raw.trim().replace(/^["']|["']$/g, '');
  if (!t) return 'Nothing to open.';
  // Links: web, mail and Windows Settings pages only.
  if (/^(https?:|mailto:|ms-settings:)/i.test(t)) {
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
    if (/\.(exe|bat|cmd|ps1|vbs|js|msi|scr|com|lnk|reg)$/i.test(p)) return 'For safety, Ghostline only opens programs by name, not by path.';
    const isDir = fs.statSync(p).isDirectory();
    return { kind: isDir ? 'folder' : 'file', value: p, label: p };
  }
  // App names: plain words only, so nothing can sneak extra commands in.
  if (/^[\w .+-]{1,60}$/.test(t)) return { kind: 'app', value: t, label: t };
  return 'That doesn\'t look like a link, a path or an app name.';
}

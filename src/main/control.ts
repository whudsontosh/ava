// Using apps for the user, like Roamies on Windows: see what's open, look at the screen, read a window's controls,
// and click, type, press keys and scroll in it (through hands.ts / assets/hands.ps1).
//
// Safety (Roamies' rules): off until you turn on "Control apps" in Settings; Ghostline asks before it controls each
// app (once per conversation); it never touches terminals, system tools, credential prompts or password managers,
// never types into password fields, and Esc stops it between steps. Claude is told to ask you in its answer before
// anything that sends, buys, posts or deletes.
import type { ToolHandler } from './agent';
import { handsAvailable, listWindows, readWindow, runStep, whois, type Control, type Step, type WinInfo } from './hands';
import { getSettings } from './settings';
import type { ToolContext } from './tools';

type Z = typeof import('zod')['z'];

/** Controls from the last read_window, by id, with their screen rectangles (physical pixels). */
let lastRead: { window: WinInfo; controls: Map<number, Control> } | null = null;
export const controlRect = (id: number) => lastRead?.controls.get(id)?.rect ?? null;
export const forgetControls = () => { lastRead = null; };

const ok = (text: string, images?: { data: string; mimeType: string }[]) => ({ text, ...(images ? { images } : {}) });
const err = (text: string) => ({ text, isError: true });

function gate(): string | null {
  if (!handsAvailable()) return 'Controlling apps only works on Windows.';
  if (!getSettings().allowControl) return 'Controlling apps is switched off. Tell the user they can turn on "Control apps" in Ghostline\'s Settings (it asks before each app); don\'t retry.';
  return null;
}

const describe = (c: Control) => {
  let s = `[${c.id}] ${c.role}`;
  if (c.name) s += ` "${c.name}"`;
  if (c.value) s += ` = "${c.value}"`;
  if (c.password) s += ' (password field)';
  if (c.checked !== undefined) s += c.checked ? ' (checked)' : ' (unchecked)';
  if (c.disabled) s += ' (disabled)';
  if (c.focused) s += ' (focused)';
  return s;
};

const windowLine = (w: WinInfo) => `- ${w.front ? '(front) ' : ''}${w.app} — "${w.title}"${w.offLimits ? ` [off limits: ${w.offLimits}]` : ''}`;

export function makeControlTools(ctx: ToolContext): ToolHandler[] {
  /** Ask once per app per conversation. */
  async function permit(target: string | number): Promise<WinInfo | string> {
    let w: WinInfo;
    try { w = await whois(target); } catch (e) { return e instanceof Error ? e.message : String(e); }
    if (w.offLimits) return `That's ${w.offLimits}, which Ghostline never controls.`;
    const key = w.app.toLowerCase();
    if (!ctx.allowedApps.has(key)) {
      const yes = await ctx.confirm(`Let Ghostline use ${w.app}?`, `"${w.title}". It will click and type there until this conversation ends. Esc stops it.`);
      if (!yes) return 'The user said no. Don\'t try to control that app again unless they ask.';
      ctx.allowedApps.add(key);
    }
    return w;
  }

  return [
    {
      name: 'windows',
      description: 'List the open windows on the user\'s screen (app and title, which one is in front). Use before reading or controlling an app.',
      shape: () => ({}),
      async run() {
        const g = gate(); if (g) return err(g);
        try {
          const list = await listWindows();
          return ok(list.length ? list.slice(0, 40).map(windowLine).join('\n') : 'No windows are open.');
        } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
      },
    },
    {
      name: 'look',
      description: 'Take a screenshot of the screen now (the one with the given window, or the one under the cursor) to see what\'s there. Coordinates you use in act or point_at later refer to this picture.',
      shape: (z: Z) => ({ window: z.string().optional() }),
      async run(input) {
        const g = gate(); if (g) return err(g);
        let rect: WinInfo['rect'] = null;
        const target = (input as { window?: string })?.window;
        if (target) { try { rect = (await whois(target)).rect; } catch { /* fall back to the cursor's screen */ } }
        const shot = await ctx.look(rect);
        if (!shot) return err('Couldn\'t take a screenshot.');
        return ok(`Screenshot (${shot.meta.imgW}x${shot.meta.imgH}).`, [{ data: shot.data, mimeType: 'image/jpeg' }]);
      },
    },
    {
      name: 'read_window',
      description: 'Read a window\'s controls (buttons, fields, menus, links, list items, text), each with an id to use in act or point_at. window: "front" (default), part of its title, or the app name (e.g. "notepad", "spotify", "chrome").',
      shape: (z: Z) => ({ window: z.string().optional() }),
      async run(input) {
        const g = gate(); if (g) return err(g);
        const target = (input as { window?: string })?.window || 'front';
        try {
          const r = await readWindow(target);
          lastRead = { window: r.window, controls: new Map(r.elements.map((c) => [c.id, c])) };
          const head = `${r.window.app} — "${r.window.title}": ${r.elements.length} controls${r.truncated ? ' (more not shown; read again after scrolling or narrowing down)' : ''}.`;
          return ok([head, ...r.elements.map(describe)].join('\n'));
        } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
      },
    },
    {
      name: 'act',
      description: `Use an app for the user: run steps in a window, then get a screenshot of the result. window: as in read_window (default "front"). Steps (up to 8), each with do:
- invoke {id}: press a button, toggle a checkbox, select an item, open a menu (by control id, without moving the mouse). Prefer this.
- set_value {id, text}: fill a field (never passwords).
- click / double_click / right_click {id} or {x, y} (pixels of your latest look screenshot).
- type {text, id?}: type into the focused field (or that control). Newlines press Enter.
- key {keys}: a key or shortcut like "enter", "ctrl+s", "alt+f4", "ctrl+shift+t".
- scroll {dir: up|down|left|right, amount?, id? or x,y}.
- focus {id?}: bring the window (or a control) into focus.
- wait {ms}: up to 5000.
Read the window first to get ids. Before anything that sends, posts, buys, pays or deletes, stop and ask the user in your answer instead.`,
      shape: (z: Z) => ({
        window: z.string().optional(),
        steps: z.array(z.object({
          do: z.enum(['invoke', 'set_value', 'click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'focus', 'wait']),
          id: z.number().optional(), x: z.number().optional(), y: z.number().optional(),
          text: z.string().optional(), keys: z.string().optional(),
          dir: z.enum(['up', 'down', 'left', 'right']).optional(), amount: z.number().optional(), ms: z.number().optional(),
        })).min(1).max(8),
      }),
      async run(input) {
        const g = gate(); if (g) return err(g);
        const i = input as { window?: string; steps?: Record<string, unknown>[] };
        const target = i?.window || 'front';
        const steps = Array.isArray(i?.steps) ? i.steps.slice(0, 8) : [];
        if (!steps.length) return err('No steps.');
        const w = await permit(target);
        if (typeof w === 'string') return err(w);
        ctx.status(`USING ${w.app.toUpperCase()} · ESC TO STOP`);
        const done: string[] = [];
        try {
          for (const [n, raw] of steps.entries()) {
            if (ctx.stopped()) { done.push('Stopped by the user (Esc).'); break; }
            const step = { ...raw } as Record<string, unknown>;
            // x, y come from the latest look screenshot; the helper wants real screen pixels.
            if (typeof step.x === 'number' && typeof step.y === 'number') {
              const p = ctx.toPhysical(step.x, step.y);
              if (!p) return err('Use x, y only after a look screenshot (or use control ids from read_window).');
              step.x = p.x; step.y = p.y;
            }
            try {
              done.push(`${n + 1}. ${await runStep(w.hwnd, step as unknown as Step)}`);
            } catch (e) {
              done.push(`${n + 1}. failed: ${e instanceof Error ? e.message : String(e)}`);
              break;
            }
          }
        } finally {
          ctx.status(null);
        }
        forgetControls(); // ids may have changed
        await new Promise((r) => setTimeout(r, 450));
        const shot = await ctx.look(w.rect);
        return ok(`${done.join('\n')}\nHere's the screen now. Read the window again before using control ids.`, shot ? [{ data: shot.data, mimeType: 'image/jpeg' }] : undefined);
      },
    },
  ];
}

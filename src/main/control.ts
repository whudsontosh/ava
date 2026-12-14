// Using apps for the user, like Roamies on Windows: see what's open, look at the screen, read a window's controls,
// and click, type, press keys and scroll in it (through hands.ts and the compiled helper ava-hands.exe, source in native/).
//
// Safety (Roamies' rules): off until you turn on "Control apps" in Settings; Ava asks before it controls each
// app (once per conversation); it never touches terminals, system tools, credential prompts or password managers,
// never types into password fields, and Esc stops it between steps. Claude is told to ask you in its answer before
// anything that sends, buys, posts or deletes.
import type { ToolHandler } from './agent';
import { handsAvailable, listWindows, readText, readWindow, runStep, whois, windowAt, type Control, type Step, type WinInfo } from './hands';
import { describeText, pickText } from './textfind';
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
  if (!handsAvailable()) return 'Controlling apps only works on Windows and macOS.';
  if (!getSettings().allowControl) return 'Controlling apps is switched off. Tell the user they can turn on "Control apps" in Ava\'s Settings (it asks before each app); don\'t retry.';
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

const windowLine = (w: WinInfo) => `- ${w.front ? '(front) ' : ''}${w.here ? '(on the screen they\'re using) ' : ''}${w.app} — "${w.title}"${w.offLimits ? ` [off limits: ${w.offLimits}]` : ''}`;

/** Steps' x/y (and to_x/to_y, path) come from the latest look screenshot; the helper wants real screen pixels. */
function convertStep(raw: Record<string, unknown>, toPhysical: (x: number, y: number) => { x: number; y: number } | null): Record<string, unknown> | string {
  const step = { ...raw };
  const need = 'Use x, y only after a look screenshot (or use control ids from read_window).';
  for (const [kx, ky] of [['x', 'y'], ['to_x', 'to_y']] as const) {
    if (typeof step[kx] === 'number' && typeof step[ky] === 'number') {
      const p = toPhysical(step[kx] as number, step[ky] as number);
      if (!p) return need;
      step[kx] = p.x; step[ky] = p.y;
    }
  }
  if (Array.isArray(step.path)) {
    const out: { x: number; y: number }[] = [];
    for (const q of step.path.slice(0, 60) as { x?: unknown; y?: unknown }[]) {
      if (typeof q?.x !== 'number' || typeof q?.y !== 'number') continue;
      const p = toPhysical(q.x, q.y);
      if (!p) return need;
      out.push(p);
    }
    step.path = out;
  }
  return step;
}

/** Every screen point a (converted) step touches. */
function pointsOf(step: Record<string, unknown>): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  if (typeof step.x === 'number' && typeof step.y === 'number') pts.push({ x: step.x, y: step.y });
  if (Array.isArray(step.path)) pts.push(...(step.path as { x: number; y: number }[]));
  if (typeof step.to_x === 'number' && typeof step.to_y === 'number') pts.push({ x: step.to_x, y: step.to_y });
  return pts;
}

/** Where some text is on screen (real pixels): in a window (hwnd / name / 'front') or '@screen'. */
export async function locateText(target: string | number, query: string, nth = 1): Promise<{ x: number; y: number; rect: [number, number, number, number]; text: string } | string> {
  try {
    const r = await readText({ window: target });
    const p = pickText(r, query, nth);
    return typeof p === 'string' ? p : { x: p.x, y: p.y, rect: p.hit.rect, text: p.hit.text };
  } catch (e) { return e instanceof Error ? e.message : String(e); }
}

/** at_text / to_text in a step → real-pixel x, y / to_x, to_y (by reading the screen). */
async function resolveTextTargets(step: Record<string, unknown>, target: string | number): Promise<string | null> {
  for (const [key, kx, ky] of [['at_text', 'x', 'y'], ['to_text', 'to_x', 'to_y']] as const) {
    const q = step[key];
    if (typeof q !== 'string' || !q.trim()) continue;
    const at = await locateText(target, q, key === 'at_text' && typeof step.nth === 'number' ? step.nth : 1);
    if (typeof at === 'string') return at;
    step[kx] = at.x; step[ky] = at.y;
    delete step[key];
    if (key === 'at_text') delete step.id; else delete step.to_id;
  }
  delete step.nth;
  return null;
}

export const _test = { convertStep, pointsOf };

export function makeControlTools(ctx: ToolContext): ToolHandler[] {
  /** Ask once per app per conversation. */
  async function permit(target: string | number): Promise<WinInfo | string> {
    let w: WinInfo;
    try { w = await whois(target); } catch (e) { return e instanceof Error ? e.message : String(e); }
    if (w.offLimits) return `That's ${w.offLimits}, which Ava never controls.`;
    const key = w.app.toLowerCase();
    if (!ctx.allowedApps.has(key)) {
      const yes = await ctx.confirm(`Let Ava use ${w.app}?`, `"${w.title}". It will click and type there until this conversation ends. Esc stops it.`);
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
      description: 'Read a window\'s controls (buttons, fields, menus, links, list items, text), each with an id to use in act or point_at. window: "front" (default: the top window on the monitor their mouse is on), part of its title, or the app name (e.g. "notepad", "spotify", "chrome"). text: true also reads the words visible on screen with Windows\' text recognition (brings the window to the front) — for games, canvases, PDFs, remote desktops and apps that list few controls; it happens automatically when a window has almost no controls. Visible text can then be clicked with at_text in act.',
      shape: (z: Z) => ({ window: z.string().optional(), text: z.boolean().optional() }),
      async run(input) {
        const g = gate(); if (g) return err(g);
        const i = (input ?? {}) as { window?: string; text?: boolean };
        const target = i.window || 'front';
        try {
          const r = await readWindow(target);
          lastRead = { window: r.window, controls: new Map(r.elements.map((c) => [c.id, c])) };
          const head = `${r.window.app} — "${r.window.title}": ${r.elements.length} controls${r.truncated ? ' (more not shown; read again after scrolling or narrowing down)' : ''}.`;
          const parts = [head, ...r.elements.map(describe)];
          if (i.text || r.elements.length < 6) {
            try {
              const t = await readText({ window: r.window.hwnd });
              parts.push('', `Text on screen (${t.lines.length} lines; click any with at_text):`, describeText(t));
            } catch (e) { parts.push('', `(Couldn't read the text on screen: ${e instanceof Error ? e.message : String(e)})`); }
          }
          return ok(parts.join('\n'));
        } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
      },
    },
    {
      name: 'act',
      description: `Use an app for the user with the keyboard and mouse: run steps, then get a screenshot of the result. window: as in read_window (default "front" = the top window on the monitor their mouse is on), or "screen" to use the mouse anywhere on screen (taskbar, desktop, between windows; mouse steps only, x/y only). Steps (up to 10), each with do:
- invoke {id}: press a button, toggle a checkbox, select an item, open a menu (by control id, without moving the mouse). Prefer this when it works.
- set_value {id, text}: fill a field (never passwords).
- click {id or x,y or at_text, button?: left|right|middle, clicks?: 1-3 (3 = select a line/paragraph), mods?: [ctrl|shift|alt] (e.g. ctrl+click to multi-select, shift+click to select a range), hold_ms?: long press}. double_click and right_click are shorthands.
- move {id or x,y or at_text}: move the pointer there and leave it (hover: tooltips, hover menus, revealing hidden buttons).
- drag {id or x,y or at_text → to_id or to_x,to_y or to_text, path?: [{x,y}...] points in between (up to 60, for drawing or curves), button?, mods?, ms?: 150-4000}: drag and drop, move/resize windows by their title bar or edges, sliders, select text or a range of cells, draw.
- type {text, id?}: type into the focused field (or that control). Newlines press Enter.
- key {keys}: a key or shortcut like "enter", "ctrl+s", "alt+f4", "ctrl+shift+t".
- scroll {dir: up|down|left|right, amount?, id? or x,y}.
- focus {id?}: bring the window (or a control) into focus.
- wait {ms}: up to 5000.
at_text: words visible on screen to click (the system's text recognition finds them; nth?: which one if several), e.g. {do: click, at_text: "Export PDF"}; works where controls have no ids. x, y (and to_x, to_y, path) are pixels of your latest look screenshot. After clicks and drags the pointer goes back where the user had it (keep_cursor: true to leave it). Read the window first to get ids. Before anything that sends, posts, buys, pays or deletes, stop and ask the user in your answer instead.`,
      shape: (z: Z) => {
        const pt = z.object({ x: z.number(), y: z.number() });
        return {
          window: z.string().optional(),
          steps: z.array(z.object({
            do: z.enum(['invoke', 'set_value', 'click', 'double_click', 'right_click', 'move', 'drag', 'type', 'key', 'scroll', 'focus', 'wait']),
            id: z.number().optional(), x: z.number().optional(), y: z.number().optional(),
            to_id: z.number().optional(), to_x: z.number().optional(), to_y: z.number().optional(), path: z.array(pt).max(60).optional(),
            button: z.enum(['left', 'right', 'middle']).optional(), clicks: z.number().optional(),
            mods: z.array(z.enum(['ctrl', 'shift', 'alt'])).optional(), hold_ms: z.number().optional(), keep_cursor: z.boolean().optional(),
            at_text: z.string().optional(), to_text: z.string().optional(), nth: z.number().optional(),
            text: z.string().optional(), keys: z.string().optional(),
            dir: z.enum(['up', 'down', 'left', 'right']).optional(), amount: z.number().optional(), ms: z.number().optional(),
          })).min(1).max(10),
        };
      },
      async run(input) {
        const g = gate(); if (g) return err(g);
        const i = input as { window?: string; steps?: Record<string, unknown>[] };
        const target = i?.window || 'front';
        const screenWide = /^(screen|desktop|@screen)$/i.test(target.trim());
        const steps = Array.isArray(i?.steps) ? i.steps.slice(0, 10) : [];
        if (!steps.length) return err('No steps.');
        let w: WinInfo | null = null;
        if (!screenWide) {
          const got = await permit(target);
          if (typeof got === 'string') return err(got);
          w = got;
        }
        ctx.status(`${w ? `USING ${w.app.toUpperCase()}` : 'USING THE MOUSE'} · ESC TO STOP`);
        const done: string[] = [];
        const apps = new Set<string>();
        try {
          for (const [n, raw] of steps.entries()) {
            if (ctx.stopped()) { done.push('Stopped by the user (Esc).'); break; }
            const conv = convertStep(raw, ctx.toPhysical);
            if (typeof conv === 'string') return err(conv);
            const step = conv;
            const textErr = await resolveTextTargets(step, screenWide ? '@screen' : w!.hwnd);
            if (textErr) { done.push(`${n + 1}. failed: ${textErr}`); break; }
            if (screenWide) {
              // Ask for each app the mouse would touch (the app under each point), like for a window.
              if (typeof step.id === 'number' || typeof step.to_id === 'number') return err('On the whole screen use x, y from a look screenshot or at_text, not control ids.');
              for (const p of pointsOf(step)) {
                let at: WinInfo;
                try { at = await windowAt(p.x, p.y); } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
                if (!apps.has(at.app.toLowerCase())) {
                  const got = await permit(at.hwnd);
                  if (typeof got === 'string') return err(got);
                  apps.add(at.app.toLowerCase());
                }
              }
            }
            try {
              done.push(`${n + 1}. ${await runStep(screenWide ? '@screen' : w!.hwnd, step as unknown as Step)}`);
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
        const shot = await ctx.look(w ? w.rect : null);
        return ok(`${done.join('\n')}\nHere's the screen now. Read the window again before using control ids.`, shot ? [{ data: shot.data, mimeType: 'image/jpeg' }] : undefined);
      },
    },
  ];
}

// The cursor overlay: one see-through, always-on-top window covering the screen under the cursor. Clicks pass
// through it except where a card or the prompt is (the page reports that, like Roamies' set_hit_rects).
//  - Tap Ctrl+Shift: a prompt at the cursor. Answers come back as text plus visuals drawn around it.
//  - Ctrl+Shift+A: ask about an area. The screen freezes, you drag a rectangle, and its picture goes with the question.
//  - Hold Ctrl+Alt: talk instead of typing.
//  - Ctrl+Alt+S: hide or show what's drawn.
import { app, BrowserWindow, clipboard, nativeImage, desktopCapturer, globalShortcut, ipcMain, Notification, screen, session, type Display, type NativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatEvent, OverlayEvent, OverlayOpen } from '../shared/api';
import { accountReady, Agent, type Screenshot, type ToolHandler } from './agent';
import { addHistory } from './history';
import { memoryPrompt, startReminderClock } from './memory';
import { sdkServers } from './mcp';
import { getSettings, updateSettings } from './settings';
import { hideCompanionBriefly, setCompanion } from './companion';
import { controlRect, forgetControls, locateText, makeControlTools } from './control';
import { handsAvailable, setCaptureGuard, warmHands } from './hands';
import { makeTools, type ShotMeta, type ToolContext } from './tools';
import { getSchedule } from './calendar';
import { saveNote } from './notes';
import { notifyPhone, sendToPhoneTool } from './phonePush';
import { captureAvailable, captureRect, macCaptureError, monitorAt, mouseMonitor } from './capture';
import { isMac, OS, platformPrompt } from './platform';
import { log } from './log';
import { mcpRule } from './permissions';
import { briefingNow, rememberEvents, startRoutine } from './routine';
import { approveScripts, cleanMod, deleteMod, describeTrigger, findMod, listMods, MOD_GUIDE, modFromPrompt, needsOf, needsText, NO_TOOL, saveMod, scriptHash, scriptsApproved, type Mod } from './mods';
import { dryRun, execMod, type ModHost, type RunLog } from './modRun';
import { runScript } from './modScript';
import { modRunEvent, openMods } from './modWindow';
import { classify, openTarget } from './tools';
import { runStep } from './hands';
import { applyOps, createMap, deleteMap, findMap, getMap, listMaps, outline, saveMap, type MapOp } from './mindmaps';
import { onExpand, openMindmaps } from './mindmapWindow';
import { openProjects } from './projectWindow';
import { makeVaultTools } from './vaultTools';
import { makeWorkspaceTools } from './workspaceTools';
import { makeNotesTools } from './notesTools';
import { makeStudyTools } from './studyTools';
import { createProject, createThread, findProject, listProjects } from './projects';
import { checkVisuals, SHOW_VISUALS_DESCRIPTION, SHOW_VISUALS_NAME, showVisualsShape } from './visuals';
import { transcribe } from './voice';
import { stripWake } from './audio';
import { setupTalk, talkAudio, talkLocalDone, talking } from './talk';
import { pauseWake, resumeWake } from './wake';
import { forceFront, leftButtonDown, available as win32Available } from './win32';

const ROOT = path.join(__dirname, '..', '..');
/** Long edge of screenshots sent to Claude (larger images are scaled down server-side anyway). */
import { fitScale, SHOT_EDGE } from './shots';

let win: BrowserWindow | null = null;
let displayId: number | null = null;
let hasContent = false;
let hiddenByUser = false;
let openPanel: () => void = () => {};

/** The screenshot taken when the prompt opened (sent only if SCREEN is on), and the last one actually sent. */
let pending: Promise<{ shot: Screenshot; meta: ShotMeta } | null> | null = null;
let lastSent: ShotMeta | null = null;
/** Where the prompt opened, so a screenshot can be taken later if SCREEN is switched on with Tab. */
let promptSpot: { display: Display; local: { x: number; y: number } } | null = null;
/** Ask-about-an-area in progress: the full-resolution frozen screen. */
let area: { image: NativeImage; display: Display } | null = null;
const confirms = new Map<string, (allow: boolean) => void>();
/** Esc during the current answer; apps allowed in this conversation; where the latest look was taken (physical). */
let stoppedFlag = false;
const allowedApps = new Set<string>();
let lastPhys: { x: number; y: number; w: number; h: number; imgW: number; imgH: number } | null = null;

/** The question and answer so far, per reply, for the history. */
const transcript = new Map<string, { q: string; a: string; visuals: number }>();
let pendingQuestion = '';

const chat = (e: ChatEvent) => {
  let tr = transcript.get(e.id);
  if (!tr && pendingQuestion) { tr = { q: pendingQuestion, a: '', visuals: 0 }; transcript.set(e.id, tr); pendingQuestion = ''; }
  if (tr) {
    if (e.type === 'delta') tr.a += e.text;
    else if (e.type === 'visuals') tr.visuals += e.visuals.length;
    else { if (e.type === 'done') addHistory(tr.q, tr.a.trim(), tr.visuals); transcript.delete(e.id); }
  }
  // The companion follows along: talking while text arrives, happy when done, alert on errors.
  if (e.type === 'delta') setCompanion(actingNow ? 'acting' : 'talking');
  else if (e.type === 'done') setCompanion(e.stopped ? 'idle' : 'happy');
  else if (e.type === 'error') setCompanion('alert');
  if (win && !win.isDestroyed()) win.webContents.send('overlay:chat', e);
};
const event = (e: OverlayEvent) => {
  if (e.type === 'voice') setCompanion(e.state === 'listening' ? 'listening' : e.state === 'transcribing' ? 'thinking' : 'idle');
  else if (e.type === 'status') { actingNow = !!e.text; setCompanion(e.text ? 'acting' : 'thinking'); }
  else if (e.type === 'reminder') setCompanion('alert');
  if (win && !win.isDestroyed()) win.webContents.send('overlay:event', e);
};
let actingNow = false;

/** Ava's system prompt (also used by the phone's conversation). */
export const systemPromptText = () => systemPrompt();

function systemPrompt(): string {
  const mem = memoryPrompt();
  return [
    `You are Ava, an AI companion on the user's ${isMac ? 'Mac' : 'Windows'} desktop, like a sharp friend looking over their shoulder. They tapped Ctrl+Shift (or held ${isMac ? 'Ctrl+Option' : 'Ctrl+Alt'} and spoke) and asked from a small prompt at their mouse cursor; your answer appears as an overlay right there.`,
    platformPrompt(),
    'Be quick and direct. Keep the written answer short: one to four sentences, or a few bullets. Visuals carry the detail.',
    "When a picture would explain better than words, call show_visuals once, early: a mindmap for a topic's parts, a flow for a process or decision, a chart for quantities, a timeline for order in time, a table to compare, steps for a how-to or demonstration, a model for a physical object or machine. Simple questions need no visuals. Never repeat the visuals in your text.",
    "For email (if you have a mail tool, e.g. Gmail from their Claude account): search and read freely; to triage, show a show_visuals table (From | Subject | When | What it needs) of what needs attention, newest first, and offer drafts. Create drafts rather than sending; only send, reply, forward or delete when they clearly ask, and Ava will ask them to confirm each one.",
    "Productivity: set_clipboard puts text on their clipboard (use it whenever you produce text they'll paste). Quick notes they save live in the mind map called Notes (under Inbox); when they ask to sort or review notes, use mind_map. When they describe a routine they repeat, or want Ava to do something on a hotkey, a phrase, a schedule or an event, offer to make it a mod with the mod tool (they see and approve it before it's saved). \"run <name>\" runs a mod.",
    "When they ask about their schedule, calendar or plans, call show_schedule (not show_visuals) with the dates they mean. When they want a mind map they can keep, edit or add to later, use mind_map instead of a show_visuals mindmap.",
    'If a screenshot is attached it is their screen (or the area they selected) at that moment; the note says where their cursor was. "This" or "here" usually means what\'s near the cursor or inside the selected area. When they ask where something is or how to do something on screen, use point_at to ring the exact spots.',
    "Remember lasting things they tell you about themselves with remember; set reminders with set_reminder when they ask to be reminded; open sites, files or apps with open when they ask (they'll be asked to allow it).",
    'Your answer may be read aloud, so avoid long strings of symbols or URLs in the text.',
    'For maths (an equation, a derivative, solving, a matrix, units, statistics, "show me the working"), use the Workspace: workspace_put the question, workspace_do each step with the exact engine, workspace_graph to show it. The user watches it in its own window; your reply can then be short.',
    getSettings().vaultAddress ? `The user keeps files on a Raspberry Pi at home ("Pi storage", named ${getSettings().vaultName || 'Pi'}). Use the storage_ tools to find, read, save and organize them (storage_find first when they mention a file you haven't seen). Changes ask them first; storage_trash is recoverable for 30 days.` : '',
    getSettings().webSearch ? 'You can search the web (WebSearch) and read pages (WebFetch) for anything current: news, weather, prices, opening hours, docs. Do it without asking when the answer depends on today; mention the source briefly.' : '',
    getSettings().allowControl ? [
      "You can also use the user's apps when they ask you to do something on their computer: windows to see what's open, read_window to get a window's controls (with ids), act to invoke, fill, click, type, press keys and scroll, and look for a screenshot. act also has full mouse control: any button, double/triple clicks, ctrl/shift/alt+click, long press, hover (move), and drag (drag and drop, sliders, selecting, moving or resizing windows, drawing along a path); window: screen uses the mouse anywhere (taskbar, desktop, between windows). Prefer control ids (invoke, set_value) over coordinates; for coordinates, look first. Work in small batches and check the screenshot each act returns. Ava asks the user before you use each app.",
      'Before anything that sends a message, posts, buys, pays, deletes or changes account settings, stop and ask the user in your answer instead of doing it. Never type passwords or payment details.',
      'When they want to learn how to do something rather than have it done, guide them: point_at with wait_for_click, one step at a time.',
    ].join(' ') : 'If they ask you to click or type in an app for them, tell them they can turn on "Control apps" in Ava\'s Settings (it asks before each app). You can still guide them with point_at when a screenshot is attached.',
    mem,
  ].filter(Boolean).join('\n\n');
}

export const overlayAgent = new Agent(chat, {
  system: systemPrompt,
  builtinTools: () => (getSettings().webSearch ? ['WebSearch', 'WebFetch'] : []),
  tools: avaTools(chat, toolContext()),
  mcpServers: sdkServers,
  // Your MCP servers: asked once per server per conversation.
  allowMcp: makeAllowMcp((t, d) => askUser(t, d), allowedApps),
});


/**
 * Ava's own tools, for a conversation that shows its output through `out` (the overlay, or the phone) and asks its
 * questions through ctx.confirm.
 */
export function avaTools(out: (e: ChatEvent) => void, ctx: ToolContext): ToolHandler[] {
  return [
    {
      name: SHOW_VISUALS_NAME,
      description: SHOW_VISUALS_DESCRIPTION,
      shape: showVisualsShape,
      run(input, id) {
        const { visuals, problems } = checkVisuals(input);
        if (visuals.length) out({ type: 'visuals', id, visuals });
        if (!visuals.length) return { text: `Nothing was drawn: ${problems.join('; ')}`, isError: true };
        return { text: `Drawn ${visuals.length} visual(s) beside the cursor.${problems.length ? ` Skipped: ${problems.join('; ')}` : ''} Now give your short answer without repeating them.` };
      },
    },
    {
      name: 'show_schedule',
      description: "Show the user's schedule in its own large display: a table of their days (date, time, event, place). Use whenever they ask about their schedule, calendar, agenda, plans or what's on (today, tomorrow, this week, next month, specific dates). from and to are local dates YYYY-MM-DD, inclusive (up to 62 days). FIRST fetch their events with any calendar tool you have (for example Google Calendar's list_events from their Claude account; cover the whole range, all their calendars), then pass every event in events with ISO 8601 start/end including the UTC offset (all_day true for all-day events). Ava adds its own reminders and tasks, and any calendar links saved in its Settings. The result lists the events so you can answer questions; keep your text to one or two sentences (highlights, clashes, free time) and don't repeat the table.",
      shape: (z) => ({
        from: z.string().describe('First day, YYYY-MM-DD'),
        to: z.string().describe('Last day, YYYY-MM-DD (inclusive)'),
        title: z.string().optional(),
        events: z.array(z.object({ title: z.string(), start: z.string(), end: z.string().optional(), all_day: z.boolean().optional(), location: z.string().optional(), calendar: z.string().optional() })).optional(),
      }),
      async run(input, id) {
        const i = input as { from: string; to: string; title?: string; events?: { title: string; start: string; end?: string; all_day?: boolean; location?: string; calendar?: string }[] };
        const extra = (i.events ?? []).slice(0, 300).map((e) => ({ title: String(e.title ?? '').slice(0, 140), start: e.start, end: e.end ?? e.start, allDay: !!e.all_day, location: e.location?.slice(0, 120), calendar: e.calendar?.slice(0, 40) }));
        const data = await getSchedule(i.from, i.to, extra);
        rememberEvents(data.events);
        out({ type: 'visuals', id, visuals: [{ kind: 'schedule', title: (i.title ?? '').slice(0, 80) || undefined, ...data }] });
        const fmt = (e: (typeof data.events)[number]) => {
          const s = new Date(e.start), en = new Date(e.end);
          const day = s.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
          const t = e.allDay ? 'all day' : `${s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}-${en.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
          return `${day} ${t}: ${e.title}${e.location ? ` @ ${e.location}` : ''}${e.calendar ? ` [${e.calendar}]` : ''}`;
        };
        return {
          text: [
            `Shown the schedule ${data.from} to ${data.to}: ${data.events.length} event(s).`,
            data.connected || extra.length ? '' : 'No events were passed in and no calendar links are saved. If you have a calendar tool, fetch the events and call show_schedule again with them; otherwise tell them to connect Google Calendar in their Claude account (or add a calendar link in Ava Settings > Calendars).',
            data.problems.length ? `Problems: ${data.problems.join('; ')}` : '',
            data.events.slice(0, 120).map(fmt).join('\n'),
          ].filter(Boolean).join('\n'),
        };
      },
    },
    {
      name: 'mind_map',
      description: `The user's saved mind maps: interactive maps they keep, edit by hand in Ava's Mind Maps window, and grow over time. Use for "make a mind map I can keep/add to", "add X to my <name> map", "open my maps". (For a one-off picture, show_visuals' mindmap is enough.)
Actions:
- list: their maps.
- create: title (the centre) and nodes, a nested tree [{text, color?, note?, children: [...]}], 3 to 8 main branches. Opens it.
- view: map (id or title; default most recent) → the outline with node ids. Do this before editing a map you haven't seen.
- edit: map, ops: [{op: add, parent (node id or text; omit for the centre), text, children?, color?, note?} | {op: rename, node, text} | {op: move, node, parent} | {op: delete, node} | {op: color, node, color} | {op: note, node, text} | {op: collapse, node, collapsed}]. The window updates live.
- open: show a map in the Mind Maps window.
- delete: map (only when they clearly ask).
color: amber, teal, blue, pink, white, rust.`,
      shape: (z) => {
        const node: import('zod').ZodType<unknown> = z.lazy(() => z.object({ text: z.string(), color: z.string().optional(), note: z.string().optional(), children: z.array(node).optional() }));
        return {
          action: z.enum(['list', 'create', 'view', 'edit', 'open', 'delete']),
          map: z.string().optional().describe('Map id or title'),
          title: z.string().optional(),
          nodes: z.array(node).optional(),
          ops: z.array(z.object({
            op: z.enum(['add', 'rename', 'move', 'delete', 'color', 'note', 'collapse']),
            node: z.string().optional(), parent: z.string().optional(), text: z.string().optional(),
            color: z.string().optional(), note: z.string().optional(), collapsed: z.boolean().optional(), children: z.array(node).optional(),
          })).optional(),
          open: z.boolean().optional().describe('Also show it in the Mind Maps window (default true for create)'),
        };
      },
      run(input) {
        const i = input as { action: string; map?: string; title?: string; nodes?: unknown[]; ops?: MapOp[]; open?: boolean };
        const need = () => { const m = findMap(i.map); if (!m) throw new Error(i.map ? `No map called "${i.map}". Use list.` : 'They have no mind maps yet.'); return m; };
        try {
          switch (i.action) {
            case 'list': {
              const l = listMaps();
              return { text: l.length ? l.map((m) => `${m.title} [${m.id}] — ${m.nodes} nodes, edited ${new Date(m.updated).toLocaleDateString('en-US')}`).join('\n') : 'No mind maps yet.' };
            }
            case 'create': {
              const m = createMap(i.title ?? 'New map', i.nodes ?? [], 'claude');
              if (i.open !== false) openMindmaps(m.id);
              return { text: `Created and opened "${m.title}" [${m.id}]:\n${outline(m)}\nTell them briefly; don't repeat the map.` };
            }
            case 'view': return { text: outline(need()) };
            case 'edit': {
              const m = need();
              const { root, problems } = applyOps(m.root, i.ops ?? []);
              const saved = saveMap({ id: m.id, root }, 'claude');
              if (i.open) openMindmaps(m.id);
              return { text: `Saved "${saved.title}".${problems.length ? ` Not done: ${problems.join('; ')}.` : ''}\n${outline(saved)}` };
            }
            case 'open': { const m = need(); openMindmaps(m.id); return { text: `Opened "${m.title}".` }; }
            case 'delete': { const m = need(); deleteMap(m.id, 'claude'); return { text: `Deleted "${m.title}".` }; }
          }
          return { text: 'Unknown action.', isError: true };
        } catch (e) {
          return { text: e instanceof Error ? e.message : String(e), isError: true };
        }
      },
    },
    {
      name: 'mod',
      description: `The user's mods: their own routines that Ava runs (from a button on Home or the tray, a hotkey, a phrase, a schedule or an event), made in the Mods window or by you. Use write when they ask to automate something, make/change a mod, or "save what we just did"; read a mod before changing it and send the whole mod back. Prefer Ava's tools and visible-text clicks over scripts. write shows them a preview with what the mod can do and saves only if they say yes. Actions: list; read {name}; write {mod, open?}; check {mod} (validate + what it would do, saves nothing); run {name, inputs?} (asks them first); delete {name}.
${MOD_GUIDE}`,
      shape: (z) => ({
        action: z.enum(['list', 'read', 'write', 'check', 'run', 'delete']),
        name: z.string().optional(),
        mod: z.record(z.string(), z.unknown()).optional().describe('The whole mod, in the format above'),
        inputs: z.record(z.string(), z.string()).optional(),
        open: z.boolean().optional().describe('Open it in the Mods window after saving'),
      }),
      async run(input) {
        const i = input as { action: string; name?: string; mod?: Record<string, unknown>; inputs?: Record<string, string>; open?: boolean };
        if (i.action === 'list') {
          const l = listMods();
          return { text: l.length ? l.map((m) => `${m.icon} ${m.name}${m.enabled ? '' : ' (off)'}: ${m.description || `${m.steps.length} steps`} [${m.triggers.map(describeTrigger).join('; ') || 'no triggers'}]`).join('\n') : 'No mods yet.' };
        }
        if (i.action === 'write' || i.action === 'check') {
          const all = listMods();
          const known = (i.mod && typeof i.mod.id === 'string' ? all.find((m) => m.id === i.mod!.id) : undefined)
            ?? (i.mod && typeof i.mod.name === 'string' ? all.find((m) => m.name.toLowerCase() === String(i.mod!.name).trim().toLowerCase()) : undefined);
          const m = cleanMod(i.mod, known?.id);
          if (typeof m === 'string') return { text: m, isError: true };
          const bad = needsOf(m).tools.filter((t) => !modToolNames().includes(t));
          if (bad.length) return { text: `Unknown tool${bad.length > 1 ? 's' : ''} in a tool step: ${bad.join(', ')}. Ava's tools: ${modToolNames().join(', ')}.`, isError: true };
          const summary = modSummary(m);
          if (i.action === 'check') return { text: `Looks valid.\n${summary}\nWhat it would do:\n${dryRun(m).join('\n')}` };
          if (!(await ctx.confirm(`${known ? 'Update' : 'Save'} the mod "${m.name}"?`, summary))) return { text: 'Not saved (they said no). Ask what to change.' };
          const saved = saveMod(known ? { ...m, id: known.id } : { ...m, id: undefined });
          if (typeof saved === 'string') return { text: saved, isError: true };
          // They saw the scripts in the preview and said yes: that approves exactly these scripts.
          if (scriptHash(saved)) approveScripts(saved);
          if (i.open) openMods({ show: saved.id });
          return { text: `Saved "${saved.name}". ${saved.triggers.length ? `Runs: ${saved.triggers.map(describeTrigger).join('; ')}.` : 'Run it from the Mods window.'} They can edit it in the Mods window.` };
        }
        const m = findMod(i.name ?? '');
        if (!m) return { text: `No mod called "${i.name ?? ''}". Use list.`, isError: true };
        if (i.action === 'read') return { text: JSON.stringify({ ...m, updated: undefined }, null, 1) };
        if (i.action === 'delete') {
          if (!(await ctx.confirm(`Delete the mod "${m.name}"?`, 'This removes its file; it can\'t be undone.'))) return { text: 'Not deleted.' };
          deleteMod(m.id); return { text: `Deleted "${m.name}".` };
        }
        return { text: await runMod(m, { source: 'claude', inputs: i.inputs, confirm: ctx.confirm }) };
      },
    },
    {
      name: 'set_clipboard',
      description: 'Put text on the user\'s clipboard so they can paste it (Ctrl+V): a rewritten paragraph, a translation, a reply draft, a command, a list. Use when they ask you to copy something, or after transforming clipboard text.',
      shape: (z) => ({ text: z.string() }),
      async run(input) {
        const t = String((input as { text?: unknown })?.text ?? '');
        if (!t.trim()) return { text: 'Nothing to copy.', isError: true };
        await clipboard.writeText(t.slice(0, 200_000));
        return { text: `Copied ${t.length} characters to the clipboard.` };
      },
    },
    {
      name: 'open_project',
      description: "Open Ava's Projects window (long chats that keep their own instructions, notes, files and memory), on a project by name if given. With create: true, a project of that name is made if none matches. Use when the user mentions one of their projects or wants a long-running chat about something.",
      shape: (z) => ({ name: z.string().max(60).optional(), create: z.boolean().optional(), instructions: z.string().max(4000).optional().describe('For a new project: what it is about and how to work in it') }),
      run(input) {
        const i = input as { name?: string; create?: boolean; instructions?: string };
        const all = listProjects();
        if (!i.name?.trim()) { openProjects(); return { text: `Opened Projects. The user's projects: ${all.map((p) => p.name).join(', ') || 'none yet'}.` }; }
        let p = findProject(i.name);
        if (!p && i.create) { p = createProject(i.name, i.instructions ?? ''); createThread(p.id); }
        if (!p) return { text: `No project called "${i.name}". Their projects: ${all.map((x) => x.name).join(', ') || 'none yet'}. Call again with create: true to make it.`, isError: true };
        openProjects(p.id);
        return { text: `Opened the project "${p.name}" in the Projects window.` };
      },
    },
    ...makeTools(ctx),
    ...makeVaultTools(ctx),
    ...makeWorkspaceTools(),
    ...makeNotesTools(),
    ...makeStudyTools(),
    ...makeControlTools(ctx),
    sendToPhoneTool,
  ];
}

/** Which tools from connected services may run (see permissions.ts), asking through `ask`. */
export function makeAllowMcp(ask: (title: string, detail: string) => Promise<boolean>, allowed: Set<string>) {
  return async (server: string, tool: string): Promise<boolean> => {
    const key = `mcp:${server.toLowerCase()}`;
    const name = server.replace(/^claude_ai_/i, '').replace(/_/g, ' ');
    const action = tool.replace(/_/g, ' ');
    const verdict = mcpRule(server, tool);
    if (verdict === 'allow') return true;
    // Sending, forwarding, replying and deleting are confirmed every single time, never for the whole conversation.
    if (verdict === 'every-time') return ask(`${name}: ${action}?`, `Claude wants to ${action} with your ${name} connection. This one is asked every time.`);
    if (allowed.has(key)) return true;
    const yes = await ask(`Let Ava use ${name}?`, `Claude wants to use "${action}" from your ${name} connection. Allowed until this conversation ends.`);
    if (yes) allowed.add(key);
    return yes;
  };
}

export function toolContext(): ToolContext {
  return {
    event,
    confirm: askUser,
    lastShot: () => lastSent,
    look: lookNow,
    toPhysical: (x, y) => {
      if (!lastPhys) return null;
      // Pixel centres, kept inside the picture (a point just off the edge would land on another screen).
      const cx = Math.min(Math.max(x, 0), lastPhys.imgW - 1) + 0.5, cy = Math.min(Math.max(y, 0), lastPhys.imgH - 1) + 0.5;
      return { x: Math.floor(lastPhys.x + (cx / lastPhys.imgW) * lastPhys.w), y: Math.floor(lastPhys.y + (cy / lastPhys.imgH) * lastPhys.h) };
    },
    physToOverlay,
    controlRect,
    waitForClick,
    stopped: () => stoppedFlag,
    status: (text) => {
      event({ type: 'status', text });
      holdEscape(!!text);
      // While acting, every click must reach the app underneath, even where a card is drawn.
      if (text) win?.setIgnoreMouseEvents(true);
      else win?.setIgnoreMouseEvents(true, { forward: true });
    },
    allowedApps,
    findText: async (text, nth) => {
      if (!handsAvailable()) return 'Reading text on screen only works on Windows and macOS.';
      const r = await locateText('@screen', text, nth);
      return typeof r === 'string' ? r : { rect: r.rect, text: r.text };
    },
  };
}

/** A display's position and size in real screen pixels. */
function physicalBounds(d: Display) {
  if (isMac) return { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height }; // points, like the helpers
  const o = process.platform === 'win32' ? screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y }) : { x: d.bounds.x * d.scaleFactor, y: d.bounds.y * d.scaleFactor };
  return { x: o.x, y: o.y, w: Math.round(d.bounds.width * d.scaleFactor), h: Math.round(d.bounds.height * d.scaleFactor) };
}

/** Screen pixels → DIP rectangle. */
function physToDip(r: [number, number, number, number]) {
  if (isMac) return { x: r[0], y: r[1], w: r[2], h: r[3] };
  if (process.platform === 'win32') {
    const d = screen.screenToDipRect(null, { x: r[0], y: r[1], width: r[2], height: r[3] });
    return { x: d.x, y: d.y, w: d.width, h: d.height };
  }
  const k = screen.getPrimaryDisplay().scaleFactor;
  return { x: r[0] / k, y: r[1] / k, w: r[2] / k, h: r[3] / k };
}

/** A screenshot now, for the look tool and after actions. Our own window is faded out while it's taken. */
async function lookNow(near?: [number, number, number, number] | null) {
  const display = near ? (() => { const d = physToDip(near); return screen.getDisplayNearestPoint({ x: d.x + d.w / 2, y: d.y + d.h / 2 }); })() : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const w = ensureWindow();
  const visible = w.isVisible();
  if (visible) { w.setOpacity(0); await new Promise((r) => setTimeout(r, 60)); }
  const img = await grab(display, SHOT_EDGE, !near);
  if (visible) w.setOpacity(1);
  if (!img) return null;
  const cursor = screen.getCursorScreenPoint();
  const onThis = displayId === display.id;
  const rect = { x: 0, y: 0, w: display.bounds.width, h: display.bounds.height };
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  const r = toShot(img, rect, local, "Screenshot of the user's screen");
  if (onThis || !visible) lastSent = r.meta;
  const pb = physOf(display);
  lastPhys = { ...pb, imgW: r.meta.imgW, imgH: r.meta.imgH };
  return { data: r.shot.data, meta: r.meta };
}

/** Real screen rectangle → overlay coordinates, bringing the overlay to that screen if it's elsewhere. */
function physToOverlay(r: [number, number, number, number]) {
  const d = physToDip(r);
  const display = screen.getDisplayNearestPoint({ x: d.x + d.w / 2, y: d.y + d.h / 2 });
  const w = ensureWindow();
  if (displayId !== display.id) { onDisplay(display); }
  if (!w.isVisible()) { hasContent = true; w.showInactive(); }
  const b = w.getBounds();
  return { x: d.x - b.x, y: d.y - b.y, w: d.w, h: d.h };
}

/** Wait until the user clicks inside an overlay rectangle (the click still goes to the app underneath). */
function waitForClick(r: { x: number; y: number; w: number; h: number }, timeoutMs: number): Promise<'clicked' | 'timeout' | 'stopped' | 'unsupported'> {
  if (!win32Available()) return Promise.resolve('unsupported');
  const b = ensureWindow().getBounds();
  const pad = 10;
  const box = { x: b.x + r.x - pad, y: b.y + r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
  holdEscape(true);
  return new Promise<'clicked' | 'timeout' | 'stopped' | 'unsupported'>((resolve) => {
    const until = Date.now() + timeoutMs;
    let was = leftButtonDown();
    let pressedInside = false;
    const t = setInterval(() => {
      if (stoppedFlag) { clearInterval(t); return resolve('stopped'); }
      if (Date.now() > until) { clearInterval(t); return resolve('timeout'); }
      const down = leftButtonDown();
      if (down && !was) {
        const p = screen.getCursorScreenPoint();
        pressedInside = p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
      }
      if (!down && was && pressedInside) { clearInterval(t); return resolve('clicked'); }
      was = down;
    }, 25);
  }).finally(() => holdEscape(false));
}

/**
 * While Ava is acting in another app (or waiting for a click), that app has the keyboard, so Esc is claimed
 * system-wide to stop it, and given back as soon as it's done.
 */
let escHeld = 0;
function holdEscape(on: boolean) {
  escHeld = Math.max(0, escHeld + (on ? 1 : -1));
  const want = escHeld > 0;
  const has = globalShortcut.isRegistered('Escape');
  if (want && !has) globalShortcut.register('Escape', () => { stoppedFlag = true; overlayAgent.stop(); event({ type: 'status', text: null }); });
  else if (!want && has) globalShortcut.unregister('Escape');
}

function askUser(title: string, detail: string): Promise<boolean> {
  const id = randomUUID();
  return new Promise((resolve) => {
    const done = (allow: boolean) => { confirms.delete(id); resolve(allow); };
    confirms.set(id, done);
    event({ type: 'confirm', id, title, detail });
    setTimeout(() => { if (confirms.has(id)) done(false); }, 90_000);
  });
}

function createWindow() {
  win = new BrowserWindow({
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    paintWhenInitiallyHidden: false,
    webPreferences: {
      preload: path.join(ROOT, 'dist', 'preload', 'overlay-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // Mac: on every Space, and over apps in full screen, like the cursor it follows.
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(ROOT, 'ui', 'overlay.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('blur', () => win?.webContents.send('overlay:blur'));
  win.on('closed', () => { win = null; });
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });
}

const ensureWindow = () => win ?? (createWindow(), win!);

/** Run fn once the overlay page has loaded. */
function whenLoaded(fn: () => void) {
  const w = ensureWindow();
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', fn);
  else fn();
}

/** Move the overlay onto a display. True when it moved from another one (so old drawings should go). */
function onDisplay(display: Display): boolean {
  const w = ensureWindow();
  const moved = displayId !== null && displayId !== display.id;
  displayId = display.id;
  const b = w.getBounds();
  if (b.x !== display.bounds.x || b.y !== display.bounds.y || b.width !== display.bounds.width || b.height !== display.bounds.height) w.setBounds(display.bounds);
  return moved;
}

/** The real-pixel bounds of the monitor last captured for each display (from the capture itself). */
const grabbedBounds = new Map<number, { x: number; y: number; w: number; h: number }>();
/** A display's real-pixel bounds: as measured by the last capture of it, else worked out by Electron. */
function physOf(d: Display) { return grabbedBounds.get(d.id) ?? physicalBounds(d); }

/** How the last screenshot was taken (for the self-test). */
export let lastShotHow = 'none yet';

/**
 * Screenshot of one display. edge: the long edge in pixels (0 = full resolution). byMouse: it's the monitor under
 * the mouse — then the Windows helper picks the monitor from its own reading of the cursor (real pixels), so
 * display scaling can't make it capture another screen.
 */
async function grab(display: Display, edge: number, byMouse = false): Promise<NativeImage | null> {
  // 1. Inside Ava with Windows' own functions: the monitor comes from Windows' real cursor position.
  if (captureAvailable()) {
    try {
      const pb = physicalBounds(display);
      const mon = byMouse ? mouseMonitor() : monitorAt({ x: pb.x + pb.w / 2, y: pb.y + pb.h / 2 });
      const cap = mon ? await captureRect(mon) : null;
      if (mon && cap) {
        let img = cap.image;
        const k = edge ? fitScale(cap.width, cap.height, edge) : 1;
        if (k < 1) img = img.resize({ width: Math.max(1, Math.round(cap.width * k)), height: Math.max(1, Math.round(cap.height * k)), quality: 'better' });
        if (!img.isEmpty()) {
          grabbedBounds.set(display.id, mon);
          lastShotHow = `${OS}, ${byMouse ? 'monitor under the mouse' : 'by position'}: ${mon.w}x${mon.h} at ${mon.x},${mon.y}`;
          if (!isMac && Math.abs(Math.round(display.bounds.width * display.scaleFactor) - mon.w) > 2) log('screenshot: mouse monitor', mon, 'differs from Electron display', display.id, display.bounds, display.scaleFactor);
          return img;
        }
      }
      log(`screenshot: ${OS} capture returned nothing`, mon, isMac ? macCaptureError() : '');
    } catch (e) { log(`screenshot: ${OS} capture failed:`, e); }
  }
  // 2. Electron's own capture.
  try {
    const pw = display.size.width * display.scaleFactor, ph = display.size.height * display.scaleFactor;
    const k = edge ? fitScale(pw, ph, edge) : 1;
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(pw * k), height: Math.round(ph * k) } });
    let src = sources.find((s) => s.display_id === String(display.id));
    // Electron's sources don't always line up with its displays on multi-monitor PCs: double-check by shape, and
    // with several monitors and no sure match, take nothing rather than the wrong screen.
    const ratio = (img: NativeImage) => { const z = img.getSize(); return z.height ? z.width / z.height : 0; };
    const want = pw / ph;
    if (src && Math.abs(ratio(src.thumbnail) - want) > 0.02) src = undefined;
    if (!src) {
      const same = sources.filter((s) => Math.abs(ratio(s.thumbnail) - want) <= 0.02);
      src = sources.length === 1 ? sources[0] : same.length === 1 ? same[0] : undefined;
    }
    lastShotHow = src ? `Electron (${sources.length} screens)` : `none: couldn't tell which of ${sources.length} screens is yours`;
    log('screenshot:', lastShotHow);
    return src && !src.thumbnail.isEmpty() ? src.thumbnail : null;
  } catch (e) {
    log('screenshot failed:', e);
    return null;
  }
}

/** A screenshot of one whole display for another window (the Workspace asks about a question on screen). */
export async function shotOfDisplay(display: Display, what: string): Promise<Screenshot | null> {
  const img = await grab(display, SHOT_EDGE);
  if (!img) return null;
  const b = display.bounds;
  return toShot(img, { x: b.x, y: b.y, w: b.width, h: b.height }, null, what).shot;
}

function toShot(img: NativeImage, rect: ShotMeta['rect'], cursor: { x: number; y: number } | null, what: string) {
  const s = img.getSize();
  const cx = cursor ? Math.round(((cursor.x - rect.x) / rect.w) * s.width) : null;
  const cy = cursor ? Math.round(((cursor.y - rect.y) / rect.h) * s.height) : null;
  return {
    shot: {
      data: img.toJPEG(82).toString('base64'),
      note: `[${what}, ${s.width}x${s.height} px.${cx !== null ? ` Their cursor was at (${cx}, ${cy}).` : ''} Ava's own prompt box may show near the cursor; ignore it.]`,
    },
    meta: { imgW: s.width, imgH: s.height, rect },
  };
}

/** Screenshot of the display under the cursor, taken with our own window faded out so it shows what the user sees. */
function screenshotAround(display: Display, local: { x: number; y: number }) {
  const w = ensureWindow();
  const wasVisible = w.isVisible();
  if (wasVisible) w.setOpacity(0);
  return (async () => {
    if (wasVisible) await new Promise((r) => setTimeout(r, 50));
    const img = await grab(display, SHOT_EDGE, true);
    if (wasVisible) w.setOpacity(1);
    return img ? toShot(img, { x: 0, y: 0, w: display.bounds.width, h: display.bounds.height }, local, "Screenshot of the user's screen") : null;
  })();
}

const hasAccount = async () => !(await accountReady());

function openMessage(display: Display, moved: boolean, hasKey: boolean, extra: Partial<OverlayOpen> & { x: number; y: number }): OverlayOpen {
  const s = getSettings();
  return { width: display.bounds.width, height: display.bounds.height, reset: moved, hasKey, screen: s.screenContext, speak: s.speak, voice: s.voice, ...extra };
}

/** Open the prompt at the mouse cursor (the Ctrl+Shift tap). Opens at once; the screenshot is taken alongside. */
export async function openAtCursor(extra: Partial<OverlayOpen> = {}) {
  clipText = null;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  overlayAgent.warm();
  // Only take a screenshot when it may be sent (SCREEN on). Turning SCREEN on with Tab takes one then.
  promptSpot = { display, local };
  pending = getSettings().screenContext ? screenshotAround(display, local) : null;
  const moved = onDisplay(display);
  const msg = openMessage(display, moved, await hasAccount(), { ...local, ...extra });
  hasContent = true; hiddenByUser = false;
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    w.setIgnoreMouseEvents(false);
    forceFront(w);
  });
}

/** What was on the clipboard when the clipboard prompt opened; it goes with the next question. */
let clipText: string | null = null;

/** The clipboard shortcut: the prompt at the cursor with what you copied and quick actions. */
export async function openClipboardPrompt() {
  const text = (await clipboard.readText()).trim();
  if (!text) { showCard('Copy some text first, then press the clipboard shortcut.', 'Ava', undefined, false, 'CLIPBOARD'); return; }
  await openAtCursor({ clip: { chars: text.length, preview: text.replace(/\s+/g, ' ').slice(0, 160) } });
  clipText = text.slice(0, 60_000);
}

/** The quick-note shortcut: a prompt that saves what you type as a note. */
export async function openNotePrompt() { await openAtCursor({ note: true }); }

/** Ctrl+Shift+A: freeze the screen and let the user drag a rectangle to ask about. */
export async function openAreaSelect() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const w = ensureWindow();
  overlayAgent.warm();
  if (w.isVisible()) { w.setOpacity(0); await new Promise((r) => setTimeout(r, 60)); }
  const img = await grab(display, 0, true);
  w.setOpacity(1);
  if (!img) return;
  area = { image: img, display };
  onDisplay(display);
  hasContent = true; hiddenByUser = false;
  // The frozen screen at screen size (a smaller JPEG keeps it quick; the crop uses the full picture).
  const preview = img.resize({ width: display.bounds.width }).toJPEG(80).toString('base64');
  whenLoaded(() => {
    event({ type: 'select', image: `data:image/jpeg;base64,${preview}` });
    w.setIgnoreMouseEvents(false);
    forceFront(w);
  });
}

async function areaChosen(rect: { x: number; y: number; w: number; h: number } | null) {
  const a = area;
  area = null;
  if (!a || !rect || rect.w < 8 || rect.h < 8) return;
  const full = a.image.getSize();
  const k = full.width / a.display.bounds.width;
  let crop = a.image.crop({ x: Math.round(rect.x * k), y: Math.round(rect.y * k), width: Math.round(rect.w * k), height: Math.round(rect.h * k) });
  const cs = crop.getSize();
  const ck = fitScale(cs.width, cs.height);
  if (ck < 1) crop = crop.resize({ width: Math.max(1, Math.round(cs.width * ck)), height: Math.max(1, Math.round(cs.height * ck)), quality: 'best' });
  pending = Promise.resolve(toShot(crop, rect, null, 'The area of their screen the user selected to ask about'));
  // The prompt opens beside the selected area, with SCREEN on so the picture goes with the question.
  const msg = openMessage(a.display, false, await hasAccount(), { x: rect.x + rect.w, y: rect.y, region: rect, screen: true });
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    forceFront(w);
  });
}

/** Forget the conversation: Claude's memory of it, apps allowed in it, screenshots and control ids. */
export function resetConversation() {
  lastSent = null; lastPhys = null; stoppedFlag = false;
  allowedApps.clear();
  forgetControls();
  overlayAgent.clear();
}

/** Hold Ctrl+Alt: start listening at the cursor. */
let holdPaused = false;
/** Hold-to-talk keeps the wake word listener quiet (saying "Hey Ava" while holding shouldn't start a second one). */
const holdResume = () => { if (holdPaused) { holdPaused = false; resumeWake(); } };
export async function voiceStart() {
  if (!getSettings().holdToTalk || talking()) return;
  if (!holdPaused) { holdPaused = true; pauseWake(); }
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  overlayAgent.warm();
  promptSpot = { display, local };
  pending = getSettings().screenContext ? screenshotAround(display, local) : null;
  const moved = onDisplay(display);
  const msg = openMessage(display, moved, await hasAccount(), { ...local, listening: true });
  hasContent = true; hiddenByUser = false;
  whenLoaded(() => {
    const w = ensureWindow();
    w.showInactive();
    w.webContents.send('overlay:open', msg);
    event({ type: 'voice', state: 'listening' });
  });
}
// The recording may never arrive (nothing was recorded): the wake word comes back on its own after a while.
export const voiceStop = () => { setTimeout(holdResume, 65_000); event({ type: 'voice', state: 'transcribing' }); };

/** A spoken conversation ("Hey Ava", Home, tray): the listening card at the cursor, without focusing the overlay. */
async function openTalk() {
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const local = { x: cursor.x - display.bounds.x, y: cursor.y - display.bounds.y };
  overlayAgent.warm();
  promptSpot = { display, local };
  pending = getSettings().screenContext ? screenshotAround(display, local) : null;
  const moved = onDisplay(display);
  const msg = openMessage(display, moved, await hasAccount(), { ...local, listening: true });
  hasContent = true; hiddenByUser = false;
  await new Promise<void>((resolve) => whenLoaded(() => {
    const w = ensureWindow();
    w.showInactive();
    w.webContents.send('overlay:open', msg);
    resolve();
  }));
}
export const voiceCancel = () => { holdResume(); event({ type: 'voice', state: 'idle' }); };

/** Ctrl+Alt+S: hide what's drawn, or bring it back. */
export function toggleVisible() {
  if (!win) return;
  if (win.isVisible()) { win.hide(); hiddenByUser = true; }
  else if (hasContent && hiddenByUser) { win.showInactive(); hiddenByUser = false; }
}

/** The panel's quick ask: answer at the top of the main screen. */
/** The schedule display for the next 7 days: Claude fetches it from your calendar connection. */
export function showScheduleNow() {
  void askFromPanel('Show my schedule for the next 7 days.');
}

/** The schedule straight from saved calendar links and reminders (no Claude). */
export async function showScheduleOffline() {
  const today = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const data = await getSchedule(iso(today), iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6)));
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (!ensureWindow().isVisible()) onDisplay(display);
  hasContent = true;
  whenLoaded(() => { ensureWindow().show(); event({ type: 'visual', visual: { kind: 'schedule', title: 'Next 7 days', ...data } }); });
}

// ---- mods (were workflows) -----------------------------------------------------------------------------------------
let modBusy: string | null = null;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A mod's permissions and steps in a few lines (save previews, confirmations). */
export function modSummary(m: Mod): string {
  const needs = needsText(needsOf(m)).map((n) => `${n.level === 'danger' ? '⚠ ' : '• '}${n.text}`);
  const scripts: string[] = [];
  const walkS = (steps: Mod['steps']) => { for (const st of steps) { if (st.do === 'script') scripts.push(st.code.trim().slice(0, 400)); if (st.do === 'if') { walkS(st.then); if (st.else) walkS(st.else); } } };
  walkS(m.steps);
  return [
    `${m.icon} ${m.name}${m.description ? ` — ${m.description}` : ''}`,
    `Runs: ${m.triggers.map(describeTrigger).join('; ') || 'from the Mods window'}`,
    ...(m.inputs.length ? [`Asks for: ${m.inputs.map((x) => x.label).join(', ')}`] : []),
    `Steps: ${dryRun(m).slice(0, 12).join(' · ')}${m.steps.length > 12 ? ' …' : ''}`,
    ...needs,
    ...scripts.map((c, i) => `Script ${i + 1}:\n${c}`),
  ].join('\n');
}

/** Names of Ava's tools a mod's tool step may call. */
let modToolList: ToolHandler[] | null = null;
function modTools(): ToolHandler[] { return (modToolList ??= avaTools(chat, toolContext()).filter((t) => !NO_TOOL.has(t.name))); }
export const modToolNames = () => modTools().map((t) => t.name);

// Claude for a mod's ask steps: its own conversation, started fresh for each run.
let modReply: { text: string; done: (t: string) => void; fail: (e: Error) => void } | null = null;
const modAgent = new Agent((e) => {
  if (!modReply) return;
  if (e.type === 'delta') modReply.text += e.text;
  else if (e.type === 'done') modReply.done(modReply.text);
  else if (e.type === 'error') modReply.fail(new Error(e.message));
}, {
  system: () => `${systemPrompt()}\n\nRight now you are a step inside one of the user's mods (a routine they set up). Do what the step asks, using tools if needed, then reply with ONLY the result text (it's saved and used by later steps): no greeting, no preamble, no follow-up question.`,
  builtinTools: () => (getSettings().webSearch ? ['WebSearch', 'WebFetch'] : []),
  tools: modTools(),
  mcpServers: sdkServers,
  allowMcp: makeAllowMcp((t, d) => askUser(t, d), allowedApps),
});

function modHost(confirm: (title: string, detail: string) => Promise<boolean>): ModHost {
  return {
    async open(target) { const t = classify(target); if (typeof t === 'string') return t; return openTarget(t); },
    async act(where, step) { await runStep(where, step); },
    async click(where, text, nth, button, clicks) {
      // The text may take a moment to appear (a page loading): look a few times.
      let at: Awaited<ReturnType<typeof locateText>> = '';
      for (let tries = 0; tries < 4; tries++) {
        at = await locateText(where, text, nth);
        if (typeof at !== 'string' || stoppedFlag) break;
        await sleep(900);
      }
      if (typeof at === 'string') throw new Error(at);
      await runStep(where, { do: 'click', x: at.x, y: at.y, button, clicks });
    },
    async ask(prompt, withScreen) {
      const shot = withScreen ? await shotOfDisplay(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), "Screenshot of the user's screen") : null;
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => { modAgent.stop(); fin(); reject(new Error('Claude took too long (5 min).')); }, 300_000);
        const fin = () => { clearTimeout(timer); modReply = null; };
        modReply = { text: '', done: (t) => { fin(); resolve(t.trim()); }, fail: (e) => { fin(); reject(e); } };
        void modAgent.send(prompt, shot ?? undefined);
      });
    },
    async tool(name, input) {
      const t = modTools().find((x) => x.name === name);
      if (!t) return { text: `Ava has no tool called ${name}.`, isError: true };
      const r = await t.run(input, 'mod');
      return { text: r.text, isError: r.isError };
    },
    confirm,
    show(title, text) { showCard(text, title, undefined, false, 'MOD'); },
    notify(title, text, phone) { new Notification({ title, body: text }).show(); if (phone) void notifyPhone(title, text, { tag: 'mod' }); },
    async copy(text) { await clipboard.writeText(text.slice(0, 200_000)); },
    async paste() { return clipboard.readText(); },
    script: runScript,
    stopped: () => stoppedFlag,
    sleep,
  };
}

export type ModSource = 'button' | 'hotkey' | 'phrase' | 'schedule' | 'event' | 'claude' | 'phone' | 'window';

/**
 * Run a mod. Mods you start yourself (a button, a hotkey, your phrase, the phone, the Mods window) just run;
 * Claude asks first. Scripts run only once you approved their exact text. Returns what happened.
 */
export async function runMod(m: Mod, opts: { source: ModSource; inputs?: Record<string, string>; confirm?: (title: string, detail: string) => Promise<boolean> }): Promise<string> {
  if (modBusy) return `"${modBusy}" is still running.`;
  if (!m.enabled && opts.source !== 'window' && opts.source !== 'claude') return `"${m.name}" is turned off (Mods window).`;
  const confirm = opts.confirm ?? askUser;
  const needs = needsOf(m);
  if (needs.control && !handsAvailable()) return 'Mods that click and type only run on Windows and macOS.';
  if (needs.control && !getSettings().allowControl) return `"${m.name}" clicks and types: turn on "Control apps" in Ava's Settings first.`;
  if (opts.source === 'claude' && !(await confirm(`Run "${m.name}"?`, dryRun(m, opts.inputs).join(' · ').slice(0, 400)))) return 'Not run (they said no).';
  if (!scriptsApproved(m)) {
    const detail = modSummary(m).split('\n').filter((l) => l.startsWith('⚠') || l.startsWith('Script') || !/^[•A-Z]/.test(l)).join('\n');
    if (!(await confirm(`Let "${m.name}" run commands on this computer?`, `${detail}\n\nOnly allow scripts you understand or trust. Changing a script asks again.`))) return `"${m.name}" didn't run: its script wasn't allowed.`;
    approveScripts(m);
  }
  modBusy = m.name;
  stoppedFlag = false;
  const ctx = toolContext();
  ctx.status(`RUNNING ${m.name.toUpperCase()} · ESC TO STOP`);
  setCompanion('acting');
  modAgent.clear();
  modRunEvent({ id: m.id, state: 'start' });
  try {
    const r = await execMod(m, opts.inputs ?? {}, modHost(confirm), (l: RunLog) => modRunEvent({ id: m.id, state: 'log', log: l }));
    modRunEvent({ id: m.id, state: 'end', ok: r.ok, text: r.text });
    log(`[mods] ${m.name} (${opts.source}): ${r.text}`);
    return r.text;
  } finally {
    ctx.status(null);
    modBusy = null;
    setCompanion('idle');
  }
}

/** The Mods window's STOP (same as Esc). */
export function stopMod() { stoppedFlag = true; modAgent.stop(); }
export const modRunning = () => modBusy;

/** Kept for callers from before mods. */
export const runWorkflow = (m: Mod, opts: { ask?: boolean; confirm?: (title: string, detail: string) => Promise<boolean> } = {}) =>
  runMod(m, { source: opts.ask === false ? 'phrase' : 'claude', confirm: opts.confirm });

/** Run from a button, the tray, a hotkey, a schedule or an event: the outcome shows as a card. A mod with inputs
 *  started by hand opens its form in the Mods window first. */
export async function runModFromUi(id: string, source: ModSource = 'button') {
  const m = listMods().find((x) => x.id === id) ?? findMod(id);
  if (!m) return;
  if (m.inputs.length && (source === 'button' || source === 'hotkey' || source === 'phrase')) { openMods({ run: m.id }); return; }
  const r = await runMod(m, { source });
  const quiet = /^Done: /.test(r) && JSON.stringify(m.steps).match(/"do":"(show|notify)"/);
  if (!quiet) showCard(r, `Ava · ${m.name}`, undefined, false, 'MOD');
}
export const runWorkflowFromUi = (id: string) => runModFromUi(id, 'button');

/** A Windows notification plus a small card at the top right (reminders, heads-ups, saved notes). */
export function showCard(text: string, title = 'Ava', id = `c${Date.now()}`, notify = true, kind = 'REMINDER') {
  if (notify) { new Notification({ title, body: text }).show(); void notifyPhone(title, text, { tag: kind.toLowerCase() }); }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (!ensureWindow().isVisible()) onDisplay(display);
  hasContent = true;
  whenLoaded(() => { ensureWindow().showInactive(); event({ type: 'reminder', id, text, kind }); });
}

export function triageInbox() {
  void askFromPanel('Check my email', 'Triage my email inbox: find unread emails from the last 2 days (skip promotions, social and newsletters), and show a show_visuals table of the ones that need me: From | Subject | When | What it needs (reply, decide, pay, read, FYI). Newest first, at most 12 rows. Then one line: how many unread in total and which one to do first. If you have no email tool, say they can connect Gmail in their Claude account settings.');
}

export function runBriefingNow() { briefingNow((p) => void askFromPanel('Morning briefing', p)); }

/** A question asked on the user's behalf can carry fuller instructions than what the prompt shows. */
let expansion: { label: string; full: string } | null = null;

export async function askFromPanel(text: string, full?: string) {
  expansion = full ? { label: text, full } : null;
  const d = screen.getPrimaryDisplay();
  const moved = onDisplay(d);
  const msg = openMessage(d, moved, await hasAccount(), { x: Math.round(d.bounds.width / 2 - 210), y: 120, text, submit: true, screen: false });
  hasContent = true; hiddenByUser = false;
  whenLoaded(() => {
    const w = ensureWindow();
    w.webContents.send('overlay:open', msg);
    forceFront(w);
  });
}

export function setupOverlay(opts: { openPanel: () => void }) {
  // Reading text on screen: Ava's own overlay and companion fade out for that moment.
  setCaptureGuard(async () => {
    const w = win && !win.isDestroyed() && win.isVisible() ? win : null;
    const back = hideCompanionBriefly();
    if (w) w.setOpacity(0);
    await new Promise((r) => setTimeout(r, 60));
    return () => { if (w && !w.isDestroyed()) w.setOpacity(1); back(); };
  });
  openPanel = opts.openPanel;
  createWindow();

  // Microphone for "hold Ctrl+Alt to talk": only Ava's own pages can ask, and only for audio.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const own = wc.getURL().startsWith('file://');
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    cb(own && permission === 'media' && types.length > 0 && types.every((t) => t === 'audio'));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media' && !!wc?.getURL().startsWith('file://'));

  ipcMain.handle('overlay:ask', async (_e, text: unknown, withScreen: unknown) => {
    const shown = String(text ?? '').trim().slice(0, 20_000);
    let t = expansion && expansion.label === shown ? expansion.full : shown;
    expansion = null;
    if (clipText) {
      t += `\n\n[Text from the user's clipboard]\n${clipText}\n[End of clipboard]\nIf you produce a new version of the text (summary, rewrite, fix, translation, reply), call set_clipboard with exactly that text so they can paste it, show it in your answer, and add one short line saying it's copied.`;
      clipText = null;
    }
    pendingQuestion = shown;
    // "run <mod name>", or a mod's own phrase: run right here, without asking Claude.
    const wf = !clipText ? modFromPrompt(shown) : null;
    if (wf) {
      const id = randomUUID();
      if (wf.inputs.length) { openMods({ run: wf.id }); setTimeout(() => { chat({ type: 'delta', id, text: `**${wf.name}** needs a few details: fill them in the Mods window.` }); chat({ type: 'done', id, stopped: false }); }, 0); return { id }; }
      setTimeout(() => chat({ type: 'delta', id, text: `Running **${wf.name}**…` }), 0);
      void runMod(wf, { source: 'phrase' }).then((r) => { chat({ type: 'delta', id, text: `\n\n${r}` }); chat({ type: 'done', id, stopped: false }); });
      return { id };
    }
    const p = withScreen ? await (pending ?? Promise.resolve(null)) : null;
    pending = null;
    stoppedFlag = false;
    setCompanion('thinking');
    if (p) {
      lastSent = p.meta;
      const d = screen.getDisplayNearestPoint({ x: (ensureWindow().getBounds().x) + 5, y: ensureWindow().getBounds().y + 5 });
      const pb = physOf(d);
      // The picture covers the whole screen (or the selected area): map its pixels back to real screen pixels.
      const k = pb.w / d.bounds.width, ky = pb.h / d.bounds.height;
      lastPhys = { x: pb.x + p.meta.rect.x * k, y: pb.y + p.meta.rect.y * ky, w: p.meta.rect.w * k, h: p.meta.rect.h * ky, imgW: p.meta.imgW, imgH: p.meta.imgH };
    }
    return overlayAgent.send(t, p?.shot);
  });
  ipcMain.handle('overlay:stop', () => { stoppedFlag = true; overlayAgent.stop(); });
  ipcMain.handle('overlay:reset', () => { resetConversation(); overlayAgent.warm(); });
  ipcMain.handle('overlay:note', (_e, text: unknown) => saveNote(String(text ?? '')));
  ipcMain.handle('overlay:schedule', (_e, from: string, to: string) => getSchedule(String(from), String(to)));
  ipcMain.handle('overlay:screen', (_e, on: unknown) => {
    updateSettings({ screenContext: !!on });
    // Switched on in the prompt: take the screenshot now (our own window fades out for a moment while it's taken).
    if (on && !pending && promptSpot) pending = screenshotAround(promptSpot.display, promptSpot.local);
  });
  ipcMain.on('overlay:confirm', (_e, id: unknown, allow: unknown) => confirms.get(String(id))?.(!!allow));
  ipcMain.on('overlay:area', (_e, rect: unknown) => {
    const r = rect as { x?: unknown; y?: unknown; w?: unknown; h?: unknown } | null;
    const okRect = r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n));
    void areaChosen(okRect ? { x: r.x as number, y: r.y as number, w: r.w as number, h: r.h as number } : null);
  });
  ipcMain.on('overlay:voice', async (_e, wav: unknown) => {
    const bytes = wav instanceof ArrayBuffer ? new Uint8Array(wav) : ArrayBuffer.isView(wav) ? new Uint8Array((wav as Uint8Array).buffer) : null;
    if (!bytes) { holdResume(); return event({ type: 'voice', state: 'idle', error: 'No audio was recorded.' }); }
    const r = await transcribe(Buffer.from(bytes));
    holdResume();
    // "Hey Ava, …" said in one breath: the wake phrase isn't part of the question.
    const text = stripWake(r.text) || r.text;
    event({ type: 'voice', state: 'idle', text, error: r.error });
  });
  ipcMain.on('overlay:talkAudio', (_e, pcm: unknown) => {
    const bytes = pcm instanceof ArrayBuffer ? Buffer.from(pcm) : ArrayBuffer.isView(pcm) ? Buffer.from((pcm as Uint8Array).buffer, (pcm as Uint8Array).byteOffset, (pcm as Uint8Array).byteLength) : null;
    if (bytes && bytes.length <= 64_000) talkAudio(bytes);
  });
  ipcMain.on('overlay:talkDone', () => talkLocalDone());
  setupTalk({
    open: openTalk,
    event,
    companion: (st) => setCompanion(st),
    transcribe: (wav) => transcribe(wav),
  });
  ipcMain.on('overlay:interactive', (_e, on: unknown) => {
    if (actingNow) return; // stays click-through while Ava is using an app
    win?.setIgnoreMouseEvents(!on, { forward: true });
  });
  ipcMain.on('overlay:idle', () => {
    hasContent = false;
    win?.setIgnoreMouseEvents(true, { forward: true });
    win?.hide();
  });
  ipcMain.on('overlay:panel', () => openPanel());

  // "Expand with Claude" in the Mind Maps window.
  onExpand((mapId, nodeId) => {
    const m = getMap(mapId);
    const find = (n: import('../shared/api').MindNode): import('../shared/api').MindNode | null => (n.id === nodeId ? n : n.children.map(find).find(Boolean) ?? null);
    const n = m && find(m.root);
    if (!m || !n) return;
    void askFromPanel(`In my mind map "${m.title}" [${m.id}], add 3 to 6 fresh ideas under the node "${n.text}" [${n.id}] with mind_map edit (view it first if you need context; don't duplicate what's there). Then answer in one short sentence.`);
  });

  // Morning briefing and heads-ups before events.
  startRoutine({
    briefing: (prompt) => { new Notification({ title: 'Ava', body: 'Good morning — here\'s your day.' }).show(); void notifyPhone('Good morning', 'Your day is on Home: weather, schedule and inbox.', { url: '/#home', tag: 'briefing' }); void askFromPanel('Morning briefing', prompt); },
    headsUp: (text) => showCard(text, 'Ava · coming up', undefined, true, 'COMING UP'),
  });

  // Reminders: a Windows notification, plus a card at the cursor.
  startReminderClock((r) => {
    if (r.task) {
      // A scheduled task: answer it now, at the top of the main screen.
      new Notification({ title: 'Ava', body: `Working on: ${r.text}` }).show();
      void askFromPanel(r.task);
      return;
    }
    showCard(r.text, 'Ava reminder', r.id);
  });

  // Start Claude Code and the Windows helper now, so the first question doesn't wait for them. The helper also takes
  // the screenshots on Windows (by real screen position, so always of the right monitor).
  setTimeout(() => { overlayAgent.warm(); warmHands(); }, 1500);
  app.on('before-quit', () => { overlayAgent.clear(); win?.destroy(); });
}

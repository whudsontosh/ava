// Mods: your own routines, made by you in the Mods window or by Ava (the mod tool). One .avamod file per mod in
// userData/mods, in the "ava-mod/1" format below. A mod has triggers (a button, a hotkey, a phrase, a schedule, an
// event), inputs it asks for, and steps: the old workflow steps (open, click by text, type…), plus asking Claude,
// using any of Ava's tools, if/else, notes to self (set), cards, notifications, the clipboard, and scripts.
//
// Mods are data, never code Ava loads: the only code a mod can run is a script step, and scripts run only after you
// approve that exact script text (the approval is kept outside the mod file, so a mod someone sends you can't carry
// it). Script steps get the mod's values as environment variables (AVA_<NAME>), never pasted into the code.
//
// This file has no Electron UI in it (only app.getPath), so tests can load it directly.
import { app } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MOD_FORMAT = 'ava-mod/1';
export const MOD_LIMITS = { mods: 100, steps: 80, depth: 3, text: 4000, script: 20_000, triggers: 8, inputs: 8 };

// ---- the format ------------------------------------------------------------------------------------------------------
/** The steps a workflow had (they still work the same way). */
export type BasicStep =
  | { do: 'open'; target: string }
  | { do: 'wait'; ms: number }
  | { do: 'focus'; window: string }
  | { do: 'key'; keys: string; window?: string }
  | { do: 'type'; text: string; window?: string }
  | { do: 'click'; text: string; window?: string; nth?: number; button?: 'left' | 'right'; clicks?: number }
  | { do: 'scroll'; dir: 'up' | 'down'; amount?: number; window?: string };

export type Shell = 'auto' | 'powershell' | 'cmd' | 'zsh' | 'bash';
export interface Condition { var: string; op: 'is' | 'is_not' | 'contains' | 'empty' | 'not_empty' | 'yes' | 'no'; value?: string }

export type ModStep =
  | BasicStep
  | { do: 'ask'; prompt: string; save?: string; screen?: boolean }
  | { do: 'tool'; name: string; input: Record<string, unknown>; save?: string }
  | { do: 'set'; var: string; value: string }
  | { do: 'confirm'; text: string; save?: string }
  | { do: 'show'; text: string; title?: string }
  | { do: 'notify'; text: string; title?: string; phone?: boolean }
  | { do: 'copy'; text: string }
  | { do: 'read_clipboard'; save: string }
  | { do: 'script'; code: string; shell?: Shell; save?: string; timeout?: number }
  | { do: 'if'; when: Condition; then: ModStep[]; else?: ModStep[] }
  | { do: 'stop'; text?: string };

export type ModEvent = 'ava_start' | 'study_start' | 'study_end' | 'break_start' | 'app_open';
export type Trigger =
  | { on: 'button' }
  | { on: 'hotkey'; keys: string }
  | { on: 'phrase'; text: string }
  | { on: 'schedule'; days: number[]; time: string }
  | { on: 'event'; event: ModEvent; app?: string };

export interface ModInput { id: string; label: string; kind: 'text' | 'long' | 'choice'; choices?: string[]; default?: string }

export interface Mod {
  format: typeof MOD_FORMAT;
  id: string;
  name: string;
  icon: string;
  description: string;
  enabled: boolean;
  triggers: Trigger[];
  inputs: ModInput[];
  steps: ModStep[];
  updated: number;
}

// ---- checking a mod --------------------------------------------------------------------------------------------------
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
const one = (v: unknown, n = 120) => str(v, n).replace(/\s+/g, ' ').trim();
export const VAR = /^[a-z][a-z0-9_]{0,23}$/;
const EVENTS: ModEvent[] = ['ava_start', 'study_start', 'study_end', 'break_start', 'app_open'];
const SHELLS: Shell[] = ['auto', 'powershell', 'cmd', 'zsh', 'bash'];
const OPS: Condition['op'][] = ['is', 'is_not', 'contains', 'empty', 'not_empty', 'yes', 'no'];
/** Ava's tools a mod's tool step can't call (the mod tool itself: no mods running mods). */
export const NO_TOOL = new Set(['mod', 'workflow']);
/** Same rule as Ava's own shortcuts: at least one modifier plus a key, or a function key. */
export const HOTKEY = /^((Control|Ctrl|Alt|Option|Shift|Super|Command|Cmd|CommandOrControl)\+)+([A-Za-z0-9]|F([1-9]|1[0-9]|2[0-4])|Space|Tab|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Plus|Minus|[`\-=[\];',./\\])$|^F([1-9]|1[0-9]|2[0-4])$/;

/** A safe copy of one workflow-style step, or what's wrong with it. */
export function cleanBasic(o: Record<string, unknown>): BasicStep | string {
  const win = one(o.window, 80) || undefined;
  switch (o.do) {
    case 'open': { const t = one(o.target, 500); return t ? { do: 'open', target: t } : 'open needs a target'; }
    case 'wait': return { do: 'wait', ms: Math.max(100, Math.min(15_000, Math.round(Number(o.ms) || 1000))) };
    case 'focus': return win ? { do: 'focus', window: win } : 'focus needs a window';
    case 'key': { const k = one(o.keys, 40).toLowerCase(); return k ? { do: 'key', keys: k, window: win } : 'key needs keys'; }
    case 'type': { const t = str(o.text, MOD_LIMITS.text); return t ? { do: 'type', text: t, window: win } : 'type needs text'; }
    case 'click': {
      const t = one(o.text, 120);
      if (!t) return 'click needs the text to click';
      const s: BasicStep = { do: 'click', text: t, window: win };
      if (Number(o.nth) > 1) s.nth = Math.min(20, Math.round(Number(o.nth)));
      if (o.button === 'right') s.button = 'right';
      if (Number(o.clicks) === 2) s.clicks = 2;
      return s;
    }
    case 'scroll': return { do: 'scroll', dir: o.dir === 'up' ? 'up' : 'down', amount: Math.max(1, Math.min(20, Math.round(Number(o.amount) || 5))), window: win };
    default: return `unknown step "${String(o.do)}"`;
  }
}

function cleanVar(v: unknown, what: string): string | { error: string } {
  const s = one(v, 24).toLowerCase();
  return VAR.test(s) ? s : { error: `${what} must be a short name like "summary" (a–z, 0–9, _; starting with a letter)` };
}
const optVar = (v: unknown, what: string) => (v === undefined || v === null || v === '' ? undefined : cleanVar(v, what));

/** Plain JSON values only (a tool's input), size-capped. */
function cleanJson(v: unknown, depth = 0): unknown {
  if (depth > 6) return null;
  if (typeof v === 'string') return v.slice(0, MOD_LIMITS.text);
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => cleanJson(x, depth + 1));
  if (typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 40)) if (/^[A-Za-z0-9_]{1,40}$/.test(k)) o[k] = cleanJson(x, depth + 1);
    return o;
  }
  return null;
}

/** A safe copy of a list of steps. `count` tracks the total across nested lists. */
function cleanSteps(raw: unknown, where: string, depth: number, count: { n: number }): ModStep[] | string {
  if (!Array.isArray(raw)) return `${where}: steps must be a list`;
  const out: ModStep[] = [];
  for (const [i, s] of raw.entries()) {
    const at = `${where}${i + 1}`;
    if (++count.n > MOD_LIMITS.steps) return `Too many steps (at most ${MOD_LIMITS.steps}, counting the ones inside if)`;
    const c = cleanModStep(s, at, depth, count);
    if (typeof c === 'string') return c;
    out.push(c);
  }
  return out;
}

export function cleanModStep(raw: unknown, at = 'Step', depth = 0, count = { n: 0 }): ModStep | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return `${at}: a step must be an object`;
  const o = raw as Record<string, unknown>;
  const bad = (m: string) => `${at} (${String(o.do)}): ${m}`;
  const save = optVar(o.save, 'save');
  if (save && typeof save === 'object') return bad(save.error);
  switch (o.do) {
    case 'open': case 'wait': case 'focus': case 'key': case 'type': case 'click': case 'scroll': {
      const b = cleanBasic(o);
      return typeof b === 'string' ? `${at}: ${b}` : b;
    }
    case 'ask': {
      const p = str(o.prompt, MOD_LIMITS.text).trim();
      if (!p) return bad('needs a prompt');
      return { do: 'ask', prompt: p, ...(save ? { save } : {}), ...(o.screen === true ? { screen: true } : {}) };
    }
    case 'tool': {
      const n = one(o.name, 60);
      if (!/^[A-Za-z0-9_]{1,60}$/.test(n)) return bad('needs the name of one of Ava\'s tools');
      if (NO_TOOL.has(n)) return bad('a mod can\'t run the mod tool');
      const input = o.input === undefined ? {} : cleanJson(o.input);
      if (!input || typeof input !== 'object' || Array.isArray(input)) return bad('input must be an object');
      return { do: 'tool', name: n, input: input as Record<string, unknown>, ...(save ? { save } : {}) };
    }
    case 'set': {
      const v = cleanVar(o.var, 'var');
      if (typeof v === 'object') return bad(v.error);
      return { do: 'set', var: v, value: str(o.value, MOD_LIMITS.text) };
    }
    case 'confirm': {
      const t = one(o.text, 300);
      return t ? { do: 'confirm', text: t, ...(save ? { save } : {}) } : bad('needs the question to ask');
    }
    case 'show': case 'notify': {
      const t = str(o.text, MOD_LIMITS.text).trim();
      if (!t) return bad('needs text');
      const title = one(o.title, 60) || undefined;
      return o.do === 'show' ? { do: 'show', text: t, ...(title ? { title } : {}) } : { do: 'notify', text: t, ...(title ? { title } : {}), ...(o.phone === true ? { phone: true } : {}) };
    }
    case 'copy': { const t = str(o.text, 200_000); return t ? { do: 'copy', text: t } : bad('needs text'); }
    case 'read_clipboard': {
      if (!save) return bad('needs save: the name to keep the clipboard text under');
      return { do: 'read_clipboard', save };
    }
    case 'script': {
      const code = str(o.code, MOD_LIMITS.script);
      if (!code.trim()) return bad('needs code');
      const shell: Shell = SHELLS.includes(o.shell as Shell) ? (o.shell as Shell) : 'auto';
      const t = Math.max(1, Math.min(600, Math.round(Number(o.timeout) || 60)));
      return { do: 'script', code, shell, ...(save ? { save } : {}), timeout: t };
    }
    case 'if': {
      if (depth >= MOD_LIMITS.depth) return bad(`ifs can only go ${MOD_LIMITS.depth} deep`);
      const w = (o.when && typeof o.when === 'object' ? o.when : {}) as Record<string, unknown>;
      const v = cleanVar(w.var, 'when.var');
      if (typeof v === 'object') return bad(v.error);
      const op = OPS.includes(w.op as Condition['op']) ? (w.op as Condition['op']) : null;
      if (!op) return bad(`when.op must be one of ${OPS.join(', ')}`);
      const when: Condition = { var: v, op, ...(['is', 'is_not', 'contains'].includes(op) ? { value: str(w.value, 500) } : {}) };
      const then = cleanSteps(o.then ?? [], `${at}.then.`, depth + 1, count);
      if (typeof then === 'string') return then;
      const els = o.else === undefined ? undefined : cleanSteps(o.else, `${at}.else.`, depth + 1, count);
      if (typeof els === 'string') return els;
      return { do: 'if', when, then, ...(els?.length ? { else: els } : {}) };
    }
    case 'stop': { const t = one(o.text, 300); return t ? { do: 'stop', text: t } : { do: 'stop' }; }
    default: return `${at}: unknown step "${String(o.do)}"`;
  }
}

export function cleanTrigger(raw: unknown): Trigger | string {
  if (!raw || typeof raw !== 'object') return 'a trigger must be an object';
  const o = raw as Record<string, unknown>;
  switch (o.on) {
    case 'button': return { on: 'button' };
    case 'hotkey': {
      const k = one(o.keys, 40).replace(/\s*\+\s*/g, '+');
      return HOTKEY.test(k) ? { on: 'hotkey', keys: k } : `hotkey "${k}" isn't a shortcut Ava can claim (use Control/Alt/Shift plus a key, e.g. Control+Alt+M)`;
    }
    case 'phrase': {
      const t = normPhrase(str(o.text, 80));
      return t.length >= 3 ? { on: 'phrase', text: t } : 'phrase needs a few words';
    }
    case 'schedule': {
      const time = one(o.time, 5);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return `schedule time "${time}" must be HH:MM (24-hour)`;
      const days = Array.isArray(o.days) ? [...new Set(o.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
      return { on: 'schedule', time, days: days.length ? days : [0, 1, 2, 3, 4, 5, 6] };
    }
    case 'event': {
      if (!EVENTS.includes(o.event as ModEvent)) return `event must be one of ${EVENTS.join(', ')}`;
      if (o.event === 'app_open') { const a = one(o.app, 80); return a ? { on: 'event', event: 'app_open', app: a } : 'app_open needs the app'; }
      return { on: 'event', event: o.event as ModEvent };
    }
    default: return `unknown trigger "${String(o.on)}"`;
  }
}

export function cleanInput(raw: unknown): ModInput | string {
  if (!raw || typeof raw !== 'object') return 'an input must be an object';
  const o = raw as Record<string, unknown>;
  const id = cleanVar(o.id, 'input id');
  if (typeof id === 'object') return id.error;
  const kind = o.kind === 'long' || o.kind === 'choice' ? o.kind : 'text';
  const label = one(o.label, 120) || id;
  const choices = kind === 'choice' ? (Array.isArray(o.choices) ? o.choices.map((c) => one(c, 80)).filter(Boolean).slice(0, 20) : []) : undefined;
  if (kind === 'choice' && !choices!.length) return `input "${id}" is a choice but has no choices`;
  const def = str(o.default, 2000) || undefined;
  return { id, label, kind, ...(choices ? { choices } : {}), ...(def !== undefined ? { default: def } : {}) };
}

export const normPhrase = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/** Check a whole mod (as Ava or the editor sends it). Returns a clean copy or what's wrong. */
export function cleanMod(raw: unknown, keepId?: string): Mod | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'A mod must be a JSON object.';
  const o = raw as Record<string, unknown>;
  if (o.format !== undefined && o.format !== MOD_FORMAT) return `This mod is format "${String(o.format)}"; this Ava reads ${MOD_FORMAT}.`;
  const name = one(o.name, 60);
  if (!name) return 'A mod needs a name.';
  const triggers: Trigger[] = [];
  for (const t of Array.isArray(o.triggers) ? o.triggers.slice(0, MOD_LIMITS.triggers) : [{ on: 'button' }]) {
    const c = cleanTrigger(t);
    if (typeof c === 'string') return `Trigger: ${c}.`;
    if (!triggers.some((x) => JSON.stringify(x) === JSON.stringify(c))) triggers.push(c);
  }
  const inputs: ModInput[] = [];
  for (const t of Array.isArray(o.inputs) ? o.inputs.slice(0, MOD_LIMITS.inputs) : []) {
    const c = cleanInput(t);
    if (typeof c === 'string') return `Input: ${c}.`;
    if (inputs.some((x) => x.id === c.id)) return `Two inputs are called "${c.id}".`;
    inputs.push(c);
  }
  if (!Array.isArray(o.steps) || !o.steps.length) return 'A mod needs at least one step.';
  const steps = cleanSteps(o.steps, 'Step ', 0, { n: 0 });
  if (typeof steps === 'string') return steps + '.';
  const id = keepId ?? (typeof o.id === 'string' && /^m[0-9a-f]{6,12}$/.test(o.id) ? o.id : newId());
  const icon = [...str(o.icon, 16).trim()].slice(0, 2).join('') || '▶';
  return { format: MOD_FORMAT, id, name, icon, description: one(o.description, 300), enabled: o.enabled !== false, triggers, inputs, steps, updated: Date.now() };
}

const newId = () => 'm' + randomBytes(4).toString('hex');

// ---- what a mod can do (shown before it's saved, imported or turned on) ----------------------------------------------
export function walk(steps: ModStep[], fn: (s: ModStep) => void) {
  for (const s of steps) { fn(s); if (s.do === 'if') { walk(s.then, fn); if (s.else) walk(s.else, fn); } }
}

export interface ModNeeds { control: boolean; claude: boolean; screen: boolean; tools: string[]; scripts: number; clipboard: boolean; opens: string[] }
export function needsOf(m: Pick<Mod, 'steps'>): ModNeeds {
  const n: ModNeeds = { control: false, claude: false, screen: false, tools: [], scripts: 0, clipboard: false, opens: [] };
  walk(m.steps, (s) => {
    switch (s.do) {
      case 'focus': case 'key': case 'type': case 'click': case 'scroll': n.control = true; break;
      case 'ask': n.claude = true; if (s.screen) n.screen = true; break;
      case 'tool': if (!n.tools.includes(s.name)) n.tools.push(s.name); break;
      case 'script': n.scripts++; break;
      case 'copy': case 'read_clipboard': n.clipboard = true; break;
      case 'open': if (!n.opens.includes(s.target)) n.opens.push(s.target); break;
    }
  });
  return n;
}

/** Plain-English lines, most serious first. */
export function needsText(n: ModNeeds): { level: 'danger' | 'warn' | 'info'; text: string }[] {
  const out: { level: 'danger' | 'warn' | 'info'; text: string }[] = [];
  if (n.scripts) out.push({ level: 'danger', text: `Runs ${n.scripts === 1 ? 'a script' : `${n.scripts} scripts`}: commands on your computer that can do anything you can. You approve the exact script before it first runs.` });
  if (n.control) out.push({ level: 'warn', text: 'Clicks and types in your apps (needs "Control apps"; Esc stops it).' });
  if (n.tools.length) out.push({ level: 'warn', text: `Uses Ava's tools: ${n.tools.join(', ')} (they still ask before anything risky).` });
  if (n.claude) out.push({ level: 'info', text: `Asks Claude${n.screen ? ', with a screenshot of your screen' : ''}.` });
  if (n.clipboard) out.push({ level: 'info', text: 'Reads or sets your clipboard.' });
  if (n.opens.length) out.push({ level: 'info', text: `Opens ${n.opens.slice(0, 4).join(', ')}${n.opens.length > 4 ? '…' : ''}.` });
  return out;
}

/** Fingerprint of every script in a mod, in order; an approval is for exactly these scripts. */
export function scriptHash(m: Pick<Mod, 'steps'>): string | null {
  const parts: string[] = [];
  walk(m.steps, (s) => { if (s.do === 'script') parts.push(`${s.shell ?? 'auto'}\n${s.code}`); });
  return parts.length ? createHash('sha256').update(parts.join('\n\u0000\n')).digest('hex') : null;
}

// ---- words -----------------------------------------------------------------------------------------------------------
const clip = (t: string, n = 40) => (t.length > n ? t.slice(0, n) + '…' : t);
export function describeModStep(s: ModStep): string {
  const inWin = 'window' in s && s.window ? ` in ${s.window}` : '';
  const into = 'save' in s && s.save ? ` → ${s.save}` : '';
  switch (s.do) {
    case 'open': return `open ${s.target}`;
    case 'wait': return `wait ${(s.ms / 1000).toFixed(1).replace(/\.0$/, '')} s`;
    case 'focus': return `switch to ${s.window}`;
    case 'key': return `press ${s.keys}${inWin}`;
    case 'type': return `type "${clip(s.text)}"${inWin}`;
    case 'click': return `${s.button === 'right' ? 'right-click' : s.clicks === 2 ? 'double-click' : 'click'} "${s.text}"${s.nth ? ` (#${s.nth})` : ''}${inWin}`;
    case 'scroll': return `scroll ${s.dir}${inWin}`;
    case 'ask': return `ask Claude "${clip(s.prompt)}"${s.screen ? ' with the screen' : ''}${into}`;
    case 'tool': return `use ${s.name}${into}`;
    case 'set': return `${s.var} = "${clip(s.value, 30)}"`;
    case 'confirm': return `ask you "${clip(s.text)}"${into}`;
    case 'show': return `show "${clip(s.text)}"`;
    case 'notify': return `notify "${clip(s.text)}"${s.phone ? ' (and phone)' : ''}`;
    case 'copy': return `copy "${clip(s.text, 30)}"`;
    case 'read_clipboard': return `read the clipboard${into}`;
    case 'script': return `run ${s.shell && s.shell !== 'auto' ? s.shell + ' ' : ''}script (${s.code.split('\n').length} lines)${into}`;
    case 'if': return `if ${s.when.var} ${s.when.op.replace('_', ' ')}${s.when.value !== undefined ? ` "${clip(s.when.value, 20)}"` : ''} (${s.then.length} step${s.then.length === 1 ? '' : 's'}${s.else ? `, else ${s.else.length}` : ''})`;
    case 'stop': return s.text ? `stop: ${clip(s.text)}` : 'stop';
  }
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function describeTrigger(t: Trigger): string {
  switch (t.on) {
    case 'button': return 'button (Home, tray, Mods)';
    case 'hotkey': return `hotkey ${t.keys}`;
    case 'phrase': return `say or type "${t.text}"`;
    case 'schedule': return `${t.days.length === 7 ? 'every day' : t.days.join(',') === '1,2,3,4,5' ? 'weekdays' : t.days.map((d) => DAYS[d]).join(' ')} at ${t.time}`;
    case 'event': return t.event === 'app_open' ? `when ${t.app} opens` : { ava_start: 'when Ava starts', study_start: 'when study mode starts', study_end: 'when study mode ends', break_start: 'when a study break starts' }[t.event];
  }
}

// ---- values ({{name}}) -----------------------------------------------------------------------------------------------
/** Fill {{name}} with values; unknown names become empty. Built-ins: date, time, weekday, mod. */
export function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([a-z][a-z0-9_]{0,23})\s*\}\}/g, (_, k: string) => vars[k] ?? '');
}
export function fillJson(v: unknown, vars: Record<string, string>): unknown {
  if (typeof v === 'string') return fill(v, vars);
  if (Array.isArray(v)) return v.map((x) => fillJson(x, vars));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillJson(x, vars)]));
  return v;
}
export function builtins(m: Pick<Mod, 'name'>, now = new Date()): Record<string, string> {
  return {
    date: now.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }),
    time: now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    weekday: now.toLocaleDateString(undefined, { weekday: 'long' }),
    mod: m.name,
  };
}
export function holds(c: Condition, vars: Record<string, string>): boolean {
  const v = (vars[c.var] ?? '').trim(), x = (c.value ?? '').trim();
  switch (c.op) {
    case 'is': return v.toLowerCase() === x.toLowerCase();
    case 'is_not': return v.toLowerCase() !== x.toLowerCase();
    case 'contains': return v.toLowerCase().includes(x.toLowerCase());
    case 'empty': return !v;
    case 'not_empty': return !!v;
    case 'yes': return /^(yes|y|yeah|yep|true|ok|okay|sure)\b/i.test(v);
    case 'no': return !/^(yes|y|yeah|yep|true|ok|okay|sure)\b/i.test(v);
  }
}

// ---- the store -------------------------------------------------------------------------------------------------------
const dir = () => path.join(app.getPath('userData'), 'mods');
const fileOf = (id: string) => path.join(dir(), `${id}.avamod`);
const approvalsFile = () => path.join(app.getPath('userData'), 'mod-approvals.json');

type Listener = () => void;
const listeners = new Set<Listener>();
export const onModsChange = (fn: Listener) => { listeners.add(fn); return () => listeners.delete(fn); };
const changed = () => { for (const l of listeners) { try { l(); } catch { /* fine */ } } };

let migrated = false;
/** Workflows from before mods (workflows.json) become mods with a button, once. */
export function migrateWorkflows() {
  if (migrated) return;
  migrated = true;
  const old = path.join(app.getPath('userData'), 'workflows.json');
  let list: unknown;
  try { list = JSON.parse(fs.readFileSync(old, 'utf8')); } catch { return; }
  if (!Array.isArray(list)) return;
  fs.mkdirSync(dir(), { recursive: true });
  for (const w of list as { id?: string; name?: unknown; description?: unknown; steps?: unknown }[]) {
    const m = cleanMod({ name: w.name, description: w.description, icon: '▶', triggers: [{ on: 'button' }], steps: w.steps });
    if (typeof m !== 'string') fs.writeFileSync(fileOf(m.id), JSON.stringify(m, null, 2));
  }
  try { fs.renameSync(old, path.join(app.getPath('userData'), 'workflows.migrated.json')); } catch { /* fine */ }
}

export function listMods(): Mod[] {
  migrateWorkflows();
  let names: string[] = [];
  try { names = fs.readdirSync(dir()).filter((f) => /^m[0-9a-f]{6,12}\.avamod$/.test(f)); } catch { return []; }
  const out: Mod[] = [];
  for (const f of names) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8'));
      const m = cleanMod(raw, f.replace(/\.avamod$/, ''));
      if (typeof m !== 'string') { m.updated = Number(raw.updated) || m.updated; m.enabled = raw.enabled !== false; out.push(m); }
    } catch { /* a broken file is skipped */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const getMod = (id: string) => listMods().find((m) => m.id === id) ?? null;

/** By id or name (exact, then starting with, case-insensitive). */
export function findMod(ref: string): Mod | null {
  const r = ref.trim().toLowerCase();
  if (!r) return null;
  const list = listMods();
  return list.find((m) => m.id === ref || m.name.toLowerCase() === r) ?? list.find((m) => m.name.toLowerCase().startsWith(r)) ?? null;
}

/**
 * Save a mod (new, or replacing the one with its id, or else the one with its name). Returns the saved mod or why
 * not. A mod saved under a new name keeps its id when `id` names an existing mod.
 */
export function saveMod(raw: unknown): Mod | string {
  const list = listMods();
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const byId = typeof o.id === 'string' ? list.find((m) => m.id === o.id) : undefined;
  const byName = !byId && typeof o.name === 'string' ? list.find((m) => m.name.toLowerCase() === one(o.name, 60).toLowerCase()) : undefined;
  const old = byId ?? byName;
  if (!old && list.length >= MOD_LIMITS.mods) return `You already have ${MOD_LIMITS.mods} mods; delete one first.`;
  const m = cleanMod(raw, old?.id);
  if (typeof m === 'string') return m;
  const clash = list.find((x) => x.id !== m.id && x.name.toLowerCase() === m.name.toLowerCase());
  if (clash) return `There's already a mod called "${clash.name}".`;
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(fileOf(m.id), JSON.stringify(m, null, 2));
  changed();
  return m;
}

export function setModEnabled(id: string, on: boolean): Mod | null {
  const m = getMod(id);
  if (!m) return null;
  m.enabled = on;
  fs.writeFileSync(fileOf(m.id), JSON.stringify(m, null, 2));
  changed();
  return m;
}

export function deleteMod(idOrName: string): boolean {
  const m = findMod(idOrName);
  if (!m) return false;
  try { fs.unlinkSync(fileOf(m.id)); } catch { return false; }
  const a = approvals(); delete a[m.id]; writeApprovals(a);
  changed();
  return true;
}

/** A mod from a file someone sent: always a new copy (new id, " (2)" if the name is taken), turned off. */
export function importMod(text: string): Mod | string {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return "That file isn't a mod (it's not JSON)."; }
  if (!raw || typeof raw !== 'object') return "That file isn't a mod.";
  const o = { ...(raw as Record<string, unknown>) };
  delete o.id;
  const names = new Set(listMods().map((m) => m.name.toLowerCase()));
  let name = one(o.name, 56) || 'Imported mod';
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${one(o.name, 52)} (${i})`;
  return saveMod({ ...o, name, enabled: false });
}

/** The file to send someone (no approvals in it: those stay on this computer). */
export const exportMod = (m: Mod) => JSON.stringify({ ...m, enabled: true }, null, 2);

// ---- script approvals (kept outside the mod files) -------------------------------------------------------------------
function approvals(): Record<string, string> {
  try { const j = JSON.parse(fs.readFileSync(approvalsFile(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function writeApprovals(a: Record<string, string>) {
  fs.mkdirSync(path.dirname(approvalsFile()), { recursive: true });
  fs.writeFileSync(approvalsFile(), JSON.stringify(a, null, 2));
}
/** True when the mod has no scripts, or you approved exactly these scripts. */
export function scriptsApproved(m: Mod): boolean {
  const h = scriptHash(m);
  return !h || approvals()[m.id] === h;
}
export function approveScripts(m: Mod) {
  const h = scriptHash(m);
  const a = approvals();
  if (h) a[m.id] = h; else delete a[m.id];
  writeApprovals(a);
  changed();
}

// ---- finding a mod from what you typed or said -----------------------------------------------------------------------
/** "run my morning setup" → that mod; or a mod's own phrase, said exactly. Only enabled mods. */
export function modFromPrompt(text: string): Mod | null {
  const said = normPhrase(text);
  if (!said) return null;
  const list = listMods().filter((m) => m.enabled);
  const byPhrase = list.find((m) => m.triggers.some((t) => t.on === 'phrase' && (t.text === said || said === `hey ava ${t.text}` || said === `ava ${t.text}`)));
  if (byPhrase) return byPhrase;
  const m = /^(?:run|start|do)\s+(?:my\s+|the\s+)?(.+?)(?:\s+(?:workflow|mod))?[.!]?$/i.exec(text.trim());
  if (!m) return null;
  const r = m[1].trim().toLowerCase();
  return list.find((x) => x.name.toLowerCase() === r || x.name.toLowerCase() === `${r} workflow` || x.name.toLowerCase() === `${r} mod`) ?? null;
}

/** Schedule triggers due at this minute (a key per mod and minute, so each fires once). */
export function dueScheduled(mods: Mod[], now = new Date()): { mod: Mod; key: string }[] {
  const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const day = now.getDay();
  const ymd = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  return mods.filter((m) => m.enabled && m.triggers.some((t) => t.on === 'schedule' && t.time === hm && t.days.includes(day))).map((mod) => ({ mod, key: `${mod.id}@${ymd} ${hm}` }));
}

// ---- the format, for Ava -----------------------------------------------------------------------------------------------
export const MOD_GUIDE = `A mod is one JSON object (format "${MOD_FORMAT}"):
{"name": "Study prep", "icon": "📚", "description": "one line", "enabled": true,
 "triggers": [...], "inputs": [...], "steps": [...]}
Triggers (any number; a mod with none can still be run from the Mods window): {"on":"button"} (a tile on Home, the tray's Mods menu) · {"on":"hotkey","keys":"Control+Alt+M"} (on a Mac, Control/Option/Command) · {"on":"phrase","text":"start study prep"} (typed in Ava's prompt or said to Ava, exactly) · {"on":"schedule","days":[1,2,3,4,5],"time":"08:30"} (0 = Sunday; 24-hour) · {"on":"event","event":"ava_start"|"study_start"|"study_end"|"break_start"} · {"on":"event","event":"app_open","app":"Spotify"}.
Inputs (asked in a small form before the mod runs; scheduled and event runs use the defaults): {"id":"course","label":"Which course?","kind":"text"|"long"|"choice","choices":["Calc","Physics"],"default":"Calc"}.
Values: an input's value, or a step's "save", is used later as {{name}} in any text. Built in: {{date}} {{time}} {{weekday}} {{mod}}. Names: a–z, 0–9, _.
Steps, in order:
- {"do":"open","target": url | app name | file/folder path} · {"do":"wait","ms":2000} (after opening apps/pages: 1500–4000)
- {"do":"focus","window":"Chrome"} · {"do":"key","keys":"ctrl+t","window"?} · {"do":"type","text":"…","window"?} · {"do":"click","text":"visible words","nth"?,"button"?:"right","clicks"?:2,"window"?} · {"do":"scroll","dir":"up"|"down","amount"?} (these need "Control apps" on; window defaults to the front window)
- {"do":"ask","prompt":"Summarize {{clip}} in 3 bullets","save":"summary","screen"?:true}: Claude answers (with Ava's tools); the reply text is saved.
- {"do":"tool","name":"study_start","input":{"minutes":50},"save"?:"result"}: call one of Ava's own tools directly by name, with its normal input (strings may use {{name}}). Not the mod tool.
- {"do":"set","var":"greeting","value":"Hi {{name}}"} · {"do":"confirm","text":"Send it?","save":"ok"} (Yes/No card; without save, No stops the mod)
- {"do":"if","when":{"var":"ok","op":"is"|"is_not"|"contains"|"empty"|"not_empty"|"yes"|"no","value"?:"…"},"then":[steps],"else"?:[steps]} (up to ${MOD_LIMITS.depth} deep)
- {"do":"show","text":"…","title"?} (a card on screen) · {"do":"notify","text":"…","title"?,"phone"?:true} (a notification, also on their phone)
- {"do":"copy","text":"…"} · {"do":"read_clipboard","save":"clip"}
- {"do":"script","shell":"auto"|"powershell"|"cmd"|"zsh"|"bash","code":"…","save"?:"out","timeout"?:60}: runs a command on their computer (auto = PowerShell on Windows, zsh on a Mac). Values are NOT pasted into code: read them from environment variables AVA_<NAME> (e.g. $env:AVA_COURSE, "$AVA_COURSE"). The user approves each script's exact text before it first runs; only use scripts when nothing else can do it, and keep them short and readable.
- {"do":"stop","text"?:"why"}
At most ${MOD_LIMITS.steps} steps in all.`;

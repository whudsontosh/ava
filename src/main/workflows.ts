// Workflows: named routines you run with one click (or "run <name>" in the prompt), replayed step by step without
// asking Claude each time. Claude writes them (the workflow tool) after doing something with you, or when you
// describe one. Steps find things by their visible text, so they keep working when windows move.
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type WorkflowStep =
  | { do: 'open'; target: string }
  | { do: 'wait'; ms: number }
  | { do: 'focus'; window: string }
  | { do: 'key'; keys: string; window?: string }
  | { do: 'type'; text: string; window?: string }
  | { do: 'click'; text: string; window?: string; nth?: number; button?: 'left' | 'right'; clicks?: number }
  | { do: 'scroll'; dir: 'up' | 'down'; amount?: number; window?: string };

export interface Workflow { id: string; name: string; description: string; steps: WorkflowStep[]; updated: number }

export const WF_LIMITS = { workflows: 60, steps: 40, text: 2000 };
const file = () => path.join(app.getPath('userData'), 'workflows.json');

type Listener = () => void;
const listeners = new Set<Listener>();
export const onWorkflowsChange = (fn: Listener) => { listeners.add(fn); return () => listeners.delete(fn); };

export function listWorkflows(): Workflow[] {
  try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}
function write(list: Workflow[]) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(list, null, 2));
  for (const l of listeners) l();
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
const one = (v: unknown, n = 120) => str(v, n).replace(/\s+/g, ' ').trim();

/** A safe copy of one step, or a message saying what's wrong with it. Exported for tests. */
export function cleanStep(raw: unknown): WorkflowStep | string {
  if (!raw || typeof raw !== 'object') return 'a step must be an object';
  const o = raw as Record<string, unknown>;
  const win = one(o.window, 80) || undefined;
  switch (o.do) {
    case 'open': { const t = one(o.target, 500); return t ? { do: 'open', target: t } : 'open needs a target'; }
    case 'wait': return { do: 'wait', ms: Math.max(100, Math.min(15_000, Math.round(Number(o.ms) || 1000))) };
    case 'focus': return win ? { do: 'focus', window: win } : 'focus needs a window';
    case 'key': { const k = one(o.keys, 40).toLowerCase(); return k ? { do: 'key', keys: k, window: win } : 'key needs keys'; }
    case 'type': { const t = str(o.text, WF_LIMITS.text); return t ? { do: 'type', text: t, window: win } : 'type needs text'; }
    case 'click': {
      const t = one(o.text, 120);
      if (!t) return 'click needs the text to click';
      const s: WorkflowStep = { do: 'click', text: t, window: win };
      if (Number(o.nth) > 1) s.nth = Math.min(20, Math.round(Number(o.nth)));
      if (o.button === 'right') s.button = 'right';
      if (Number(o.clicks) === 2) s.clicks = 2;
      return s;
    }
    case 'scroll': return { do: 'scroll', dir: o.dir === 'up' ? 'up' : 'down', amount: Math.max(1, Math.min(20, Math.round(Number(o.amount) || 5))), window: win };
    default: return `unknown step "${String(o.do)}"`;
  }
}

export function saveWorkflow(name: unknown, description: unknown, steps: unknown): Workflow | string {
  const n = one(name, 60);
  if (!n) return 'A workflow needs a name.';
  if (!Array.isArray(steps) || !steps.length) return 'A workflow needs steps.';
  const clean: WorkflowStep[] = [];
  for (const [i, s] of steps.slice(0, WF_LIMITS.steps).entries()) {
    const c = cleanStep(s);
    if (typeof c === 'string') return `Step ${i + 1}: ${c}.`;
    clean.push(c);
  }
  const list = listWorkflows();
  const old = list.find((w) => w.name.toLowerCase() === n.toLowerCase());
  if (!old && list.length >= WF_LIMITS.workflows) return `You already have ${WF_LIMITS.workflows} workflows; delete one first.`;
  const wf: Workflow = { id: old?.id ?? 'w' + randomBytes(3).toString('hex'), name: n, description: one(description, 200), steps: clean, updated: Date.now() };
  write([...list.filter((w) => w !== old), wf].sort((a, b) => a.name.localeCompare(b.name)));
  return wf;
}

export function deleteWorkflow(idOrName: string): boolean {
  const list = listWorkflows();
  const w = findWorkflow(idOrName);
  if (!w) return false;
  write(list.filter((x) => x.id !== w.id));
  return true;
}

/** By id or name (exact, then starting with, case-insensitive). */
export function findWorkflow(ref: string): Workflow | null {
  const r = ref.trim().toLowerCase();
  if (!r) return null;
  const list = listWorkflows();
  return list.find((w) => w.id === ref || w.name.toLowerCase() === r) ?? list.find((w) => w.name.toLowerCase().startsWith(r)) ?? null;
}

/** "run my morning setup" → that workflow, if one has that name. Exported for tests. */
export function workflowFromPrompt(text: string): Workflow | null {
  const m = /^(?:run|start|do)\s+(?:my\s+|the\s+)?(.+?)(?:\s+workflow)?[.!]?$/i.exec(text.trim());
  if (!m) return null;
  const r = m[1].trim().toLowerCase();
  return listWorkflows().find((w) => w.name.toLowerCase() === r || w.name.toLowerCase() === `${r} workflow`) ?? null;
}

/** One line per step, for confirmations and for Claude. */
export function describeStep(s: WorkflowStep): string {
  const inWin = 'window' in s && s.window ? ` in ${s.window}` : '';
  switch (s.do) {
    case 'open': return `open ${s.target}`;
    case 'wait': return `wait ${(s.ms / 1000).toFixed(1).replace(/\.0$/, '')} s`;
    case 'focus': return `switch to ${s.window}`;
    case 'key': return `press ${s.keys}${inWin}`;
    case 'type': return `type "${s.text.length > 40 ? s.text.slice(0, 40) + '…' : s.text}"${inWin}`;
    case 'click': return `${s.button === 'right' ? 'right-click' : s.clicks === 2 ? 'double-click' : 'click'} "${s.text}"${s.nth ? ` (#${s.nth})` : ''}${inWin}`;
    case 'scroll': return `scroll ${s.dir}${inWin}`;
  }
}

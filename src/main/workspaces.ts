// Workspaces: pages of maths working-out. Each page holds steps (a tree: every step comes from the one before, so
// you can branch), sliders for values, and a graph. %APPDATA%\Ava\workspaces\<id>.json; state.json remembers which
// page is open.
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Check } from './mathEngine';

export interface Step {
  id: string;
  parent: string | null;
  /** What happened, short: "Question", "d/dx", "Put in x = 2", "Integration by parts". */
  label: string;
  /** The maths in engine syntax. */
  input: string;
  latex: string;
  kind: 'expr' | 'equation' | 'solutions' | 'matrix' | 'number' | 'text' | 'note';
  value?: string;
  /** A plain-words explanation of why (from Ava). */
  why?: string;
  /** The engine's own remark (worked out numerically, couldn't find…). */
  note?: string;
  check: Check;
  by: 'engine' | 'ava';
  at: string;
}
export interface Slider { name: string; value: number; min: number; max: number; step: number }
export interface Plot { id: string; expr: string; label: string; step?: string }
export interface Graph {
  plots: Plot[];
  x: [number, number];
  y: [number, number] | null;
  tangent: { plot: string; at: number } | null;
  area: { plot: string; from: number; to: number } | null;
  points: { x: number; y: number; label: string }[];
}
export interface Workspace { id: string; title: string; steps: Step[]; sliders: Slider[]; graph: Graph; next: number; created: string; updated: string }

const LIMITS = { steps: 400, sliders: 8, plots: 6, points: 30 };
const root = () => path.join(app.getPath('userData'), 'workspaces');
const fileOf = (id: string) => path.join(root(), `${id}.json`);
const validId = (id: unknown): id is string => typeof id === 'string' && /^w[0-9a-f]{8,16}$/.test(id);
const now = () => new Date().toISOString();
const emptyGraph = (): Graph => ({ plots: [], x: [-10, 10], y: null, tangent: null, area: null, points: [] });

const listeners: Array<(id: string) => void> = [];
export const onWorkspaceChange = (cb: (id: string) => void) => { listeners.push(cb); };

function write(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
  fs.renameSync(`${file}.tmp`, file);
}
function save(w: Workspace) {
  w.updated = now();
  write(fileOf(w.id), w);
  for (const cb of listeners) cb(w.id);
}

export function getWorkspace(id: unknown): Workspace | null {
  if (!validId(id)) return null;
  try {
    const w = JSON.parse(fs.readFileSync(fileOf(id), 'utf8')) as Workspace;
    w.graph = { ...emptyGraph(), ...(w.graph ?? {}) };
    w.sliders ??= []; w.steps ??= []; w.next ??= w.steps.length + 1;
    return w;
  } catch { return null; }
}

export function listWorkspaces(): { id: string; title: string; steps: number; updated: string }[] {
  let names: string[] = [];
  try { names = fs.readdirSync(root()).filter((n) => /^w[0-9a-f]+\.json$/.test(n)); } catch { /* none */ }
  return names.map((n) => getWorkspace(n.slice(0, -5))).filter((w): w is Workspace => !!w)
    .map((w) => ({ id: w.id, title: w.title, steps: w.steps.length, updated: w.updated }))
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

export function createWorkspace(title?: string): Workspace {
  const w: Workspace = { id: 'w' + randomBytes(5).toString('hex'), title: cleanTitle(title) || 'Working out', steps: [], sliders: [], graph: emptyGraph(), next: 1, created: now(), updated: now() };
  save(w);
  setCurrent(w.id);
  return w;
}
const cleanTitle = (t: unknown) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

export function renameWorkspace(id: unknown, title: unknown) { const w = getWorkspace(id); if (w && cleanTitle(title)) { w.title = cleanTitle(title); save(w); } return w; }
export function deleteWorkspace(id: unknown) {
  if (!validId(id)) return false;
  fs.rmSync(fileOf(id), { force: true });
  for (const cb of listeners) cb(id);
  return true;
}

const stateFile = () => path.join(root(), 'state.json');
export function setCurrent(id: string) { write(stateFile(), { current: id }); }
/** The page Ava works on: the open one, else the most recent, else a new one. */
export function currentWorkspace(): Workspace {
  try { const w = getWorkspace(JSON.parse(fs.readFileSync(stateFile(), 'utf8')).current); if (w) return w; } catch { /* none */ }
  const recent = listWorkspaces()[0];
  if (recent) { setCurrent(recent.id); return getWorkspace(recent.id)!; }
  return createWorkspace();
}

// ---- steps ---------------------------------------------------------------------------------------------------------

export function addStep(w: Workspace, s: Omit<Step, 'id' | 'at'>): Step {
  if (s.parent && !w.steps.some((x) => x.id === s.parent)) s.parent = null;
  const step: Step = { ...s, id: `s${w.next++}`, at: now() };
  w.steps.push(step);
  if (w.steps.length > LIMITS.steps) w.steps.splice(0, w.steps.length - LIMITS.steps);
  // The first real step names an untitled page.
  if (w.title === 'Working out' && w.steps.length === 1 && s.label) w.title = cleanTitle(`${s.label}: ${s.input}`).slice(0, 48);
  save(w);
  return step;
}

/** A step and everything that came from it. */
export function removeStep(w: Workspace, id: string): number {
  const gone = new Set([id]);
  let grew = true;
  while (grew) { grew = false; for (const s of w.steps) if (s.parent && gone.has(s.parent) && !gone.has(s.id)) { gone.add(s.id); grew = true; } }
  const n = w.steps.length;
  w.steps = w.steps.filter((s) => !gone.has(s.id));
  w.graph.plots = w.graph.plots.filter((p) => !p.step || !gone.has(p.step));
  save(w);
  return n - w.steps.length;
}

export function findStep(w: Workspace, id?: string): Step | null {
  if (!id) return w.steps[w.steps.length - 1] ?? null;
  return w.steps.find((s) => s.id === id.trim()) ?? null;
}

export function clearWorkspace(w: Workspace) { w.steps = []; w.sliders = []; w.graph = emptyGraph(); w.next = 1; save(w); }

// ---- sliders and graph -----------------------------------------------------------------------------------------------

export function setSliders(w: Workspace, list: Partial<Slider>[]) {
  for (const s of list) {
    const name = String(s.name ?? '').trim();
    if (!/^[a-zA-Z]\w{0,11}$/.test(name)) continue;
    const old = w.sliders.find((x) => x.name === name);
    const value = Number(s.value ?? old?.value ?? 1);
    const min = Number(s.min ?? old?.min ?? Math.min(-10, value * 2));
    const max = Number(s.max ?? old?.max ?? Math.max(10, value * 2));
    const next: Slider = { name, value, min: Math.min(min, value), max: Math.max(max, value), step: Number(s.step ?? old?.step ?? (max - min) / 200) || 0.1 };
    if (old) Object.assign(old, next); else if (w.sliders.length < LIMITS.sliders) w.sliders.push(next);
  }
  save(w);
}

export function removeSlider(w: Workspace, name: string) { w.sliders = w.sliders.filter((s) => s.name !== name); save(w); }

/** Change the graph; returns ids of plots added. */
export function updateGraph(w: Workspace, patch: {
  add?: { expr: string; label?: string; step?: string }[]; replace?: boolean; x?: [number, number]; y?: [number, number] | null;
  tangent?: { plot: string; at: number } | null; area?: { plot: string; from: number; to: number } | null; points?: { x: number; y: number; label: string }[]; clear?: boolean;
}): string[] {
  const g = w.graph;
  if (patch.clear) Object.assign(g, emptyGraph());
  if (patch.replace) { g.plots = []; g.tangent = null; g.area = null; g.points = []; }
  const added: string[] = [];
  for (const p of patch.add ?? []) {
    if (!p.expr) continue;
    const id = `p${randomBytes(2).toString('hex')}`;
    g.plots.push({ id, expr: p.expr, label: (p.label ?? p.expr).slice(0, 40), step: p.step });
    added.push(id);
  }
  if (g.plots.length > LIMITS.plots) g.plots.splice(0, g.plots.length - LIMITS.plots);
  if (patch.x && patch.x[1] > patch.x[0]) g.x = patch.x;
  if (patch.y !== undefined) g.y = patch.y && patch.y[1] > patch.y[0] ? patch.y : null;
  if (patch.tangent !== undefined) g.tangent = patch.tangent;
  if (patch.area !== undefined) g.area = patch.area;
  if (patch.points) g.points = patch.points.slice(0, LIMITS.points);
  save(w);
  return added;
}

/** A compact text view of a page, for Claude. */
export function describeWorkspace(w: Workspace): string {
  const lines = [`Workspace "${w.title}" (${w.steps.length} steps)`];
  for (const s of w.steps) lines.push(`  ${s.id}${s.parent ? ` (from ${s.parent})` : ''} · ${s.label}: ${s.input}${s.value && s.value !== s.input ? ` ≈ ${s.value}` : ''} [${s.check}]`);
  if (w.sliders.length) lines.push(`Sliders: ${w.sliders.map((s) => `${s.name} = ${s.value} (${s.min}…${s.max})`).join(', ')}`);
  if (w.graph.plots.length) lines.push(`Graph: ${w.graph.plots.map((p) => `${p.id}: ${p.expr}`).join('; ')} on x ${w.graph.x[0]}…${w.graph.x[1]}${w.graph.tangent ? `; tangent on ${w.graph.tangent.plot} at x = ${w.graph.tangent.at}` : ''}${w.graph.area ? `; area under ${w.graph.area.plot} from ${w.graph.area.from} to ${w.graph.area.to}` : ''}`);
  return lines.join('\n');
}

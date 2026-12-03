// The show_visuals tool: its schema (what Claude sees) and the checker that turns whatever comes back into safe,
// size-limited structures for the overlay. Anything malformed is dropped and reported back to Claude.
import { LIMITS, TONES, type ModelPart, type Tone, type Vec3, type Visual } from '../shared/visuals';

export const SHOW_VISUALS_NAME = 'show_visuals';

export const SHOW_VISUALS_DESCRIPTION = `Draw visuals on the overlay beside the user's cursor. Use when a picture explains better than words; 1 to ${LIMITS.visuals} visuals per call, usually 1 or 2. Every visual has kind, optional title (a few words) and optional size (small | normal | large).
Kinds and their fields:
- card: text (Markdown). A short note, definition or summary that should stay on screen.
- mindmap: center (the topic), branches [{text, tone, items: up to ${LIMITS.branchItems} short strings}] (2 to ${LIMITS.branches}). A topic's parts or ideas.
- flow: nodes [{id, text (a few words), shape: box | round (start/end) | diamond (a question), tone}] (up to ${LIMITS.nodes}), links [{from, to, label}] (up to ${LIMITS.links}), dir: down | right. A process, decision or chain of causes.
- chart: type bar | line. Bar: bars [{label, value, tone}] (up to ${LIMITS.bars}), unit. Line: series [{label, tone, points [[x, y], ...]}] (up to ${LIMITS.series} series), x_label, y_label. Quantities and change over time.
- timeline: events [{when, text}] (up to ${LIMITS.events}). What happened in what order.
- table: columns [headings] (up to ${LIMITS.columns}), rows [[one short cell per column]] (up to ${LIMITS.rows}). Comparisons; the first column names each row; "yes"/"no" cells draw a tick or cross.
- steps: steps [{title, text}] (2 to ${LIMITS.steps}). A how-to or a demonstration played step by step.
- model: parts [{shape: box | sphere | cylinder | cone | torus, at [x,y,z], size [x,y,z], rot [x,y,z] in turns (-1 to 1), tone, label, motion {do: spin | orbit | slide | pulse, axis: x | y | z, around [x,y,z] (orbit centre), to [x,y,z] (slide end), secs}}] (up to ${LIMITS.parts}). A physical object or machine in 3D, y is up, the whole model about 4 units across; motion shows how it works.
tone: amber (default accent), teal, blue, pink, white, rust.`;

type Z = typeof import('zod')['z'];

/** show_visuals' input as a zod shape, for the Agent SDK. Loose on purpose: checkVisuals() below does the real checking. */
export function showVisualsShape(z: Z) {
  const tone = z.enum(TONES as [Tone, ...Tone[]]).optional();
  const vec3 = z.array(z.number()).length(3).optional();
  const visual = z.object({
    kind: z.enum(['card', 'mindmap', 'flow', 'chart', 'timeline', 'table', 'steps', 'model']),
    title: z.string().optional(), size: z.enum(['small', 'normal', 'large']).optional(),
    text: z.string().optional(),
    center: z.string().optional(),
    branches: z.array(z.object({ text: z.string(), tone, items: z.array(z.string()).optional() })).optional(),
    nodes: z.array(z.object({ id: z.string(), text: z.string(), shape: z.enum(['box', 'round', 'diamond']).optional(), tone })).optional(),
    links: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().optional() })).optional(),
    dir: z.enum(['down', 'right']).optional(),
    type: z.enum(['bar', 'line']).optional(),
    unit: z.string().optional(), x_label: z.string().optional(), y_label: z.string().optional(),
    bars: z.array(z.object({ label: z.string(), value: z.number(), tone })).optional(),
    series: z.array(z.object({ label: z.string().optional(), tone, points: z.array(z.array(z.number()).length(2)) })).optional(),
    events: z.array(z.object({ when: z.string(), text: z.string() })).optional(),
    columns: z.array(z.string()).optional(),
    rows: z.array(z.array(z.string())).optional(),
    steps: z.array(z.object({ title: z.string(), text: z.string() })).optional(),
    parts: z.array(z.object({
      shape: z.enum(['box', 'sphere', 'cylinder', 'cone', 'torus']),
      at: vec3, size: vec3, rot: vec3, tone, label: z.string().optional(),
      motion: z.object({ do: z.enum(['spin', 'orbit', 'slide', 'pulse']), axis: z.enum(['x', 'y', 'z']).optional(), around: vec3, to: vec3, secs: z.number().optional() }).optional(),
    })).optional(),
  });
  return { visuals: z.array(visual).min(1).max(LIMITS.visuals) };
}

// ---- Checking ----------------------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const str = (v: unknown, max: number): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const line = (v: unknown, max: number) => str(v, max).replace(/\s+/g, ' ');
const num = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const tone = (v: unknown): Tone | undefined => (TONES.includes(v as Tone) ? (v as Tone) : undefined);
const pick = <T extends string>(v: unknown, opts: readonly T[], dflt: T): T => (opts.includes(v as T) ? (v as T) : dflt);
const vec = (v: unknown, lo: number, hi: number, dflt: Vec3): Vec3 =>
  Array.isArray(v) && v.length === 3 ? [num(v[0], lo, hi, dflt[0]), num(v[1], lo, hi, dflt[1]), num(v[2], lo, hi, dflt[2])] : dflt;

function one(v: Record<string, unknown>): Visual | string {
  const title = line(v.title, LIMITS.short) || undefined;
  const size = pick(v.size, ['small', 'normal', 'large'] as const, 'normal');
  const base = { title, size };
  switch (v.kind) {
    case 'card': {
      const text = str(v.text, LIMITS.text);
      return text ? { ...base, kind: 'card', text } : 'card needs text';
    }
    case 'mindmap': {
      const branches = arr(v.branches, LIMITS.branches).filter(isObj)
        .map((b) => ({ text: line(b.text, LIMITS.label), tone: tone(b.tone), items: arr(b.items, LIMITS.branchItems).map((i) => line(i, LIMITS.label)).filter(Boolean) }))
        .filter((b) => b.text);
      const center = line(v.center, LIMITS.label) || title || '';
      return center && branches.length >= 2 ? { ...base, kind: 'mindmap', center, branches } : 'mindmap needs a center and 2+ branches';
    }
    case 'flow': {
      const seen = new Set<string>();
      const nodes = arr(v.nodes, LIMITS.nodes).filter(isObj)
        .map((n) => ({ id: line(n.id, 24), text: line(n.text, LIMITS.label), shape: pick(n.shape, ['box', 'round', 'diamond'] as const, 'box'), tone: tone(n.tone) }))
        .filter((n) => n.id && n.text && !seen.has(n.id) && seen.add(n.id));
      const links = arr(v.links, LIMITS.links).filter(isObj)
        .map((l) => ({ from: line(l.from, 24), to: line(l.to, 24), label: line(l.label, 24) || undefined }))
        .filter((l) => seen.has(l.from) && seen.has(l.to) && l.from !== l.to);
      return nodes.length >= 2 ? { ...base, kind: 'flow', dir: pick(v.dir, ['down', 'right'] as const, 'down'), nodes, links } : 'flow needs 2+ nodes with unique ids';
    }
    case 'chart': {
      const type = pick(v.type, ['bar', 'line'] as const, Array.isArray(v.series) ? 'line' : 'bar');
      const bars = arr(v.bars, LIMITS.bars).filter(isObj)
        .map((b) => ({ label: line(b.label, LIMITS.label), value: num(b.value, -1e12, 1e12, NaN), tone: tone(b.tone) }))
        .filter((b) => b.label && Number.isFinite(b.value));
      const series = arr(v.series, LIMITS.series).filter(isObj).map((s) => ({
        label: line(s.label, LIMITS.label) || undefined, tone: tone(s.tone),
        points: arr(s.points, LIMITS.points).filter((p): p is unknown[] => Array.isArray(p) && p.length >= 2)
          .map((p) => [num(p[0], -1e12, 1e12, NaN), num(p[1], -1e12, 1e12, NaN)] as [number, number])
          .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y)).sort((a, b) => a[0] - b[0]),
      })).filter((s) => s.points.length >= 2);
      if (type === 'bar' && !bars.length) return 'bar chart needs bars';
      if (type === 'line' && !series.length) return 'line chart needs a series with 2+ points';
      return { ...base, kind: 'chart', type, unit: line(v.unit, 12) || undefined, x_label: line(v.x_label, LIMITS.label) || undefined, y_label: line(v.y_label, LIMITS.label) || undefined, bars, series };
    }
    case 'timeline': {
      const events = arr(v.events, LIMITS.events).filter(isObj).map((e) => ({ when: line(e.when, 24), text: line(e.text, 120) })).filter((e) => e.when && e.text);
      return events.length ? { ...base, kind: 'timeline', events } : 'timeline needs events';
    }
    case 'table': {
      const columns = arr(v.columns, LIMITS.columns).map((c) => line(c, LIMITS.label));
      const rows = arr(v.rows, LIMITS.rows).filter(Array.isArray).map((r) => columns.map((_, i) => line((r as unknown[])[i], 60)));
      return columns.length && rows.length ? { ...base, kind: 'table', columns, rows } : 'table needs columns and rows';
    }
    case 'steps': {
      const steps = arr(v.steps, LIMITS.steps).filter(isObj).map((s) => ({ title: line(s.title, LIMITS.short), text: str(s.text, 600) })).filter((s) => s.title);
      return steps.length >= 2 ? { ...base, kind: 'steps', steps } : 'steps needs 2+ steps';
    }
    case 'model': {
      const parts: ModelPart[] = arr(v.parts, LIMITS.parts).filter(isObj).map((p) => {
        const m = isObj(p.motion) ? p.motion : null;
        const at = vec(p.at, -10, 10, [0, 0, 0]);
        return {
          shape: pick(p.shape, ['box', 'sphere', 'cylinder', 'cone', 'torus'] as const, 'box'),
          at, size: vec(p.size, 0.02, 10, [1, 1, 1]), rot: vec(p.rot, -1, 1, [0, 0, 0]),
          tone: tone(p.tone), label: line(p.label, LIMITS.label) || undefined,
          motion: m ? {
            do: pick(m.do, ['spin', 'orbit', 'slide', 'pulse'] as const, 'spin'), axis: pick(m.axis, ['x', 'y', 'z'] as const, 'y'),
            around: m.around ? vec(m.around, -10, 10, [0, 0, 0]) : undefined, to: m.to ? vec(m.to, -10, 10, at) : undefined,
            secs: num(m.secs, 0.3, 60, 4),
          } : undefined,
        };
      });
      return parts.length ? { ...base, kind: 'model', parts } : 'model needs parts';
    }
    default:
      return `unknown kind "${String(v.kind)}"`;
  }
}

/** Whatever the tool call held → the visuals that can be drawn, and what was wrong with the rest. */
export function checkVisuals(input: unknown): { visuals: Visual[]; problems: string[] } {
  const visuals: Visual[] = [];
  const problems: string[] = [];
  const list = isObj(input) ? arr(input.visuals, LIMITS.visuals) : [];
  if (!list.length) problems.push('no visuals given');
  list.forEach((v, i) => {
    const r = isObj(v) ? one(v) : 'not an object';
    if (typeof r === 'string') problems.push(`visual ${i + 1}: ${r}`);
    else visuals.push(r);
  });
  return { visuals, problems };
}

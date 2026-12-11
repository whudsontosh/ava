// Claude's tools for the Workspace (maths working-out). The engine (mathEngine.ts) does the computing; Claude
// decides what to do next and explains why. Steps Claude works out by hand are checked numerically.
import type { ToolHandler, ToolResult } from './agent';
import { checkStep, OPS, runOp, type Op, type Relation, latexOf, normalize, splitEquation, variables, matrixRows } from './mathEngine';
import { openWorkspace } from './workspaceWindow';
import {
  addStep, clearWorkspace, createWorkspace, currentWorkspace, describeWorkspace, findStep, getWorkspace, listWorkspaces, removeSlider, removeStep,
  renameWorkspace, setCurrent, setSliders, updateGraph, type Step, type Workspace,
} from './workspaces';

const ok = (text: string): ToolResult => ({ text });
const err = (text: string): ToolResult => ({ text, isError: true });
const badge = (s: Step) => ({ exact: '✓ exact', checked: '✓ checked', failed: '✗ looks wrong', unchecked: '? not checked', given: 'given' }[s.check]);
const summary = (s: Step) => `${s.id} · ${s.label}: ${s.input}${s.value && s.value !== s.input ? ` ≈ ${s.value}` : ''} [${badge(s)}]${s.note ? ` (${s.note})` : ''}`;

const SYNTAX = 'Engine syntax: x^2, 3*x or 3x, sqrt(x), log(x) is ln, e, pi, abs(x), sin/cos/tan/asin…, equations with "=", matrices as matrix([1,2],[3,4]), units like 5 kg * 9.81 m/s^2, data lists like [2,4,4,5].';

function page(): Workspace {
  const w = currentWorkspace();
  openWorkspace(w.id);
  return w;
}

const kindOf = (input: string): Step['kind'] => (matrixRows(input) ? 'matrix' : splitEquation(input) ? 'equation' : 'expr');

/** Turn a plot request (an expression, or a step id) into something the graph can draw: y = f(x) → f(x). */
function plotExpr(w: Workspace, ref: string): { expr: string; label: string; step?: string } | null {
  const s = /^s\d+$/.test(ref.trim()) ? findStep(w, ref) : null;
  const raw = normalize(s ? s.input : ref);
  const eq = splitEquation(raw);
  let expr = raw;
  if (eq) {
    // y = …, f(x) = …: plot the right side.
    const named = (side: string) => /^[a-zA-Z]\w*(\([a-zA-Z]\))?$/.test(side.trim()) && side.trim() !== 'x';
    if (named(eq[0])) expr = eq[1];
    else if (named(eq[1])) expr = eq[0];
    else expr = `(${eq[0]})-(${eq[1]})`;
  }
  if (/[{}]|_n|matrix\(/.test(expr)) return null;
  return { expr, label: s ? `${s.id}: ${s.input}`.slice(0, 40) : ref.slice(0, 40), step: s?.id };
}

export function makeWorkspaceTools(): ToolHandler[] {
  return [
    {
      name: 'workspace_put',
      description: `Put maths into the user's Workspace (a window of working-out they watch): the question's equation, expression, matrix or data, or a step you worked out yourself. Opens the Workspace. For a step of your own (e.g. integration by parts, a substitution, a rearrangement) give after (the step it comes from) and relation, and the engine checks it numerically: the card shows ✓ checked or ✗ looks wrong. Prefer workspace_do when the engine can do the step itself. Always give why: one short plain-words sentence. ${SYNTAX}`,
      shape: (z) => ({
        expression: z.string().min(1).describe('The maths, in engine syntax'),
        label: z.string().max(40).optional().describe('Short card title, e.g. "Question", "Integration by parts", "Let u = x^2"'),
        why: z.string().max(400).optional().describe('One short plain-words sentence: why this step'),
        after: z.string().optional().describe('The step id this comes from (e.g. s2); empty for a new starting point'),
        relation: z.enum(['equal', 'derivative_of', 'integral_of', 'solves', 'equivalent_equation']).optional().describe('How it relates to the step it comes from, so it can be checked'),
        variable: z.string().optional(),
        note: z.boolean().optional().describe('true for a plain text note instead of maths'),
      }),
      run(input) {
        const i = input as { expression: string; label?: string; why?: string; after?: string; relation?: Relation; variable?: string; note?: boolean };
        const w = page();
        if (i.note) {
          const s = addStep(w, { parent: i.after ? findStep(w, i.after)?.id ?? null : null, label: i.label ?? 'Note', input: i.expression, latex: '', kind: 'note', why: i.why, check: 'given', by: 'ava' });
          return ok(`Added note ${s.id}.`);
        }
        const expr = normalize(i.expression);
        let latex: string;
        try { latex = latexOf(expr); } catch { return err(`The engine couldn't read "${i.expression}". ${SYNTAX}`); }
        const parent = i.after ? findStep(w, i.after) : null;
        if (i.after && !parent) return err(`There's no step ${i.after}. ${describeWorkspace(w)}`);
        const c = parent && i.relation ? checkStep(parent.input, expr, i.relation, i.variable) : { check: 'given' as const, note: undefined };
        const s = addStep(w, { parent: parent?.id ?? null, label: i.label ?? (parent ? 'Step' : 'Question'), input: expr, latex, kind: kindOf(expr), why: i.why, note: c.note, check: c.check, by: 'ava' });
        return ok(`Added ${summary(s)}${s.check === 'failed' ? '\nThe engine says this step is wrong: look again (the card is marked for the user too).' : ''}`);
      },
    },
    {
      name: 'workspace_do',
      description: `Have the maths engine do a step on a Workspace step and show the result as a new card (exact, not guessed). Ops: ${OPS.join(', ')}. Arguments as needed: variable, order (derivative / taylor), from + to (definite_integral), to + side (limit; to can be "infinity"), at (taylor centre), values (substitute / evaluate, e.g. {"x": 2} or {"x": "t+1"}), with (multiply by a matrix), unit (convert_units), equations (solve_system), measures (statistics: mean, median, mode, std, variance, std_population, min, max, sum, range). Give why: one short sentence in plain words. Steps default to the latest one.`,
      shape: (z) => ({
        op: z.enum(OPS as unknown as [string, ...string[]]),
        step: z.string().optional().describe('Which step to work on (e.g. s2); default the latest'),
        why: z.string().max(400).optional(),
        label: z.string().max(40).optional().describe('Card title (default from the op)'),
        variable: z.string().optional(), order: z.number().int().optional(),
        from: z.string().optional(), to: z.string().optional(), at: z.string().optional(), side: z.enum(['left', 'right']).optional(),
        values: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
        with: z.string().optional(), unit: z.string().optional(),
        equations: z.array(z.string()).optional(), measures: z.array(z.string()).optional(),
      }),
      run(input) {
        const i = input as { op: Op; step?: string; why?: string; label?: string } & Record<string, unknown>;
        const w = page();
        const from = findStep(w, i.step);
        if (!from && i.op !== 'solve_system') return err(w.steps.length ? `There's no step ${i.step}. ${describeWorkspace(w)}` : 'The Workspace is empty: workspace_put the question first.');
        try {
          const r = runOp(i.op, from?.input ?? '', i as never);
          const s = addStep(w, { parent: from?.id ?? null, label: i.label ?? opLabel(i.op, i), input: r.input, latex: r.latex, kind: r.kind, value: r.value, note: r.note, why: i.why, check: r.check, by: 'engine' });
          return ok(`Added ${summary(s)}`);
        } catch (e) {
          return err(`The engine couldn't do that: ${(e as Error).message}`);
        }
      },
    },
    {
      name: 'workspace_graph',
      description: 'Draw on the Workspace graph: functions of x (expressions or step ids; y = f(x) works), a tangent line at a point, a shaded area (an integral), marked points, the x/y range, and sliders for letters in the formulas (the user drags them and the graph updates live). replace: true starts the graph afresh.',
      shape: (z) => ({
        plot: z.array(z.string()).max(6).optional().describe('Expressions in x, or step ids'),
        replace: z.boolean().optional(),
        x: z.array(z.number()).length(2).optional(), y: z.array(z.number()).length(2).optional(),
        tangent: z.object({ of: z.string().describe('Expression or step id (plotted if it isn\'t yet)'), at: z.number() }).optional(),
        area: z.object({ of: z.string(), from: z.number(), to: z.number() }).optional(),
        points: z.array(z.object({ x: z.number(), y: z.number(), label: z.string().max(30) })).max(30).optional(),
        sliders: z.array(z.object({ name: z.string(), value: z.number(), min: z.number().optional(), max: z.number().optional(), step: z.number().optional() })).max(8).optional(),
        remove_sliders: z.array(z.string()).optional(),
        clear: z.boolean().optional(),
      }),
      run(input) {
        const i = input as { plot?: string[]; replace?: boolean; x?: [number, number]; y?: [number, number]; tangent?: { of: string; at: number }; area?: { of: string; from: number; to: number }; points?: { x: number; y: number; label: string }[]; sliders?: { name: string; value: number; min?: number; max?: number; step?: number }[]; remove_sliders?: string[]; clear?: boolean };
        const w = page();
        const add: { expr: string; label?: string; step?: string }[] = [];
        const bad: string[] = [];
        for (const ref of i.plot ?? []) { const p = plotExpr(w, ref); if (p) add.push(p); else bad.push(ref); }
        // Tangent and area refer to a plot: reuse one with the same formula, or add it.
        const plotFor = (ref: string): string | null => {
          const p = plotExpr(w, ref);
          if (!p) { bad.push(ref); return null; }
          const have = w.graph.plots.find((q) => q.expr === p.expr) ?? null;
          if (have) return have.id;
          const pending = add.find((q) => q.expr === p.expr);
          if (!pending) add.push(p);
          return `pending:${p.expr}`;
        };
        const tRef = i.tangent ? plotFor(i.tangent.of) : null;
        const aRef = i.area ? plotFor(i.area.of) : null;
        const ids = updateGraph(w, { add, replace: i.replace, clear: i.clear, x: i.x, y: i.y, points: i.points });
        const resolve = (ref: string | null) => (ref?.startsWith('pending:') ? w.graph.plots.find((q) => q.expr === ref.slice(8))?.id ?? null : ref);
        if (i.tangent || i.area) updateGraph(w, {
          ...(i.tangent ? { tangent: resolve(tRef) ? { plot: resolve(tRef)!, at: i.tangent.at } : null } : {}),
          ...(i.area ? { area: resolve(aRef) ? { plot: resolve(aRef)!, from: i.area.from, to: i.area.to } : null } : {}),
        });
        // Letters in plotted formulas get sliders automatically (unless they're x).
        const auto = [...new Set(w.graph.plots.flatMap((p) => variables(p.expr)).filter((v) => v !== 'x' && !w.sliders.some((s) => s.name === v)))].map((name) => ({ name, value: 1 }));
        if (i.sliders?.length || auto.length) setSliders(w, [...auto, ...(i.sliders ?? [])]);
        for (const n of i.remove_sliders ?? []) removeSlider(w, n);
        return ok(`Graph updated${ids.length ? ` (${ids.length} plotted)` : ''}.${bad.length ? ` Couldn't plot: ${bad.join(', ')} (needs a formula in x).` : ''}${auto.length ? ` Added sliders for ${auto.map((a) => a.name).join(', ')}.` : ''}\n${describeWorkspace(getWorkspace(w.id)!)}`);
      },
    },
    {
      name: 'workspace_view',
      description: "Open, read or tidy the Workspace: open (show the window), read (all steps with ids, sliders and graph: call this when the user refers to something in it and you haven't seen it), new (a fresh page, with a title), switch (to another page by title), rename, remove_step (a step and what came from it), clear (empty this page).",
      shape: (z) => ({ action: z.enum(['open', 'read', 'new', 'switch', 'rename', 'remove_step', 'clear']), title: z.string().max(60).optional(), step: z.string().optional() }),
      run(input) {
        const i = input as { action: string; title?: string; step?: string };
        if (i.action === 'new') { const w = createWorkspace(i.title); openWorkspace(w.id); return ok(`Opened a new page "${w.title}".`); }
        if (i.action === 'switch') {
          const want = (i.title ?? '').toLowerCase();
          const hit = listWorkspaces().find((x) => x.title.toLowerCase().includes(want));
          if (!hit) return err(`No page called "${i.title}". Pages: ${listWorkspaces().map((x) => x.title).join(', ') || 'none'}.`);
          setCurrent(hit.id); openWorkspace(hit.id);
          return ok(describeWorkspace(getWorkspace(hit.id)!));
        }
        const w = page();
        if (i.action === 'rename') { renameWorkspace(w.id, i.title); return ok(`Renamed to "${i.title}".`); }
        if (i.action === 'remove_step') { if (!i.step) return err('Which step?'); const n = removeStep(w, i.step); return ok(n ? `Removed ${n} step(s).` : `No step ${i.step}.`); }
        if (i.action === 'clear') { clearWorkspace(w); return ok('Cleared this page.'); }
        return ok(`${describeWorkspace(w)}${listWorkspaces().length > 1 ? `\nOther pages: ${listWorkspaces().filter((x) => x.id !== w.id).map((x) => x.title).join(', ')}` : ''}`);
      },
    },
  ];
}

function opLabel(op: Op, a: Record<string, unknown>): string {
  const v = (a.variable as string) || 'x';
  const vals = a.values ? Object.entries(a.values as Record<string, unknown>).map(([k, x]) => `${k} = ${x}`).join(', ') : '';
  switch (op) {
    case 'derivative': return (a.order as number) > 1 ? `d${a.order}/d${v}${a.order}` : `d/d${v}`;
    case 'integral': return `∫ d${v}`;
    case 'definite_integral': return `∫ from ${a.from ?? 0} to ${a.to ?? 1}`;
    case 'solve': return `Solve for ${v}`;
    case 'substitute': return `Put in ${vals}`;
    case 'evaluate': return vals ? `Value at ${vals}` : 'Value';
    case 'limit': return `Limit ${v} → ${a.to ?? a.at ?? 0}${a.side === 'left' ? '⁻' : a.side === 'right' ? '⁺' : ''}`;
    case 'taylor': return `Taylor series (order ${a.order ?? 4})`;
    case 'partial_fractions': return 'Partial fractions';
    case 'solve_system': return 'Solve the system';
    case 'convert_units': return `In ${a.unit}`;
    case 'statistics': return 'Statistics';
    case 'eigenvalues': return 'Eigenvalues';
    case 'determinant': return 'Determinant';
    case 'inverse': return 'Inverse';
    default: return op[0].toUpperCase() + op.slice(1).replace(/_/g, ' ');
  }
}

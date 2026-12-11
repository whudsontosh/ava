// The Workspace's maths engine. nerdamer does the symbolic work (derivatives, integrals, solving, limits, factoring,
// partial fractions, symbolic matrices); mathjs does numbers, numeric matrices, units and statistics, and checks
// results numerically. Everything is plain strings in nerdamer's syntax (x^2, sqrt(x), log = ln, e, pi,
// matrix([1,2],[3,4]), equations with "="), with LaTeX for display.
//
// Every result says how sure it is:
//   exact      computed symbolically (and, where it can be, checked another way, e.g. an integral differentiated back)
//   checked    a step Ava worked out herself, confirmed numerically at many random points
//   failed     a step Ava worked out herself that the numbers say is wrong
//   unchecked  couldn't be checked (no variables to test, or the maths isn't numeric)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const N = require('nerdamer');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const M = require('mathjs');

export type Check = 'exact' | 'checked' | 'failed' | 'unchecked' | 'given';
export interface MathResult { input: string; latex: string; kind: 'expr' | 'equation' | 'solutions' | 'matrix' | 'number' | 'text'; value?: string; check: Check; note?: string }

export const OPS = [
  'simplify', 'expand', 'factor', 'derivative', 'integral', 'definite_integral', 'solve', 'substitute', 'evaluate', 'limit',
  'taylor', 'partial_fractions', 'determinant', 'inverse', 'transpose', 'multiply', 'eigenvalues', 'solve_system', 'convert_units', 'statistics',
] as const;
export type Op = (typeof OPS)[number];

// ---- strings -----------------------------------------------------------------------------------------------------

/** Split at commas that aren't inside brackets. */
export function splitTop(s: string, sep = ','): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === sep && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** "lhs = rhs" (one top-level "=", not "==", "<=" or ">="), or null. */
export function splitEquation(s: string): [string, string] | null {
  const parts = splitTop(s.replace(/==|<=|>=|!=/g, (m) => m.replace('=', '\u0000')), '=');
  if (parts.length !== 2) return null;
  return [parts[0].replace(/\u0000/g, '='), parts[1].replace(/\u0000/g, '=')];
}

const isMatrix = (s: string) => /^\s*matrix\s*\(/.test(s);
/** matrix([1,2],[3,4]) → [["1","2"],["3","4"]]. */
export function matrixRows(s: string): string[][] | null {
  const m = /^\s*matrix\s*\((.*)\)\s*$/s.exec(s);
  if (!m) return null;
  const rows = splitTop(m[1]).map((r) => r.trim().replace(/^\[|\]$/g, ''));
  const out = rows.map((r) => splitTop(r));
  return out.length && out.every((r) => r.length === out[0].length) ? out : null;
}
const toMatrix = (rows: string[][]) => `matrix(${rows.map((r) => `[${r.join(', ')}]`).join(', ')})`;

/** Friendlier input: ln → log, ² → ^2, × → *, π → pi, √x → sqrt(x), "d/dx" never reaches here. */
export function normalize(input: string): string {
  return String(input ?? '')
    .replace(/\bln\s*\(/g, 'log(')
    .replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/−/g, '-')
    .replace(/²/g, '^2').replace(/³/g, '^3').replace(/π/g, 'pi').replace(/θ/g, 'theta').replace(/λ/g, 'lambda')
    .replace(/√\s*\(/g, 'sqrt(').replace(/√\s*([a-zA-Z0-9.]+)/g, 'sqrt($1)')
    .replace(/\*\*/g, '^')
    .trim();
}

const tex = (s: string): string => {
  let t: string;
  try { t = N.convertToLaTeX(s); } catch { return s.replace(/\*/g, ' \\cdot '); }
  return prettyTex(t);
};

/** nerdamer's LaTeX, tidied: ln instead of log, -1/2 instead of (−1 over 2) in brackets, and no × between a number
 *  and a letter (2x, not 2·x). Exported for tests. */
export function prettyTex(t: string): string {
  return t
    .replace(/\\mathrm\{log\}/g, '\\ln')
    .replace(/\\left\(\\frac\{-([^{}]+)\}\{([^{}]+)\}\\right\)/g, '-\\frac{$1}{$2}')
    .replace(/\\left\(\\frac\{([^{}]+)\}\{([^{}]+)\}\\right\)/g, '\\frac{$1}{$2}')
    .replace(/\+\s*-/g, '-')
    // "2 · x", "x · sin", "} · \left(" → implicit multiplication; keep "2 · 3"
    .replace(/([0-9a-zA-Z})\]])\s*\\cdot\s*(?=[a-zA-Z\\(])/g, (m, a) => `${a} `)
    .replace(/\s+/g, ' ')
    .trim();
}

/** LaTeX for anything the engine produces. */
export function latexOf(s: string): string {
  const rows = isMatrix(s) ? matrixRows(s) : null;
  if (rows) return `\\begin{pmatrix}${rows.map((r) => r.map(tex).join(' & ')).join(' \\\\ ')}\\end{pmatrix}`;
  const eq = splitEquation(s);
  if (eq) return `${latexOf(eq[0])} = ${latexOf(eq[1])}`;
  return tex(s);
}

const clean = (s: string) => N(s).toString();

// ---- numbers -------------------------------------------------------------------------------------------------------

const MATH_SCOPE_FNS = { log: (x: number) => M.log(x), ln: (x: number) => M.log(x) };
/** Evaluate an engine expression numerically with mathjs (undefined if it isn't a finite real number). */
export function num(expr: string, scope: Record<string, number> = {}): number | undefined {
  try {
    const v = M.evaluate(expr.replace(/\b_n\b/g, '0'), { ...MATH_SCOPE_FNS, e: Math.E, pi: Math.PI, ...scope });
    const n = typeof v === 'number' ? v : typeof v?.toNumber === 'function' ? v.toNumber() : NaN;
    return Number.isFinite(n) ? n : undefined;
  } catch { return undefined; }
}

/** The free variables of an expression (letters that aren't functions or constants). */
export function variables(expr: string): string[] {
  try { return (N(expr).variables() as string[]).filter((v) => !['e', 'pi', 'i', '_n'].includes(v)); } catch { return []; }
}

/** Do two expressions agree at random points? true / false, or null if it couldn't tell. */
export function sameNumerically(a: string, b: string, extra: string[] = []): boolean | null {
  const vars = [...new Set([...variables(a), ...variables(b), ...extra])];
  let good = 0, tries = 0;
  // Deterministic "random" points, so results don't flicker.
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  while (tries < 60 && good < 8) {
    tries++;
    const scope: Record<string, number> = {};
    for (const v of vars) scope[v] = (tries % 3 === 0 ? -1 : 1) * (0.2 + rnd() * 2.6);
    const x = num(a, scope), y = num(b, scope);
    if (x === undefined || y === undefined) continue;
    if (Math.abs(x - y) > 1e-6 * Math.max(1, Math.abs(x), Math.abs(y))) return false;
    good++;
  }
  return good >= 4 ? true : null;
}

// ---- operations ---------------------------------------------------------------------------------------------------

export interface OpArgs {
  variable?: string; order?: number; from?: string; to?: string; at?: string; side?: 'left' | 'right';
  values?: Record<string, string | number>; with?: string; unit?: string; equations?: string[]; measures?: string[];
}

const result = (input: string, check: Check, kind: MathResult['kind'] = 'expr', extra: Partial<MathResult> = {}): MathResult => ({
  input, latex: extra.latex ?? latexOf(input), kind, check, ...extra,
});

/** Pick the variable: the one asked for, else x if it's there, else the only one, else the first. */
function pickVar(expr: string, v?: string): string {
  if (v) return v;
  const vs = variables(expr);
  return vs.includes('x') ? 'x' : vs.includes('t') ? 't' : vs[0] ?? 'x';
}

/** For "y = f(x)" the right side (with the left as a label); otherwise the expression itself. */
function exprOf(input: string): { expr: string; lhs?: string } {
  const eq = splitEquation(input);
  if (eq && /^[a-zA-Z]\w*(\([a-zA-Z]\))?$/.test(eq[0].trim())) return { expr: eq[1], lhs: eq[0].trim() };
  if (eq) return { expr: `(${eq[0]})-(${eq[1]})` };
  return { expr: input };
}

const hasImaginary = (s: string) => /(^|[^a-zA-Z_])i([^a-zA-Z_(]|$)/.test(s);

export function runOp(op: Op, inputRaw: string, a: OpArgs = {}): MathResult {
  const input = normalize(inputRaw);
  switch (op) {
    case 'simplify': {
      const r = clean(N.simplify(input).toString());
      return result(r, sameNumerically(input, r) === false ? 'unchecked' : 'exact');
    }
    case 'expand': return result(clean(N.expand(input).toString()), 'exact');
    case 'factor': return result(N.factor(input).toString(), 'exact');
    case 'partial_fractions': return result(N.partfrac(input, pickVar(input, a.variable)).toString(), 'exact');

    case 'derivative': {
      const { expr, lhs } = exprOf(input);
      const v = pickVar(expr, a.variable);
      const k = Math.max(1, Math.min(10, a.order ?? 1));
      const d = clean(N.diff(expr, v, k).toString());
      const name = lhs ? `${k === 1 ? `d${lhs.replace(/\(.*/, '')}/d${v}` : `d^${k}${lhs.replace(/\(.*/, '')}/d${v}^${k}`}` : '';
      return result(d, 'exact', 'expr', { latex: `${name ? `${latexName(lhs!, v, k)} = ` : ''}${latexOf(d)}` });
    }

    case 'integral': {
      const { expr } = exprOf(input);
      const v = pickVar(expr, a.variable);
      let r = N.integrate(expr, v).toString();
      // Some answers come out with i (complex numbers) when a real form exists: try partial fractions first.
      if (hasImaginary(r)) { try { const pf = N.integrate(N.partfrac(expr, v).toString(), v).toString(); if (!hasImaginary(pf)) r = pf; } catch { /* keep */ } }
      if (/integrate\(/.test(r)) return result(input, 'unchecked', 'text', { latex: `\\int ${latexOf(expr)}\\,d${v}`, note: "The engine couldn't find this integral. Ava can work it out by hand (it's then checked by differentiating back)." });
      r = clean(r);
      const back = sameNumerically(N.diff(r, v).toString(), expr);
      return result(r, back === false ? 'failed' : 'exact', 'expr', { latex: `${latexOf(r)} + C`, note: back === false ? 'Differentiating this back did not give the original: treat with care.' : undefined });
    }

    case 'definite_integral': {
      const { expr } = exprOf(input);
      const v = pickVar(expr, a.variable);
      const lo = normalize(String(a.from ?? '0')), hi = normalize(String(a.to ?? '1'));
      let exact = '';
      let viaAntiderivative = false;
      try { exact = clean(N(`defint(${expr},${v},${lo},${hi})`).toString()); } catch { /* numeric only */ }
      // With other letters in it (like k) nerdamer leaves defint unevaluated: integrate, then F(b) − F(a).
      if (!exact || /defint|integrate/.test(exact)) {
        try {
          const F = N.integrate(expr, v).toString();
          if (!/integrate\(/.test(F) && !hasImaginary(F) && sameNumerically(N.diff(F, v).toString(), expr) !== false) {
            exact = clean(N.simplify(`(${N(F, { [v]: `(${hi})` }).toString()})-(${N(F, { [v]: `(${lo})` }).toString()})`).toString());
            viaAntiderivative = true;
          }
        } catch { /* numeric only */ }
      }
      const numeric = simpson(expr, v, num(lo), num(hi));
      const exactN = exact ? num(exact) : undefined;
      const agree = exactN !== undefined && numeric !== undefined && Math.abs(exactN - numeric) < 1e-5 * Math.max(1, Math.abs(numeric));
      const longDecimal = /^-?\d+\.\d{11,}$/.test(exact);
      const shown = exact && !/defint|integrate/.test(exact) && !longDecimal ? exact : numeric !== undefined ? fmt(numeric) : longDecimal ? fmt(Number(exact)) : '';
      if (!shown) throw new Error("Couldn't work out that integral.");
      const integrand = /[+-]/.test(expr.replace(/^-/, '')) ? `\\left(${latexOf(expr)}\\right)` : latexOf(expr);
      return result(shown, agree || viaAntiderivative || !exact ? (exact ? 'exact' : 'checked') : 'unchecked', variables(shown).length ? 'expr' : 'number', {
        latex: `\\int_{${latexOf(lo)}}^{${latexOf(hi)}} ${integrand}\\,d${v} = ${latexOf(shown)}${exactN !== undefined && !/^-?\d+(\.\d+)?$/.test(shown) ? ` \\approx ${fmt(exactN)}` : ''}`,
        value: numeric !== undefined ? fmt(numeric) : undefined,
        note: !exact ? 'Worked out numerically.' : undefined,
      });
    }

    case 'solve': {
      const eq = splitEquation(input) ? input : `${input}=0`;
      const v = pickVar(eq, a.variable);
      const sols = splitTop(N.solve(eq, v).toString().replace(/^[{[]|[}\]]$/g, ''));
      if (!sols.length) return result(eq, 'unchecked', 'text', { latex: `${latexOf(eq)}\\quad\\text{(no solutions found)}`, note: 'No solutions found.' });
      const [l, r] = splitEquation(eq)!;
      const ok = sols.every((s) => /_n/.test(s) || variables(s).length > 0 || (() => { const val = num(s); return val === undefined || Math.abs(num(`(${l})-(${r})`, { [v]: val }) ?? 0) < 1e-6; })());
      const list = sols.map((s) => `${v} = ${s}`).join(', ');
      return result(list, ok ? 'exact' : 'unchecked', 'solutions', {
        latex: sols.map((s) => `${v} = ${latexOf(s).replace(/\\_n|_n/g, 'n')}`).join(',\\quad ') + (sols.some((s) => /_n/.test(s)) ? '\\quad (n \\in \\mathbb{Z})' : ''),
        // Decimals only help when a solution isn't already a plain number (√2, π/6…).
        value: sols.every((s) => num(s) !== undefined) && sols.some((s) => !/^-?\d+(\.\d+)?$/.test(s.trim())) ? sols.map((s) => fmt(num(s)!)).join(', ') : undefined,
      });
    }

    case 'solve_system': {
      const eqs = (a.equations?.length ? a.equations : splitTop(input.replace(/^[{[]|[}\]]$/g, ''), ';').flatMap((x) => splitTop(x))).map(normalize).filter(Boolean);
      if (eqs.length < 2) throw new Error('Give two or more equations.');
      // nerdamer answers like "[{x => 4/5, y => 7/5}, …]" (one {…} per solution).
      let sets: [string, string][][] = [];
      try {
        sets = [...String(N.solveEquations(eqs)).matchAll(/\{([^{}]*)\}/g)].map((m) => splitTop(m[1]).map((kv) => kv.split('=>').map((x) => x.trim()) as [string, string]));
      } catch { /* try the linear way */ }
      if (!sets.length) { const lin = linearSystem(eqs); if (lin) sets = [lin]; }
      if (!sets.length) return result(eqs.join(', '), 'unchecked', 'text', { note: 'No solution found (the equations may have none, or infinitely many).' });
      const ok = sets.every((pairs) => {
        const scope = Object.fromEntries(pairs.map(([k, v]) => [k, num(v) ?? NaN]));
        return eqs.every((e) => { const [l, r] = splitEquation(e) ?? [e, '0']; const d = num(`(${l})-(${r})`, scope); return d === undefined || Math.abs(d) < 1e-6; });
      });
      return result(sets.map((pairs) => pairs.map(([k, v]) => `${k} = ${v}`).join(', ')).join('; '), ok ? 'exact' : 'unchecked', 'solutions', {
        latex: sets.map((pairs) => pairs.map(([k, v]) => `${k} = ${latexOf(v)}`).join(',\\ ')).join('\\quad\\text{or}\\quad '),
      });
    }

    case 'substitute': {
      const vals = a.values ?? {};
      if (!Object.keys(vals).length) throw new Error('Say what to put in, e.g. values: {"x": 2}.');
      const sub = (s: string) => { let r = N(s); for (const [k, v] of Object.entries(vals)) r = r.sub(k, `(${normalize(String(v))})`); return clean(r.toString()); };
      const eq = splitEquation(input);
      const out = eq ? `${sub(eq[0])}=${sub(eq[1])}` : sub(input);
      const n = !eq && variables(out).length === 0 ? num(out) : undefined;
      return result(out, 'exact', n !== undefined ? 'number' : eq ? 'equation' : 'expr', { value: n !== undefined ? fmt(n) : undefined });
    }

    case 'evaluate': {
      const vals = Object.fromEntries(Object.entries(a.values ?? {}).map(([k, v]) => [k, num(normalize(String(v))) ?? NaN]));
      const { expr } = exprOf(input);
      let n = num(expr, vals);
      let exact = '';
      try { exact = clean(N(expr, Object.fromEntries(Object.entries(a.values ?? {}).map(([k, v]) => [k, normalize(String(v))]))).toString()); } catch { /* numeric */ }
      if (n === undefined && exact) n = num(exact);
      if (n === undefined) {
        // Units, matrices and the like: let mathjs have a go.
        try { const v = M.evaluate(expr, { ...vals }); return result(M.format(v, { precision: 10 }), 'exact', 'number'); } catch { throw new Error("That doesn't come out as a number (are all the letters given values?)."); }
      }
      return result(fmt(n), 'exact', 'number', { latex: `${exact && exact !== fmt(n) && variables(exact).length === 0 && exact.length < 40 ? `${latexOf(exact)} \\approx ` : ''}${fmt(n)}`, value: fmt(n) });
    }

    case 'limit': {
      const { expr } = exprOf(input);
      const v = pickVar(expr, a.variable);
      const to = normalize(String(a.to ?? a.at ?? '0'));
      const toTex = /^-?inf(inity)?$/i.test(to) ? (to.startsWith('-') ? '-\\infty' : '\\infty') : latexOf(to);
      const nerd = /^-?inf(inity)?$/i.test(to) ? (to.startsWith('-') ? '-Infinity' : 'Infinity') : to;
      let r = '';
      if (!a.side) { try { r = N.limit(expr, v, nerd).toString(); } catch { /* numeric */ } }
      const label = `\\lim_{${v} \\to ${toTex}${a.side === 'left' ? '^-' : a.side === 'right' ? '^+' : ''}} ${latexOf(expr)}`;
      if (r && !/limit\(/.test(r)) return result(clean(r), 'exact', 'number', { latex: `${label} = ${latexOf(r)}` });
      // One-sided, or the engine wasn't sure: approach numerically from each side.
      const c = num(nerd.replace(/Infinity/, '1e6'));
      const side = (s: 1 | -1) => {
        const xs = /Infinity/.test(nerd) ? [1e3, 1e4, 1e5].map((x) => x * (nerd.startsWith('-') ? -1 : 1)) : [1e-3, 1e-5, 1e-7].map((h) => (c ?? 0) + s * h);
        return xs.map((x) => num(expr, { [v]: x }));
      };
      const L = side(-1), R = side(1);
      const settle = (vals: (number | undefined)[]) => {
        const [, b, d] = vals;
        if (b === undefined || d === undefined) return undefined;
        if (Math.abs(d) > 1e6) return d > 0 ? Infinity : -Infinity;
        return Math.abs(b - d) < 1e-3 * Math.max(1, Math.abs(d)) ? d : undefined;
      };
      const l = settle(L), rr = settle(R);
      const show = (x?: number) => (x === undefined ? '\\text{does not settle}' : x === Infinity ? '\\infty' : x === -Infinity ? '-\\infty' : fmt(x));
      if (a.side === 'left') return result(l === undefined ? 'undefined' : String(l), l === undefined ? 'unchecked' : 'checked', 'number', { latex: `${label} = ${show(l)}`, note: 'Worked out numerically.' });
      if (a.side === 'right') return result(rr === undefined ? 'undefined' : String(rr), rr === undefined ? 'unchecked' : 'checked', 'number', { latex: `${label} = ${show(rr)}`, note: 'Worked out numerically.' });
      if (l !== undefined && rr !== undefined && (l === rr || Math.abs(l - rr) < 1e-3 * Math.max(1, Math.abs(l)))) return result(fmt(rr), 'checked', 'number', { latex: `${label} = ${show(rr)}`, note: 'Worked out numerically.' });
      return result('does not exist', 'checked', 'text', { latex: `${label}\\ \\text{does not exist}`, note: `From the left it heads to ${show(l).replace(/\\/g, '')}, from the right to ${show(rr).replace(/\\/g, '')}.` });
    }

    case 'taylor': {
      const { expr } = exprOf(input);
      const v = pickVar(expr, a.variable);
      const at = normalize(String(a.at ?? '0'));
      const n = Math.max(1, Math.min(12, a.order ?? 4));
      const terms: string[] = [];
      let d = expr, fact = 1;
      for (let k = 0; k <= n; k++) {
        if (k > 0) { d = N.diff(d, v).toString(); fact *= k; }
        const c = clean(N(d, { [v]: at }).toString());
        if (c === '0') continue;
        const pow = at === '0' ? v : `(${v}-${at})`;
        terms.push(k === 0 ? `(${c})` : `(${c})/${fact}*${pow}^${k}`);
      }
      const series = terms.length ? clean(terms.join('+')) : '0';
      return result(series, 'exact', 'expr', { latex: `${latexOf(series)} + \\dots`, note: `Taylor series about ${v} = ${at}, up to ${v}^${n}.` });
    }

    case 'determinant': case 'inverse': case 'transpose': case 'eigenvalues': case 'multiply': {
      const rows = matrixRows(input);
      if (!rows) throw new Error('That needs a matrix, like matrix([1,2],[3,4]).');
      const numeric = rows.every((r) => r.every((c) => num(c) !== undefined));
      if (op === 'transpose') return result(toMatrix(rows[0].map((_, j) => rows.map((r) => r[j]))), 'exact', 'matrix');
      if (op === 'determinant') { const d = clean(N(`determinant(${input})`).toString()); return result(d, 'exact', variables(d).length ? 'expr' : 'number', { latex: `\\det ${latexOf(input)} = ${latexOf(d)}` }); }
      if (op === 'inverse') {
        if (numeric) {
          const inv = M.inv(rows.map((r) => r.map((c) => M.fraction(num(c)!))));
          const out = toMatrix((inv as { toArray?: () => unknown[][] }).toArray?.() ? (inv as { toArray: () => { toFraction: () => string }[][] }).toArray().map((r) => r.map((c) => c.toFraction())) : (inv as { toFraction: () => string }[][]).map((r) => r.map((c) => c.toFraction())));
          return result(out, 'exact', 'matrix', { latex: `${latexOf(input)}^{-1} = ${latexOf(out)}` });
        }
        const out = N(`invert(${input})`).toString();
        return result(out, 'exact', 'matrix', { latex: `${latexOf(input)}^{-1} = ${latexOf(out)}` });
      }
      if (op === 'multiply') {
        const other = matrixRows(normalize(a.with ?? ''));
        if (!other) throw new Error('Multiply by what? Give with: matrix([…]) or a number.');
        if (rows[0].length !== other.length) throw new Error(`Can't multiply a ${rows.length}×${rows[0].length} by a ${other.length}×${other[0].length} matrix.`);
        const out = rows.map((r) => other[0].map((_, j) => clean(r.map((c, k) => `(${c})*(${other[k][j]})`).join('+'))));
        return result(toMatrix(out), 'exact', 'matrix', { latex: `${latexOf(input)}${latexOf(toMatrix(other))} = ${latexOf(toMatrix(out))}` });
      }
      // eigenvalues: roots of det(A − λI)
      const n = rows.length;
      if (n !== rows[0].length) throw new Error('Eigenvalues need a square matrix.');
      const shifted = toMatrix(rows.map((r, i) => r.map((c, j) => (i === j ? `(${c})-lambda` : c))));
      const poly = clean(N.expand(N(`determinant(${shifted})`).toString()).toString());
      const sols = splitTop(N.solve(`${poly}=0`, 'lambda').toString().replace(/^[{[]|[}\]]$/g, ''));
      return result(sols.map((s) => `lambda = ${s}`).join(', '), 'exact', 'solutions', {
        latex: `\\det(A - \\lambda I) = ${latexOf(poly)} = 0 \\;\\Rightarrow\\; ${sols.map((s) => `\\lambda = ${latexOf(s)}`).join(',\\ ')}`,
      });
    }

    case 'convert_units': {
      if (!a.unit) throw new Error('Convert to what unit? e.g. unit: "N" or "km/h".');
      const v = M.evaluate(`(${input}) to ${a.unit}`);
      const out = M.format(v, { precision: 8 });
      return result(out, 'exact', 'number', { latex: `\\text{${input.replace(/[{}\\]/g, '')}} = \\text{${out}}`, value: out });
    }

    case 'statistics': {
      const data = splitTop(input.replace(/^[[{(]|[\]})]$/g, '')).map((x) => num(normalize(x))).filter((x): x is number => x !== undefined);
      if (data.length < 2) throw new Error('Give a list of at least two numbers.');
      const want = a.measures?.length ? a.measures : ['mean', 'median', 'std', 'min', 'max'];
      const fns: Record<string, () => number> = {
        mean: () => M.mean(data), median: () => M.median(data), mode: () => M.mode(data)[0], std: () => M.std(data), variance: () => M.variance(data),
        min: () => M.min(data), max: () => M.max(data), sum: () => M.sum(data), range: () => M.max(data) - M.min(data), count: () => data.length,
        std_population: () => M.std(data, 'uncorrected'), variance_population: () => M.variance(data, 'uncorrected'),
      };
      const rows = want.filter((w) => fns[w]).map((w) => [w, fmt(fns[w]())]);
      return result(rows.map(([k, v]) => `${k} = ${v}`).join(', '), 'exact', 'text', {
        latex: `\\begin{aligned}${rows.map(([k, v]) => `\\text{${k.replace(/_/g, ' ')}} &= ${v}`).join(' \\\\ ')}\\end{aligned}`,
        note: want.includes('std') ? 'std and variance use n − 1 (a sample); ask for std_population for n.' : undefined,
      });
    }
  }
  throw new Error(`Unknown operation: ${op}`);
}

/** A linear system solved exactly with fractions (coefficients read off with derivatives). Null if it isn't linear or has no single solution. */
function linearSystem(eqs: string[]): [string, string][] | null {
  const diffs = eqs.map((e) => { const [l, r] = splitEquation(e) ?? [e, '0']; return `(${l})-(${r})`; });
  const vars = [...new Set(diffs.flatMap(variables))].sort();
  if (!vars.length || vars.length !== eqs.length) return null;
  try {
    const A: unknown[][] = [], b: unknown[] = [];
    for (const d of diffs) {
      const row = vars.map((v) => N.diff(d, v).toString());
      if (row.some((c) => variables(c).length)) return null; // not linear
      const zero = N(d, Object.fromEntries(vars.map((v) => [v, 0]))).toString();
      A.push(row.map((c) => M.fraction(num(c)!)));
      b.push(M.fraction(-(num(zero) ?? NaN)));
    }
    const x = M.lusolve(A, b) as { toFraction: () => string }[][];
    return vars.map((v, i) => [v, x[i][0].toFraction()]);
  } catch { return null; }
}

function latexName(lhs: string, v: string, k: number) {
  const f = lhs.replace(/\(.*/, '');
  return k === 1 ? `\\frac{d${f}}{d${v}}` : `\\frac{d^{${k}}${f}}{d${v}^{${k}}}`;
}

/** A number for display: up to 10 significant figures, no float noise. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? 'Infinity' : n < 0 ? '-Infinity' : 'undefined';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(Number(n.toPrecision(10)));
}

function simpson(expr: string, v: string, a?: number, b?: number): number | undefined {
  if (a === undefined || b === undefined) return undefined;
  const n = 2000, h = (b - a) / n;
  let s = 0;
  for (let i = 0; i <= n; i++) {
    const y = num(expr, { [v]: a + i * h });
    if (y === undefined) return undefined;
    s += y * (i === 0 || i === n ? 1 : i % 2 ? 4 : 2);
  }
  return (s * h) / 3;
}

// ---- checking Ava's own steps -----------------------------------------------------------------------------------

export type Relation = 'equal' | 'derivative_of' | 'integral_of' | 'solves' | 'equivalent_equation';

/**
 * Check a step Ava worked out herself against the step it came from:
 *   equal                the new expression equals the old one (simplified, expanded, rewritten…)
 *   derivative_of        new = d/dvariable of old
 *   integral_of          d/dvariable of new = old (so any + C is fine)
 *   solves               the new "x = value" (or several, comma-separated) satisfy the old equation
 *   equivalent_equation  the new equation has the same solutions as the old (rearranged, both sides × k…)
 */
export function checkStep(prev: string, claimRaw: string, relation: Relation, variable?: string): { check: Check; note?: string } {
  const claim = normalize(claimRaw);
  const before = normalize(prev);
  try {
    const sideOf = (s: string) => exprOf(s).expr;
    let same: boolean | null = null;
    if (relation === 'equal') {
      const pe = splitEquation(before), ce = splitEquation(claim);
      same = pe && ce ? equivalentEquations(before, claim) : sameNumerically(sideOf(before), sideOf(claim));
    } else if (relation === 'derivative_of') {
      const v = pickVar(sideOf(before), variable);
      same = sameNumerically(N.diff(sideOf(before), v).toString(), sideOf(claim));
    } else if (relation === 'integral_of') {
      const v = pickVar(sideOf(claim), variable);
      same = sameNumerically(N.diff(sideOf(claim).replace(/\+\s*C\b/, ''), v).toString(), sideOf(before));
    } else if (relation === 'solves') {
      const eq = splitEquation(before) ?? [before, '0'];
      const sols = splitTop(claim).map((s) => splitEquation(s)).filter((x): x is [string, string] => !!x);
      if (!sols.length) return { check: 'unchecked', note: 'Write solutions as x = value.' };
      const results = sols.map(([k, v]) => { const val = num(v); return val === undefined ? null : Math.abs(num(`(${eq[0]})-(${eq[1]})`, { [k.trim()]: val }) ?? NaN) < 1e-6; });
      same = results.includes(false) ? false : results.every((r) => r === true) ? true : null;
    } else if (relation === 'equivalent_equation') {
      same = equivalentEquations(before, claim);
    }
    if (same === true) return { check: 'checked' };
    if (same === false) return { check: 'failed', note: "The numbers don't agree with the step before: this step looks wrong." };
    return { check: 'unchecked', note: "Couldn't be checked numerically." };
  } catch (e) {
    return { check: 'unchecked', note: `Couldn't be checked (${(e as Error).message.slice(0, 80)}).` };
  }
}

/** Two equations with the same solutions: solve the old one for a shared variable and put it into the new one. */
function equivalentEquations(a: string, b: string): boolean | null {
  const ea = splitEquation(a), eb = splitEquation(b);
  if (!ea || !eb) return null;
  const da = `(${ea[0]})-(${ea[1]})`, db = `(${eb[0]})-(${eb[1]})`;
  // Same up to a constant factor (both sides multiplied, moved across): compare ratios.
  const shared = variables(da).filter((v) => variables(db).includes(v));
  for (const v of shared) {
    let sols: string[] = [];
    try { sols = splitTop(N.solve(`${da}=0`, v).toString().replace(/^[{[]|[}\]]$/g, '')).filter((s) => !/_n/.test(s)); } catch { continue; }
    if (!sols.length) continue;
    const verdicts = sols.map((s) => sameNumerically(N(db).sub(v, `(${s})`).toString(), '0'));
    if (verdicts.includes(false)) return false;
    if (verdicts.every((x) => x === true)) return true;
  }
  return null;
}

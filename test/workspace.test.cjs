// 1.6 Workspace: the maths engine (exact steps and checks of Ava's own steps) and the tools Claude uses, on a page
// saved like the window shows it.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-ws-'));
const opened = [];
const load = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { app: { getPath: () => dir, getVersion: () => '0.0.0', on() {} } };
  if (/workspaceWindow$/.test(req)) return { openWorkspace: (id) => opened.push(id) };
  return load.call(this, req, ...rest);
};
const E = require('../dist/main/mathEngine.js');
const W = require('../dist/main/workspaces.js');
const { makeWorkspaceTools } = require('../dist/main/workspaceTools.js');
const tools = Object.fromEntries(makeWorkspaceTools().map((t) => [t.name, t]));
const run = (name, input) => tools[name].run(input);

// ---- the engine ------------------------------------------------------------------------------------------------
const op = (o, input, a) => E.runOp(o, input, a);
assert.equal(op('derivative', 'y = x^2*sin(x)').input, '2*x*sin(x)+x^2*cos(x)');
assert.match(op('derivative', 'y = x^2*sin(x)').latex, /\\frac\{dy\}\{dx\}/);
assert.equal(op('derivative', 'x^4', { order: 2 }).input, '12*x^2');
assert.equal(op('integral', 'x*e^x').check, 'exact');
assert.ok(!/\bi\b/.test(op('integral', '1/(x^2-1)').input), 'real answers, not complex ones');
assert.equal(op('definite_integral', 'x^2', { from: '0', to: '3' }).input, '9');
assert.equal(op('definite_integral', 'e^(-x^2)', { from: '0', to: '1' }).value, '0.7468241328');
assert.equal(op('solve', 'x^2 - 5x + 6 = 0').input, 'x = 3, x = 2');
assert.equal(op('solve', 'v = u + a*t', { variable: 't' }).check, 'exact');
assert.equal(op('solve_system', 'x+y+z=6; 2x-y+z=3; x+2y-z=2').input, 'x = 1, y = 2, z = 3');
assert.equal(op('solve_system', '2x + y = 3; x + 3y = 5').input, 'x = 4/5, y = 7/5');
assert.equal(op('substitute', 'v = u + a*t', { values: { u: 3, a: 9.81, t: 2 } }).input, 'v=22.62');
assert.equal(op('evaluate', '3x^2+2', { values: { x: 4 } }).input, '50');
assert.equal(op('limit', '(x^2-1)/(x-1)', { to: '1' }).input, '2');
assert.equal(op('limit', '1/x', { to: '0' }).input, 'does not exist');
assert.equal(op('limit', '(1+1/x)^x', { to: 'infinity' }).input, 'e');
assert.equal(op('taylor', 'sin(x)', { order: 5 }).input, 'x+(-1/6)*x^3+(1/120)*x^5');
assert.equal(op('factor', 'x^3-6x^2+11x-6').input, '(-3+x)*(-2+x)*(-1+x)');
assert.equal(op('determinant', 'matrix([a,b],[c,d])').input, 'a*d-b*c');
assert.equal(op('inverse', 'matrix([1,2],[3,4])').input, 'matrix([-2, 1], [3/2, -1/2])');
assert.equal(op('multiply', 'matrix([1,2],[3,4])', { with: 'matrix([5],[6])' }).input, 'matrix([17], [39])');
assert.equal(op('eigenvalues', 'matrix([2,1],[1,2])').input, 'lambda = 3, lambda = 1');
assert.equal(op('convert_units', '5 kg * 9.81 m/s^2', { unit: 'N' }).input, '49.05 N');
assert.match(op('statistics', '[2, 4, 4, 4, 5, 5, 7, 9]').input, /mean = 5, median = 4.5/);
assert.throws(() => op('determinant', 'x^2'), /needs a matrix/);
assert.equal(E.normalize('ln(x)·x² + √x'), 'log(x)*x^2 + sqrt(x)');
assert.equal(E.prettyTex('2 \\cdot x \\cdot \\sin\\left(x\\right)'), '2 x \\sin\\left(x\\right)');
assert.equal(E.prettyTex('2 \\cdot 3'), '2 \\cdot 3', 'numbers keep their ×');
// Ava's own steps
const ck = (p, c, r) => E.checkStep(p, c, r).check;
assert.equal(ck('(x+1)^2', 'x^2+2x+1', 'equal'), 'checked');
assert.equal(ck('(x+1)^2', 'x^2+x+1', 'equal'), 'failed');
assert.equal(ck('x*cos(x)', 'x*sin(x)+cos(x) + C', 'integral_of'), 'checked');
assert.equal(ck('x*cos(x)', 'x*sin(x)-cos(x)', 'integral_of'), 'failed');
assert.equal(ck('x^3*e^x', '3x^2*e^x + x^3*e^x', 'derivative_of'), 'checked');
assert.equal(ck('x^2-5x+6=0', 'x = 2, x = 3', 'solves'), 'checked');
assert.equal(ck('x^2-5x+6=0', 'x = 1', 'solves'), 'failed');
assert.equal(ck('v = u + a*t', 't = (v-u)/a', 'equivalent_equation'), 'checked');
assert.equal(ck('v = u + a*t', 't = (v+u)/a', 'equivalent_equation'), 'failed');

// ---- the tools, as Claude uses them ---------------------------------------------------------------------------------
let r = run('workspace_put', { expression: 'y = x^2*sin(x)', label: 'Question', why: 'The function we are asked about.' });
assert.match(r.text, /Added s1 · Question: y = x\^2\*sin\(x\) \[given\]/);
assert.ok(opened.length >= 1, 'the Workspace opens');
r = run('workspace_do', { op: 'derivative', why: 'Product rule.' });
assert.match(r.text, /s2 · d\/dx: 2\*x\*sin\(x\)\+x\^2\*cos\(x\) \[✓ exact\]/);
r = run('workspace_put', { expression: 'x^2*cos(x) + 2x*sin(x)', after: 's1', relation: 'derivative_of', label: 'By hand' });
assert.match(r.text, /✓ checked/);
r = run('workspace_put', { expression: 'x^2*cos(x)', after: 's1', relation: 'derivative_of', label: 'Wrong' });
assert.match(r.text, /✗ looks wrong/);
assert.match(r.text, /look again/);
r = run('workspace_do', { op: 'substitute', step: 's2', values: { x: 'pi' } });
assert.match(r.text, /s5 · Put in x = pi/);
r = run('workspace_graph', { plot: ['s1', 's2'], x: [-6, 6], tangent: { of: 's1', at: 1 } });
let w = W.currentWorkspace();
assert.equal(w.graph.plots.length, 2);
assert.equal(w.graph.plots[0].expr, 'x^2*sin(x)', 'y = f(x) plots f(x)');
assert.equal(w.graph.tangent.plot, w.graph.plots[0].id, 'the tangent reuses the plot');
assert.deepEqual(w.graph.x, [-6, 6]);
r = run('workspace_graph', { plot: ['a*x^2 + b'], area: { of: 'a*x^2 + b', from: 0, to: 2 } });
w = W.currentWorkspace();
assert.deepEqual(w.sliders.map((s) => s.name).sort(), ['a', 'b'], 'letters get sliders');
assert.ok(w.graph.area && w.graph.plots.some((p) => p.id === w.graph.area.plot));
r = run('workspace_graph', { plot: ['matrix([1,2],[3,4])'] });
assert.match(r.text, /Couldn't plot/);
r = run('workspace_view', { action: 'read' });
assert.match(r.text, /s3 \(from s1\) · By hand/);
assert.match(r.text, /Sliders: .*a = 1/);
// branching: s3 and s4 both came from s1
w = W.currentWorkspace();
assert.equal(w.steps.filter((s) => s.parent === 's1').length, 3);
// matrices and systems on a new page
run('workspace_view', { action: 'new', title: 'Linear algebra' });
run('workspace_put', { expression: 'matrix([2,1],[1,2])', label: 'A' });
assert.match(run('workspace_do', { op: 'eigenvalues' }).text, /lambda = 3, lambda = 1 \[✓ exact\]/);
assert.match(run('workspace_do', { op: 'solve_system', equations: ['x+y+z=6', '2x-y+z=3', 'x+2y-z=2'] }).text, /x = 1, y = 2, z = 3/);
assert.match(run('workspace_do', { op: 'determinant', step: 's99' }).isError ? 'err' : '', /err/);
assert.equal(W.listWorkspaces().length, 2);
assert.match(run('workspace_view', { action: 'switch', title: 'x^2' }).text, /s1 · Question/);
// removing a step removes what came from it
const before = W.currentWorkspace().steps.length;
run('workspace_view', { action: 'remove_step', step: 's2' });
assert.equal(W.currentWorkspace().steps.length, before - 2, 's2 and the substitution from it');
assert.ok(!W.currentWorkspace().graph.plots.some((p) => p.step === 's2'), 'its plot goes too');
// a bad expression is explained
assert.match(run('workspace_put', { expression: 'x^^^2' }).text, /couldn't read|Added/);
console.log('workspace ok');

// Checks that whatever Claude sends to show_visuals comes out safe and size-limited.
const assert = require('node:assert');
const { checkVisuals } = require('../dist/main/visuals.js');

let r = checkVisuals({ visuals: [{ kind: 'mindmap', center: 'Coffee', branches: [{ text: 'Beans', items: ['Arabica', 'Robusta'] }, { text: 'Brew', tone: 'teal' }] }] });
assert.equal(r.visuals.length, 1); assert.equal(r.visuals[0].branches[1].tone, 'teal');

r = checkVisuals({ visuals: [{ kind: 'mindmap', center: 'x', branches: [{ text: 'only one' }] }] });
assert.equal(r.visuals.length, 0); assert.match(r.problems[0], /2\+ branches/);

r = checkVisuals({ visuals: [{ kind: 'flow', nodes: [{ id: 'a', text: 'A' }, { id: 'a', text: 'dup' }, { id: 'b', text: 'B', shape: 'hexagon' }], links: [{ from: 'a', to: 'b' }, { from: 'a', to: 'zzz' }] }] });
assert.equal(r.visuals[0].nodes.length, 2, 'duplicate ids dropped'); assert.equal(r.visuals[0].nodes[1].shape, 'box', 'unknown shape → box'); assert.equal(r.visuals[0].links.length, 1, 'dangling link dropped');

r = checkVisuals({ visuals: [{ kind: 'chart', type: 'line', series: [{ points: [[3, 1], [1, 'x'], [2, 5], [1, 2]] }] }] });
assert.deepEqual(r.visuals[0].series[0].points, [[1, 2], [2, 5], [3, 1]], 'bad points dropped, sorted by x');

r = checkVisuals({ visuals: [{ kind: 'model', parts: [{ shape: 'sphere', at: [99, 0, 0], size: [-5, 1, 1], rot: [3, 0, 0], motion: { do: 'warp' } }] }] });
const p = r.visuals[0].parts[0];
assert.deepEqual(p.at, [10, 0, 0], 'position clamped'); assert.equal(p.size[0], 0.02); assert.equal(p.rot[0], 1); assert.equal(p.motion.do, 'spin');

r = checkVisuals({ visuals: Array.from({ length: 20 }, () => ({ kind: 'card', text: 'x'.repeat(9000) })) });
assert.equal(r.visuals.length, 6, 'at most 6 visuals'); assert.equal(r.visuals[0].text.length, 4000, 'text clipped');

r = checkVisuals({ visuals: [{ kind: 'table', columns: ['A', 'B'], rows: [['1'], ['2', '3', '4']] }] });
assert.deepEqual(r.visuals[0].rows, [['1', ''], ['2', '3']], 'rows fit the columns');

r = checkVisuals({ visuals: [{ kind: 'script', text: '<script>' }, null] });
assert.equal(r.visuals.length, 0); assert.equal(r.problems.length, 2);
assert.equal(checkVisuals('nonsense').visuals.length, 0);
console.log('visuals tests passed');

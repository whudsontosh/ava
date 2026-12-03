// Run: npm test (after npm run build). Checks the Ctrl+Shift tap rules without a keyboard.
const assert = require('node:assert');
const { TapDetector, CTRL_SHIFT } = require('../dist/main/tap.js');
const CTRL = 1, SHIFT = 4, ALT = 2;
function run(seq) { // seq: [mods, other, t]
  const d = new TapDetector(CTRL_SHIFT); let fired = 0;
  for (const [m, o, t] of seq) if (d.step(m, () => o, t)) fired++;
  return fired;
}
assert.equal(run([[CTRL, 0, 0], [CTRL | SHIFT, 0, 50], [SHIFT, 0, 120], [0, 0, 150]]), 1, 'clean tap fires');
assert.equal(run([[SHIFT, 0, 0], [CTRL | SHIFT, 0, 40], [0, 0, 90]]), 1, 'either order');
assert.equal(run([[CTRL, 0, 0], [CTRL | SHIFT, 0, 50], [0, 0, 700]]), 0, 'too slow');
assert.equal(run([[CTRL, 0, 0], [CTRL | SHIFT, 1, 50], [0, 0, 100]]), 0, 'Ctrl+Shift+T does not fire');
assert.equal(run([[CTRL, 0, 0], [CTRL | SHIFT | ALT, 0, 50], [0, 0, 100]]), 0, 'extra modifier spoils');
assert.equal(run([[CTRL, 0, 0], [0, 0, 100]]), 0, 'Ctrl alone does not fire');
assert.equal(run([[CTRL, 0, 0], [CTRL | SHIFT, 0, 30], [0, 0, 60], [CTRL, 0, 100], [CTRL | SHIFT, 0, 130], [0, 0, 160]]), 2, 'two taps');
console.log('tap tests passed');

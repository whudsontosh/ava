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

// Hold Ctrl+Alt to talk
const { HoldDetector, CTRL_ALT } = require('../dist/main/tap.js');
function hold(seq) { const d = new HoldDetector(CTRL_ALT, 350); const out = []; for (const [m, o, t] of seq) { const r = d.step(m, () => o, t); if (r) out.push(r); } return out.join(','); }
assert.equal(hold([[CTRL, 0, 0], [CTRL | ALT, 0, 10], [CTRL | ALT, 0, 400], [CTRL | ALT, 0, 900], [0, 0, 950]]), 'start,stop', 'hold then release');
assert.equal(hold([[CTRL | ALT, 0, 0], [CTRL | ALT, 1, 100], [0, 0, 200]]), '', 'Ctrl+Alt+S quickly: nothing');
assert.equal(hold([[CTRL | ALT, 0, 0], [CTRL | ALT, 0, 400], [CTRL | ALT, 1, 500], [0, 0, 600]]), 'start,cancel', 'held, then a key: cancel');
assert.equal(hold([[CTRL | ALT, 0, 0], [CTRL | ALT | SHIFT, 0, 400], [0, 0, 500]]), '', 'extra modifier never starts');
assert.equal(hold([[CTRL | ALT, 0, 0], [CTRL | ALT, 0, 400], [ALT, 0, 500], [CTRL | ALT, 0, 600], [CTRL | ALT, 0, 1100], [0, 0, 1200]]), 'start,stop', 'must let go fully before the next hold');
console.log('hold tests passed');

// Finding words on screen in OCR results.
const assert = require('node:assert');
const { findText, pickText, describeText } = require('../dist/main/textfind.js');
const line = (text, x, y) => {
  let cx = x;
  const words = text.split(' ').map((t) => { const r = [cx, y, t.length * 8, 14]; cx += t.length * 8 + 6; return { t, r }; });
  return { text, rect: [x, y, cx - x - 6, 14], words };
};
const ocr = { area: [0, 0, 1000, 800], lines: [
  line('File Edit View Help', 10, 10),
  line('Save as...', 10, 60),
  line('Save', 300, 700),
  line('Export to PDF', 10, 120),
  line('Sett1ngs and privacy', 10, 200),
] };
const s = findText(ocr, 'save');
assert.equal(s[0].text, 'Save', 'the exact line beats a longer one');
assert.equal(s.length, 2);
const p = pickText(ocr, 'Save', 2);
assert.equal(p.hit.text, 'Save', 'second match is the word in "Save as..."'); assert.equal(p.x, 10 + 16);
const e = findText(ocr, 'export to pdf')[0];
assert.equal(e.score, 100);
assert.ok(findText(ocr, 'Settings')[0], 'one OCR slip tolerated in a long word');
const v = findText(ocr, 'view')[0];
assert.deepEqual(v.rect, [10 + 4 * 8 + 6 + 4 * 8 + 6, 10, 32, 14], 'only the matching word, not the whole menu bar');
assert.ok(findText(ocr, 'Expo')[0], 'prefix of the last word');
const miss = pickText(ocr, 'Delete account');
assert.equal(typeof miss, 'string'); assert.match(miss, /Text there: File Edit View Help/);
assert.match(pickText(ocr, 'Save', 5), /only 2 time/);
assert.match(describeText(ocr), /T2 "Save as\.\.\." @10,60/);
const { mapOcrLines } = require('../dist/main/textfind.js');
const mapped = mapOcrLines([{ text: 'Export PDF', words: [{ t: 'Export', r: [20, 40, 120, 30] }, { t: 'PDF', r: [160, 40, 60, 30] }] }, { text: '', words: [] }], 1000, 500, 2);
assert.equal(mapped.length, 1, 'empty lines dropped');
assert.deepEqual(mapped[0].words[0].r, [1010, 520, 60, 15], 'picture enlarged 2x at 1000,500 → real pixels');
assert.deepEqual(mapped[0].rect, [1010, 520, 100, 15]);
assert.equal(pickText({ area: [0, 0, 1, 1], lines: mapped }, 'pdf').x, 1095);
console.log('text finding: ok');

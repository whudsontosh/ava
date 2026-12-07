// Finding words on screen: match what Claude (or a workflow) asks for against the lines Windows' OCR read.
// Pure functions, so they're tested without Windows.

export type Rect = [number, number, number, number];
export interface OcrWord { t: string; r: Rect }
export interface OcrLine { text: string; rect: Rect; words: OcrWord[] }
export interface OcrResult { area: Rect; lines: OcrLine[]; language?: string; window?: unknown }

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[“”"'’`]/g, '').replace(/\s+/g, ' ').trim();
const union = (rs: Rect[]): Rect => {
  const x0 = Math.min(...rs.map((r) => r[0])), y0 = Math.min(...rs.map((r) => r[1]));
  const x1 = Math.max(...rs.map((r) => r[0] + r[2])), y1 = Math.max(...rs.map((r) => r[1] + r[3]));
  return [x0, y0, x1 - x0, y1 - y0];
};

/** Edit distance, for OCR slips like "Sett1ngs". */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export interface TextHit { text: string; rect: Rect; score: number }

/**
 * Every place the text appears, best first: whole line, then the words inside a line, then near-misses.
 * The rectangle covers just the matching words, so "Save" in "Save as…" clicks the right part.
 */
export function findText(ocr: OcrResult, query: string): TextHit[] {
  const q = norm(query);
  if (!q) return [];
  const qWords = q.split(' ');
  const hits: TextHit[] = [];
  for (const line of ocr.lines) {
    const words = line.words.map((w) => norm(w.t));
    if (norm(line.text) === q) { hits.push({ text: line.text, rect: line.rect, score: 100 }); continue; }
    // A run of words matching the query's words (last query word may be a prefix: "Sav" finds "Save").
    let found = false;
    for (let i = 0; i + qWords.length <= words.length; i++) {
      let exact = true, ok = true;
      for (let j = 0; j < qWords.length; j++) {
        const w = words[i + j].replace(/[.,:;!?…)(\]\[]+$/g, '').replace(/^[(\[]+/, ''), qw = qWords[j];
        if (w === qw) continue;
        exact = false;
        if (j === qWords.length - 1 && w.startsWith(qw) && qw.length >= 3) continue;
        if (qw.length >= 5 && distance(w, qw) <= 1) continue;
        ok = false; break;
      }
      if (ok) {
        const rect = union(line.words.slice(i, i + qWords.length).map((w) => w.r));
        hits.push({ text: line.words.slice(i, i + qWords.length).map((w) => w.t).join(' '), rect, score: exact ? (words.length === qWords.length ? 95 : 80) : 60 });
        found = true;
      }
    }
    if (!found && q.length >= 4 && norm(line.text).includes(q)) hits.push({ text: line.text, rect: line.rect, score: 40 });
  }
  return hits.sort((a, b) => b.score - a.score || a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
}

/** The nth (1-based) best match's centre, or a message saying what was seen instead. */
export function pickText(ocr: OcrResult, query: string, nth = 1): { x: number; y: number; hit: TextHit } | string {
  const hits = findText(ocr, query);
  const h = hits[Math.max(0, Math.min(hits.length - 1, Math.round(nth) - 1))];
  if (!h) {
    const seen = ocr.lines.slice(0, 25).map((l) => l.text).join(' | ');
    return `Couldn't find "${query}" on screen.${seen ? ` Text there: ${seen.slice(0, 600)}` : ' No readable text there.'}`;
  }
  if (nth > hits.length) return `"${query}" appears only ${hits.length} time(s).`;
  return { x: Math.round(h.rect[0] + h.rect[2] / 2), y: Math.round(h.rect[1] + h.rect[3] / 2), hit: h };
}

/** OCR lines for Claude, numbered, with where they are (screen pixels). */
export function describeText(ocr: OcrResult, max = 200): string {
  if (!ocr.lines.length) return '(no readable text)';
  return ocr.lines.slice(0, max).map((l, i) => `T${i + 1} "${l.text}" @${l.rect[0]},${l.rect[1]}`).join('\n') + (ocr.lines.length > max ? `\n… ${ocr.lines.length - max} more lines` : '');
}

/** OCR words from an enlarged picture (scale k) of a screen area at ox, oy → lines in real screen pixels. */
export function mapOcrLines(raw: { text: string; words: { t: string; r: Rect }[] }[], ox: number, oy: number, k: number): OcrLine[] {
  const out: OcrLine[] = [];
  for (const ln of raw) {
    const words: OcrWord[] = (ln.words ?? []).map((w) => ({
      t: w.t,
      r: [Math.round(ox + w.r[0] / k), Math.round(oy + w.r[1] / k), Math.max(1, Math.round(w.r[2] / k)), Math.max(1, Math.round(w.r[3] / k))] as Rect,
    }));
    if (!words.length) continue;
    out.push({ text: ln.text, rect: union(words.map((w) => w.r)), words });
  }
  return out;
}

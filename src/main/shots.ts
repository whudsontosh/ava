// Screenshot sizing for Claude.
export const SHOT_EDGE = 1568;
/** The Claude API shrinks images over ~1.15 megapixels (or 1568 px on the long edge) before Claude sees them, and
 *  then the x, y it picks no longer match our picture: clicks land up and to the left. So screenshots are sized to
 *  fit both limits here, and the picture Claude sees is exactly the one we map back from. */
const SHOT_PIXELS = 1_100_000;
export function fitScale(w: number, h: number, edge = SHOT_EDGE): number {
  if (!w || !h) return 1;
  return Math.min(1, edge / Math.max(w, h), Math.sqrt(SHOT_PIXELS / (w * h)));
}

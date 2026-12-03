// "Tap Ctrl+Shift" detection: press both, let go within TAP_MS, with no other key, modifier or mouse button in
// between. Holding them for a normal shortcut (Ctrl+Shift+T, Ctrl+Shift+click) never counts. Same idea as Roamies'
// src-tauri/src/tap.rs, polled ~60 times a second.
import { ALT, CTRL, modsDown, otherInputDown, SHIFT, WIN } from './win32';

export const TAP_MS = 600;
export const CTRL_SHIFT = CTRL | SHIFT;

type State = { kind: 'idle' } | { kind: 'pressing'; since: number; full: boolean } | { kind: 'spoiled' };

export class TapDetector {
  private s: State = { kind: 'idle' };
  constructor(private chord: number) {}

  /** One poll. `mods`: modifiers held now. Returns true once, when the last key of a clean tap comes up. */
  step(mods: number, other: () => boolean, now: number): boolean {
    if (mods === 0) {
      const fired = this.s.kind === 'pressing' && this.s.full && now - this.s.since <= TAP_MS;
      this.s = { kind: 'idle' };
      return fired;
    }
    if (this.s.kind === 'spoiled') return false;
    const since = this.s.kind === 'pressing' ? this.s.since : now;
    const full = this.s.kind === 'pressing' ? this.s.full : false;
    const extraMod = (mods & ~this.chord & (CTRL | ALT | SHIFT | WIN)) !== 0;
    if (extraMod || now - since > TAP_MS || other()) this.s = { kind: 'spoiled' };
    else this.s = { kind: 'pressing', since, full: full || mods === this.chord };
    return false;
  }
}

/** Start polling; calls onTap for each clean tap. Returns a stop function. */
export function watchTap(chord: number, onTap: () => void, everyMs = 16): () => void {
  const det = new TapDetector(chord);
  const t = setInterval(() => {
    try {
      if (det.step(modsDown(), otherInputDown, Date.now())) onTap();
    } catch (e) {
      console.error('[ghostline] tap poll failed:', e);
    }
  }, everyMs);
  return () => clearInterval(t);
}

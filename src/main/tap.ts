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

export const CTRL_ALT = CTRL | ALT;
export const HOLD_MS = 350;

/**
 * "Hold Ctrl+Alt to talk", like Roamies: holding exactly Ctrl+Alt for HOLD_MS starts listening, letting go stops.
 * Pressing another key while holding (Ctrl+Alt+S, Ctrl+Alt+Space…) means it was a shortcut: listening is cancelled.
 */
export class HoldDetector {
  private s: { kind: 'idle' } | { kind: 'arming'; since: number } | { kind: 'holding' } | { kind: 'wait' } = { kind: 'idle' };
  constructor(private chord: number, private holdMs = HOLD_MS) {}

  step(mods: number, other: () => boolean, now: number): 'start' | 'stop' | 'cancel' | null {
    switch (this.s.kind) {
      case 'idle':
        if (mods === this.chord && !other()) this.s = { kind: 'arming', since: now };
        return null;
      case 'arming':
        if (mods !== this.chord || other()) { this.s = mods ? { kind: 'wait' } : { kind: 'idle' }; return null; }
        if (now - this.s.since >= this.holdMs) { this.s = { kind: 'holding' }; return 'start'; }
        return null;
      case 'holding':
        if (other() || (mods & ~this.chord) !== 0) { this.s = { kind: 'wait' }; return 'cancel'; }
        if (mods !== this.chord) { this.s = mods ? { kind: 'wait' } : { kind: 'idle' }; return 'stop'; }
        return null;
      case 'wait': // until every modifier is up again
        if (!mods) this.s = { kind: 'idle' };
        return null;
    }
  }
}

export interface KeyHandlers {
  tap?: () => void;
  holdStart?: () => void;
  holdStop?: () => void;
  holdCancel?: () => void;
}

/** One keyboard poll (~60/s) for both the Ctrl+Shift tap and the Ctrl+Alt hold. Returns a stop function. */
export function watchKeys(h: KeyHandlers, everyMs = 16): () => void {
  const tap = new TapDetector(CTRL_SHIFT);
  const hold = new HoldDetector(CTRL_ALT);
  const t = setInterval(() => {
    try {
      const mods = modsDown();
      if (!mods && !hasActive()) return;
      let other: boolean | undefined;
      const otherOnce = () => (other ??= otherInputDown());
      if (h.tap && tap.step(mods, otherOnce, Date.now())) h.tap();
      if (h.holdStart) {
        const r = hold.step(mods, otherOnce, Date.now());
        if (r === 'start') h.holdStart();
        else if (r === 'stop') h.holdStop?.();
        else if (r === 'cancel') h.holdCancel?.();
      }
      active = mods !== 0;
    } catch (e) {
      console.error('[ghostline] key poll failed:', e);
    }
  }, everyMs);
  return () => clearInterval(t);
}
// Skip work while nothing is held (but run one more beat after the last key goes up, to finish a tap or hold).
let active = false;
const hasActive = () => active;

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

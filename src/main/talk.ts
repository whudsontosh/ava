// A spoken conversation, started by "Hey Ava" (wake.ts), from Home, or from the tray:
//   Gemini Live (if a Gemini key is saved): you talk, it may ask a quick question back, then it hands the whole
//   request to Claude. Without a key, or if Gemini can't be reached: Windows' own speech recognition hears the
//   question (until you pause) and it goes straight to Claude.
// Either way Claude's answer appears at the cursor like any other. Esc cancels. How long it waits through pauses,
// for you to start, and in total comes from Settings → Voice → "Wait through pauses" (PATIENCE below); whatever was
// said by the end goes to Claude.
import { globalShortcut } from 'electron';
import fs from 'node:fs';
import type { OverlayEvent } from '../shared/api';
import { chunks, readWav, stripWake, toPcm16 } from './audio';
import { classifyClose, closeText, geminiKey, LiveSession, liveModels, type LiveAction, type SocketMaker } from './gemini';
import { log } from './log';
import { getSettings } from './settings';
import { pauseWake, resumeWake, type WakeEvent } from './wake';

export interface TalkDeps {
  /** Show the listening card at the cursor (and take the screenshot if SCREEN is on). */
  open(): Promise<void>;
  event(e: OverlayEvent): void;
  companion(state: 'listening' | 'thinking' | 'talking' | 'idle'): void;
  transcribe(wav: Buffer): Promise<{ text: string; error?: string }>;
  /** For tests: how sockets are made. */
  socket?: SocketMaker;
}

interface Talk {
  mode: 'live' | 'local';
  live: LiveSession | null;
  key: string;
  /** Microphone audio so far, replayed if the first model fails and the next one is tried. */
  sent: Buffer[];
  youAll: string;
  youTurn: string;
  avaTurn: string;
  last: 'you' | 'ava' | null;
  heard: boolean;
  timers: NodeJS.Timeout[];
  idle: NodeJS.Timeout | null;
  ended: boolean;
}

let deps: TalkDeps | null = null;
let cur: Talk | null = null;
let last: { model: string; error: string; at: number } = { model: '', error: '', at: 0 };

export const talking = () => !!cur;
/** The last Gemini session: which model answered, or why none did (Settings and the self-test show it). */
export const lastGemini = () => last;
export function setupTalk(d: TalkDeps) { deps = d; }

/**
 * How patient a conversation is (Settings → Voice → "Wait through pauses"):
 *   pause      silence that counts as "finished" (Gemini's turn detection; Windows speech's recording)
 *   noSpeech   how long to wait for you to start, once it's listening
 *   idle       how long it stays open after the last thing either side said
 *   max        the longest a conversation can run (talkMaxSeconds raises it)
 * Exported for tests.
 */
export const PATIENCE = {
  short: { pause: 800, localPause: 1300, noSpeech: 8000, idle: 9000, max: 30 },
  normal: { pause: 1600, localPause: 2200, noSpeech: 14000, idle: 16000, max: 60 },
  long: { pause: 2800, localPause: 3500, noSpeech: 20000, idle: 25000, max: 90 },
} as const;
export const patience = () => PATIENCE[getSettings().talkPatience] ?? PATIENCE.normal;
const MAX_SENT = 200; // ~20 s of 100 ms chunks

/** Start a conversation. `first` is the wake word event (its audio holds anything said right after "Hey Ava"). */
export async function startTalk(first?: WakeEvent): Promise<void> {
  const firstAudio = first?.audio ? readFirst(first.audio) : null;
  if (!deps || cur) return;
  const t: Talk = { mode: 'local', live: null, key: '', sent: [], youAll: '', youTurn: '', avaTurn: '', last: null, heard: false, timers: [], idle: null, ended: false };
  cur = t;
  pauseWake();
  try { globalShortcut.register('Escape', () => finish(t, null, '')); } catch { /* another app has Esc */ }
  const p = patience();
  const maxS = Math.max(p.max, Math.min(180, getSettings().talkMaxSeconds || 0));
  t.timers.push(setTimeout(() => finish(t, t.youAll ? stripWake(t.youAll) : null, t.youAll ? undefined : "Didn't hear a question."), maxS * 1000));
  await deps.open();
  if (t.ended) return;
  const key = getSettings().geminiVoice ? await geminiKey() : null;
  if (key) {
    t.mode = 'live';
    t.key = key;
    deps.event({ type: 'talk', state: 'start', mode: 'live', pauseMs: p.localPause, noSpeechMs: p.noSpeech, maxMs: maxS * 1000 });
    deps.companion('listening');
    if (firstAudio) t.sent.push(...chunks(toPcm16(firstAudio.pcm)));
    connect(t, 0);
    // Connecting can take a few seconds: this is only a backstop; the real wait starts when Gemini is ready.
    bump(t, p.noSpeech + 8000);
  } else {
    await local(t, firstAudio);
  }
}

function readFirst(file: string): { pcm: NonNullable<ReturnType<typeof readWav>>; wav: Buffer } | null {
  try {
    const wav = fs.readFileSync(file);
    const pcm = readWav(wav);
    return pcm ? { pcm, wav } : null;
  } catch { return null; }
  finally { try { fs.rmSync(file, { force: true }); } catch { /* in use */ } }
}

/** Without Gemini: the question said right after "Hey Ava" goes straight to Claude; otherwise listen until a pause. */
async function local(t: Talk, firstAudio: { wav: Buffer } | null, note?: string) {
  t.mode = 'local';
  if (firstAudio) {
    const r = await deps!.transcribe(firstAudio.wav);
    const q = stripWake(r.text);
    if (q.split(/\s+/).filter(Boolean).length >= 2) return finish(t, q);
  }
  if (t.ended) return;
  const p = patience();
  deps!.event({ type: 'talk', state: 'start', mode: 'local', note, pauseMs: p.localPause, noSpeechMs: p.noSpeech, maxMs: Math.max(p.max, Math.min(180, getSettings().talkMaxSeconds || 0)) * 1000 });
  deps!.companion('listening');
}

function connect(t: Talk, i: number) {
  const models = liveModels();
  const model = models[i];
  const s = new LiveSession(model, t.key, {
    action: (a) => { if (!t.ended && t.live === s) onAction(t, a); },
    closed: (code, reason, beforeReady) => {
      if (t.ended || t.live !== s) return;
      const why = closeText(code, reason);
      log('gemini live closed:', model, code, reason.slice(0, 200));
      last = { model, error: why, at: Date.now() };
      if (beforeReady && classifyClose(code, reason).tryNext && i + 1 < models.length) return connect(t, i + 1);
      if (beforeReady) {
        // Gemini isn't available: carry on with Windows' speech recognition for this conversation.
        t.live = null;
        void local(t, null, `Gemini: ${why} Using Windows speech instead.`);
        return;
      }
      finish(t, t.youAll ? stripWake(t.youAll) : null, t.youAll ? undefined : 'Gemini hung up before hearing a question.');
    },
  }, deps!.socket, patience().pause);
  t.live = s;
  for (const c of t.sent) s.audio(c);
}

function onAction(t: Talk, a: LiveAction) {
  const d = deps!;
  switch (a.kind) {
    case 'ready':
      last = { model: t.live!.model, error: '', at: Date.now() };
      // Now it's really listening: give them the full wait to start (unless they already have).
      if (!t.heard) bump(t, patience().noSpeech);
      break;
    case 'you':
      if (t.last !== 'you') t.youTurn = '';
      t.last = 'you';
      t.youTurn += a.text; t.youAll += a.text; t.heard = true;
      d.event({ type: 'talk', state: 'line', who: 'you', text: stripWake(t.youTurn) || t.youTurn.trim() });
      bump(t);
      break;
    case 'ava':
      if (t.last !== 'ava') t.avaTurn = '';
      t.last = 'ava';
      t.avaTurn += a.text;
      d.event({ type: 'talk', state: 'line', who: 'ava', text: t.avaTurn.trim() });
      bump(t);
      break;
    case 'audio':
      d.event({ type: 'talk', state: 'audio', data: a.data });
      d.companion('talking');
      bump(t);
      break;
    case 'interrupted':
      d.event({ type: 'talk', state: 'hush' });
      d.companion('listening');
      break;
    case 'turnDone':
      d.companion('listening');
      break;
    case 'request':
      finish(t, a.text || stripWake(t.youAll) || null);
      break;
    case 'cancel':
      finish(t, null, '');
      break;
    case 'goAway':
      break;
  }
}

/** Nothing heard for a while: before any speech, give up; after some, send what was said. */
function bump(t: Talk, ms: number = patience().idle) {
  if (t.idle) clearTimeout(t.idle);
  t.idle = setTimeout(() => finish(t, t.youAll ? stripWake(t.youAll) : null, t.youAll ? undefined : "Didn't hear a question."), ms);
}

/** Microphone audio from the overlay (16 kHz 16-bit mono, ~100 ms at a time). */
export function talkAudio(pcm: Buffer) {
  const t = cur;
  if (!t || t.ended || t.mode !== 'live' || !pcm.length) return;
  if (!t.live?.isReady && t.sent.length < MAX_SENT) t.sent.push(pcm);
  t.live?.audio(pcm);
}

/** The overlay stopped listening: on its own in Windows speech mode (the recording went to be transcribed), or
 *  because the cards were cleared (then a live conversation ends too). */
export function talkLocalDone() {
  const t = cur;
  if (!t) return;
  if (t.mode === 'local') end(t);
  else finish(t, null, '');
}

/** End the conversation: hand `text` to Claude (through the overlay, like a typed question), or show `error`. */
function finish(t: Talk, text: string | null, error?: string) {
  if (t.ended) return;
  const d = deps!;
  end(t);
  const q = text?.trim() ?? '';
  d.event({ type: 'talk', state: 'end', text: q || undefined, error: q ? undefined : error });
  d.companion(q ? 'thinking' : 'idle');
}

function end(t: Talk) {
  if (t.ended) return;
  t.ended = true;
  for (const x of t.timers) clearTimeout(x);
  if (t.idle) clearTimeout(t.idle);
  t.live?.close();
  t.live = null;
  try { globalShortcut.unregister('Escape'); } catch { /* not registered */ }
  if (cur === t) cur = null;
  resumeWake();
}

/** Stop any conversation (quitting, or the wake word switched off mid-conversation). */
export function stopTalk() { if (cur) finish(cur, null, ''); }

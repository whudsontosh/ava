// Spoken back-and-forth through Gemini Live (Google's real-time voice API), then the request goes to Claude.
// Gemini only listens and talks: it may ask a quick question if something is unclear, and when it knows what you
// want it calls ask_claude with the whole request in one self-contained message. Claude does the work (calendar,
// email, apps, screen, web) and the answer shows on screen as usual.
// The Gemini API key is stored like Ava's other secrets (Windows DPAPI). One WebSocket per conversation, opened
// when the wake word is heard and closed as soon as the request is handed over (conversations last seconds).
// Protocol: https://ai.google.dev/api/live (BidiGenerateContent: setup → setupComplete; realtimeInput.audio as
// 16 kHz 16-bit PCM; audio back as 24 kHz 16-bit PCM in serverContent.modelTurn; toolCall → functionCalls).
import { deleteSecret, getSecret, saveSecret } from './secrets';
import { getSettings } from './settings';

export const LIVE_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
/** Tried in order: a model that's gone, or out of free quota, falls through to the next. */
export const DEFAULT_MODELS = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview'];
export const liveModels = () => {
  const own = (getSettings().geminiModels ?? []).filter((m) => typeof m === 'string' && /^[a-z0-9.\-]{3,80}$/.test(m));
  return own.length ? own : DEFAULT_MODELS;
};

// ---- the key ----------------------------------------------------------------------------------------------------
const envKey = () => process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || null;
export async function geminiKey(): Promise<string | null> { return envKey() ?? (await getSecret('gemini')); }
export async function geminiKeyStatus(): Promise<'env' | 'store' | 'none'> { return envKey() ? 'env' : (await getSecret('gemini')) ? 'store' : 'none'; }
export const looksLikeKey = (k: string) => /^[A-Za-z0-9_\-.]{30,120}$/.test(k);
export async function saveGeminiKey(key: string): Promise<{ ok: boolean; error?: string }> {
  const k = key.trim();
  if (!looksLikeKey(k)) return { ok: false, error: "That doesn't look like a Gemini API key (from aistudio.google.com → Get API key)." };
  if (!(await saveSecret('gemini', k))) return { ok: false, error: "Encryption isn't available, so the key can't be saved safely. Set GEMINI_API_KEY instead." };
  return { ok: true };
}
export const clearGeminiKey = () => deleteSecret('gemini');

// ---- what Gemini is told --------------------------------------------------------------------------------------
export function voiceInstructions(): string {
  return [
    `You are the voice of Ava, a desktop assistant on the user's ${process.platform === 'darwin' ? 'Mac' : 'Windows PC'}.` + " You only listen and pass requests on. Another assistant, Claude, does all the work: it has the user's calendar, email, apps, screen, files, reminders and the web, and shows its answer on screen.",
    'The user woke you by saying "Hey Ava" (the recording may start with it; ignore it). Let them finish: people pause to think, mid-sentence or between thoughts. When they have finished saying what they want, call ask_claude with their request as one complete, self-contained message: keep their wording, include every detail they gave, and spell out what "it", "that" or "there" refer to. Do not speak before calling it.',
    'If what you heard sounds unfinished (it stops mid-sentence, or ends with "and", "um", "so", "then", or a list that is still going), do not call ask_claude and do not speak: stay silent and keep listening for the rest.',
    'Never answer the request yourself, never guess facts, and never say you can\'t do something: Claude can. Only if the request is genuinely unclear or cut off, ask one very short question out loud, then call ask_claude once they answer.',
    'If they say never mind, cancel, or that they were not talking to you, call cancel.',
    'Keep anything you say to a few words, in the language they speak.',
  ].join('\n');
}

const TOOLS = [{
  functionDeclarations: [
    {
      name: 'ask_claude',
      description: "Hand the user's request to Claude, who does it and shows the answer on screen. Call once, when the user has finished saying what they want.",
      behavior: 'BLOCKING',
      parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: "The user's full request in their words, self-contained (include details from the whole conversation)." } }, required: ['request'] },
    },
    { name: 'cancel', description: 'The user changed their mind or was not talking to Ava.', behavior: 'BLOCKING' },
  ],
}];

/** The first message on the socket. */
export function buildSetup(model: string, system = voiceInstructions(), silenceMs = 1600) {
  return {
    setup: {
      model: model.startsWith('models/') ? model : `models/${model}`,
      generationConfig: { responseModalities: ['AUDIO'] },
      systemInstruction: { parts: [{ text: system }] },
      tools: TOOLS,
      // How much silence ends your turn. Short pauses to think shouldn't (Settings → Voice → Wait through pauses).
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: Math.round(silenceMs), prefixPaddingMs: 300 } },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}

export const audioMessage = (pcm16k: Buffer) => ({ realtimeInput: { audio: { data: pcm16k.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });

// ---- what comes back ------------------------------------------------------------------------------------------
export type LiveAction =
  | { kind: 'ready' }
  | { kind: 'audio'; data: string }
  | { kind: 'you'; text: string }
  | { kind: 'ava'; text: string }
  | { kind: 'interrupted' }
  | { kind: 'turnDone' }
  | { kind: 'request'; text: string }
  | { kind: 'cancel' }
  | { kind: 'goAway' };

/** One server message → what it means for Ava. Exported for tests. */
export function parseServer(raw: string): LiveAction[] {
  let m: Record<string, any>;
  try { m = JSON.parse(raw); } catch { return []; }
  const out: LiveAction[] = [];
  if (m.setupComplete) out.push({ kind: 'ready' });
  const sc = m.serverContent;
  if (sc) {
    if (sc.inputTranscription?.text) out.push({ kind: 'you', text: String(sc.inputTranscription.text) });
    for (const p of sc.modelTurn?.parts ?? []) {
      if (p?.inlineData?.data && String(p.inlineData.mimeType ?? 'audio/pcm').startsWith('audio/')) out.push({ kind: 'audio', data: String(p.inlineData.data) });
    }
    if (sc.outputTranscription?.text) out.push({ kind: 'ava', text: String(sc.outputTranscription.text) });
    if (sc.interrupted) out.push({ kind: 'interrupted' });
    if (sc.turnComplete) out.push({ kind: 'turnDone' });
  }
  for (const fc of m.toolCall?.functionCalls ?? []) {
    if (fc?.name === 'ask_claude') out.push({ kind: 'request', text: String(fc.args?.request ?? '').trim() });
    else if (fc?.name === 'cancel') out.push({ kind: 'cancel' });
  }
  if (m.goAway) out.push({ kind: 'goAway' });
  return out;
}

/** Why a socket closed, in terms of what to do next. Exported for tests. */
export function classifyClose(code: number, reason: string) {
  const r = (reason || '').toLowerCase();
  const badKey = /api key|api_key|permission|unauthenticated|invalid.*key/.test(r) && !/quota/.test(r);
  const quota = /quota|exhausted|rate limit|billing/.test(r) || code === 1011 && /resource/.test(r);
  const badModel = /not found|not supported|unsupported|is not available|unknown model|deprecated|shut ?down/.test(r);
  return { badKey, quota, badModel, tryNext: !badKey };
}

/** Plain words for a failure (Settings' TEST and the log). */
export function closeText(code: number, reason: string): string {
  const c = classifyClose(code, reason);
  if (c.badKey) return "Google didn't accept the key. Check it at aistudio.google.com → API keys.";
  if (c.quota) return 'Out of free Gemini quota for now (or this model needs billing turned on).';
  if (c.badModel) return 'That Gemini model is not available.';
  return reason ? `Gemini closed the connection: ${reason.slice(0, 160)}` : `Couldn't reach Gemini (code ${code}).`;
}

// ---- the session ----------------------------------------------------------------------------------------------
export interface SocketLike {
  binaryType: string;
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SocketMaker = (url: string) => SocketLike;
const realSocket: SocketMaker = (url) => new (globalThis as unknown as { WebSocket: new (u: string) => SocketLike }).WebSocket(url);

export interface LiveHandlers {
  action(a: LiveAction): void;
  /** The socket closed (beforeReady: setup never finished, so another model may work). */
  closed(code: number, reason: string, beforeReady: boolean): void;
}

export class LiveSession {
  private ws: SocketLike;
  private ready = false;
  private done = false;
  private queue: string[] = [];

  constructor(readonly model: string, key: string, private h: LiveHandlers, make: SocketMaker = realSocket, private silenceMs = 1600) {
    this.ws = make(`${LIVE_URL}?key=${encodeURIComponent(key)}`);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => this.ws.send(JSON.stringify(buildSetup(model, voiceInstructions(), this.silenceMs)));
    this.ws.onmessage = (ev) => {
      const text = typeof ev.data === 'string' ? ev.data
        : ev.data instanceof ArrayBuffer ? Buffer.from(ev.data).toString('utf8')
        : ArrayBuffer.isView(ev.data) ? Buffer.from(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength).toString('utf8') : '';
      for (const a of parseServer(text)) {
        if (a.kind === 'ready') { this.ready = true; for (const q of this.queue) this.ws.send(q); this.queue = []; }
        if (!this.done) this.h.action(a);
      }
    };
    this.ws.onerror = () => { /* the close event follows with the details */ };
    this.ws.onclose = (ev) => {
      const first = !this.done;
      this.done = true;
      if (first) this.h.closed(ev.code, ev.reason, !this.ready);
    };
  }

  get isReady() { return this.ready; }

  /** Microphone audio (16 kHz 16-bit mono). Held until the session is set up (a few seconds at most). */
  audio(pcm: Buffer) {
    if (this.done || !pcm.length) return;
    const msg = JSON.stringify(audioMessage(pcm));
    if (this.ready) this.ws.send(msg);
    else if (this.queue.length < 150) this.queue.push(msg);
  }

  close() {
    if (this.done) return;
    this.done = true;
    try { this.ws.close(1000, 'done'); } catch { /* already closed */ }
  }
}

/** Settings' TEST: can this key open a session (and with which model)? */
export async function testGemini(key: string, make: SocketMaker = realSocket): Promise<{ ok: boolean; model?: string; error?: string }> {
  let last = '';
  for (const model of liveModels()) {
    const r = await new Promise<{ ok: boolean; code: number; reason: string }>((resolve) => {
      let settled = false;
      const s = new LiveSession(model, key, {
        action: (a) => { if (a.kind === 'ready' && !settled) { settled = true; s.close(); resolve({ ok: true, code: 1000, reason: '' }); } },
        closed: (code, reason) => { if (!settled) { settled = true; resolve({ ok: false, code, reason }); } },
      }, make);
      setTimeout(() => { if (!settled) { settled = true; s.close(); resolve({ ok: false, code: 0, reason: 'timed out' }); } }, 12_000);
    });
    if (r.ok) return { ok: true, model };
    last = closeText(r.code, r.reason);
    if (!classifyClose(r.code, r.reason).tryNext) break;
  }
  return { ok: false, error: last };
}

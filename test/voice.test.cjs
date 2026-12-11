// 1.1 voice: WAV handling, the Gemini Live protocol (with a fake socket), the wake word listener's messages, and a
// whole conversation from "Hey Ava" to the request Claude gets.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-voice-'));
const shortcuts = new Set();
const load = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron'
    ? {
      app: { getPath: () => dir, getVersion: () => '0.0.0', on: () => {} },
      safeStorage: { isAsyncEncryptionAvailable: async () => false },
      globalShortcut: { register: (k) => { shortcuts.add(k); return true; }, unregister: (k) => { shortcuts.delete(k); } },
      nativeImage: {},
    }
    : load.call(this, req, ...rest);
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
// Windows timers tick every ~16 ms, so wait for things to happen instead of a fixed time.
const waitFor = async (cond, what, ms = 3000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error('timed out waiting for ' + what); await tick(5); } };

(async () => {
  // ---- audio ----------------------------------------------------------------------------------------------------
  const audio = require('../dist/main/audio.js');
  const wav = (rate, bits, channels, frames, f) => {
    const bytes = bits / 8, size = frames * channels * bytes;
    const b = Buffer.alloc(44 + size);
    b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * channels * bytes, 28);
    b.writeUInt16LE(channels * bytes, 32); b.writeUInt16LE(bits, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
    for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
      const v = f(i, c), o = 44 + (i * channels + c) * bytes;
      if (bits === 16) b.writeInt16LE(Math.round(v * 32767), o); else b.writeUInt8(Math.round(v * 127 + 128), o);
    }
    return b;
  };
  const w1 = audio.readWav(wav(16000, 16, 1, 1600, (i) => Math.sin(i / 10) * 0.5));
  assert.equal(w1.rate, 16000); assert.equal(w1.samples.length, 1600);
  assert.ok(Math.abs(w1.samples[10] - Math.sin(1) * 0.5) < 0.001);
  const w2 = audio.readWav(wav(22050, 16, 2, 2205, (i, c) => (c ? 0.5 : -0.5)));
  assert.ok(Math.abs(w2.samples[5]) < 0.001, 'stereo is averaged to mono');
  const p16 = audio.toPcm16(audio.readWav(wav(22050, 16, 1, 22050, () => 0.25)));
  assert.equal(p16.length, 16000 * 2, '1 s at 22.05 kHz → 16000 samples');
  assert.ok(Math.abs(p16.readInt16LE(200) / 32767 - 0.25) < 0.001);
  assert.ok(audio.readWav(wav(8000, 8, 1, 800, () => 0.5)).samples[3] > 0.45, '8-bit works');
  assert.equal(audio.readWav(Buffer.from('not a wav at all, not even close........................')), null);
  assert.deepEqual(audio.chunks(Buffer.alloc(16000 * 2 / 10 * 3 + 10), 100).map((c) => c.length), [3200, 3200, 3200, 10]);
  assert.equal(audio.stripWake("Hey Ava, what's on today?"), "what's on today?");
  assert.equal(audio.stripWake('ok ava remind me at 5'), 'remind me at 5');
  assert.equal(audio.stripWake('Ava. Open Spotify'), 'Open Spotify');
  assert.equal(audio.stripWake('Tell Ava hi'), 'Tell Ava hi', 'only at the start');
  assert.equal(audio.stripWake('hey ava'), '');
  assert.equal(audio.stripWake('Avalanche news'), 'Avalanche news');

  // ---- Gemini Live protocol -------------------------------------------------------------------------------------
  const g = require('../dist/main/gemini.js');
  const setup = g.buildSetup('gemini-3.8-live').setup;
  assert.equal(setup.model, 'models/gemini-3.8-live');
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.ok(setup.inputAudioTranscription && setup.outputAudioTranscription);
  assert.ok(!('thinkingConfig' in setup.generationConfig), '3.8 Live rejects thinking settings');
  const fns = setup.tools[0].functionDeclarations.map((f) => f.name);
  assert.deepEqual(fns, ['ask_claude', 'cancel']);
  assert.ok(setup.systemInstruction.parts[0].text.includes('ask_claude'));
  assert.equal(g.buildSetup('models/x').setup.model, 'models/x');
  // Pauses: Gemini waits through normal thinking pauses (Settings → Voice → Wait through pauses).
  assert.equal(setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 1600);
  assert.equal(g.buildSetup('x', 'sys', 2800).setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 2800);
  assert.match(g.voiceInstructions(), /Let them finish/);
  const { PATIENCE } = require('../dist/main/talk.js');
  for (const k of ['short', 'normal', 'long']) assert.ok(PATIENCE[k].pause > 0 && PATIENCE[k].idle > PATIENCE[k].pause && PATIENCE[k].max >= 30, k);
  assert.ok(PATIENCE.normal.pause > 700 && PATIENCE.normal.idle > 9000, 'more patient than before 1.5.1');
  const am = g.audioMessage(Buffer.from([1, 2, 3, 4]));
  assert.equal(am.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  assert.equal(am.realtimeInput.audio.data, 'AQIDBA==');

  assert.deepEqual(g.parseServer('{"setupComplete":{}}'), [{ kind: 'ready' }]);
  assert.deepEqual(g.parseServer(JSON.stringify({ serverContent: { inputTranscription: { text: 'what is' } } })), [{ kind: 'you', text: 'what is' }]);
  assert.deepEqual(g.parseServer(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] }, outputTranscription: { text: 'Which day?' } } })),
    [{ kind: 'audio', data: 'AAAA' }, { kind: 'ava', text: 'Which day?' }]);
  assert.deepEqual(g.parseServer(JSON.stringify({ serverContent: { interrupted: true, turnComplete: true } })), [{ kind: 'interrupted' }, { kind: 'turnDone' }]);
  assert.deepEqual(g.parseServer(JSON.stringify({ toolCall: { functionCalls: [{ id: '1', name: 'ask_claude', args: { request: ' What is on my calendar tomorrow? ' } }] } })),
    [{ kind: 'request', text: 'What is on my calendar tomorrow?' }]);
  assert.deepEqual(g.parseServer(JSON.stringify({ toolCall: { functionCalls: [{ id: '2', name: 'cancel' }] } })), [{ kind: 'cancel' }]);
  assert.deepEqual(g.parseServer('garbage'), []);
  assert.equal(g.classifyClose(1007, 'API key not valid. Please pass a valid API key.').badKey, true);
  assert.equal(g.classifyClose(1007, 'API key not valid').tryNext, false, "a bad key won't work with another model");
  assert.equal(g.classifyClose(1011, 'You exceeded your current quota, please check your plan and billing details.').quota, true);
  assert.equal(g.classifyClose(1008, 'models/gemini-3.1-flash-live-preview is not found for API version v1beta').badModel, true);
  assert.equal(g.classifyClose(1008, 'models/x is not found').tryNext, true);
  assert.ok(g.closeText(1011, 'Resource has been exhausted (e.g. check quota).').includes('quota'));
  assert.equal(g.looksLikeKey('AIzaSyD-abcdefghijklmnopqrstuvwxyz12345'), true);
  assert.equal(g.looksLikeKey('hello'), false);
  assert.deepEqual(g.liveModels(), g.DEFAULT_MODELS);
  assert.equal(g.DEFAULT_MODELS[0], 'gemini-3.8-live');

  // A fake Gemini: records what's sent; `server` decides what happens.
  const sockets = [];
  const fake = (server) => (url) => {
    const s = { url, binaryType: '', readyState: 0, sent: [], closed: null, onopen: null, onmessage: null, onclose: null, onerror: null };
    s.send = (d) => { s.sent.push(JSON.parse(d)); server(s, JSON.parse(d)); };
    s.close = (code, reason) => { if (s.closed) return; s.closed = { code, reason }; setTimeout(() => s.onclose?.({ code: code ?? 1000, reason: reason ?? '' }), 0); };
    s.reply = (obj, binary) => setTimeout(() => s.onmessage?.({ data: binary ? new TextEncoder().encode(JSON.stringify(obj)).buffer : JSON.stringify(obj) }), 0);
    s.drop = (code, reason) => { s.closed = { code, reason }; setTimeout(() => s.onclose?.({ code, reason }), 0); };
    sockets.push(s);
    setTimeout(() => s.onopen?.({}), 0);
    return s;
  };
  // Model 1 is gone; model 2 answers (with binary frames, like the real server).
  const twoModels = fake((s, msg) => {
    if (!msg.setup) return;
    if (msg.setup.model.endsWith('gemini-3.8-live')) s.drop(1008, 'models/gemini-3.8-live is not found for API version v1beta');
    else s.reply({ setupComplete: {} }, true);
  });
  const t1 = await g.testGemini('AIzaSyD-abcdefghijklmnopqrstuvwxyz12345', twoModels);
  assert.deepEqual(t1, { ok: true, model: 'gemini-3.1-flash-live-preview' });
  assert.ok(sockets[0].url.includes('key=AIzaSyD-'), 'the key goes in the URL, as the Live API expects');
  const badKey = fake((s) => s.drop(1007, 'API key not valid. Please pass a valid API key.'));
  const t2 = await g.testGemini('AIzaSyD-abcdefghijklmnopqrstuvwxyz12345', badKey);
  assert.equal(t2.ok, false); assert.ok(t2.error.includes('key'));

  // Audio sent before setup is held, then sent in order.
  sockets.length = 0;
  const got = [];
  const sess = new g.LiveSession('m', 'k', { action: (a) => got.push(a), closed: () => {} }, fake((s, msg) => { if (msg.setup) s.reply({ setupComplete: {} }); }));
  sess.audio(Buffer.from([1, 0])); sess.audio(Buffer.from([2, 0]));
  await waitFor(() => sess.isReady && sockets[0].sent.length >= 3, 'setup');
  const sent = sockets[0].sent;
  assert.ok(sent[0].setup, 'setup goes first');
  assert.deepEqual(sent.slice(1).map((m) => m.realtimeInput.audio.data), ['AQA=', 'AgA=']);
  assert.equal(sess.isReady, true);
  sess.audio(Buffer.from([3, 0]));
  assert.equal(sent.at(-1).realtimeInput.audio.data, 'AwA=');
  sess.close(); sess.audio(Buffer.from([4, 0]));
  assert.equal(sent.at(-1).realtimeInput.audio.data, 'AwA=', 'nothing after close');

  // ---- wake word listener messages ------------------------------------------------------------------------------
  const wake = require('../dist/main/wake.js');
  assert.deepEqual(wake.handleLine('{"event":"wake","confidence":0.9,"text":"hey ava","audio":""}', Date.now() + 10_000), { confidence: 0.9, text: 'hey ava', audio: '' });
  assert.equal(wake.handleLine('{"event":"error","error":"NO_MIC"}'), null);
  assert.equal(wake.wakeState().state, 'no-mic');
  assert.equal(wake.handleLine('not json'), null);
  wake.pauseWake();
  assert.equal(wake.handleLine('{"event":"wake","confidence":0.9,"text":"hey ava","audio":""}', Date.now() + 10_000), null, 'paused: no wake');
  wake.resumeWake(5000);
  assert.equal(wake.handleLine('{"event":"wake","confidence":0.9,"text":"hey ava","audio":""}'), null, 'just after a conversation: no wake');
  assert.ok(wake.handleLine('{"event":"wake","confidence":0.9,"text":"hey ava","audio":""}', Date.now() + 6000));
  assert.deepEqual(wake.THRESHOLDS, { low: 0.85, normal: 0.75, high: 0.62 });

  // ---- a whole conversation -------------------------------------------------------------------------------------
  const talk = require('../dist/main/talk.js');
  const events = [];
  let opened = 0;
  let server = () => {};
  sockets.length = 0;
  talk.setupTalk({
    open: async () => { opened++; },
    event: (e) => events.push(e),
    companion: () => {},
    transcribe: async () => ({ text: 'Hey Ava what time is it in Tokyo' }),
    socket: fake((s, msg) => server(s, msg)),
  });
  process.env.GEMINI_API_KEY = 'AIzaSyD-abcdefghijklmnopqrstuvwxyz12345';

  // Gemini hears the question, asks nothing, hands it over.
  server = (s, msg) => {
    if (msg.setup) return s.reply({ setupComplete: {} });
    if (msg.realtimeInput && s.sent.filter((m) => m.realtimeInput).length === 3) {
      s.reply({ serverContent: { inputTranscription: { text: 'Hey Ava, what is on my calendar' } } });
      s.reply({ serverContent: { inputTranscription: { text: ' tomorrow?' } } });
      s.reply({ toolCall: { functionCalls: [{ id: 'a', name: 'ask_claude', args: { request: 'What is on my calendar tomorrow?' } }] } });
    }
  };
  // The wake word's own recording ("Hey Ava, …" in one breath) goes first.
  const firstWav = path.join(dir, 'first.wav');
  fs.writeFileSync(firstWav, wav(16000, 16, 1, 3200, (i) => Math.sin(i / 7) * 0.3));
  await talk.startTalk({ confidence: 0.9, text: 'hey ava ...', audio: firstWav });
  assert.equal(opened, 1);
  assert.equal(talk.talking(), true);
  assert.ok(shortcuts.has('Escape'), 'Esc cancels while talking');
  assert.ok(!fs.existsSync(firstWav), 'the recording is deleted once read');
  assert.deepEqual(events[0], { type: 'talk', state: 'start', mode: 'live', pauseMs: 2200, noSpeechMs: 14000, maxMs: 60000 });
  talk.talkAudio(Buffer.alloc(3200));
  await waitFor(() => events.some((e) => e.state === 'end'), 'the hand-over');
  const s1 = sockets[0];
  assert.equal(s1.sent.filter((m) => m.realtimeInput).length, 3, 'two pieces of the wake recording, then the microphone');
  const end = events.find((e) => e.state === 'end');
  assert.deepEqual(end, { type: 'talk', state: 'end', text: 'What is on my calendar tomorrow?', error: undefined });
  assert.ok(events.some((e) => e.state === 'line' && e.who === 'you' && e.text === 'what is on my calendar tomorrow?'), 'the transcript shows without "Hey Ava"');
  assert.ok(s1.closed, 'the socket is closed after the hand-over');
  assert.equal(talk.talking(), false);
  assert.ok(!shortcuts.has('Escape'), 'Esc is given back');
  assert.equal(talk.lastGemini().model, 'gemini-3.8-live');

  // Gemini can't be reached with either model: Windows speech takes over for that conversation.
  events.length = 0; sockets.length = 0;
  server = (s, msg) => { if (msg.setup) s.drop(1011, 'You exceeded your current quota, please check your plan and billing details.'); };
  await talk.startTalk();
  await waitFor(() => events.some((e) => e.state === 'start' && e.mode === 'local'), 'Windows speech taking over');
  assert.equal(sockets.length, 2, 'both models tried');
  const local = events.filter((e) => e.state === 'start');
  assert.equal(local.at(-1).mode, 'local');
  assert.ok(local.at(-1).note.includes('quota'));
  assert.equal(talk.talking(), true);
  talk.talkLocalDone();
  assert.equal(talk.talking(), false, 'the overlay finished recording: the conversation is over');
  assert.ok(talk.lastGemini().error.includes('quota'));

  // No key: Windows speech; a question said with "Hey Ava" goes straight to Claude.
  delete process.env.GEMINI_API_KEY;
  events.length = 0;
  fs.writeFileSync(firstWav, wav(16000, 16, 1, 3200, () => 0));
  await talk.startTalk({ confidence: 0.9, text: 'hey ava ...', audio: firstWav });
  assert.deepEqual(events, [{ type: 'talk', state: 'end', text: 'what time is it in Tokyo', error: undefined }]);
  assert.equal(talk.talking(), false);

  // Cancel ("never mind").
  process.env.GEMINI_API_KEY = 'AIzaSyD-abcdefghijklmnopqrstuvwxyz12345';
  events.length = 0;
  server = (s, msg) => { if (msg.setup) { s.reply({ setupComplete: {} }); s.reply({ toolCall: { functionCalls: [{ id: 'c', name: 'cancel' }] } }); } };
  await talk.startTalk();
  await waitFor(() => events.at(-1)?.state === 'end', 'cancel');
  assert.deepEqual(events.at(-1), { type: 'talk', state: 'end', text: undefined, error: '' });
  assert.equal(talk.talking(), false);

  // Hung up mid-conversation after the question was heard: what was said still goes to Claude.
  events.length = 0;
  server = (s, msg) => {
    if (msg.setup) {
      s.reply({ setupComplete: {} });
      s.reply({ serverContent: { inputTranscription: { text: 'Hey Ava, turn on dark mode' } } });
      setTimeout(() => s.drop(1011, 'Internal error'), 5);
    }
  };
  await talk.startTalk();
  await waitFor(() => events.at(-1)?.state === 'end', 'the hang-up');
  assert.equal(events.at(-1).text, 'turn on dark mode');

  console.log('voice: ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

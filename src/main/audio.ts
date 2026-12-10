// Small audio helpers for voice: read a WAV (e.g. the "Hey Ava, …" utterance the wake word listener saved) and turn
// it into what Gemini Live takes: 16 kHz, 16-bit, mono PCM.

export interface Pcm { rate: number; samples: Float32Array }

/** Parse a PCM WAV (8/16/32-bit integer or 32-bit float, any channels). Returns mono samples in -1..1. */
export function readWav(buf: Buffer): Pcm | null {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let p = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    const body = p + 8;
    if (id === 'fmt ' && size >= 16) {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
      if (fmt.format === 0xfffe && size >= 26) fmt.format = buf.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE
    } else if (id === 'data' && fmt) {
      const end = Math.min(buf.length, body + size);
      const bytes = fmt.bits / 8;
      const ch = Math.max(1, fmt.channels);
      if (![1, 3].includes(fmt.format) || ![8, 16, 32].includes(fmt.bits) || !fmt.rate) return null;
      const frames = Math.floor((end - body) / (bytes * ch));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < ch; c++) {
          const o = body + (i * ch + c) * bytes;
          s += fmt.bits === 8 ? (buf.readUInt8(o) - 128) / 128
            : fmt.bits === 16 ? buf.readInt16LE(o) / 32768
            : fmt.format === 3 ? buf.readFloatLE(o) : buf.readInt32LE(o) / 2147483648;
        }
        out[i] = s / ch;
      }
      return { rate: fmt.rate, samples: out };
    }
    p = body + size + (size & 1);
  }
  return null;
}

/** Resample (linear) to `rate` and convert to 16-bit little-endian PCM. */
export function toPcm16(pcm: Pcm, rate = 16000): Buffer {
  const ratio = pcm.rate / rate;
  const n = Math.floor(pcm.samples.length / ratio);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const a = Math.floor(x);
    const b = Math.min(pcm.samples.length - 1, a + 1);
    const t = x - a;
    const v = Math.max(-1, Math.min(1, pcm.samples[a] * (1 - t) + pcm.samples[b] * t));
    out.writeInt16LE(Math.round(v < 0 ? v * 32768 : v * 32767), i * 2);
  }
  return out;
}

/** Split PCM into chunks of `ms` (Gemini prefers a steady stream of small pieces). */
export function chunks(pcm16: Buffer, ms = 100, rate = 16000): Buffer[] {
  const size = Math.max(2, Math.round(rate * ms / 1000) * 2);
  const out: Buffer[] = [];
  for (let i = 0; i < pcm16.length; i += size) out.push(pcm16.subarray(i, i + size));
  return out;
}

/** "Hey Ava, what's on today" → "what's on today" (the wake phrase isn't part of the question). */
export function stripWake(text: string): string {
  return text.replace(/^\s*(?:(?:hey|hi|okay|ok|hello)[\s,]+)?ava\b[\s,.!?:;-]*/i, '').trim();
}

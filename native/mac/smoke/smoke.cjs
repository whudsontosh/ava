// Smoke test for Ava's macOS helpers on a CI Mac (no Accessibility or Screen Recording permission there, so it checks
// the helpers start, answer and fail politely, and that OCR really reads text).
//   node native/mac/smoke/smoke.cjs <dir-with-helpers> <test.png>
const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const dir = process.argv[2], png = process.argv[3];
let failed = 0;
const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); console.log(`${c ? '::notice::' : '::error::'}mac helper smoke: ${m}`.slice(0, 900)); if (!c) failed++; };

async function hands() {
  const p = spawn(path.join(dir, 'ava-hands'), [], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = ''; const waits = new Map(); let ready;
  const readyP = new Promise((r) => { ready = r; });
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const m = JSON.parse(line);
      if (m.id === 0) ready(m); else waits.get(m.id)?.(m);
    }
  });
  let err = ''; p.stderr.on('data', (d) => { err += d; });
  let n = 1;
  const call = (cmd, args = {}) => new Promise((resolve) => {
    const id = n++; const t = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 20000);
    waits.set(id, (m) => { clearTimeout(t); resolve(m); });
    p.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
  });
  const r = await Promise.race([readyP, new Promise((res) => setTimeout(() => res(null), 15000))]);
  ok(r && r.result === 'ready', `ava-hands starts (${err.trim().slice(0, 200)})`);
  const ping = await call('ping'); ok(ping.ok && ping.result === 'pong', 'ava-hands ping');
  const sc = await call('screen'); ok(sc.ok && Array.isArray(sc.result.monitor) && sc.result.monitor[2] > 0, `ava-hands screen ${JSON.stringify(sc.result ?? sc.error)}`);
  const w = await call('windows'); ok(w.ok && Array.isArray(w.result), `ava-hands windows: ${w.ok ? w.result.length + ' windows' : w.error}`);
  const perm = await call('perm'); ok(perm.ok, `ava-hands perm ${JSON.stringify(perm.result)}`);
  const rd = await call('read', { window: 'front' });
  ok(rd.ok || /ACCESSIBILITY|No window/.test(rd.error ?? ''), `ava-hands read answers (${rd.ok ? rd.result.elements.length + ' controls' : rd.error.slice(0, 80)})`);
  const bad = await call('step', { window: '@screen', step: { do: 'type', text: 'x' } });
  ok(!bad.ok, 'ava-hands refuses typing on the whole screen');
  const sp = await call('speechcheck'); ok(sp.ok, `ava-hands speechcheck ${JSON.stringify(sp.result ?? sp.error)}`);
  p.stdin.end();
  await new Promise((r) => p.on('exit', r));
  ok(true, 'ava-hands exits when stdin closes');
}

function ocr() {
  const check = JSON.parse(execFileSync(path.join(dir, 'ava-ocr'), ['--check']).toString());
  ok(check.ok && check.language, `ava-ocr --check ${JSON.stringify(check)}`);
  const out = JSON.parse(execFileSync(path.join(dir, 'ava-ocr'), [png]).toString());
  const text = (out.lines ?? []).map((l) => l.text).join(' | ');
  ok(out.ok && /Hello Ava/i.test(text) && /12345/.test(text), `ava-ocr reads the test picture: ${text}`);
  const w = out.lines?.[0]?.words?.[0];
  ok(w && w.r[0] >= 20 && w.r[0] <= 80 && w.r[1] >= 30 && w.r[1] <= 120, `ava-ocr word box in pixels, top-left origin: ${JSON.stringify(w)}`);
}

function wake() {
  const out = execFileSync(path.join(dir, 'ava-wake'), ['--check']).toString().trim();
  const m = JSON.parse(out);
  ok(m.event === 'check', `ava-wake --check ${out}`);
}

(async () => {
  try { await hands(); } catch (e) { ok(false, `ava-hands: ${e.message}`); }
  try { ocr(); } catch (e) { ok(false, `ava-ocr: ${e.message}`); }
  try { wake(); } catch (e) { ok(false, `ava-wake: ${e.message}`); }
  process.exit(failed ? 1 : 0);
})();

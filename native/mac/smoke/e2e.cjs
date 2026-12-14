// End-to-end check of ava-hands on a real Mac desktop (GitHub's Mac runners allow Accessibility and Screen Recording):
// opens a TextEdit document, reads its controls (menu bar included), clicks, types, sets a value, reads it back
// through the Accessibility API and through OCR of a screenshot, and checks that Terminal is refused.
//   node native/mac/smoke/e2e.cjs <dir-with-helpers>
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = process.argv[2];
let failed = 0;
const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); console.log(`${c ? '::notice::' : '::error::'}mac e2e: ${m}`.slice(0, 900)); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const p = spawn(path.join(dir, 'ava-hands'), [], { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = ''; const waits = new Map(); let n = 1;
p.stdout.setEncoding('utf8');
p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waits.get(m.id)?.(m); } });
const call = (cmd, args = {}) => new Promise((resolve) => {
  const id = n++; const t = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 45000);
  waits.set(id, (m) => { clearTimeout(t); resolve(m); });
  p.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
});

(async () => {
  const doc = path.join(os.tmpdir(), 'ava-e2e.txt');
  fs.writeFileSync(doc, 'Start\n');
  execFileSync('open', ['-a', 'TextEdit', doc]);
  let win = null;
  for (let i = 0; i < 30 && !win; i++) {
    await sleep(1000);
    const w = await call('windows');
    win = w.ok ? w.result.find((x) => x.app === 'TextEdit') : null;
  }
  ok(!!win, `TextEdit window listed: ${JSON.stringify(win)}`);
  if (!win) return done();
  ok(/ava-e2e/.test(win.title), `title read (${win.title})`);

  let r = await call('read', { window: 'TextEdit' });
  ok(r.ok, `read TextEdit: ${r.ok ? r.result.elements.length + ' controls, ' + r.result.scanned + ' scanned' : r.error}`);
  if (!r.ok) return done();
  const els = r.result.elements;
  const edit = els.find((e) => e.role === 'Edit');
  const menus = els.filter((e) => e.role === 'MenuItem').map((e) => e.name);
  ok(!!edit, `text area found: ${JSON.stringify(edit)}`);
  ok(menus.includes('File') && menus.includes('Edit'), `menu bar read: ${menus.join(', ')}`);
  console.log(JSON.stringify(els.slice(0, 40)));

  let s = await call('step', { window: 'TextEdit', step: { do: 'click', id: edit.id } });
  ok(s.ok, `click the text area: ${s.result ?? s.error}`);
  s = await call('step', { window: 'TextEdit', step: { do: 'key', keys: 'cmd+a' } });
  ok(s.ok, `cmd+a: ${s.result ?? s.error}`);
  s = await call('step', { window: 'TextEdit', step: { do: 'type', text: 'Typed by Ava 42\nSecond line' } });
  ok(s.ok, `type: ${s.result ?? s.error}`);
  await sleep(500);
  r = await call('read', { window: 'TextEdit' });
  const v1 = r.ok ? (r.result.elements.find((e) => e.role === 'Edit')?.value ?? '') : '';
  ok(/Typed by Ava 42/.test(v1) && /Second line/.test(v1) && !/Start/.test(v1), `typed text is there: ${JSON.stringify(v1)}`);

  const edit2 = r.result.elements.find((e) => e.role === 'Edit');
  s = await call('step', { window: 'TextEdit', step: { do: 'set_value', id: edit2.id, text: 'Set by Ava HELLO' } });
  ok(s.ok, `set_value: ${s.result ?? s.error}`);
  await sleep(500);
  r = await call('read', { window: 'TextEdit' });
  const v2 = r.ok ? (r.result.elements.find((e) => e.role === 'Edit')?.value ?? '') : '';
  ok(/Set by Ava HELLO/.test(v2), `value set: ${JSON.stringify(v2)}`);

  // What's on screen, read back with a screenshot and OCR (the way Ava finds text to click).
  const w2 = (await call('whois', { window: 'TextEdit' })).result;
  const [x, y, w, h] = w2.rect;
  const png = path.join(os.tmpdir(), 'ava-e2e.png');
  execFileSync('/usr/sbin/screencapture', ['-x', '-t', 'png', '-R', `${x},${y},${w},${h}`, png]);
  const o = JSON.parse(execFileSync(path.join(dir, 'ava-ocr'), [png]).toString());
  const text = (o.lines ?? []).map((l) => l.text).join(' | ');
  ok(/Set by Ava HELLO/i.test(text), `OCR of the window shows it: ${text.slice(0, 300)}`);

  const at = await call('at', { x: x + Math.round(w / 2), y: y + Math.round(h / 2) });
  ok(at.ok && at.result.app === 'TextEdit', `window at a point: ${JSON.stringify(at.result ?? at.error)}`);

  s = await call('step', { window: 'TextEdit', step: { do: 'scroll', dir: 'down', amount: 2 } });
  ok(s.ok, `scroll: ${s.result ?? s.error}`);
  s = await call('step', { window: 'TextEdit', step: { do: 'drag', x: x + 60, y: y + 80, to_x: x + 160, to_y: y + 80 } });
  ok(s.ok, `drag (select text): ${s.result ?? s.error}`);
  const ct = await call('cursortest', { x: x + 30, y: y + 30 });
  ok(ct.ok && Math.abs(ct.result.got[0] - (x + 30)) <= 1 && Math.abs(ct.result.got[1] - (y + 30)) <= 1, `pointer lands where asked: ${JSON.stringify(ct.result)}`);

  // Off limits.
  execFileSync('open', ['-a', 'Terminal']);
  await sleep(3000);
  s = await call('step', { window: 'Terminal', step: { do: 'type', text: 'echo hi' } });
  ok(!s.ok && /doesn't control Terminal/.test(s.error ?? ''), `Terminal refused: ${s.error ?? s.result}`);
  r = await call('read', { window: 'Terminal' });
  ok(!r.ok, `Terminal not read: ${r.error ?? 'read!'}`);
  done();
})().catch((e) => { ok(false, e.stack); done(); });

function done() {
  try { execFileSync('pkill', ['-x', 'TextEdit']); } catch { /* fine */ }
  try { execFileSync('pkill', ['-x', 'Terminal']); } catch { /* fine */ }
  p.stdin.end();
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

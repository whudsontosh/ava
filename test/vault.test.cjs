// 1.5 Pi storage: addresses and codes, then (on Linux/macOS, with python3 and openssl) the real pi/ava_vault.py
// service: pairing with the certificate check, every operation through Ava's client and Claude's tools, the trash,
// and that a different server at the Pi's address is refused (the certificate is pinned).
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { Readable } = require('node:stream');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-vault-'));
const home = path.join(dir, 'home'); fs.mkdirSync(home);
const safeStorage = {
  isAsyncEncryptionAvailable: async () => true, isEncryptionAvailable: () => true,
  encryptStringAsync: async (s) => Buffer.from([...s].reverse().join('')),
  decryptStringAsync: async (b) => ({ result: [...b.toString()].reverse().join(''), shouldReEncrypt: false }),
};
const nativeImage = { createFromBuffer: (b) => ({ isEmpty: () => b.length < 10, getSize: () => ({ width: 4000, height: 3000 }), resize() { return this; }, toJPEG: () => Buffer.from('jpeg') }) };
const load = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron' ? { app: { getPath: (k) => (k === 'home' ? home : dir), getVersion: () => '0.0.0', on() {} }, safeStorage, nativeImage, shell: {} } : load.call(this, req, ...rest);
};

const V = require('../dist/main/vault.js');

// Addresses and codes
assert.equal(V.cleanAddress('192.168.1.50'), '192.168.1.50:47200');
assert.equal(V.cleanAddress(' https://Pi.local:47200/ '), 'pi.local:47200');
assert.equal(V.cleanAddress('pi:8443'), 'pi:8443');
assert.equal(V.cleanAddress('not an address'), null);
assert.equal(V.cleanAddress('pi:99999'), null);
assert.deepEqual(V.parseCode('k7qm-2xpa-9F3C1E'), { secret: 'K7QM2XPA', fp: '9f3c1e' });
assert.deepEqual(V.parseCode('K7QM2XPA9f3c1e'), { secret: 'K7QM2XPA', fp: '9f3c1e' });
assert.equal(V.parseCode('K7QM-2XPA'), null, 'the certificate check is required');
assert.equal(V.parseCode('K7QM-2XPA-zzzzzz'), null);
assert.equal(V.fmtBytes(1_500_000_000), '1.5 GB');

const python = process.env.PYTHON || 'python3';
const can = process.platform !== 'win32' && (() => { try { execFileSync(python, ['--version']); execFileSync('openssl', ['version']); return true; } catch { return false; } })();
if (!can) { console.log('vault ok (units only: no python3/openssl here)'); process.exit(0); }
// GitHub's Intel Mac runners don't let connections reach a Python server there (TCP times out even on 127.0.0.1);
// the live part runs on Linux and on the Apple silicon runner instead.
if (process.env.AVA_SKIP_VAULT_LIVE) { console.log('vault ok (units only: AVA_SKIP_VAULT_LIVE)'); process.exit(0); }

const SERVER = path.join(__dirname, '..', 'pi', 'ava_vault.py');
function startPi(name, port) {
  const d = path.join(dir, name); const root = path.join(d, 'files'); fs.mkdirSync(root, { recursive: true });
  const config = path.join(d, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ root, port, name }));
  const code = execFileSync(python, [SERVER, 'pair', '--config', config]).toString().match(/Code:\s+(\S+)/)[1];
  const p = spawn(python, [SERVER, 'serve', '--config', config], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (b) => { err = (err + b).slice(-3000); });
  p.on('exit', (c) => { if (c) console.error(`[vault test] ${name} service exited ${c}: ${err}`); });
  return { root, code, p, config, err: () => err };
}
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { try { const r = await fn(); if (r) return r; } catch { /* not yet */ } if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 150)); } };
const port = 47300 + Math.floor(Math.random() * 500);

(async () => {
  const pi = startPi('pi', port);
  const other = startPi('impostor', port + 1);
  try {
    fs.mkdirSync(path.join(pi.root, 'Taxes'));
    fs.writeFileSync(path.join(pi.root, 'Taxes', 'rrsp-2025.txt'), 'RRSP receipt 2025 amount 6500');
    fs.writeFileSync(path.join(pi.root, 'photo.jpg'), Buffer.alloc(2000, 1));
    // A device that connects and says nothing must not hold up the service.
    const idle = require('node:net').connect(port, '127.0.0.1'); idle.on('error', () => {});
    let tlsErr = '';
    await until(() => new Promise((r) => { const c = require('node:tls').connect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => { c.end(); r(true); }); c.on('error', (e) => { tlsErr = e.message; r(false); }); }), 30_000) // slow CI machines take a while to start Python
      .catch((e) => { throw new Error(`${e.message}; TLS: ${tlsErr}; the Pi service said: ${pi.err().slice(-800) || 'nothing'} (${execFileSync(python, ['--version']).toString().trim()}, ${execFileSync('openssl', ['version']).toString().trim()})`); });

    // Pairing: the certificate must match the code; codes work once.
    const wrongFp = pi.code.slice(0, 10) + (pi.code.endsWith('000000') ? '111111' : '000000');
    const bad = await V.pairVault(`127.0.0.1:${port}`, wrongFp, 'test');
    assert.equal(bad.ok, false); assert.match(bad.error, /certificate/);
    const other1 = await V.pairVault(`127.0.0.1:${port + 1}`, pi.code, 'test');
    assert.equal(other1.ok, false, "another Pi's certificate doesn't match this code");
    const good = await until(async () => { const r = await V.pairVault(`127.0.0.1:${port}`, pi.code, 'Ava on test'); if (!r.ok && /isn't running|reach/.test(r.error)) return null; return r; });
    assert.equal(good.ok, true, good.error);
    assert.equal(good.name, 'pi');
    assert.equal((await V.pairVault(`127.0.0.1:${port}`, pi.code, 'again')).ok, false, 'a code works once');
    assert.ok(!fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes('BEGIN CERTIFICATE'), 'key and certificate are stored encrypted');
    const st = await V.vaultStatus(true);
    assert.equal(st.online, true, st.message);
    assert.equal(st.root, pi.root);

    // Operations
    assert.deepEqual((await V.vaultList('')).items.map((i) => i.path), ['Taxes', 'photo.jpg']);
    await V.vaultUpload('Taxes', 'note.md', Readable.from([Buffer.from('# hello')]), 7);
    const again = await V.vaultUpload('Taxes', 'note.md', Readable.from([Buffer.from('# hello')]), 7);
    assert.equal(again.item.path, 'Taxes/note (2).md', 'uploads never overwrite');
    await V.vaultWrite('Notes/ideas.md', 'Pi storage works');
    await until(async () => (await V.vaultSearch('ideas')).items.length > 0);
    assert.deepEqual((await V.vaultSearch('rrsp')).items.map((i) => i.path), ['Taxes/rrsp-2025.txt']);
    assert.match((await V.vaultSearch('6500', '', true)).items[0].snippet, /amount 6500/);
    assert.equal((await V.vaultRead('Taxes/rrsp-2025.txt')).text, 'RRSP receipt 2025 amount 6500');
    await assert.rejects(V.vaultRead('../config.json'), /isn't allowed/);
    await assert.rejects(V.vaultRead('Nope/missing.txt'), /Nothing at/);
    const dl = await V.vaultDownloadTo('Taxes/rrsp-2025.txt', path.join(home, 'Ava Share', 'From Pi'));
    assert.equal(fs.readFileSync(dl, 'utf8'), 'RRSP receipt 2025 amount 6500');
    const part = await V.vaultDownload('Taxes/rrsp-2025.txt', 'bytes=0-3');
    assert.equal(part.status, 206);
    part.res.resume();

    // Claude's tools (confirm says yes, then no)
    const { makeVaultTools } = require('../dist/main/vaultTools.js');
    let answer = true; const asked = [];
    const tools = Object.fromEntries(makeVaultTools({ confirm: async (t, d) => { asked.push(t); return answer; }, status() {}, stopped: () => false }).map((t) => [t.name, t]));
    assert.match((await tools.storage_list.run({})).text, /Pi storage "pi"/);
    assert.match((await tools.storage_find.run({ query: 'rrsp' })).text, /Taxes\/rrsp-2025\.txt/);
    assert.match((await tools.storage_read.run({ path: 'Taxes/rrsp-2025.txt' })).text, /amount 6500/);
    const img = await tools.storage_read.run({ path: 'photo.jpg' });
    assert.equal(img.images?.[0]?.mimeType, 'image/jpeg', 'images come back as pictures');
    const org = await tools.storage_organize.run({ folders: ['Archive'], moves: [{ from: 'Notes/ideas.md', to: 'Archive/' }, { from: 'Taxes/note (2).md', to: 'Taxes/note-copy.md' }] });
    assert.match(org.text, /Moved 2 of 2/);
    assert.ok(fs.existsSync(path.join(pi.root, 'Archive', 'ideas.md')));
    assert.ok(fs.existsSync(path.join(pi.root, 'Taxes', 'note-copy.md')));
    answer = false;
    assert.equal((await tools.storage_trash.run({ paths: ['Archive/ideas.md'] })).isError, true, 'saying no stops it');
    assert.ok(fs.existsSync(path.join(pi.root, 'Archive', 'ideas.md')));
    answer = true;
    const tr = await tools.storage_trash.run({ paths: ['Archive/ideas.md'] });
    assert.match(tr.text, /restorable for 30 days/);
    assert.ok(!fs.existsSync(path.join(pi.root, 'Archive', 'ideas.md')));
    const inTrash = (await tools.storage_restore.run({})).text;
    assert.match(inTrash, /ideas\.md/);
    const tpath = /(\.ava-trash\/\S+ideas\.md)/.exec(tr.text)[1];
    assert.match((await tools.storage_restore.run({ trash_path: tpath })).text, /Restored to Archive\/ideas\.md/);
    assert.ok(fs.existsSync(path.join(pi.root, 'Archive', 'ideas.md')));
    assert.ok(asked.length >= 3, 'changes asked first');
    const pcFile = path.join(dir, 'report.txt'); fs.writeFileSync(pcFile, 'from the PC');
    assert.match((await tools.storage_copy_to_pi.run({ pc_path: pcFile, folder: 'Archive' })).text, /Copied to Archive\/report\.txt/);

    // ---- notes on the Pi (1.7) ----
    const V2 = V;
    const note = { id: 'ntest00001', title: 'Week 3: Eigen', folder: 'Courses/MATH 201', tags: ['exam'], paper: 'lined', dark: false, pages: [{ id: 'p1', strokes: [{ t: 'pen', c: '#1b1b1f', w: 3, pts: [100, 150, 0.5, 120, 152, 0.6] }] }], base_urev: 0 };
    let r = await V2.notesProxy('PUT', '/notes/put', {}, note);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.urev, 1);
    assert.ok(fs.existsSync(path.join(pi.root, 'Notes', 'Courses', 'MATH 201', 'Week 3 Eigen [ntest00001].avanote')));
    // a second device that started from the old version is refused, with the newer copy
    r = await V2.notesProxy('PUT', '/notes/put', {}, { ...note, title: 'Other tablet', base_urev: 0 });
    assert.equal(r.status, 409); assert.equal(r.body.note.urev, 1);
    r = await V2.notesProxy('PUT', '/notes/put', {}, { ...note, title: 'Week 3: Eigenvalues', base_urev: 1 });
    assert.equal(r.status, 200); assert.equal(r.body.urev, 2);
    assert.ok(fs.existsSync(path.join(pi.root, 'Notes', 'Courses', 'MATH 201', 'Week 3 Eigenvalues [ntest00001].avanote')), 'renamed');
    assert.ok(!fs.existsSync(path.join(pi.root, 'Notes', 'Courses', 'MATH 201', 'Week 3 Eigen [ntest00001].avanote')), 'old name gone');
    // Ava's layer, through her tools
    const { makeNotesTools, cleanSvg } = require('../dist/main/notesTools.js');
    const nt = Object.fromEntries(makeNotesTools().map((t) => [t.name, t]));
    assert.match((await nt.note_mark.run({ note: 'ntest00001', page: 1, from_line: 3, to_line: 4, kind: 'fix', text: 'det(A - λI) = 0, not det(A) = λ' })).text, /lines 3–4 \(fix\)/);
    assert.match((await nt.note_text.run({ note: 'ntest00001', kind: 'transcript', page: 1, markdown: 'Eigenvalues: solve det(A - lambda I) = 0' })).text, /transcript/);
    await nt.note_text.run({ note: 'ntest00001', kind: 'transcript', page: 1, markdown: 'Eigenvalues solve the characteristic equation' });
    assert.match((await nt.note_quiz.run({ note: 'ntest00001', items: [{ q: 'What equation gives eigenvalues?', a: 'det(A - λI) = 0' }] })).text, /1-question quiz/);
    const svg = '<svg viewBox="0 0 600 400"><line x1="0" y1="0" x2="100" y2="100" stroke="#1d3557"/><text x="10" y="30" font-size="16">v</text></svg>';
    assert.match((await nt.note_diagram.run({ note: 'ntest00001', page: 1, line: 6, svg })).text, /Added the diagram/);
    assert.equal((await nt.note_diagram.run({ note: 'ntest00001', page: 1, line: 6, svg: '<svg><script>alert(1)</script></svg>' })).isError, true, 'scripts refused');
    assert.equal(cleanSvg('<svg><image href="http://x/y.png"/></svg>'), null);
    assert.equal(cleanSvg('<svg onload="x()"></svg>'), null);
    assert.equal(cleanSvg('<svg><foreignObject><div/></foreignObject></svg>'), null);
    assert.equal(cleanSvg('<svg><a href="#x"><rect/></a></svg>'), null, 'links refused (a is not allowed)');
    assert.ok(cleanSvg(svg).includes('xmlns="http://www.w3.org/2000/svg"'));
    let got = await V2.noteGet('ntest00001');
    assert.equal(got.ava.marks.length, 1); assert.equal(got.ava.quizzes.length, 1); assert.equal(got.ava.diagrams.length, 1);
    assert.equal(got.ava.texts.filter((t) => t.kind === 'transcript').length, 1, 'one transcript per page');
    assert.equal(got.urev, 2, "Ava's changes don't touch the ink's version");
    // the tablet saving ink keeps Ava's layer
    r = await V2.notesProxy('PUT', '/notes/put', {}, { ...note, title: 'Week 3: Eigenvalues', base_urev: 2, pages: [{ id: 'p1', strokes: [] }] });
    got = await V2.noteGet('ntest00001');
    assert.equal(got.ava.marks.length, 1, 'marks survive a save from the tablet');
    // ticking a mark off
    await V2.noteAva('ntest00001', { done: [got.ava.marks[0].id] });
    assert.equal((await V2.noteGet('ntest00001')).ava.marks[0].done, true);
    // searchable: the .md next to the note, found by notes_find
    const md = fs.readFileSync(path.join(pi.root, 'Notes', 'Courses', 'MATH 201', 'Week 3 Eigenvalues [ntest00001].md'), 'utf8');
    assert.match(md, /characteristic equation/); assert.match(md, /#exam/);
    await until(async () => (await V2.vaultSearch('Eigenvalues', 'Notes')).items.length > 0);
    assert.match((await nt.notes_find.run({ query: 'eigen' })).text, /ntest00001/);
    assert.match((await nt.notes_find.run({ query: 'characteristic', inside: true })).text, /ntest00001/);
    assert.match((await nt.note_read.run({ note: 'ntest00001' })).text, /Transcript of page 1/);
    const idx = await V2.notesIndex();
    assert.ok(idx.folders.includes('Courses/MATH 201'));
    assert.equal(idx.notes[0].marks, 0, 'done marks don\'t count as open');
    // folders, deleting
    assert.equal((await V2.notesProxy('POST', '/notes/folder', {}, { folder: 'Courses/PHYS 130' })).status, 200);
    assert.ok((await V2.notesIndex()).folders.includes('Courses/PHYS 130'), 'empty folders are listed');
    assert.equal((await V2.notesProxy('POST', '/notes/delete', {}, { id: 'ntest00001' })).status, 200);
    assert.equal((await V2.notesIndex()).notes.length, 0);
    assert.ok(fs.readdirSync(path.join(pi.root, '.ava-trash')).length, 'deleted notes go to the trash');
    assert.equal((await V2.notesProxy('GET', '/notes/nope', {})).status, 404, 'only note requests pass through the PC');
    // pairing the tablet directly: a one-time code from a paired device
    const pc = await V2.vaultPairCode();
    assert.match(pc.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[0-9a-f]{6}$/);
    assert.equal(pc.public_url, null);
    // the app's page may call the Pi (CORS), and a preflight needs no key
    const https = require('node:https');
    const pre = await new Promise((res) => { const q = https.request({ host: '127.0.0.1', port, path: '/notes', method: 'OPTIONS', rejectUnauthorized: false, headers: { Origin: 'https://msi.example.ts.net', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } }, (rs) => { rs.resume(); res(rs); }); q.end(); });
    assert.equal(pre.statusCode, 204);
    assert.equal(pre.headers['access-control-allow-origin'], 'https://msi.example.ts.net');
    assert.match(pre.headers['access-control-allow-headers'], /Authorization/);
    const tabletPair = await new Promise((res) => { const body = JSON.stringify({ code: pc.code, device: 'Tablet (Ava app)' }); const q = https.request({ host: '127.0.0.1', port, path: '/pair', method: 'POST', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Origin: 'https://msi.example.ts.net' } }, (rs) => { let d = ''; rs.on('data', (c) => { d += c; }); rs.on('end', () => res({ status: rs.statusCode, cors: rs.headers['access-control-allow-origin'], body: JSON.parse(d) })); }); q.end(body); });
    assert.equal(tabletPair.status, 200); assert.ok(tabletPair.body.token); assert.equal(tabletPair.cors, 'https://msi.example.ts.net');
    // behind Tailscale Funnel the guard uses the forwarded address, so one stranger can't lock everyone out
    const badKey = (ip) => new Promise((res) => { const q = https.request({ host: '127.0.0.1', port, path: '/notes', method: 'GET', rejectUnauthorized: false, headers: { Authorization: 'Bearer nope', 'X-Forwarded-For': ip } }, (rs) => { rs.resume(); res(rs.statusCode); }); q.end(); });
    for (let k = 0; k < 10; k++) await badKey('203.0.113.9');
    assert.equal(await badKey('203.0.113.9'), 429, 'the guesser is locked out');
    // a made-up X-Forwarded-For from the client comes first; Tailscale's real address is last, so it can't dodge the lockout
    assert.equal(await badKey('198.51.100.' + 7 + ', 203.0.113.9'), 429, 'a faked forwarded address does not help');
    assert.equal((await V2.notesIndex()).notes.length, 0, 'everyone else still gets in');

    // The certificate is pinned: another server at the Pi's address is refused.
    const settingsFile = path.join(dir, 'settings.json');
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    fs.writeFileSync(settingsFile, JSON.stringify({ ...s, vaultAddress: `127.0.0.1:${port + 1}`, vaultName: '' }));
    require('../dist/main/settings.js').reloadSettings?.();
    const S = require('../dist/main/settings.js');
    S.updateSettings({ vaultAddress: `127.0.0.1:${port + 1}`, vaultName: '' });
    await assert.rejects(V.vaultList(''), /certificate|self.signed|signature|unable to verify/i);

    // Forgetting removes the key.
    await V.forgetVault();
    assert.equal(V.vaultPaired(), false);
    assert.match((await tools.storage_list.run({})).text, /hasn't set up Pi storage/);
    console.log('vault ok');
    idle.destroy();
  } finally {
    pi.p.kill(); other.p.kill();
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

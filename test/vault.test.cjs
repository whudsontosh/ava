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

const SERVER = path.join(__dirname, '..', 'pi', 'ava_vault.py');
function startPi(name, port) {
  const d = path.join(dir, name); const root = path.join(d, 'files'); fs.mkdirSync(root, { recursive: true });
  const config = path.join(d, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ root, port, name }));
  const code = execFileSync(python, [SERVER, 'pair', '--config', config]).toString().match(/Code:\s+(\S+)/)[1];
  const p = spawn(python, [SERVER, 'serve', '--config', config], { stdio: ['ignore', 'ignore', 'pipe'] });
  return { root, code, p, config };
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
    await until(() => new Promise((r) => { const c = require('node:tls').connect({ port, host: '127.0.0.1', rejectUnauthorized: false }, () => { c.end(); r(true); }); c.on('error', () => r(false)); }));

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

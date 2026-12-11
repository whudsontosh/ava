// 1.4 tunnel: Cloudflare tunnel tokens and addresses, cloudflared's log lines, running it (with a fake cloudflared),
// brute-force lockouts on the phone server, and keeping existing Tailscale setups.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-tunnel-'));
const load = Module._load;
// A stand-in for Windows' DPAPI: "encrypts" by reversing (enough to test the flow).
const safeStorage = {
  isAsyncEncryptionAvailable: async () => true, isEncryptionAvailable: () => true,
  encryptStringAsync: async (s) => Buffer.from([...s].reverse().join('')),
  decryptStringAsync: async (b) => ({ result: [...b.toString()].reverse().join(''), shouldReEncrypt: false }),
};
Module._load = function (req, ...rest) {
  return req === 'electron' ? { app: { getPath: () => dir, getVersion: () => '0.0.0', on: () => {} }, safeStorage } : load.call(this, req, ...rest);
};

(async () => {
  const cf = require('../dist/main/cloudflare.js');
  const tokenOf = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
  const good = tokenOf({ a: 'a'.repeat(32), t: '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0', s: 'c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0' });

  // Tokens
  const r = cf.readToken(good);
  assert.equal(r.ok, true);
  assert.equal(r.tunnelId, '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0');
  assert.equal(cf.readToken(`cloudflared.exe service install ${good}`).token, good, 'the whole install command works');
  assert.equal(cf.readToken('sudo cloudflared service install ' + good + '\n').ok, true);
  assert.equal(cf.readToken('hello').ok, false);
  assert.equal(cf.readToken('eyJ' + 'A'.repeat(60)).ok, false, 'junk that starts like a token');
  assert.equal(cf.readToken(tokenOf({ a: 'x', t: 'not-a-uuid', s: 'y' }).padEnd(50, 'A')).ok, false);

  // Addresses
  assert.equal(cf.cleanUrl('ava.example.com'), 'https://ava.example.com');
  assert.equal(cf.cleanUrl(' https://AVA.Example.com/some/path?x=1 '), 'https://ava.example.com');
  assert.equal(cf.cleanUrl('http://ava.example.com'), 'https://ava.example.com', 'always https');
  assert.equal(cf.cleanUrl('localhost'), null);
  assert.equal(cf.cleanUrl(''), null);
  assert.equal(cf.cleanUrl('not a url at all'), null);

  // cloudflared's log
  assert.deepEqual(cf.parseLog('2026-12-11T05:00:00Z INF Registered tunnel connection connIndex=0 connection=abc event=0 ip=198.41.200.13 location=yyc01 protocol=quic'), { up: 1 });
  assert.deepEqual(cf.parseLog('2026-12-11T05:00:00Z WRN Connection terminated error="..." connIndex=1'), { down: 1 });
  assert.ok(cf.parseLog('2026-12-11T05:00:00Z ERR Register tunnel error from server side error="Unauthorized: Invalid tunnel secret"').error);
  assert.deepEqual(cf.parseLog('2026-12-11T05:00:00Z INF Starting tunnel tunnelID=abc'), {});

  // Running it, with a fake cloudflared that checks the token arrives in the environment, not the command line.
  if (process.platform !== 'win32') {
    const fake = path.join(dir, 'cloudflared');
    fs.writeFileSync(fake, `#!/bin/sh
if [ -z "$TUNNEL_TOKEN" ]; then echo "ERR no token" >&2; exit 2; fi
case "$*" in *eyJ*) echo "ERR token on the command line" >&2; exit 3;; esac
echo "INF Starting tunnel $*" >&2
echo "INF Registered tunnel connection connIndex=0 location=yyc01" >&2
echo "INF Registered tunnel connection connIndex=1 location=sea01" >&2
sleep 30
`, { mode: 0o755 });
    process.env.GHOSTLINE_CLOUDFLARED = fake;
    assert.equal((await cf.tunnelState()).status, 'no-token');
    assert.equal((await cf.saveTunnelToken('nope')).ok, false);
    assert.equal((await cf.saveTunnelToken(`cloudflared.exe service install ${good}`)).ok, true);
    assert.ok(!fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes(good), 'the token is stored encrypted');
    await cf.startTunnel();
    for (let i = 0; i < 50 && (await cf.tunnelState()).connections < 2; i++) await new Promise((r) => setTimeout(r, 50));
    const st = await cf.tunnelState();
    assert.equal(st.status, 'connected', st.message);
    assert.equal(st.connections, 2);
    cf.stopTunnel();
    assert.equal((await cf.tunnelState()).status, 'off');
    cf.forgetTunnelToken();
    assert.equal((await cf.tunnelState()).hasToken, false);
  }

  // Lockouts
  const { Guard, clientIp } = require('../dist/main/guard.js');
  let t = 1_000_000;
  const g = new Guard({ perIp: 3, ipWindowMs: 60_000, ipLockMs: 120_000, global: 100, globalWindowMs: 600_000, globalLockMs: 300_000 }, () => t);
  assert.equal(g.blocked('1.1.1.1'), 0);
  g.fail('1.1.1.1'); g.fail('1.1.1.1');
  assert.equal(g.blocked('1.1.1.1'), 0);
  assert.equal(g.fail('1.1.1.1'), true, 'third strike locks out');
  assert.equal(g.blocked('1.1.1.1'), 120);
  assert.equal(g.blocked('2.2.2.2'), 0, 'other addresses are fine');
  t += 121_000;
  assert.equal(g.blocked('1.1.1.1'), 0, 'the lock expires');
  g.fail('3.3.3.3'); g.fail('3.3.3.3'); g.ok('3.3.3.3'); g.fail('3.3.3.3'); g.fail('3.3.3.3');
  assert.equal(g.blocked('3.3.3.3'), 0, 'a good token forgives mistakes');
  t += 61_000;
  g.fail('4.4.4.4'); t += 61_000; g.fail('4.4.4.4'); t += 61_000; g.fail('4.4.4.4');
  assert.equal(g.blocked('4.4.4.4'), 0, 'slow mistakes do not add up');
  const g2 = new Guard({ perIp: 3, ipWindowMs: 60_000, ipLockMs: 120_000, global: 10, globalWindowMs: 600_000, globalLockMs: 300_000 }, () => t);
  for (let i = 0; i < 10; i++) g2.fail(`9.9.9.${i}`);
  assert.ok(g2.blocked('5.5.5.5') > 0, 'a flood from many addresses locks out everyone not paired');
  assert.equal(clientIp({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '10.0.0.1' }, '127.0.0.1'), '203.0.113.7');
  assert.equal(clientIp({ 'x-forwarded-for': '198.51.100.2, 10.0.0.1' }, '127.0.0.1'), '198.51.100.2');
  assert.equal(clientIp({}, '127.0.0.1'), '127.0.0.1');

  // Tailscale Funnel
  const ts = require('../dist/main/tailscale.js');
  const sv = (funnel) => JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { 'pc.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47123' } } } }, ...(funnel ? { AllowFunnel: funnel } : {}) });
  assert.equal(ts.funnelOn(sv({ 'pc.tail1234.ts.net:443': true })), true);
  assert.equal(ts.funnelOn(sv({ 'pc.tail1234.ts.net:8443': true })), false, 'another port is not ours');
  assert.equal(ts.funnelOn(sv({ 'pc.tail1234.ts.net:443': false })), false);
  assert.equal(ts.funnelOn(sv(null)), false);
  assert.equal(ts.funnelOn('nonsense'), false);

  // Existing Tailscale setups keep Tailscale; new ones start on Funnel.
  const st = require('../dist/main/settings.js');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ phoneOn: true }));
  assert.equal(st.getSettings().phoneVia, 'tailscale');
  assert.equal(st.DEFAULTS?.phoneVia ?? 'funnel', 'funnel');

  // The Android app's asset links: must match ava-android's signing key.
  const al = require('../dist/main/assetlinks.js').assetLinks();
  assert.equal(al[0].target.package_name, 'io.github.whudsontosh.ava');
  assert.ok(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(al[0].target.sha256_cert_fingerprints[0]));
  assert.deepEqual(al[0].relation, ['delegate_permission/common.handle_all_urls']);

  console.log('tunnel ok');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

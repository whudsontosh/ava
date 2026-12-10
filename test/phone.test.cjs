// 1.0 phone: Tailscale output parsing, paired devices and their tokens, safe file names for uploads.
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-phone-'));
const load = Module._load;
Module._load = function (req, ...rest) {
  return req === 'electron'
    ? { app: { getPath: () => dir, getVersion: () => '0.0.0' }, shell: { openPath: async () => '' }, net: { fetch: async () => { throw new Error('offline'); } }, safeStorage: { isEncryptionAvailable: () => false } }
    : load.call(this, req, ...rest);
};

// Tailscale
const ts = require('../dist/main/tailscale.js');
const serve = (proxy) => JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { 'pc.tail1234.ts.net:443': { Handlers: { '/': { Proxy: proxy } } } } });
assert.equal(ts.servesPort(serve('http://127.0.0.1:47123'), 47123), true);
assert.equal(ts.servesPort(serve('http://localhost:47123'), 47123), true);
assert.equal(ts.servesPort(serve('http://127.0.0.1:471234'), 47123), false, 'a longer port is not ours');
assert.equal(ts.servesPort(serve('http://127.0.0.1:3000'), 47123), false);
assert.equal(ts.servesPort('', 47123), false);
assert.equal(ts.servesPort('not json', 47123), false);
assert.equal(ts.servesPort('{}', 47123), false);
assert.equal(ts.findLoginUrl('Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc123\n'), 'https://login.tailscale.com/f/serve?node=abc123');
assert.equal(ts.findLoginUrl('all good'), undefined);
assert.equal(ts.findLoginUrl('see https://evil.example.com/tailscale.com/x'), undefined, 'only Tailscale links');

// Devices and tokens
const pp = require('../dist/main/phonePush.js');
const { device, token } = pp.addDevice('  Pixel 9  ');
assert.equal(device.name, 'Pixel 9');
assert.ok(token.length >= 32, 'tokens are long');
assert.ok(!fs.readFileSync(path.join(dir, 'phone.json'), 'utf8').includes(token), 'only a hash of the token is stored');
assert.equal(pp.deviceForToken(token)?.id, device.id);
assert.equal(pp.deviceForToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')), null);
assert.equal(pp.deviceForToken(''), null);
assert.equal(pp.deviceForToken(null), null);
const second = pp.addDevice('');
assert.ok(second.device.name.length > 0, 'a name is filled in');
assert.equal(pp.listDevices().length, 2);
pp.removeDevice(device.id);
assert.equal(pp.deviceForToken(token), null, 'unpaired phones lose access');
assert.equal(pp.listDevices().length, 1);

// Safe names for uploads
const up = pp.shareDir('From phone');
assert.ok(up.startsWith(path.join(dir, 'Ava Share')));
assert.equal(pp.safeName(up, 'photo.jpg'), 'photo.jpg');
fs.writeFileSync(path.join(up, 'photo.jpg'), 'x');
assert.equal(pp.safeName(up, 'photo.jpg'), 'photo (2).jpg', 'never overwrites');
assert.equal(pp.safeName(up, '../../evil.txt'), 'evil.txt', 'no folders');
assert.equal(pp.safeName(up, '..\\..\\evil2.txt'), 'evil2.txt', 'no Windows folders');
assert.equal(pp.safeName(up, 'a:b*c?.txt'), 'a_b_c_.txt');
assert.equal(pp.safeName(up, 'CON.txt'), '_CON.txt', 'reserved Windows names');
assert.equal(pp.safeName(up, 'trailing. . '), 'trailing');
assert.equal(pp.safeName(up, ''), 'file');

console.log('phone: ok');

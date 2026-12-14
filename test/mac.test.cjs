// The Mac version's own logic, on any system: update checks (version order, the right disk image), what Ava may open,
// and the words the Mac uses. (The Swift helpers are tested on real Macs in CI: native/mac/smoke.)
const assert = require('node:assert');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-mac-'));
const stub = {
  app: { getPath: () => dir, getVersion: () => '1.9.0', isPackaged: false, on() {} },
  BrowserWindow: { getAllWindows: () => [] }, Notification: class { show() {} on() {} }, net: { fetch: async () => { throw new Error('offline'); } },
  shell: { openPath: async () => '', openExternal: async () => {} },
};
const load = Module._load;
Module._load = function (req, ...rest) { return req === 'electron' ? stub : load.call(this, req, ...rest); };

const U = require('../dist/main/updater.js');
assert.ok(U.newer('1.10.0', '1.9.0'), '1.10 is newer than 1.9 (numbers, not text)');
assert.ok(U.newer('v2.0.0', '1.99.99'));
assert.ok(!U.newer('1.9.0', '1.9.0'));
assert.ok(!U.newer('1.8.9', '1.9.0'));
const assets = [
  { name: 'Ava-Setup-1.10.0.exe', browser_download_url: 'https://x/exe' },
  { name: 'Ava-1.10.0-arm64.dmg', browser_download_url: 'https://x/arm' },
  { name: 'Ava-1.10.0-x64.dmg', browser_download_url: 'https://x/intel' },
  { name: 'latest.yml', browser_download_url: 'https://x/yml' },
];
assert.equal(U.pickDmg(assets, 'arm64'), 'https://x/arm');
assert.equal(U.pickDmg(assets, 'x64'), 'https://x/intel');
assert.equal(U.pickDmg(assets.slice(0, 1), 'arm64'), null, 'no Mac build in a release: nothing to offer');

const T = require('../dist/main/tools.js');
const c1 = T.classify('/Applications/Calculator.app');
assert.equal(typeof c1, 'string', 'apps are opened by name, never by path');
assert.match(String(T.classify(`${dir}/x.command`)), /no file|by name/);
const c2 = T.classify('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
assert.equal(c2.kind, 'url', 'macOS Settings pages can be opened');
assert.equal(T.classify('Safari').kind, 'app');

const P = require('../dist/main/platform.js');
assert.equal(P.helperFile('ava-hands'), process.platform === 'win32' ? 'ava-hands.exe' : 'ava-hands');

console.log('mac: ok');

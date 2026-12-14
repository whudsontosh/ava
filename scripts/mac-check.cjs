// CI (Mac): checks a built Ava.app, then starts it in smoke mode (src/main/smoke.ts) and reports what works.
//   node scripts/mac-check.cjs <release-dir> <arm64|x64>
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [dir, arch] = process.argv.slice(2);
let failed = 0;
const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); console.log(`${c ? '::notice::' : '::error::'}mac check (${arch}): ${m}`.slice(0, 1500)); if (!c) failed++; };

const sub = fs.readdirSync(dir).find((d) => d.startsWith('mac') && fs.existsSync(path.join(dir, d, 'Ava.app')));
const app = sub ? path.join(dir, sub, 'Ava.app') : null;
ok(!!app, `app built: ${app}`);
if (!app) process.exit(1);

const plist = (key) => { try { return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(app, 'Contents', 'Info.plist')]).toString().trim(); } catch { return ''; } };
ok(plist('LSUIElement') === 'true', 'menu bar app (LSUIElement)');
ok(/microphone|Hey Ava/i.test(plist('NSMicrophoneUsageDescription')), 'microphone reason in Info.plist');
ok(!!plist('NSSpeechRecognitionUsageDescription'), 'speech recognition reason in Info.plist');
ok(plist('CFBundleIdentifier') === 'com.ghostline.app', `bundle id ${plist('CFBundleIdentifier')}`);

const unpacked = path.join(app, 'Contents', 'Resources', 'app.asar.unpacked');
for (const h of ['ava-hands', 'ava-ocr', 'ava-wake', 'cloudflared']) {
  const f = path.join(unpacked, 'assets', h);
  const exists = fs.existsSync(f);
  let archs = '';
  if (exists) archs = execFileSync('lipo', ['-archs', f]).toString().trim();
  ok(exists && (fs.statSync(f).mode & 0o111) !== 0 && archs.includes(arch === 'arm64' ? 'arm64' : 'x86_64'), `${h} bundled (${archs || 'missing'})`);
}
const claude = path.join(unpacked, 'node_modules', '@anthropic-ai', `claude-agent-sdk-darwin-${arch}`, 'claude');
ok(fs.existsSync(claude), `Claude Code for ${arch} bundled`);
const koffi = fs.existsSync(path.join(unpacked, 'node_modules', 'koffi'));
ok(koffi, 'koffi unpacked');

const v = spawnSync('codesign', ['--verify', '--deep', '--strict', app], { encoding: 'utf8' });
ok(v.status === 0, `signature valid ${v.stderr.trim().slice(0, 300)}`);
const d = spawnSync('codesign', ['-dv', app], { encoding: 'utf8' });
ok(/Signature=adhoc/.test(d.stderr), `ad-hoc signed (${(/Signature=.*/.exec(d.stderr) ?? [''])[0]})`);

const dmg = fs.readdirSync(dir).find((f) => f.endsWith('.dmg'));
ok(!!dmg && dmg.includes(arch), `disk image ${dmg}`);

// Start it for real, in smoke mode.
const out = path.join(os.tmpdir(), `ava-smoke-${arch}.json`);
fs.rmSync(out, { force: true });
const exe = path.join(app, 'Contents', 'MacOS', 'Ava');
const p = spawn(exe, [], { env: { ...process.env, AVA_SMOKE_OUT: out }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
p.stdout.on('data', (b) => { log += b; });
p.stderr.on('data', (b) => { log += b; });
const timer = setTimeout(() => p.kill('SIGKILL'), 60_000);
p.on('exit', (code) => {
  clearTimeout(timer);
  let r = null;
  try { r = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* none */ }
  ok(!!r, `Ava starts and runs its smoke test (exit ${code}) ${r ? '' : log.slice(-1200)}`);
  if (r) {
    console.log(JSON.stringify(r, null, 2));
    ok(r.claude?.exists, `Claude Code found: ${r.claude?.path}`);
    ok(r.keys?.available === true, `key reader (CoreGraphics through koffi) ${JSON.stringify(r.keys)}`);
    ok(r.hands && !r.hands.error, `ava-hands answers ${JSON.stringify(r.hands)}`);
    ok(r.ocr?.ok, `text recognition ${JSON.stringify(r.ocr)}`);
    ok(r.speech && !r.speech.error?.includes?.('missing'), `speech check ${JSON.stringify(r.speech)}`);
    ok(r.wake && typeof r.wake.recognizers === 'number', `wake check ${JSON.stringify(r.wake)}`);
    ok(Array.isArray(r.apps), `running apps ${JSON.stringify(r.apps)}`);
    console.log(`::notice::screenshot on CI: ${JSON.stringify(r.capture)}`);
  }
  process.exit(failed ? 1 : 0);
});

// CI (Mac): downloads Cloudflare's tunnel program (Apache-2.0) for this processor and keeps it only if macOS says it
// is signed by Cloudflare. Same role as the Windows step in release.yml.
//   node scripts/mac-cloudflared.cjs <arm64|x64> <out-file>
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [arch, out] = process.argv.slice(2);
const name = arch === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz';
const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${name}`;

(async () => {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`download failed: ${r.status} ${url}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cfd-'));
  const tgz = path.join(tmp, name);
  fs.writeFileSync(tgz, Buffer.from(await r.arrayBuffer()));
  execFileSync('tar', ['-xzf', tgz, '-C', tmp]);
  const bin = path.join(tmp, 'cloudflared');
  if (!fs.existsSync(bin)) throw new Error('no cloudflared in the archive');
  // The signature must be valid and from Cloudflare.
  execFileSync('codesign', ['--verify', '--strict', bin]);
  // codesign -d writes what it found to stderr.
  const d = spawnSync('codesign', ['-dv', '--verbose=2', bin], { encoding: 'utf8' });
  const info = `${d.stdout ?? ''}${d.stderr ?? ''}`;
  const authority = /Authority=Developer ID Application: ([^\n]+)/.exec(info)?.[1] ?? '';
  if (!/Cloudflare/i.test(authority)) throw new Error(`cloudflared is not signed by Cloudflare (authority: ${authority || 'none'})`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(bin, out);
  fs.chmodSync(out, 0o755);
  const v = execFileSync(out, ['--version']).toString().trim();
  console.log(`::notice::Bundled ${v} for ${arch} (signed by ${authority})`);
})().catch((e) => { console.log(`::error::cloudflared: ${e.message}`); process.exit(1); });

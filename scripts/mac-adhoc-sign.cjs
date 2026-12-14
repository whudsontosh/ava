// electron-builder afterSign hook (Mac): Ava has no Apple Developer ID, so the app gets an ad-hoc signature (which
// Apple silicon needs for every program) instead. Signs each bundled helper, then the whole app. People opening it
// the first time confirm it once in System Settings → Privacy & Security → Open Anyway.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const assets = path.join(app, 'Contents', 'Resources', 'app.asar.unpacked', 'assets');
  for (const h of ['ava-hands', 'ava-ocr', 'ava-wake']) {
    const f = path.join(assets, h);
    if (fs.existsSync(f)) execFileSync('codesign', ['--force', '--sign', '-', '--identifier', `com.ghostline.app.${h}`, f], { stdio: 'inherit' });
  }
  // cloudflared and Claude Code keep their makers' signatures; everything else is signed ad hoc, inside out.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' });
  console.log(`ad-hoc signed ${app}`);
};

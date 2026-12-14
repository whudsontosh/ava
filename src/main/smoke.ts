// Start-up smoke test for a built Ava (CI): with AVA_SMOKE_OUT=<file> set, Ava starts as usual, then checks the parts
// that depend on the system (helpers, key reader, screenshots, Claude Code, study mode's process list), writes the
// results as JSON to that file and quits. Nothing is asked of Claude and no settings change.
import { app, screen } from 'electron';
import fs from 'node:fs';
import { claudeBinary } from './claudecode';
import { captureRect, macCaptureError } from './capture';
import { ocrCheck, screenInfo, speechCheck } from './hands';
import { available as keysAvailable, modsDown, otherInputDown } from './win32';
import { runningApps } from './study';
import { wakeCheck } from './wake';

export function runSmokeIfAsked(): boolean {
  const out = process.env.AVA_SMOKE_OUT;
  if (!out) return false;
  const r: Record<string, unknown> = { version: app.getVersion(), platform: process.platform, arch: process.arch, packaged: app.isPackaged };
  const step = async (name: string, fn: () => unknown) => {
    try { r[name] = await fn(); } catch (e) { r[name] = { error: e instanceof Error ? e.message : String(e) }; }
  };
  setTimeout(async () => {
    await step('claude', () => { const b = claudeBinary(); return { path: b ?? null, exists: !!b && fs.existsSync(b) }; });
    await step('keys', () => ({ available: keysAvailable(), mods: modsDown(), other: otherInputDown() }));
    await step('displays', () => screen.getAllDisplays().map((d) => ({ bounds: d.bounds, scale: d.scaleFactor })));
    await step('capture', async () => {
      const b = screen.getPrimaryDisplay().bounds;
      const c = await captureRect({ x: b.x, y: b.y, w: Math.min(200, b.width), h: Math.min(100, b.height) });
      return c ? { width: c.width, height: c.height, scale: c.scale } : { failed: macCaptureError() || 'no picture' };
    });
    await step('hands', () => screenInfo());
    await step('ocr', () => ocrCheck());
    await step('speech', () => speechCheck());
    await step('wake', () => wakeCheck());
    await step('apps', async () => (await runningApps()).slice(0, 12));
    fs.writeFileSync(out, JSON.stringify(r, null, 2));
    app.exit(0);
  }, 6000);
  return true;
}

// A mod's script step: PowerShell or cmd on Windows, zsh or bash on a Mac. The code goes into a temporary file (so
// quoting and several lines just work); the mod's values arrive as AVA_<NAME> environment variables. Output is
// capped, and the script is killed when it runs past its time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Shell } from './mods';

const MAX_OUT = 20_000;

export function shellFor(shell: Shell, platform = process.platform): { cmd: string; args: (file: string) => string[]; ext: string } | string {
  const s = shell === 'auto' ? (platform === 'win32' ? 'powershell' : 'zsh') : shell;
  if (platform === 'win32') {
    if (s === 'powershell') return { cmd: 'powershell.exe', args: (f) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f], ext: '.ps1' };
    if (s === 'cmd') return { cmd: 'cmd.exe', args: (f) => ['/d', '/c', f], ext: '.cmd' };
    return `A ${s} script can't run on Windows; use powershell or cmd.`;
  }
  if (s === 'zsh' || s === 'bash') return { cmd: `/bin/${s}`, args: (f) => [f], ext: '.sh' };
  return `A ${s} script only runs on Windows; use zsh or bash on a Mac.`;
}

export function runScript(code: string, shell: Shell, env: Record<string, string>, timeoutMs: number): Promise<{ code: number; out: string }> {
  const sh = shellFor(shell);
  if (typeof sh === 'string') return Promise.reject(new Error(sh));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ava-mod-'));
  const file = path.join(dir, `script${sh.ext}`);
  // PowerShell reads a UTF-8 file correctly only with a BOM; both Windows shells are told to write UTF-8 output.
  const pre = sh.ext === '.ps1' ? '﻿[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n' : sh.ext === '.cmd' ? '@chcp 65001 >nul\n' : '';
  fs.writeFileSync(file, (pre + code).replace(/\r?\n/g, process.platform === 'win32' ? '\r\n' : '\n'));
  return new Promise((resolve, reject) => {
    let out = '';
    const add = (b: Buffer) => { if (out.length < MAX_OUT) out += b.toString('utf8'); };
    const p = spawn(sh.cmd, sh.args(file), { cwd: os.homedir(), env: { ...process.env, ...env }, windowsHide: true });
    const timer = setTimeout(() => { out += `\n(stopped after ${Math.round(timeoutMs / 1000)} s)`; p.kill(); }, timeoutMs);
    p.stdout.on('data', add);
    p.stderr.on('data', add);
    p.on('error', (e) => { clearTimeout(timer); cleanup(); reject(e); });
    p.on('close', (c) => { clearTimeout(timer); cleanup(); resolve({ code: c ?? 1, out: out.slice(0, MAX_OUT) }); });
    const cleanup = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* fine */ } };
  });
}

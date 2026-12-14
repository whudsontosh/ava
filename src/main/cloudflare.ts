// Cloudflare Tunnel: how the phone reaches Ava without Tailscale on the phone. Ava runs Cloudflare's own program
// (cloudflared.exe, bundled) with your tunnel's token; it makes an outgoing connection to Cloudflare, and your
// address (e.g. https://ava.example.com, set up in Cloudflare's dashboard) leads to Ava's phone server on
// 127.0.0.1. Nothing on this PC listens to the internet. The token is kept encrypted (DPAPI) like the API key.
import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { log } from './log';
import { deleteSecret, getSecret, saveSecret } from './secrets';

const SECRET = 'cloudflare:tunnel';
export type TunnelStatus = 'off' | 'no-program' | 'no-token' | 'starting' | 'connected' | 'error';
export interface TunnelState { status: TunnelStatus; message: string; hasToken: boolean; program: boolean; connections: number; tunnelId?: string }

/** The bundled cloudflared.exe (unpacked from app.asar), or one installed on this PC. */
export function cloudflaredExe(): string | null {
  const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const root = path.join(__dirname, '..', '..').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`).replace(/app\.asar$/, 'app.asar.unpacked');
  const candidates = [
    process.env.GHOSTLINE_CLOUDFLARED ?? '',
    path.join(root, 'assets', name),
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'cloudflared', name),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'cloudflared', name),
    '/opt/homebrew/bin/cloudflared',
    '/usr/local/bin/cloudflared',
  ];
  return candidates.find((c) => c && fs.existsSync(c)) ?? null;
}

/**
 * What a tunnel token says (it is base64 JSON: account tag, tunnel id and secret). Used to check a pasted token and to
 * show which tunnel it is; the secret is never returned. Exported for tests.
 */
export function readToken(raw: string): { ok: true; token: string; tunnelId: string } | { ok: false; error: string } {
  // People often paste the whole install command from the dashboard: take the eyJ… part.
  const m = /eyJ[A-Za-z0-9+/_=-]{40,}/.exec(String(raw ?? ''));
  if (!m) return { ok: false, error: "That doesn't look like a tunnel token. It's the long text starting with eyJ in the install command Cloudflare shows." };
  try {
    const j = JSON.parse(Buffer.from(m[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (typeof j.a !== 'string' || typeof j.t !== 'string' || typeof j.s !== 'string') throw new Error('fields');
    if (!/^[0-9a-f-]{36}$/i.test(j.t)) throw new Error('tunnel id');
    return { ok: true, token: m[0], tunnelId: j.t };
  } catch {
    return { ok: false, error: "That token couldn't be read. Copy it again from Cloudflare (Networking → Tunnels → your tunnel)." };
  }
}

/** A public address typed by the user, as https://host (no path). Exported for tests. */
export function cleanUrl(raw: string): string | null {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname)) return null;
    return `https://${u.hostname.toLowerCase()}${u.port && u.port !== '443' ? `:${u.port}` : ''}`;
  } catch { return null; }
}

/** cloudflared logs a line like "Registered tunnel connection connIndex=0 …" per connection. Exported for tests. */
export function parseLog(line: string): { up?: number; down?: number; error?: string } {
  if (/Registered tunnel connection/i.test(line)) return { up: 1 };
  if (/(Unregistered tunnel connection|Connection terminated|Lost connection)/i.test(line)) return { down: 1 };
  if (/Unauthorized|Invalid tunnel secret|token.*invalid|failed to unmarshal|tunnel credentials/i.test(line)) return { error: 'Cloudflare refused the token. Copy it again from the dashboard.' };
  if (/no such host|network is unreachable|dial tcp.*(timeout|refused)/i.test(line) && /ERR/.test(line)) return { error: "Can't reach Cloudflare. Check this PC's internet connection." };
  return {};
}

let child: ChildProcess | null = null;
let state: TunnelState = { status: 'off', message: '', hasToken: false, program: false, connections: 0 };
let wanted = false;
let restarts: number[] = [];
let restartTimer: NodeJS.Timeout | null = null;
const listeners = new Set<() => void>();
export const onTunnelChange = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const set = (patch: Partial<TunnelState>) => { state = { ...state, ...patch }; for (const fn of listeners) fn(); };

export async function tunnelState(): Promise<TunnelState> {
  const hasToken = !!(await getSecret(SECRET));
  const program = !!cloudflaredExe();
  if (!wanted || (!child && state.status !== 'error')) {
    return { ...state, hasToken, program, status: !program ? 'no-program' : !hasToken ? 'no-token' : state.status === 'error' ? 'error' : 'off', message: !program ? "Cloudflare's tunnel program is missing. Reinstall Ava." : !hasToken ? 'Paste your tunnel token to connect.' : state.message || 'Not running.' };
  }
  return { ...state, hasToken, program };
}

/** Save a pasted token (checked first). */
export async function saveTunnelToken(raw: string): Promise<{ ok: boolean; error?: string; tunnelId?: string }> {
  const t = readToken(raw);
  if (!t.ok) return { ok: false, error: t.error };
  if (!(await saveSecret(SECRET, t.token))) return { ok: false, error: "Ava couldn't encrypt the token, so it wasn't saved." };
  set({ tunnelId: t.tunnelId });
  return { ok: true, tunnelId: t.tunnelId };
}

export function forgetTunnelToken() { stopTunnel(); deleteSecret(SECRET); set({ status: 'off', message: '', tunnelId: undefined }); }

/** Start (or restart) the tunnel. It reconnects by itself; Ava restarts it if it exits (at most 5 times in 10 min). */
export async function startTunnel() {
  wanted = true;
  if (child) return;
  const exe = cloudflaredExe();
  const token = await getSecret(SECRET);
  if (!exe) return set({ status: 'no-program', message: "Cloudflare's tunnel program is missing. Reinstall Ava." });
  if (!token) return set({ status: 'no-token', message: 'Paste your tunnel token to connect.' });
  const t = readToken(token);
  set({ status: 'starting', message: 'Connecting to Cloudflare…', connections: 0, tunnelId: t.ok ? t.tunnelId : undefined });
  // The token goes in the environment, not on the command line (where other programs could read it).
  const p = spawn(exe, ['tunnel', '--no-autoupdate', '--loglevel', 'info', 'run'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TUNNEL_TOKEN: token },
    cwd: app.getPath('userData'),
  });
  child = p;
  let buf = '';
  const onData = (d: Buffer) => {
    buf += d.toString('utf8');
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const r = parseLog(line);
      if (r.up) set({ status: 'connected', connections: state.connections + 1, message: 'Connected: your phone can reach Ava at your address.' });
      if (r.down) set({ connections: Math.max(0, state.connections - 1), ...(state.connections <= 1 ? { status: 'starting', message: 'Reconnecting to Cloudflare…' } : {}) });
      if (r.error) { set({ status: 'error', message: r.error }); log('tunnel:', line.slice(0, 300)); }
      else if (/\bERR\b/.test(line)) log('tunnel:', line.slice(0, 300));
    }
  };
  p.stdout?.on('data', onData);
  p.stderr?.on('data', onData);
  p.on('error', (e) => { log('tunnel could not start:', e); set({ status: 'error', message: `The tunnel couldn't start: ${e.message}` }); });
  p.on('exit', (code) => {
    if (child === p) child = null;
    const refused = state.status === 'error';
    set({ connections: 0, ...(refused ? {} : { status: wanted ? 'starting' : 'off', message: wanted ? 'The tunnel stopped; starting it again…' : '' }) });
    if (!wanted || refused) return;
    log('tunnel exited with', code);
    const now = Date.now();
    restarts = restarts.filter((t0) => now - t0 < 10 * 60_000);
    if (restarts.length >= 5) return set({ status: 'error', message: 'The tunnel keeps stopping. Check the token and your internet, then press CONNECT.' });
    restarts.push(now);
    restartTimer = setTimeout(() => { restartTimer = null; void startTunnel(); }, 3000 * restarts.length);
  });
}

export function stopTunnel() {
  wanted = false;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  restarts = [];
  const p = child;
  child = null;
  if (p && p.exitCode === null) { try { p.kill(); } catch { /* gone */ } }
  set({ status: 'off', connections: 0, message: '' });
}

app.on?.('will-quit', () => stopTunnel());

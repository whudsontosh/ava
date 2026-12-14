// Tailscale: a free app that links your own devices into a private network, so the phone can reach Ava from
// anywhere (mobile data too) without exposing anything to the internet. "tailscale serve" gives Ava an HTTPS address
// on that network (https://<pc>.<tailnet>.ts.net), which Android needs for app install and notifications.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface TailscaleState {
  installed: boolean; running: boolean; dnsName: string; serving: boolean; url: string; message: string; loginUrl?: string;
  /** Funnel is on: the address is public (the phone needs no Tailscale). */
  funnel?: boolean;
}

function exe(): string | null {
  const candidates = process.platform === 'darwin' ? [
    // The Mac app (App Store or standalone) answers as the command line tool when run this way; or Homebrew's.
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
  ] : [
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Tailscale', 'tailscale.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Tailscale', 'tailscale.exe'),
  ];
  return candidates.find((c) => c && fs.existsSync(c)) ?? null;
}

function run(args: string[], timeout = 20_000): Promise<{ code: number; out: string }> {
  const bin = exe();
  if (!bin) return Promise.resolve({ code: -1, out: 'Tailscale is not installed.' });
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, windowsHide: true, encoding: 'utf8' }, (e, so, se) => {
      resolve({ code: e ? ((e as { code?: number }).code as number) ?? 1 : 0, out: `${so ?? ''}${se ?? ''}`.trim() });
    });
  });
}

/** The first https://login.tailscale.com/... (or other tailscale.com) link in some output. Exported for tests. */
export function findLoginUrl(text: string): string | undefined {
  const m = /https:\/\/(?:login\.)?tailscale\.com\/[^\s"']+/.exec(text);
  return m ? m[0] : undefined;
}

/** Whether serve config forwards to our port. Exported for tests. */
export function servesPort(serveStatusJson: string, port: number): boolean {
  try {
    const j = JSON.parse(serveStatusJson || '{}');
    const web = j.Web ?? {};
    return Object.values(web).some((site: any) => Object.values(site?.Handlers ?? {}).some((h: any) => typeof h?.Proxy === 'string' && new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`).test(h.Proxy)));
  } catch { return false; }
}

/** Whether serve config lets the internet in (Funnel) on the HTTPS port. Exported for tests. */
export function funnelOn(serveStatusJson: string): boolean {
  try {
    const j = JSON.parse(serveStatusJson || '{}');
    return Object.entries(j.AllowFunnel ?? {}).some(([k, v]) => v === true && /:443$/.test(k));
  } catch { return false; }
}

export async function tailscaleState(port: number): Promise<TailscaleState> {
  if (!exe()) return { installed: false, running: false, dnsName: '', serving: false, url: '', message: 'Install Tailscale on this PC and on your phone, and sign in to the same account on both.' };
  const st = await run(['status', '--json']);
  let running = false, dnsName = '';
  try { const j = JSON.parse(st.out); running = j.BackendState === 'Running'; dnsName = String(j.Self?.DNSName ?? '').replace(/\.$/, ''); } catch { /* not running */ }
  if (!running) return { installed: true, running: false, dnsName, serving: false, url: '', message: 'Tailscale is installed but not connected: open it and sign in.', loginUrl: findLoginUrl(st.out) };
  const sv = await run(['serve', 'status', '--json']);
  const serving = servesPort(sv.out, port);
  return { installed: true, running, dnsName, serving, funnel: serving && funnelOn(sv.out), url: serving && dnsName ? `https://${dnsName}` : '', message: serving ? 'Ready: your phone can reach Ava at this address.' : 'Connected. Turn on the phone address to finish.' };
}

/** Share Ava's phone server on the tailnet over HTTPS (keeps running after restarts). */
export async function tailscaleServe(port: number): Promise<TailscaleState & { output: string }> {
  const r = await run(['serve', '--bg', String(port)], 60_000);
  const s = await tailscaleState(port);
  const login = findLoginUrl(r.out);
  return { ...s, output: r.out, loginUrl: login ?? s.loginUrl, message: s.serving ? s.message : login ? 'Tailscale needs HTTPS turned on for your account: open the link, allow it, then press the button again.' : `Tailscale said: ${r.out.slice(0, 300) || 'nothing'}` };
}

/** Funnel: the same HTTPS address, but reachable from the internet, so the phone doesn't need Tailscale. */
export async function tailscaleFunnel(port: number): Promise<TailscaleState & { output: string }> {
  const r = await run(['funnel', '--bg', String(port)], 60_000);
  const s = await tailscaleState(port);
  const login = findLoginUrl(r.out);
  return { ...s, output: r.out, loginUrl: login ?? s.loginUrl, message: s.funnel ? 'Ready: your phone can reach Ava at this address, without Tailscale on the phone.' : login ? 'Tailscale needs Funnel (and HTTPS) allowed for your account: open the link, allow it, then press the button again.' : `Tailscale said: ${r.out.slice(0, 300) || 'nothing'}` };
}
/** Back to your devices only (the address stays, through Tailscale). */
export async function tailscaleFunnelOff(port: number) { await run(['funnel', '--https=443', 'off']); return tailscaleServe(port); }

export async function tailscaleUnserve(port: number) { await run(['serve', '--https=443', 'off']); void port; }

// Claude Code, the official Anthropic agent that the Agent SDK runs, bundled with the SDK as a native binary.
// Ava uses it two ways:
//   1. Sign-in: "Sign in with Claude" runs Claude Code's OWN login (`claude auth login`) in its own window. That's
//      Anthropic's sign-in flow from start to finish; Ava never sees, stores or handles your Claude
//      credentials. Claude Code keeps them in %USERPROFILE%\.claude (on a Mac, in the login keychain), shared with
//      any Claude Code you already use.
//   2. Answers: agent.ts drives the same binary through the Agent SDK.
// Anthropic's terms don't allow third-party apps to offer their own Claude.ai login or to handle subscription
// tokens, which is why this goes through Claude Code's unmodified login instead (see README, "Signing in").
import { app, shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getApiKey } from './secrets';
import { getSettings } from './settings';

export interface ClaudeAuth {
  /** The bundled Claude Code binary was found. */
  available: boolean;
  loggedIn: boolean;
  /** e.g. "claude.ai" for a subscription sign-in, "console" for an Anthropic Console sign-in. */
  method: string;
  error?: string;
}

/** The bundled Claude Code binary (unpacked from the app archive when installed). */
export function claudeBinary(): string | undefined {
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  try {
    const dir = path.dirname(require.resolve(`${pkg}/package.json`));
    const exe = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude')
      // Programs can't run from inside app.asar; electron-builder puts them in app.asar.unpacked (asarUnpack).
      .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    return fs.existsSync(exe) ? exe : undefined;
  } catch {
    return undefined;
  }
}

/** Environment for Claude Code: the chosen account, and nothing else that could override it. */
export async function claudeEnv(): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'ava' };
  // Don't let a stray variable or the user's own Claude Code settings pick a different account or provider.
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL']) delete env[k];
  // Test aid: point Claude Code at a fake API (used by the test harness, never set in normal use).
  if (process.env.GHOSTLINE_TEST_BASE_URL) env.ANTHROPIC_BASE_URL = process.env.GHOSTLINE_TEST_BASE_URL;
  if (getSettings().authMode === 'apikey') {
    const key = await getApiKey();
    if (key) env.ANTHROPIC_API_KEY = key;
  }
  return env;
}

function run(args: string[], timeoutMs = 20_000): Promise<{ code: number; out: string; err: string }> {
  const exe = claudeBinary();
  if (!exe) return Promise.resolve({ code: -1, out: '', err: 'Claude Code binary not found' });
  return new Promise((resolve) => {
    execFile(exe, args, { timeout: timeoutMs, windowsHide: true, env: { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'ava' } }, (e, out, err) => {
      resolve({ code: e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0, out: String(out), err: String(err) });
    });
  });
}

/** Whether Claude Code is signed in (asks Claude Code; reads no credential files itself). */
export async function claudeAuthStatus(): Promise<ClaudeAuth> {
  if (!claudeBinary()) return { available: false, loggedIn: false, method: 'none', error: 'The bundled Claude Code is missing. Reinstall Ava.' };
  const r = await run(['auth', 'status', '--json']);
  try {
    const j = JSON.parse(r.out);
    return { available: true, loggedIn: !!j.loggedIn, method: String(j.authMethod ?? 'none') };
  } catch {
    return { available: true, loggedIn: false, method: 'none', error: (r.err || r.out).trim().slice(0, 300) || 'Could not read sign-in status.' };
  }
}

// ---- Cached sign-in state ---------------------------------------------------------------------------------
// Asking Claude Code means starting a ~400 MB program (and Windows Defender scanning it), which takes seconds.
// So the answer is kept, refreshed in the background at startup, after signing in or out, and after an
// authentication error. Nothing waits on it when the prompt opens.

let cached: ClaudeAuth | null = null;
let checkedAt = 0;
let refreshing: Promise<ClaudeAuth> | null = null;
const authListeners: Array<(a: ClaudeAuth) => void> = [];

export const cachedClaudeAuth = () => cached;
export const onClaudeAuthChange = (cb: (a: ClaudeAuth) => void) => { authListeners.push(cb); };

const same = (a: ClaudeAuth | null, b: ClaudeAuth) => !!a && a.loggedIn === b.loggedIn && a.method === b.method && a.available === b.available && a.error === b.error;

/**
 * Ask Claude Code again. Listeners hear about it only when the answer CHANGED: telling them on every check made the
 * panel re-check, which told them again, and so on (0.4.0 and earlier kept a CPU core busy and started Claude Code
 * over and over). maxAgeMs > 0 reuses an answer that recent instead of starting Claude Code at all.
 */
export function refreshClaudeAuth(maxAgeMs = 0): Promise<ClaudeAuth> {
  if (cached && maxAgeMs > 0 && Date.now() - checkedAt < maxAgeMs) return Promise.resolve(cached);
  refreshing ??= claudeAuthStatus().then((a) => {
    const changed = !same(cached, a);
    cached = a;
    checkedAt = Date.now();
    if (changed) for (const cb of authListeners) cb(a);
    return a;
  }).finally(() => { refreshing = null; });
  return refreshing;
}

/** An answer came back "not signed in": believe it until the next check. */
export function markClaudeSignedOut() {
  if (cached?.loggedIn) {
    cached = { ...cached, loggedIn: false };
    checkedAt = 0;
    for (const cb of authListeners) cb(cached);
  }
}

/**
 * Open Claude Code's own sign-in in a separate window. It opens your browser at Anthropic's sign-in page; the
 * window shows the link too, in case the browser doesn't open. Resolves once signed in, or false after timeoutMs.
 */
export async function claudeLogin(timeoutMs = 5 * 60_000): Promise<boolean> {
  const exe = claudeBinary();
  if (!exe) return false;
  let exited = false;
  if (process.platform === 'darwin') {
    // A Mac has no console window for a program Ava starts, so the sign-in runs in Terminal, where you can see the
    // link and any prompts: a small .command file, which macOS opens in Terminal.
    const file = path.join(app.getPath('userData'), 'Sign in to Claude.command');
    const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(file, `#!/bin/bash\nclear\necho "Signing in to Claude for Ava. Your browser will open; finish there."\nCLAUDE_AGENT_SDK_CLIENT_APP=ava ${q(exe)} auth login --claudeai\necho\necho "Done. You can close this window."\n`, { mode: 0o755 });
    const err = await shell.openPath(file);
    if (err) return false;
  } else {
    // detached on Windows gives the console program its own window, so you can see the link and any prompts.
    const child = spawn(exe, ['auth', 'login', '--claudeai'], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    child.on('exit', () => { exited = true; });
  }
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    if ((await refreshClaudeAuth()).loggedIn) return true;
    // The sign-in window was closed without finishing: one last check, then give up.
    if (exited) return (await refreshClaudeAuth()).loggedIn;
  }
  return false;
}

export async function claudeLogout(): Promise<void> {
  await run(['auth', 'logout']);
  await refreshClaudeAuth();
}

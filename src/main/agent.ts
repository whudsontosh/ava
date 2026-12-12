// A Claude conversation through the official Claude Agent SDK, which runs Claude Code (bundled with the SDK).
// Works with either account: your Claude subscription (signed in through Claude Code's own login, see
// claudecode.ts) or an Anthropic API key. Claude Code's built-in tools (files, shell, web) are switched off; the
// only tools Claude gets are the ones passed in here (for the overlay: show_visuals).
//
// One long-lived Claude Code process per conversation (streaming input), so follow-up questions are fast and keep
// their context. stop() interrupts the current answer; clear() ends the process and starts fresh next time.
import { app } from 'electron';
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages';
import type { Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatEvent } from '../shared/api';
import { cachedClaudeAuth, claudeBinary, claudeEnv, markClaudeSignedOut, refreshClaudeAuth } from './claudecode';
import { getApiKey } from './secrets';
import { currentModel, getSettings } from './settings';

type Sdk = typeof import('@anthropic-ai/claude-agent-sdk');
type Zod = typeof import('zod');
// The SDK and zod ship as ES modules; this file is CommonJS, so they're loaded with import() on first use.
let sdkP: Promise<[Sdk, Zod]> | null = null;
const loadSdk = () => (sdkP ??= Promise.all([import('@anthropic-ai/claude-agent-sdk'), import('zod')]));

export interface ToolHandler {
  name: string;
  description: string;
  /** The tool's input as a zod shape (the SDK turns it into JSON Schema for Claude). */
  shape(z: Zod['z']): Record<string, unknown>;
  /** Runs the call (it may wait, e.g. for the user to allow it); the returned text goes back to Claude. */
  run(input: unknown, replyId: string): ToolResult | Promise<ToolResult>;
}

export interface ToolResult { text: string; isError?: boolean; images?: { data: string; mimeType: string }[] }

export interface AgentOptions {
  system: () => string;
  tools?: ToolHandler[];
  /** Extra MCP servers (from mcp.json) for Claude Code to run or connect to. */
  mcpServers?: () => Record<string, Record<string, unknown>>;
  /** Ask the user before Claude uses an MCP server's tool; true allows it. */
  allowMcp?: (server: string, tool: string) => Promise<boolean>;
  /** Claude Code's own tools to switch on (pre-approved), e.g. WebSearch and WebFetch. */
  builtinTools?: () => string[];
  /** The model to use (default: the speed chosen in Settings). */
  model?: () => string;
  /**
   * A saved conversation (Projects): Claude Code keeps it on disk under `cwd`, so it carries on after a restart.
   * `resume` is true once Claude Code has saved it; a new chat starts with `id` as its session id.
   */
  session?: () => { cwd: string; id: string; resume: boolean } | null;
  /** Claude Code started the saved conversation (it now exists on disk). */
  onSessionStarted?: (id: string) => void;
  /** Claude Code couldn't find the saved conversation; pick a new id (the question is sent again). */
  onSessionLost?: () => void;
}

export interface Screenshot {
  /** Base64 JPEG */
  data: string;
  /** Extra context for Claude, e.g. where the cursor was in the picture. */
  note: string;
}

/** A push-driven stream of user messages for the SDK's streaming input mode. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private ended = false;
  push(m: SDKUserMessage) { this.queue.push(m); this.wake?.(); }
  end() { this.ended = true; this.wake?.(); }
  async *[Symbol.asyncIterator]() {
    while (true) {
      if (this.queue.length) { yield this.queue.shift()!; continue; }
      if (this.ended) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

interface Session { q: Query; inbox: Inbox; closed: boolean; resumed: boolean; answered: boolean; last: SDKUserMessage | null; retried: boolean }
interface Reply { id: string; hadText: boolean; text: string; stopping: boolean; failed: boolean; msgId: string; streamed: Set<string> }

/** Whether the chosen account can answer. Uses the cached sign-in state (see claudecode.ts) when there is one. */
export async function accountReady(): Promise<string | null> {
  if (getSettings().authMode === 'apikey') return (await getApiKey()) ? null : 'Add your API key first: open Ava from the tray (next to the clock) → Settings.';
  const st = cachedClaudeAuth() ?? (await refreshClaudeAuth());
  if (st.error && !st.available) return st.error;
  if (!st.loggedIn) return 'Sign in with Claude first: click the Ava button next to the clock → Sign in.';
  return null;
}

export class Agent {
  private session: Session | null = null;
  private starting: Promise<Session> | null = null;
  private reply: Reply | null = null;

  constructor(private emit: (e: ChatEvent) => void, private opts: AgentOptions) {}

  get busy() { return this.reply !== null; }

  /** Start Claude Code ahead of time (e.g. when the prompt opens), so the first answer comes back sooner. */
  warm() {
    accountReady().then((problem) => { if (!problem) this.ensure().catch(() => {}); });
  }

  async send(text: string, shot?: Screenshot | Screenshot[]): Promise<{ id: string }> {
    const id = randomUUID();
    if (this.reply) this.stop();
    const problem = await accountReady();
    if (problem) {
      setTimeout(() => this.emit({ type: 'error', id, code: 'auth', message: problem }), 0);
      return { id };
    }
    this.reply = { id, hadText: false, text: '', stopping: false, failed: false, msgId: '', streamed: new Set() };
    try {
      const s = await this.ensure();
      const now = new Date().toLocaleString(undefined, { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const content: Exclude<MessageParam['content'], string>[number][] = [];
      for (const s1 of Array.isArray(shot) ? shot : shot ? [shot] : []) {
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: s1.data } });
        content.push({ type: 'text', text: s1.note });
      }
      content.push({ type: 'text', text: `(Local time: ${now})\n\n${text}` });
      const msg: SDKUserMessage = { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
      s.last = msg;
      s.inbox.push(msg);
    } catch (e) {
      this.fail(id, e);
    }
    return { id };
  }

  stop() {
    const r = this.reply, s = this.session;
    if (!r || !s) return;
    r.stopping = true;
    s.q.interrupt().catch(() => {});
    // If Claude Code doesn't confirm quickly, end the process so the app never hangs on a reply.
    setTimeout(() => {
      if (this.reply === r) { this.endSession(); this.finish(r, true); }
    }, 4000);
  }

  /** Forget the conversation (and restart Claude Code next time, picking up any new settings). */
  clear() {
    if (this.reply) this.finish(this.reply, true);
    this.endSession();
  }

  // ---- internals -------------------------------------------------------------------------------------------

  private async ensure(): Promise<Session> {
    if (this.session && !this.session.closed) return this.session;
    this.starting ??= this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async start(retried = false): Promise<Session> {
    const [sdk, { z }] = await loadSdk();
    const saved = this.opts.session?.() ?? null;
    const tools = this.opts.tools ?? [];
    const server = tools.length ? sdk.createSdkMcpServer({
      name: 'ava',
      version: app.getVersion(),
      alwaysLoad: true,
      tools: tools.map((t) => sdk.tool(t.name, t.description, t.shape(z) as Parameters<Sdk['tool']>[2], async (args: unknown) => {
        let r: ToolResult;
        try { r = await t.run(args, this.reply?.id ?? ''); } catch (e) { r = { text: `Failed: ${e instanceof Error ? e.message : String(e)}`, isError: true }; }
        const images = (r.images ?? []).map((im) => ({ type: 'image' as const, data: im.data, mimeType: im.mimeType }));
        return { content: [{ type: 'text' as const, text: r.text }, ...images], ...(r.isError ? { isError: true } : {}) };
      })),
    }) : null;

    // Claude Code runs in an empty folder of its own, with your Claude Code settings and CLAUDE.md files ignored.
    const cwd = saved?.cwd ?? path.join(app.getPath('userData'), 'workspace');
    fs.mkdirSync(cwd, { recursive: true });
    const inbox = new Inbox();
    const q = sdk.query({
      prompt: inbox,
      options: {
        model: this.opts.model?.() || currentModel(),
        // Speed: no extended thinking and low effort (quick answers are the point), and a fixed session title so
        // Claude Code doesn't spend an extra request writing one.
        thinking: { type: 'disabled' },
        effort: 'low',
        title: 'Ava',
        systemPrompt: this.opts.system(),
        tools: this.opts.builtinTools?.() ?? [],
        mcpServers: { ...(this.opts.mcpServers?.() ?? {}), ...(server ? { ava: server } : {}) } as Record<string, never>,
        allowedTools: [...tools.map((t) => `mcp__ava__${t.name}`), ...(this.opts.builtinTools?.() ?? [])],
        // Our own tools are pre-approved; anything else (your MCP servers' tools) goes through canUseTool, which asks you.
        permissionMode: 'default',
        canUseTool: async (toolName: string, input: Record<string, unknown>) => {
          const m = /^mcp__([^_].*?)__(.+)$/.exec(toolName);
          if (m && m[1] !== 'ava' && this.opts.allowMcp && (await this.opts.allowMcp(m[1], m[2]))) return { behavior: 'allow' as const, updatedInput: input };
          return { behavior: 'deny' as const, message: m ? 'The user did not allow that.' : 'That tool is not available in Ava.' };
        },
        settingSources: [],
        includePartialMessages: true,
        persistSession: !!saved,
        ...(saved ? (saved.resume ? { resume: saved.id } : { sessionId: saved.id }) : {}),
        cwd,
        env: await claudeEnv(),
        pathToClaudeCodeExecutable: claudeBinary(),
        stderr: (d: string) => { if (process.argv.includes('--dev')) console.error('[claude]', d.trimEnd()); },
      },
    });
    const s: Session = { q, inbox, closed: false, resumed: !!saved?.resume, answered: false, last: null, retried };
    this.session = s;
    this.pump(s);
    return s;
  }

  private async pump(s: Session) {
    try {
      for await (const m of s.q) {
        if (m.type === 'system' && m.subtype === 'init') this.opts.onSessionStarted?.(m.session_id);
        if (m.type === 'assistant' || m.type === 'stream_event') s.answered = true;
        // "No conversation found with session ID …" comes back as a failed result.
        if (m.type === 'result' && m.subtype !== 'success' && this.reply && this.session === s) {
          if (await this.recover(s, new Error(m.errors?.join('; ') || 'session failed'))) return;
        }
        this.handle(m);
      }
      if (this.reply && this.session === s && !(await this.recover(s, null))) this.fail(this.reply.id, new Error('Claude Code stopped unexpectedly.'));
    } catch (e) {
      if (this.reply && this.session === s && !this.reply.stopping && (await this.recover(s, e))) return;
      if (this.reply && this.session === s && !this.reply.stopping) this.fail(this.reply.id, e);
      else if (this.reply?.stopping) this.finish(this.reply, true);
    } finally {
      s.closed = true;
      if (this.session === s) this.session = null;
    }
  }

  /**
   * A saved conversation that Claude Code couldn't load (its file was deleted, or it's from another computer): start a
   * new one once and send the question again. True if it did.
   */
  private async recover(s: Session, e: unknown): Promise<boolean> {
    if (!s.resumed || s.answered || s.retried || !s.last || !this.opts.onSessionLost) return false;
    const msg = e instanceof Error ? e.message : String(e ?? '');
    if (e && !/conversation|session|not found|no such/i.test(msg)) return false;
    if (process.env.GHOSTLINE_DEBUG) console.error('[agent] saved session lost, starting again', msg);
    this.opts.onSessionLost();
    s.closed = true;
    if (this.session === s) this.session = null;
    try {
      const fresh = await (this.starting ??= this.start(true).finally(() => { this.starting = null; }));
      fresh.last = s.last;
      fresh.inbox.push(s.last);
      return true;
    } catch { return false; }
  }

  private handle(m: SDKMessage) {
    const r = this.reply;
    if (!r) return;
    if (m.type === 'stream_event') {
      if (m.parent_tool_use_id) return;
      const ev = m.event;
      if (ev.type === 'message_start') r.msgId = ev.message.id;
      // A second text block (after a tool call) starts on a new paragraph.
      if (ev.type === 'content_block_start' && ev.content_block.type === 'text' && r.hadText) this.text(r, '\n\n');
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') { r.streamed.add(r.msgId); this.text(r, ev.delta.text); }
      return;
    }
    // If a message's text didn't arrive as a stream, show it from the finished message instead.
    if (m.type === 'assistant' && !m.parent_tool_use_id && !m.error && !r.streamed.has(m.message.id)) {
      for (const b of m.message.content) if (b.type === 'text' && b.text) { if (r.hadText) this.text(r, '\n\n'); this.text(r, b.text); }
    }
    if (m.type === 'assistant' && m.error && !r.failed) {
      r.failed = true;
      this.emit({ type: 'error', id: r.id, ...describe(m.error) });
      return;
    }
    if (m.type === 'result') {
      if (r.failed) { this.reply = null; return; }
      if (r.stopping) return this.finish(r, true);
      if (m.subtype === 'success' && !m.is_error) return this.finish(r, false);
      const detail = m.subtype === 'success' ? m.result : m.errors?.join('; ');
      this.fail(r.id, new Error(detail || 'Claude Code could not finish the answer.'));
    }
  }

  private text(r: Reply, t: string) {
    r.hadText = true;
    r.text += t;
    this.emit({ type: 'delta', id: r.id, text: t });
  }

  private finish(r: Reply, stopped: boolean) {
    if (this.reply !== r) return;
    this.reply = null;
    this.emit({ type: 'done', id: r.id, stopped });
  }

  private fail(id: string, e: unknown) {
    if (process.env.GHOSTLINE_DEBUG) console.error('[agent] fail', e);
    if (this.reply?.id === id) this.reply = null;
    const msg = e instanceof Error ? e.message : String(e);
    const auth = /log ?in|sign ?in|auth|credential|api key|401|403/i.test(msg);
    if (auth) markClaudeSignedOut();
    this.emit({ type: 'error', id, code: auth ? 'auth' : /rate|overload|429|529/i.test(msg) ? 'rate' : 'other', message: msg.slice(0, 400) });
  }

  private endSession() {
    const s = this.session;
    this.session = null;
    if (!s) return;
    s.closed = true;
    s.inbox.end();
    try { s.q.close(); } catch { /* already gone */ }
  }
}

function describe(code: string): { message: string; code: 'auth' | 'rate' | 'network' | 'other' } {
  switch (code) {
    case 'authentication_failed': markClaudeSignedOut(); return { code: 'auth', message: 'Your sign-in was rejected or has expired. Sign in again: Ava button next to the clock → Sign in.' };
    case 'oauth_org_not_allowed': return { code: 'auth', message: "This Claude account's organization doesn't allow this use." };
    case 'account_on_hold': return { code: 'auth', message: 'This Claude account is on hold.' };
    case 'verification_required': return { code: 'auth', message: 'Anthropic needs you to verify your account. Sign in at claude.ai.' };
    case 'billing_error': return { code: 'other', message: "Billing problem: you may be out of usage for now, or the API key's account needs credit." };
    case 'rate_limit': return { code: 'rate', message: "You've hit a usage limit. Wait a bit and try again." };
    case 'overloaded': return { code: 'rate', message: 'Claude is overloaded right now. Try again in a moment.' };
    case 'model_not_found': return { code: 'other', message: `The model "${currentModel()}" isn't available to this account. Try another speed in Settings.` };
    case 'max_output_tokens': return { code: 'other', message: 'The answer got too long and was cut off.' };
    default: return { code: 'other', message: `Claude Code reported: ${code}` };
  }
}

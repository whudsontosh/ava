// MCP connections: other apps and services Claude can use through their MCP servers, like Roamies' mcp.mjs.
// The list is %APPDATA%\Ghostline\mcp.json in the same { "mcpServers": { … } } shape Claude Desktop uses, so entries
// can be copied across (or imported with one click). Servers are handed to Claude Code, which runs or connects to
// them; Ghostline asks you before Claude uses a server's tools (see canUseTool in agent.ts).
import { app, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface McpEntry { command?: string; args?: string[]; env?: Record<string, string>; type?: 'stdio' | 'http' | 'sse' | 'streamable-http'; url?: string; headers?: Record<string, string> }
interface McpFile { mcpServers: Record<string, McpEntry>; disabled?: string[] }
export interface McpServerInfo { name: string; where: string; enabled: boolean }

const NAME = /^[A-Za-z0-9_-]{1,40}$/;
const file = () => path.join(app.getPath('userData'), 'mcp.json');
const claudeDesktopFile = () => path.join(process.env.APPDATA || path.join(app.getPath('home'), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');

function read(): McpFile {
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { mcpServers: j && typeof j.mcpServers === 'object' && j.mcpServers ? j.mcpServers : {}, disabled: Array.isArray(j?.disabled) ? j.disabled : [] };
  } catch {
    return { mcpServers: {}, disabled: [] };
  }
}
function write(f: McpFile) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(f, null, 2));
}

/** Only well-formed entries: a command to run, or an http(s) address. */
function valid(name: string, e: McpEntry): boolean {
  if (!NAME.test(name) || name === 'ghostline' || !e || typeof e !== 'object') return false;
  if (typeof e.url === 'string') return /^https?:\/\//i.test(e.url);
  return typeof e.command === 'string' && e.command.trim().length > 0;
}

const whereOf = (e: McpEntry) => (e.url ? e.url : [e.command, ...(e.args ?? [])].join(' ')).slice(0, 120);

export function listServers(): McpServerInfo[] {
  const f = read();
  return Object.entries(f.mcpServers).filter(([n, e]) => valid(n, e)).map(([name, e]) => ({ name, where: whereOf(e), enabled: !f.disabled?.includes(name) }));
}

export function setServerEnabled(name: string, on: boolean) {
  const f = read();
  const d = new Set(f.disabled ?? []);
  if (on) d.delete(name); else d.add(name);
  f.disabled = [...d];
  write(f);
}

/** Copy servers from Claude Desktop's config (names already in Ghostline's list are kept as they are). */
export function importFromClaudeDesktop(): { added: string[]; error?: string } {
  let src: Record<string, McpEntry>;
  try {
    src = JSON.parse(fs.readFileSync(claudeDesktopFile(), 'utf8')).mcpServers ?? {};
  } catch {
    return { added: [], error: "Couldn't find Claude Desktop's settings (claude_desktop_config.json)." };
  }
  const f = read();
  const added: string[] = [];
  for (const [n, e] of Object.entries(src)) {
    if (f.mcpServers[n] || !valid(n, e)) continue;
    f.mcpServers[n] = e;
    added.push(n);
  }
  write(f);
  return { added };
}

/** Open mcp.json to edit by hand (created with an example shape if missing). */
export function openMcpFile() {
  if (!fs.existsSync(file())) write({ mcpServers: {}, disabled: [] });
  void shell.openPath(file());
}

/** The enabled servers, in the Agent SDK's shape. */
export function sdkServers(): Record<string, Record<string, unknown>> {
  const f = read();
  const out: Record<string, Record<string, unknown>> = {};
  for (const [n, e] of Object.entries(f.mcpServers)) {
    if (!valid(n, e) || f.disabled?.includes(n)) continue;
    if (e.url) out[n] = { type: e.type === 'sse' ? 'sse' : 'http', url: e.url, ...(e.headers ? { headers: e.headers } : {}) };
    else out[n] = { type: 'stdio', command: e.command, args: Array.isArray(e.args) ? e.args.map(String) : [], ...(e.env ? { env: e.env } : {}) };
  }
  return out;
}

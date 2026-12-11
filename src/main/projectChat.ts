// A conversation inside a project: one Agent bound to one project chat at a time. The Projects window has one and
// the phone has one. They can open the same chat: whichever sends next takes it over (the other's Claude Code
// session is closed first, so the saved conversation is never written by two at once).
import type { ChatEvent } from '../shared/api';
import type { Visual } from '../shared/visuals';
import { Agent, type ToolHandler } from './agent';
import { log } from './log';
import { sdkServers } from './mcp';
import {
  addExchange, addProjectFact, appendProjectNote, forgetProjectFact, getProject, getThread, onProjectsChange, projectPrompt,
  projectWorkspace, readProjectFile, restartThreadSession, updateThread,
} from './projects';
import { MODELS, getSettings } from './settings';
import type { ToolContext } from './tools';

/** Who is using each chat right now. */
const holders = new Map<string, ProjectChat>();

export interface ProjectChatOptions {
  /** Where answers go (the window or the phone). */
  out: (e: ChatEvent) => void;
  /** Ava's base instructions plus anything about where the chat is shown. */
  system: () => string;
  /** Ava's tools for this surface. */
  tools: (out: (e: ChatEvent) => void, ctx: ToolContext) => ToolHandler[];
  ctx: ToolContext;
  allowMcp: (server: string, tool: string) => Promise<boolean>;
  from: 'pc' | 'phone';
}

export class ProjectChat {
  projectId: string | null = null;
  threadId: string | null = null;
  private agent: Agent;
  private live = new Map<string, { q: string; a: string; visuals: Visual[]; visualsAt: number; projectId: string; threadId: string; at: string }>();
  private stale = false;

  constructor(private o: ProjectChatOptions) {
    const out = (e: ChatEvent) => this.onEvent(e);
    this.agent = new Agent(out, {
      system: () => [this.o.system(), this.projectId && this.threadId ? projectPrompt(this.projectId, this.threadId) : ''].filter(Boolean).join('\n\n'),
      builtinTools: () => (getSettings().webSearch ? ['WebSearch', 'WebFetch'] : []),
      tools: [...this.o.tools(out, this.o.ctx), ...projectTools(() => this.projectId, () => this.threadId)],
      mcpServers: sdkServers,
      allowMcp: this.o.allowMcp,
      model: () => { const sp = this.projectId ? getProject(this.projectId)?.speed : ''; return sp ? MODELS[sp] : ''; },
      session: () => {
        const t = this.projectId && this.threadId ? getThread(this.projectId, this.threadId) : null;
        return t && this.projectId ? { cwd: projectWorkspace(this.projectId), id: t.sessionId, resume: t.started } : null;
      },
      onSessionStarted: (sid) => {
        const t = this.projectId && this.threadId ? getThread(this.projectId, this.threadId) : null;
        if (t && t.sessionId === sid) updateThread(this.projectId, this.threadId, { started: true });
      },
      onSessionLost: () => { log('project chat: saved session missing, starting with a recap'); restartThreadSession(this.projectId, this.threadId); },
    });
    // Changes to the project's instructions, notes, files or memory reach Claude at the next question (Claude Code
    // restarts with the new instructions and resumes the chat). Claude's own saves during an answer don't count.
    onProjectsChange((id, kind) => { if (id === this.projectId && kind === 'context' && !this.agent.busy) this.stale = true; });
  }

  get busy() { return this.agent.busy; }

  /** Switch to a chat (closes the current Claude Code session; the next question resumes the chosen one). */
  open(projectId: string, threadId: string) {
    if (projectId === this.projectId && threadId === this.threadId) return;
    this.release();
    this.projectId = projectId;
    this.threadId = threadId;
  }

  /** Let go of the chat (another surface takes it, or the window closed). */
  release() {
    if (this.threadId && holders.get(this.threadId) === this) holders.delete(this.threadId);
    this.agent.clear();
  }

  async send(text: string): Promise<{ id: string } | { error: string }> {
    const projectId = this.projectId, threadId = this.threadId;
    if (!projectId || !threadId || !getThread(projectId, threadId)) return { error: 'Pick a project chat first.' };
    // Take the chat over from the other surface if it has it.
    const other = holders.get(threadId);
    if (other && other !== this) {
      if (other.busy) return { error: `This chat is answering on your ${other.o.from === 'phone' ? 'phone' : 'PC'} right now. Wait for it, or start a new chat.` };
      other.release();
    }
    holders.set(threadId, this);
    if (this.stale && !this.agent.busy) { this.agent.clear(); this.stale = false; }
    const r = await this.agent.send(text);
    this.live.set(r.id, { q: text, a: '', visuals: [], visualsAt: 0, projectId, threadId, at: new Date().toISOString() });
    return r;
  }

  stop() { this.agent.stop(); }

  private onEvent(e: ChatEvent) {
    const l = this.live.get(e.id);
    if (l) {
      if (e.type === 'delta') l.a += e.text;
      if (e.type === 'visuals') { if (!l.visuals.length) l.visualsAt = l.a.length; l.visuals.push(...e.visuals); }
      if (e.type === 'done' || e.type === 'error') {
        this.live.delete(e.id);
        const answer = e.type === 'error' ? `${l.a}${l.a ? '\n\n' : ''}⚠ ${e.message}` : `${l.a}${e.stopped ? '\n\n_(stopped)_' : ''}`;
        if (answer.trim() || l.visuals.length) {
          const lead = answer.length - answer.trimStart().length;
          addExchange(l.projectId, l.threadId,
            { role: 'user', text: l.q, at: l.at, from: this.o.from },
            { role: 'ava', text: answer.trim(), at: new Date().toISOString(), ...(l.visuals.length ? { visuals: l.visuals, visualsAt: Math.max(0, l.visualsAt - lead) } : {}) });
        }
        // The recap is only needed for the first start of a replacement session.
        const t = getThread(l.projectId, l.threadId);
        if (t?.recap && t.started && e.type === 'done') updateThread(l.projectId, l.threadId, { recap: false });
      }
    }
    this.o.out(e);
  }
}

/** Tools that only exist in project chats. */
function projectTools(project: () => string | null, thread: () => string | null): ToolHandler[] {
  const need = () => { const id = project(); if (!id || !getProject(id)) throw new Error('No project is open.'); return id; };
  return [
    {
      name: 'project_memory',
      description: 'Save a lasting fact or decision about the current project (seen by every chat in it), or forget one by id.',
      shape: (z) => ({ action: z.enum(['remember', 'forget']), text: z.string().max(400).optional().describe('The fact, for remember'), id: z.string().optional().describe('The id, for forget') }),
      run(input) {
        const i = input as { action: string; text?: string; id?: string };
        const pid = need();
        if (i.action === 'forget') return forgetProjectFact(pid, i.id) ? { text: 'Forgotten.' } : { text: 'No project memory with that id.', isError: true };
        const f = addProjectFact(pid, i.text);
        return typeof f === 'string' ? { text: f, isError: true } : { text: `Saved to project memory [${f.id}].` };
      },
    },
    {
      name: 'project_note',
      description: "Add a dated line to the current project's pinned notes (a running log the user can read and edit).",
      shape: (z) => ({ text: z.string().min(1).max(2000) }),
      run(input) {
        const line = appendProjectNote(need(), (input as { text: string }).text);
        return line ? { text: `Added to the pinned notes: ${line}` } : { text: 'The notes are full; ask the user to tidy them.', isError: true };
      },
    },
    {
      name: 'read_project_file',
      description: 'Read a text file of the current project (20,000 characters at a time; use offset for the rest).',
      shape: (z) => ({ name: z.string().min(1), offset: z.number().int().min(0).optional() }),
      run(input) {
        const i = input as { name: string; offset?: number };
        const r = readProjectFile(need(), i.name, i.offset ?? 0);
        if (typeof r === 'string') return { text: r, isError: true };
        return { text: `${r.text}${r.next !== null ? `\n\n[${r.total - r.next} more characters: call again with offset ${r.next}]` : ''}` };
      },
    },
    {
      name: 'rename_chat',
      description: 'Give the current project chat a short, clear title (when the topic has become clear or changed).',
      shape: (z) => ({ title: z.string().min(1).max(60) }),
      run(input) {
        const t = updateThread(need(), thread(), { title: (input as { title: string }).title });
        return t ? { text: `Renamed to "${t.title}".` } : { text: 'No chat is open.', isError: true };
      },
    },
  ];
}

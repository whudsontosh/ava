// Projects: long-running topics with their own context. Each project keeps instructions for Claude, pinned notes,
// text files, its own memory and any number of chats. A chat is a Claude Code session saved on disk, so it picks
// up where it left off, even after Ava restarts; Ava also keeps its own copy of the messages (for the window and
// the phone, and as a recap if Claude Code's copy is ever lost).
//
// %APPDATA%\Ava\projects\<id>\project.json     name, instructions, notes, memory, list of chats
//                               threads\<tid>.json  the messages of one chat
//                               files\              text files added to the project
//                               workspace\          Claude Code's folder for this project (its sessions are keyed by it)
import { app } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Visual } from '../shared/visuals';

export type ProjectSpeed = '' | 'fast' | 'balanced' | 'best';
export interface ProjectFact { id: string; text: string; at: string }
export interface Thread {
  id: string;
  title: string;
  /** Claude Code's session id for this chat (a UUID Ava picks). */
  sessionId: string;
  /** Claude Code has saved the session (so the next start resumes it). */
  started: boolean;
  /** Claude Code's copy was lost: the next start gets a recap of the messages instead. */
  recap?: boolean;
  created: string;
  updated: string;
  turns: number;
}
export interface Project {
  id: string;
  name: string;
  instructions: string;
  notes: string;
  speed: ProjectSpeed;
  facts: ProjectFact[];
  threads: Thread[];
  created: string;
  updated: string;
}
/** visualsAt: where in the text the visuals were drawn (characters). */
export interface ChatMessage { role: 'user' | 'ava'; text: string; at: string; visuals?: Visual[]; visualsAt?: number; from?: 'pc' | 'phone' }
export interface ProjectFile { name: string; size: number; mtime: number }

export const PROJECT_LIMITS = {
  name: 60, instructions: 8000, notes: 40_000, facts: 80, fact: 400, threads: 200, messages: 600,
  fileBytes: 1_000_000, files: 60, inlineChars: 24_000, readChars: 20_000, recapChars: 14_000,
};

const root = () => path.join(app.getPath('userData'), 'projects');
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-z0-9]{4,32}$/.test(id);
const dirOf = (id: string) => path.join(root(), id);
const now = () => new Date().toISOString();

/** 'context': what Claude is told changed (instructions, notes, files, memory); 'chat': only chats or messages. */
export type ProjectChange = 'context' | 'chat';
const listeners: Array<(projectId: string, kind: ProjectChange) => void> = [];
/** Called after any change to a project (its settings, memory, files, chats or messages). */
export const onProjectsChange = (cb: (projectId: string, kind: ProjectChange) => void) => { listeners.push(cb); };
const changed = (id: string, kind: ProjectChange = 'context') => { for (const cb of listeners) cb(id, kind); };

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

const cache = new Map<string, Project>();
export function getProject(id: unknown): Project | null {
  if (!validId(id)) return null;
  const hit = cache.get(id);
  if (hit) return hit;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'project.json'), 'utf8'));
    const p: Project = {
      id, name: String(j.name ?? 'Project'), instructions: String(j.instructions ?? ''), notes: String(j.notes ?? ''),
      speed: isSpeed(j.speed) ? j.speed : '', facts: Array.isArray(j.facts) ? j.facts : [], threads: Array.isArray(j.threads) ? j.threads : [],
      created: String(j.created ?? now()), updated: String(j.updated ?? now()),
    };
    cache.set(id, p);
    return p;
  } catch { return null; }
}
const isSpeed = (v: unknown): v is ProjectSpeed => v === '' || v === 'fast' || v === 'balanced' || v === 'best';

function save(p: Project, touch = true, kind: ProjectChange = 'context') {
  if (touch) p.updated = now();
  cache.set(p.id, p);
  writeJson(path.join(dirOf(p.id), 'project.json'), p);
  changed(p.id, kind);
}

/** All projects, most recently used first. */
export function listProjects(): Project[] {
  let ids: string[] = [];
  try { ids = fs.readdirSync(root(), { withFileTypes: true }).filter((d) => d.isDirectory() && validId(d.name)).map((d) => d.name); } catch { /* none yet */ }
  return ids.map(getProject).filter((p): p is Project => !!p).sort((a, b) => b.updated.localeCompare(a.updated));
}

const cleanName = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, PROJECT_LIMITS.name);

export function createProject(name: unknown, instructions = ''): Project {
  const p: Project = {
    id: 'p' + randomBytes(5).toString('hex'), name: cleanName(name) || 'New project', instructions: String(instructions).slice(0, PROJECT_LIMITS.instructions),
    notes: '', speed: '', facts: [], threads: [], created: now(), updated: now(),
  };
  save(p);
  return p;
}

export function updateProject(id: unknown, patch: { name?: unknown; instructions?: unknown; notes?: unknown; speed?: unknown }): Project | null {
  const p = getProject(id);
  if (!p) return null;
  if (patch.name !== undefined) p.name = cleanName(patch.name) || p.name;
  if (patch.instructions !== undefined) p.instructions = String(patch.instructions ?? '').slice(0, PROJECT_LIMITS.instructions);
  if (patch.notes !== undefined) p.notes = String(patch.notes ?? '').slice(0, PROJECT_LIMITS.notes);
  if (patch.speed !== undefined && isSpeed(patch.speed)) p.speed = patch.speed;
  save(p);
  return p;
}

export function deleteProject(id: unknown): boolean {
  const p = getProject(id);
  if (!p) return false;
  cache.delete(p.id);
  fs.rmSync(dirOf(p.id), { recursive: true, force: true });
  changed(p.id);
  return true;
}

/** Find a project by id or (part of) its name. */
export function findProject(q: unknown): Project | null {
  const s = String(q ?? '').trim().toLowerCase();
  if (!s) return null;
  const all = listProjects();
  return all.find((p) => p.id === s) ?? all.find((p) => p.name.toLowerCase() === s) ?? all.find((p) => p.name.toLowerCase().includes(s)) ?? null;
}

// ---- memory ------------------------------------------------------------------------------------------------------

export function addProjectFact(id: unknown, text: unknown): ProjectFact | string {
  const p = getProject(id);
  if (!p) return 'No such project.';
  const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, PROJECT_LIMITS.fact);
  if (!t) return 'Nothing to remember.';
  const same = p.facts.find((f) => f.text.toLowerCase() === t.toLowerCase());
  if (same) return same;
  const f = { id: 'm' + randomBytes(3).toString('hex'), text: t, at: now() };
  p.facts.push(f);
  if (p.facts.length > PROJECT_LIMITS.facts) p.facts.shift();
  save(p);
  return f;
}

export function forgetProjectFact(id: unknown, factId: unknown): boolean {
  const p = getProject(id);
  if (!p) return false;
  const n = p.facts.length;
  p.facts = p.facts.filter((f) => f.id !== factId);
  if (p.facts.length === n) return false;
  save(p);
  return true;
}

/** Add a dated line to the pinned notes (Claude's add_note). */
export function appendProjectNote(id: unknown, text: unknown): string | null {
  const p = getProject(id);
  const t = String(text ?? '').trim();
  if (!p || !t) return null;
  const line = `${new Date().toISOString().slice(0, 10)}: ${t}`;
  const notes = p.notes.trim() ? `${p.notes.trimEnd()}\n${line}` : line;
  if (notes.length > PROJECT_LIMITS.notes) return null;
  p.notes = notes;
  save(p);
  return line;
}

// ---- chats ---------------------------------------------------------------------------------------------------------

export function createThread(id: unknown, title = ''): Thread | null {
  const p = getProject(id);
  if (!p) return null;
  const t: Thread = { id: 't' + randomBytes(5).toString('hex'), title: cleanName(title) || 'New chat', sessionId: randomUUID(), started: false, created: now(), updated: now(), turns: 0 };
  p.threads.unshift(t);
  if (p.threads.length > PROJECT_LIMITS.threads) {
    for (const old of p.threads.splice(PROJECT_LIMITS.threads)) fs.rmSync(threadFile(p.id, old.id), { force: true });
  }
  save(p, true, 'chat');
  return t;
}

export function getThread(projectId: unknown, threadId: unknown): Thread | null {
  return getProject(projectId)?.threads.find((t) => t.id === threadId) ?? null;
}

/** The most recent chat in a project (made if there is none). */
export function latestThread(projectId: unknown): Thread | null {
  const p = getProject(projectId);
  if (!p) return null;
  return [...p.threads].sort((a, b) => b.updated.localeCompare(a.updated))[0] ?? createThread(p.id);
}

export function updateThread(projectId: unknown, threadId: unknown, patch: Partial<Pick<Thread, 'title' | 'started' | 'recap' | 'sessionId'>>): Thread | null {
  const p = getProject(projectId);
  const t = p?.threads.find((x) => x.id === threadId);
  if (!p || !t) return null;
  if (patch.title !== undefined) t.title = cleanName(patch.title) || t.title;
  if (patch.started !== undefined) t.started = patch.started;
  if (patch.sessionId !== undefined) t.sessionId = patch.sessionId;
  if (patch.recap !== undefined) { if (patch.recap) t.recap = true; else delete t.recap; }
  save(p, false, 'chat');
  return t;
}

/** Claude Code lost the session: start a new one, with a recap of the messages. */
export function restartThreadSession(projectId: unknown, threadId: unknown): Thread | null {
  return updateThread(projectId, threadId, { sessionId: randomUUID(), started: false, recap: true });
}

export function deleteThread(projectId: unknown, threadId: unknown): boolean {
  const p = getProject(projectId);
  if (!p) return false;
  const n = p.threads.length;
  p.threads = p.threads.filter((t) => t.id !== threadId);
  if (p.threads.length === n) return false;
  fs.rmSync(threadFile(p.id, String(threadId)), { force: true });
  save(p, true, 'chat');
  return true;
}

const threadFile = (projectId: string, threadId: string) => path.join(dirOf(projectId), 'threads', `${threadId}.json`);

export function threadMessages(projectId: unknown, threadId: unknown): ChatMessage[] {
  if (!getThread(projectId, threadId)) return [];
  try { const j = JSON.parse(fs.readFileSync(threadFile(String(projectId), String(threadId)), 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; }
}

/** Save one question and its answer; the first question names the chat. */
export function addExchange(projectId: unknown, threadId: unknown, q: ChatMessage, a: ChatMessage) {
  const p = getProject(projectId);
  const t = p?.threads.find((x) => x.id === threadId);
  if (!p || !t) return;
  const list = threadMessages(p.id, t.id);
  list.push({ ...q, text: q.text.slice(0, 20_000) }, { ...a, text: a.text.slice(0, 60_000) });
  if (list.length > PROJECT_LIMITS.messages) list.splice(0, list.length - PROJECT_LIMITS.messages);
  writeJson(threadFile(p.id, t.id), list);
  t.turns += 1;
  t.updated = now();
  if (t.title === 'New chat' && q.text.trim()) t.title = titleFrom(q.text);
  p.threads.sort((x, y) => y.updated.localeCompare(x.updated));
  save(p, true, 'chat');
}

export function titleFrom(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= 48) return one;
  const cut = one.slice(0, 48);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 30))}…`;
}

// ---- files -----------------------------------------------------------------------------------------------------

const filesDir = (id: string) => path.join(dirOf(id), 'files');

/** A file name that stays inside the files folder. */
export function safeFileName(name: unknown): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[<>:"|?*\u0000-\u001f]/g, '').replace(/^\.+/, '').trim().slice(0, 120);
  return clean || 'file.txt';
}

export function listProjectFiles(id: unknown): ProjectFile[] {
  const p = getProject(id);
  if (!p) return [];
  try {
    return fs.readdirSync(filesDir(p.id), { withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('.tmp')).map((e) => {
      const st = fs.statSync(path.join(filesDir(p.id), e.name));
      return { name: e.name, size: st.size, mtime: st.mtimeMs };
    }).sort((a, b) => a.name.localeCompare(b.name));
  } catch { return []; }
}

/** Add (or replace) a text file. Returns the saved name or a problem. */
export function addProjectFile(id: unknown, name: unknown, text: unknown): { name: string } | string {
  const p = getProject(id);
  if (!p) return 'No such project.';
  const t = typeof text === 'string' ? text : '';
  if (!t.trim()) return 'That file is empty.';
  if (t.includes('\u0000')) return 'Only text files can be added for now (notes, code, Markdown, CSV, JSON…).';
  if (Buffer.byteLength(t) > PROJECT_LIMITS.fileBytes) return 'Files up to 1 MB.';
  const n = safeFileName(name);
  const existing = listProjectFiles(p.id);
  if (existing.length >= PROJECT_LIMITS.files && !existing.some((f) => f.name === n)) return `A project holds up to ${PROJECT_LIMITS.files} files.`;
  writeText(path.join(filesDir(p.id), n), t);
  save(p);
  return { name: n };
}
function writeText(file: string, t: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, t);
  fs.renameSync(`${file}.tmp`, file);
}

export function removeProjectFile(id: unknown, name: unknown): boolean {
  const p = getProject(id);
  if (!p) return false;
  const f = path.join(filesDir(p.id), safeFileName(name));
  if (!fs.existsSync(f)) return false;
  fs.rmSync(f, { force: true });
  save(p);
  return true;
}

/** Part of a file, for Claude's read_file. */
export function readProjectFile(id: unknown, name: unknown, offset = 0): { text: string; total: number; next: number | null } | string {
  const p = getProject(id);
  if (!p) return 'No such project.';
  const files = listProjectFiles(p.id);
  const want = String(name ?? '').trim().toLowerCase();
  const f = files.find((x) => x.name.toLowerCase() === want) ?? files.find((x) => x.name.toLowerCase().includes(want));
  if (!f) return `No file called "${String(name)}". Files: ${files.map((x) => x.name).join(', ') || 'none'}.`;
  const all = fs.readFileSync(path.join(filesDir(p.id), f.name), 'utf8');
  const start = Math.max(0, Math.min(Math.floor(offset) || 0, all.length));
  const end = Math.min(all.length, start + PROJECT_LIMITS.readChars);
  return { text: all.slice(start, end), total: all.length, next: end < all.length ? end : null };
}

/** Claude Code's working folder for this project. */
export function projectWorkspace(id: string): string {
  const d = path.join(dirOf(id), 'workspace');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// ---- what Claude is told -----------------------------------------------------------------------------------------

/** The project part of Claude's instructions: what the project is, its notes, files, memory, and a recap if needed. */
export function projectPrompt(projectId: string, threadId: string): string {
  const p = getProject(projectId);
  if (!p) return '';
  const t = p.threads.find((x) => x.id === threadId);
  const parts: string[] = [
    `You are working inside the user's project "${p.name}". This is a long-running chat they come back to over days or weeks, in Ava's Projects window (or on their phone), not a quick cursor answer: answers can be as long and detailed as the work needs, with headings, lists and code blocks where they help. Earlier messages of this chat are part of the conversation.`,
    'Project tools: project_memory saves a lasting fact or decision about this project (prefer it over remember, which is for facts about the user in general), or forgets one; project_note adds a dated line to the pinned notes; read_project_file reads a project file in full. When a decision is made or something important is settled, save it with project_memory so other chats in this project know it too.',
  ];
  if (p.instructions.trim()) parts.push(`The user's instructions for this project:\n${p.instructions.trim()}`);
  if (p.facts.length) parts.push(`Project memory (ids for forgetting):\n${p.facts.map((f) => `- [${f.id}] ${f.text}`).join('\n')}`);
  if (p.notes.trim()) parts.push(`Pinned notes:\n${p.notes.trim()}`);
  const files = listProjectFiles(p.id);
  if (files.length) {
    let budget = PROJECT_LIMITS.inlineChars;
    const shown: string[] = [], listed: string[] = [];
    for (const f of [...files].sort((a, b) => a.size - b.size)) {
      if (f.size <= budget) {
        const text = fs.readFileSync(path.join(filesDir(p.id), f.name), 'utf8');
        if (text.length <= budget) { budget -= text.length; shown.push(`<file name="${f.name}">\n${text}\n</file>`); continue; }
      }
      listed.push(`- ${f.name} (${Math.ceil(f.size / 1024)} KB, read it with read_project_file)`);
    }
    parts.push(['Project files:', ...shown, ...(listed.length ? ['Larger files, not shown here:', ...listed] : [])].join('\n'));
  }
  if (t?.recap) {
    const msgs = threadMessages(p.id, t.id);
    const lines: string[] = [];
    let n = 0;
    for (let i = msgs.length - 1; i >= 0 && n < PROJECT_LIMITS.recapChars; i--) {
      const m = msgs[i];
      const s = `${m.role === 'user' ? 'User' : 'You'}: ${m.text.slice(0, 2500)}`;
      lines.unshift(s);
      n += s.length;
    }
    if (lines.length) parts.push(`This chat's earlier messages (your saved copy of the conversation was lost, so here they are, most recent last):\n${lines.join('\n\n')}`);
  }
  return parts.join('\n\n');
}

/** For the window and the phone: projects without their chats' messages. */
export function projectSummary(p: Project) {
  return {
    id: p.id, name: p.name, instructions: p.instructions, notes: p.notes, speed: p.speed, facts: p.facts,
    threads: p.threads.map((t) => ({ id: t.id, title: t.title, updated: t.updated, turns: t.turns })),
    files: listProjectFiles(p.id), updated: p.updated,
  };
}
export type ProjectInfo = ReturnType<typeof projectSummary>;

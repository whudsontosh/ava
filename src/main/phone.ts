// The phone, part 2: a small private web server on this PC that serves Ava's phone app and its API. It listens
// only on 127.0.0.1; Tailscale Serve (see tailscale.ts) makes it reachable from your own devices, anywhere, over
// HTTPS. Every API call needs a device token from pairing (a QR code in Settings → Phone).
//
// The phone has its own conversation with Ava (same tools, same memory); questions Ava asks while working (allow
// this app? run this workflow?) go to the phone, since you're not at the PC.
import { app, clipboard, nativeImage, shell } from 'electron';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { ChatEvent } from '../shared/api';
import { Agent } from './agent';
import { captureRect, mouseMonitor } from './capture';
import { MACHINE } from './platform';
import { homeData, syncHome } from './home';
import { addHistory } from './history';
import { log } from './log';
import { sdkServers } from './mcp';
import { saveNote } from './notes';
import { avaTools, makeAllowMcp, runMod, systemPromptText, toolContext } from './overlay';
import { addDevice, deviceForToken, listDevices, notifyPhone, noticesSince, onNotice, safeName, setPush, shareDir, vapidKeys, type PhoneDevice } from './phonePush';
import { getSettings } from './settings';
import { clientIp, Guard } from './guard';
import { assetLinks } from './assetlinks';
import { notesProxy, vaultDownload, vaultList, vaultPaired, vaultPairCode, vaultSearch, vaultStatus, vaultUpload } from './vault';
import { onNoteChange } from './notesTools';
import { findWorkflow } from './workflows';
import { cancelStop, noteAttempt, onStudyChange, requestStop, setStudySettings, startStudy, studyState } from './study';
import { ProjectChat } from './projectChat';
import { createThread, getProject, getThread, latestThread, listProjects, projectSummary, threadMessages } from './projects';

const ROOT = path.join(__dirname, '..', '..');

// ---- pairing ----------------------------------------------------------------------------------------------------
let pairing: { code: string; until: number } | null = null;
/** A one-time pairing code (10 minutes) for the QR in Settings. */
export function newPairCode(): string {
  pairing = { code: randomBytes(18).toString('base64url'), until: Date.now() + 10 * 60_000 };
  return pairing.code;
}

// ---- live events to phones (server-sent events) ---------------------------------------------------------------------
const clients = new Map<http.ServerResponse, PhoneDevice>();
const connListeners = new Set<() => void>();
/** Called when a phone opens or closes the app. */
export const onConnectionsChange = (fn: () => void) => { connListeners.add(fn); return () => connListeners.delete(fn); };
const connChanged = () => { for (const fn of connListeners) fn(); };
function send(type: string, data: unknown) {
  const line = `data: ${JSON.stringify({ type, data })}\n\n`;
  for (const res of clients.keys()) { try { res.write(line); } catch { clients.delete(res); } }
}
setInterval(() => { for (const res of clients.keys()) { try { res.write(': keep-alive\n\n'); } catch { clients.delete(res); } } }, 25_000).unref();

// ---- questions Ava asks, answered on the phone -------------------------------------------------------------------
const confirms = new Map<string, (yes: boolean) => void>();
const confirmInfo = new Map<string, { id: string; title: string; detail: string }>();
function askPhone(title: string, detail: string): Promise<boolean> {
  const id = randomUUID();
  return new Promise((resolve) => {
    const done = (yes: boolean) => { confirms.delete(id); confirmInfo.delete(id); send('confirm-done', { id }); resolve(yes); };
    confirms.set(id, done);
    confirmInfo.set(id, { id, title, detail });
    send('confirm', { id, title, detail });
    if (!clients.size) void notifyPhone('Ava needs your OK', `${title} ${detail}`.slice(0, 200), { tag: 'confirm' });
    setTimeout(() => { if (confirms.has(id)) done(false); }, 120_000);
  });
}

// ---- the phone's conversation -------------------------------------------------------------------------------------
let stopped = false;
const answers = new Map<string, { q: string; text: string }>();
let lastQuestion = '';
const allowed = new Set<string>();
function out(e: ChatEvent) {
  send('chat', e);
  if (e.type === 'delta') { const a = answers.get(e.id); if (a) a.text += e.text; }
  if (e.type === 'done') {
    const a = answers.get(e.id);
    if (a) { addHistory(`📱 ${a.q}`, a.text); answers.delete(e.id); }
    if (!clients.size && a) void notifyPhone('Ava answered', a.text.replace(/[#*_`>]/g, '').slice(0, 200), { tag: 'answer' });
  }
}
let agent: Agent | null = null;
function phoneAgent(): Agent {
  if (agent) return agent;
  const base = toolContext();
  const ctx = {
    ...base,
    confirm: askPhone,
    stopped: () => stopped || base.stopped(),
    status: (t: string | null) => { base.status(t); send('status', t); },
    allowedApps: allowed,
  };
  agent = new Agent(out, {
    system: () => `${systemPromptText()}\n\nThe user is talking to you from their PHONE (paired with Ava), probably away from their PC. Keep answers short for a small screen; visuals you draw appear on the phone. You can still use their PC: app control acts on the PC they can't see, so take a look screenshot to check results and tell them what you did. Any permission question (apps, connections, mods) is asked on their phone. send_to_phone puts PC files in the phone's Files tab.`,
    builtinTools: () => (getSettings().webSearch ? ['WebSearch', 'WebFetch'] : []),
    tools: avaTools(out, ctx),
    mcpServers: sdkServers,
    allowMcp: makeAllowMcp(askPhone, allowed),
  });
  return agent;
}

// ---- notes: Ava checks handwritten pages the tablet sends -------------------------------------------------------------
const NOTE_RULES = [
  "The user is in the Notes part of the Ava app on their tablet, writing by hand with a pen. Their notes are stored on their Pi. You get pictures of the note's pages; the numbers in each page's left margin are line numbers for your marks (they aren't part of the notes).",
  "Work with the note_ tools and the note id you're given: note_mark beside lines (fix = a mistake, with the correct version; gap = something missing or unclear; note = a helpful comment), note_text (tidy = a clean typed version in Markdown with $…$ maths; transcript = plain text of one page), note_diagram (a labelled SVG diagram beside a line), note_quiz (practice questions with answers). Never pretend to change their handwriting.",
  'Whenever you read a page, also save its transcript with note_text kind transcript (so their handwriting becomes searchable), unless a transcript of that page was saved already and the page has not changed.',
  'Be a kind, precise tutor: correct real mistakes only (facts, formulas, working, key terms), not handwriting style. If a page is fine, say so. Your reply shows in a side panel: a few sentences, no long lists (the marks hold the details).',
].join(' ');
const NOTE_MODES: Record<string, string> = {
  fix: 'Check this page for mistakes and mark each with note_mark kind fix, giving the correct version.',
  gaps: 'Find what is missing, unclear or worth adding on this page; mark each with note_mark kind gap.',
  tidy: 'Write a clean typed version of the whole note with note_text kind tidy (Markdown, headings and lists where they help, maths as $…$).',
  quiz: 'Make a practice quiz (6 to 10 questions with short answers) from this note with note_quiz.',
  diagram: 'Add one clear labelled diagram that would help this page with note_diagram, next to the line it belongs to.',
};
let notesAgent: Agent | null = null;
let notesFor = '';
function noteAgent(): Agent {
  if (notesAgent) return notesAgent;
  const base = toolContext();
  notesAgent = new Agent((e) => send('chat', e), {
    system: () => `${systemPromptText()}\n\n${NOTE_RULES}`,
    builtinTools: () => (getSettings().webSearch ? ['WebSearch', 'WebFetch'] : []),
    tools: avaTools((e) => send('chat', e), { ...base, confirm: askPhone, stopped: () => stopped || base.stopped(), status: (t: string | null) => { base.status(t); send('status', t); }, allowedApps: allowed }),
    mcpServers: sdkServers,
    allowMcp: makeAllowMcp(askPhone, allowed),
  });
  return notesAgent;
}
onNoteChange((id) => send('note', { id }));
onNotice((n) => send('notify', n));
onStudyChange((s) => send('study', s));

// A project chat on the phone (its own Agent; the Projects window has another, see projectChat.ts).
let projectChat: ProjectChat | null = null;
const projectAnswers = new Map<string, { text: string; name: string }>();
function phoneProjectChat(): ProjectChat {
  if (projectChat) return projectChat;
  const base = toolContext();
  projectChat = new ProjectChat({
    out: (e) => {
      send('chat', e);
      const a = projectAnswers.get(e.id);
      if (a && e.type === 'delta') a.text += e.text;
      if (a && (e.type === 'done' || e.type === 'error')) {
        projectAnswers.delete(e.id);
        if (!clients.size && e.type === 'done') void notifyPhone(`Ava · ${a.name}`, a.text.replace(/[#*_`>]/g, '').slice(0, 200), { tag: 'answer' });
      }
    },
    system: () => `${systemPromptText()}\n\nThe user is in this project chat from their PHONE, probably away from their PC: the overlay's rule about very short answers doesn't apply, but keep paragraphs short and tables narrow for a small screen. Visuals appear on the phone. Any permission question is asked on their phone.`,
    tools: avaTools,
    ctx: { ...base, confirm: askPhone, stopped: () => stopped || base.stopped(), status: (t: string | null) => { base.status(t); send('status', t); }, allowedApps: allowed },
    allowMcp: makeAllowMcp(askPhone, allowed),
    from: 'phone',
  });
  return projectChat;
}

// ---- HTTP ----------------------------------------------------------------------------------------------------------
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
};
// Only these folders are served (the phone app, its scripts, the fonts).
const STATIC = [['/ui/', 'ui'], ['/dist/ui/', path.join('dist', 'ui')], ['/node_modules/@fontsource/', path.join('node_modules', '@fontsource')], ['/node_modules/katex/dist/', path.join('node_modules', 'katex', 'dist')]] as const;

function headers(res: http.ServerResponse, type: string, extra: Record<string, string> = {}) {
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
}
function json(res: http.ServerResponse, code: number, body: unknown) {
  headers(res, 'application/json; charset=utf-8');
  res.statusCode = code;
  res.end(JSON.stringify(body));
}
async function body(req: http.IncomingMessage, max = 1_000_000): Promise<any> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new Error('too big'); chunks.push(c as Buffer); }
  const t = Buffer.concat(chunks).toString('utf8');
  return t ? JSON.parse(t) : {};
}

const icons = new Map<number, Buffer>();
function icon(size: number): Buffer {
  if (!icons.has(size)) icons.set(size, nativeImage.createFromPath(path.join(ROOT, 'assets', 'icon.png')).resize({ width: size, height: size, quality: 'best' }).toPNG());
  return icons.get(size)!;
}

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  let p = url.pathname;
  if (p === '/' || p === '/index.html') p = '/ui/phone.html';
  if (p === '/sw.js') {
    headers(res, TYPES['.js'], { 'Service-Worker-Allowed': '/' });
    res.end(await fs.promises.readFile(path.join(ROOT, 'ui', 'phone-sw.js')));
    return true;
  }
  if (p === '/.well-known/assetlinks.json') {
    headers(res, 'application/json');
    res.end(JSON.stringify(assetLinks()));
    return true;
  }
  if (p === '/manifest.webmanifest') {
    headers(res, TYPES['.webmanifest']);
    res.end(JSON.stringify({
      name: 'Ava', short_name: 'Ava', start_url: '/', scope: '/', display: 'standalone', orientation: 'any',
      background_color: '#061113', theme_color: '#5fd3e0', description: 'Your desktop assistant, on your phone.',
      icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    }));
    return true;
  }
  const im = /^\/icon-(192|512)\.png$/.exec(p);
  if (im) { headers(res, 'image/png'); res.end(icon(Number(im[1]))); return true; }
  for (const [prefix, dir] of STATIC) {
    if (!p.startsWith(prefix)) continue;
    const base = path.join(ROOT, dir);
    const full = path.normalize(path.join(base, decodeURIComponent(p.slice(prefix.length))));
    if (!full.startsWith(base + path.sep)) return false;
    const type = TYPES[path.extname(full)];
    if (!type) return false;
    try {
      const data = await fs.promises.readFile(full);
      // connect-src https: lets the Notes tab reach your Pi's own address directly (with its own key).
      headers(res, type, p.endsWith('.html') ? { 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self' https:; media-src 'self'; frame-ancestors 'none'" } : {});
      res.end(data);
      return true;
    } catch { return false; }
  }
  return false;
}

/** Everything under Ava Share, for the Files tab. */
async function listFiles() {
  const root = shareDir();
  const out: { path: string; name: string; folder: string; size: number; mtime: number }[] = [];
  const walk = async (dir: string, depth: number) => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) await walk(full, depth + 1);
      else if (e.isFile()) {
        const st = await fs.promises.stat(full);
        out.push({ path: path.relative(root, full).split(path.sep).join('/'), name: e.name, folder: path.relative(root, dir) || '', size: st.size, mtime: st.mtimeMs });
      }
      if (out.length >= 500) return;
    }
  };
  await walk(root, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}
function sharePath(rel: string): string | null {
  const root = shareDir();
  const full = path.normalize(path.join(root, rel));
  return full.startsWith(root + path.sep) ? full : null;
}

const guard = new Guard();
/** Changes every start: lets Ava check that its public address really leads back to this PC. */
export const serverNonce = randomBytes(12).toString('hex');

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const p = url.pathname;
  const m = req.method ?? 'GET';
  if (p === '/api/ping') return json(res, 200, { ava: true, nonce: serverNonce });
  const ip = clientIp(req.headers, req.socket.remoteAddress);
  const lockedOut = () => {
    const wait = guard.blocked(ip);
    if (!wait) return false;
    res.setHeader('Retry-After', String(wait));
    json(res, 429, { error: `Too many wrong attempts. Try again in ${Math.ceil(wait / 60)} min.` });
    return true;
  };
  // Pairing is the only call without a token.
  if (p === '/api/pair' && m === 'POST') {
    if (lockedOut()) return;
    const b = await body(req, 10_000);
    if (!pairing || Date.now() > pairing.until || String(b.code ?? '') !== pairing.code) {
      if (guard.fail(ip)) log('phone: locked out', ip, 'after wrong pairing codes');
      return json(res, 403, { error: 'That pairing code expired. Make a new one in Ava → Settings → Phone.' });
    }
    pairing = null;
    const { device, token } = addDevice(String(b.name ?? 'Phone'));
    log('phone paired:', device.name);
    return json(res, 200, { token, device: { id: device.id, name: device.name }, pc: os.hostname() });
  }
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || (p === '/api/events' || p === '/api/file' || p === '/api/screen' || p === '/api/vault/file' ? url.searchParams.get('token') : null);
  const dev = deviceForToken(token);
  if (!dev) {
    if (lockedOut()) return;
    if (guard.fail(ip)) log('phone: locked out', ip, 'after wrong tokens');
    return json(res, 401, { error: 'not paired' });
  }
  guard.ok(ip);
  // Refuse cross-site requests from pages open in a browser on this PC.
  const origin = req.headers.origin;
  // Tailscale passes the phone's Host through (and adds X-Forwarded-Host); a page from anywhere else is refused.
  const hosts = [req.headers.host, req.headers['x-forwarded-host']].flat().filter(Boolean).map((h) => String(h).split(',')[0].trim().toLowerCase());
  if (origin && m !== 'GET') { let oh = ''; try { oh = new URL(origin).host.toLowerCase(); } catch { /* bad origin */ } if (!hosts.includes(oh)) return json(res, 403, { error: 'wrong origin' }); }

  switch (`${m} ${p}`) {
    case 'GET /api/me': return json(res, 200, { device: { id: dev.id, name: dev.name, push: !!dev.push }, pc: os.hostname(), version: app.getVersion() });
    case 'GET /api/events': {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': hello\n\n');
      clients.set(res, dev);
      for (const c of confirmInfo.values()) res.write(`data: ${JSON.stringify({ type: 'confirm', data: c })}\n\n`);
      connChanged();
      req.on('close', () => { clients.delete(res); connChanged(); });
      return;
    }
    case 'GET /api/home': return json(res, 200, await homeData());
    case 'POST /api/sync': syncHome(); return json(res, 200, { ok: true });
    case 'POST /api/ask': {
      const b = await body(req);
      const text = String(b.text ?? '').trim().slice(0, 8000);
      if (!text) return json(res, 400, { error: 'empty' });
      stopped = false;
      if (b.project) {
        if (!getThread(b.project, b.thread)) return json(res, 404, { error: 'That project chat is gone. Pick another.' });
        const pc = phoneProjectChat();
        pc.open(String(b.project), String(b.thread));
        const r = await pc.send(text);
        if ('error' in r) return json(res, 409, r);
        projectAnswers.set(r.id, { text: '', name: getProject(b.project)?.name ?? 'Project' });
        return json(res, 200, r);
      }
      lastQuestion = text;
      const r = await phoneAgent().send(text);
      answers.set(r.id, { q: text, text: '' });
      return json(res, 200, r);
    }
    case 'POST /api/stop': stopped = true; agent?.stop(); projectChat?.stop(); notesAgent?.stop(); return json(res, 200, { ok: true });
    case 'GET /api/projects': return json(res, 200, { projects: listProjects().map((p) => { const s = projectSummary(p); return { id: s.id, name: s.name, threads: s.threads, updated: s.updated }; }) });
    case 'GET /api/project-chat': {
      const pid = url.searchParams.get('project') ?? '';
      const t = url.searchParams.get('thread') || latestThread(pid)?.id;
      if (!getProject(pid) || !t) return json(res, 404, { error: 'No such project.' });
      return json(res, 200, { thread: t, messages: threadMessages(pid, t).slice(-80) });
    }
    case 'POST /api/project-chat': {
      const b = await body(req);
      const t = createThread(b.project);
      return t ? json(res, 200, { thread: t.id }) : json(res, 404, { error: 'No such project.' });
    }
    case 'POST /api/reset': agent?.clear(); allowed.clear(); return json(res, 200, { ok: true });
    case 'POST /api/confirm': { const b = await body(req); confirms.get(String(b.id))?.(!!b.yes); return json(res, 200, { ok: true }); }
    case 'POST /api/note': { const b = await body(req); try { return json(res, 200, { saved: saveNote(String(b.text ?? '')) }); } catch (e) { return json(res, 400, { error: (e as Error).message }); } }
    case 'POST /api/workflow': {
      const b = await body(req);
      const wf = findWorkflow(String(b.id ?? ''));
      if (!wf) return json(res, 404, { error: 'No such workflow.' });
      json(res, 200, { ok: true });
      const result = await runMod(wf, { source: 'phone', confirm: askPhone });
      send('toast', result);
      if (!clients.size) void notifyPhone('Workflow', result, { tag: 'workflow' });
      return;
    }
    case 'POST /api/open': {
      const b = await body(req);
      const u = String(b.url ?? '').trim();
      if (!/^https?:\/\/[^\s]+$/i.test(u) || u.length > 4000) return json(res, 400, { error: 'Only web links (http or https) can be opened on the PC.' });
      await shell.openExternal(u);
      return json(res, 200, { ok: true });
    }
    case 'GET /api/clipboard': return json(res, 200, { text: (await clipboard.readText()).slice(0, 100_000) });
    case 'POST /api/clipboard': { const b = await body(req, 400_000); await clipboard.writeText(String(b.text ?? '').slice(0, 200_000)); return json(res, 200, { ok: true }); }
    case 'GET /api/screen': {
      const mon = mouseMonitor();
      const cap = mon ? await captureRect(mon) : null;
      if (!cap) return json(res, 500, { error: `Couldn't capture the ${MACHINE}'s screen.` });
      let img = cap.image;
      if (cap.width > 1600) img = img.resize({ width: 1600, quality: 'good' });
      headers(res, 'image/jpeg');
      return res.end(img.toJPEG(72));
    }
    case 'POST /api/lock':
      if (process.platform === 'win32') spawn('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
      // macOS: put the displays to sleep, which locks the Mac when "Require password after sleep" is on (the default).
      else if (process.platform === 'darwin') spawn('/usr/bin/pmset', ['displaysleepnow'], { detached: true, stdio: 'ignore' }).unref();
      return json(res, 200, { ok: true });
    case 'GET /api/files': return json(res, 200, { files: await listFiles(), folder: shareDir() });
    case 'GET /api/file': {
      const full = sharePath(url.searchParams.get('path') ?? '');
      if (!full || !fs.existsSync(full)) return json(res, 404, { error: 'No such file.' });
      const st = await fs.promises.stat(full);
      headers(res, 'application/octet-stream', { 'Content-Length': String(st.size), 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(full))}` });
      fs.createReadStream(full).pipe(res);
      return;
    }
    case 'POST /api/upload': {
      const dir = shareDir('From phone');
      const name = safeName(dir, url.searchParams.get('name') ?? 'upload');
      const max = 2 * 1024 ** 3;
      const len = Number(req.headers['content-length'] ?? 0);
      if (len > max) return json(res, 413, { error: 'Files up to 2 GB.' });
      const tmp = path.join(dir, `.${name}.part`);
      const ws = fs.createWriteStream(tmp);
      let n = 0, failed = false;
      for await (const c of req) {
        n += (c as Buffer).length;
        if (n > max) { failed = true; break; }
        if (!ws.write(c)) await new Promise((r) => ws.once('drain', r));
      }
      await new Promise((r) => ws.end(r));
      if (failed) { fs.promises.unlink(tmp).catch(() => {}); return json(res, 413, { error: 'Files up to 2 GB.' }); }
      await fs.promises.rename(tmp, path.join(dir, name));
      log('phone upload:', name, n);
      return json(res, 200, { name, size: n, folder: dir });
    }
    // ---- Pi storage, through this PC (the Pi itself stays private to the home network) ----
    case 'GET /api/vault': {
      if (!vaultPaired()) return json(res, 200, { paired: false });
      try {
        const where = url.searchParams.get('path') ?? '';
        const q = url.searchParams.get('q');
        if (q) { const r = await vaultSearch(q, where, false, 100); return json(res, 200, { paired: true, path: where, items: r.items, search: q }); }
        const [l, st] = await Promise.all([vaultList(where), where ? Promise.resolve(null) : vaultStatus()]);
        return json(res, 200, { paired: true, path: l.path, items: l.items, total: l.total, ...(st ? { name: st.name, free: st.free, totalBytes: st.total } : {}) });
      } catch (e) { return json(res, 502, { paired: true, error: (e as Error).message }); }
    }
    case 'GET /api/vault/file': {
      try {
        const r = await vaultDownload(url.searchParams.get('path') ?? '', typeof req.headers.range === 'string' ? req.headers.range : undefined);
        const pass: Record<string, string> = {};
        for (const h of ['content-length', 'content-range', 'accept-ranges', 'content-disposition']) if (r.headers[h]) pass[h] = String(r.headers[h]);
        res.writeHead(r.status, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...pass });
        r.res!.pipe(res);
        req.on('close', () => r.res!.destroy());
      } catch (e) { return json(res, 502, { error: (e as Error).message }); }
      return;
    }
    case 'POST /api/vault/upload': {
      const len = Number(req.headers['content-length'] ?? -1);
      if (!(len >= 0)) return json(res, 411, { error: 'Uploads need a size.' });
      try {
        const r = await vaultUpload(url.searchParams.get('path') ?? '', url.searchParams.get('name') ?? 'upload', req, len);
        log('phone → Pi:', r.item.path, len);
        return json(res, 200, { item: r.item });
      } catch (e) { return json(res, 502, { error: (e as Error).message }); }
    }
    // ---- notes ----
    case 'POST /api/notes/direct': {
      // The tablet pairs with the Pi itself, so it can save notes without this PC: get a one-time code and the
      // Pi's public address (set with "sudo ava-vault public on" on the Pi).
      if (!vaultPaired()) return json(res, 409, { error: 'Pair your Pi first: Ava → Settings → Storage.' });
      try {
        const r = await vaultPairCode();
        if (!r.public_url) return json(res, 409, { error: 'Your Pi has no public address yet. On the Pi run: sudo ava-vault public on', piName: r.name });
        return json(res, 200, { url: r.public_url, code: r.code, name: r.name });
      } catch (e) { return json(res, 502, { error: (e as Error).message }); }
    }
    case 'GET /api/notes/via': case 'POST /api/notes/via': case 'PUT /api/notes/via': {
      if (!vaultPaired()) return json(res, 409, { error: 'Notes are kept on your Pi: pair it in Ava → Settings → Storage.' });
      const sub = url.searchParams.get('sub') ?? '';
      const q = Object.fromEntries([...url.searchParams.entries()].filter(([k]) => k !== 'sub' && k !== 'token'));
      try {
        const b = m === 'GET' ? undefined : await body(req, 32_000_000);
        const r = await notesProxy(m as 'GET', sub, q, b);
        return json(res, r.status, r.body);
      } catch (e) { return json(res, 502, { error: (e as Error).message }); }
    }
    case 'POST /api/notes/ask': {
      const b = await body(req, 16_000_000);
      const id = String(b.id ?? '');
      if (!/^n[0-9a-z]{6,24}$/.test(id)) return json(res, 400, { error: 'Open a note first.' });
      const mode = String(b.mode ?? 'chat');
      const pages = (Array.isArray(b.pages) ? b.pages : []).slice(0, 6)
        .filter((p: { data?: unknown }) => typeof p?.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(p.data as string) && (p.data as string).length < 4_000_000)
        .map((p: { page: number; data: string }) => ({ data: p.data, note: `[Page ${Number(p.page) || 1} of note ${id}. Line numbers in the left margin are for your marks.]` }));
      const text = [
        `Note ${id}: "${String(b.title ?? '').slice(0, 120)}"${b.folder ? ` in ${String(b.folder).slice(0, 120)}` : ''}. The user is looking at page ${Number(b.page) || 1} of ${Number(b.pageCount) || pages.length || 1}.`,
        NOTE_MODES[mode] ?? '',
        String(b.text ?? '').slice(0, 8000),
      ].filter(Boolean).join('\n');
      stopped = false;
      const a = noteAgent();
      if (notesFor !== id) { a.clear(); notesFor = id; }
      return json(res, 200, await a.send(text, pages));
    }
    // Study mode: this PC holds the session; phones and tablets enforce it themselves.
    case 'GET /api/study': return json(res, 200, studyState());
    case 'POST /api/study/start': { const b = await body(req); return json(res, 200, startStudy({ minutes: Number(b.minutes) || 50, pomodoro: typeof b.pomodoro === 'boolean' ? b.pomodoro : undefined, source: 'button' })); }
    case 'POST /api/study/stop': return json(res, 200, requestStop());
    case 'POST /api/study/cancel-stop': return json(res, 200, cancelStop());
    case 'POST /api/study/settings': { const b = await body(req); const r = setStudySettings(b ?? {}); return json(res, 200, { ...r.state, error: r.error }); }
    case 'POST /api/study/attempt': { const b = await body(req); noteAttempt(String(b.what ?? ''), dev.name); return json(res, 200, { ok: true }); }
    case 'GET /api/notifications': return json(res, 200, noticesSince(Number(url.searchParams.get('since')) || 0));
    case 'GET /api/push-key': return json(res, 200, { key: (await vapidKeys()).publicKey });
    case 'POST /api/push': { const b = await body(req); setPush(dev.id, b.subscription ?? null); return json(res, 200, { ok: true }); }
    case 'POST /api/push-test': await notifyPhone('Ava', 'Notifications work. You will hear from me here.', { tag: 'test' }); return json(res, 200, { ok: true });
  }
  void lastQuestion;
  return json(res, 404, { error: 'unknown' });
}

let server: http.Server | null = null;
let listening = false;
export const phoneServerUp = () => listening;

export function startPhoneServer() {
  if (server) return;
  const port = getSettings().phonePort;
  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (await serveStatic(req, res, url)) return;
      res.statusCode = 404; res.end('Not found');
    } catch (e) {
      log('phone server error:', e);
      if (!res.headersSent) json(res, 500, { error: e instanceof Error ? e.message : String(e) });
      else res.end();
    }
  });
  server.on('error', (e) => { log('phone server could not start:', e); listening = false; server = null; connChanged(); });
  server.listen(port, '127.0.0.1', () => { listening = true; log('phone server on 127.0.0.1:' + port); connChanged(); });
}

export function stopPhoneServer() {
  for (const res of clients.keys()) { try { res.end(); } catch { /* gone */ } }
  clients.clear();
  server?.close();
  server = null; listening = false;
  connChanged();
  agent?.clear(); agent = null;
  projectChat?.release(); projectChat = null;
  notesAgent?.clear(); notesAgent = null; notesFor = '';
}

/** Phones that are connected right now (the app is open). */
export const connectedPhones = () => [...new Set([...clients.values()].map((d) => d.id))];
export { listDevices };

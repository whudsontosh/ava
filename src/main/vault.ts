// Pi storage ("Ava Vault"): files on a Raspberry Pi (or spare PC) on your home network that Ava can search, read,
// organize and save to. The Pi runs pi/ava_vault.py (installed by pi/install.sh). It speaks HTTPS with its own
// certificate: Ava checks it against the pairing code once, then trusts only that certificate (so nothing else on the
// network can pretend to be your Pi). Ava's key for the Pi is kept encrypted (DPAPI) with the certificate.
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { log } from './log';
import { deleteSecret, getSecret, saveSecret } from './secrets';
import { getSettings, updateSettings } from './settings';

const SECRET = 'vault';
export const VAULT_PORT = 47200;
export interface VaultItem { name?: string; path: string; type: 'dir' | 'file' | 'link'; size: number; mtime: string | null; snippet?: string }
export interface VaultStatus {
  paired: boolean; address: string; name: string; online: boolean; message: string;
  root?: string; free?: number; total?: number; indexed?: number; pdf?: boolean; version?: string;
}
interface Saved { token: string; cert: string; fp: string }

/** "192.168.1.50", "pi.local:47200", "https://pi:47200/" → host:port. Exported for tests. */
export function cleanAddress(raw: string): string | null {
  let s = String(raw ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!s) return null;
  if (!/:\d+$/.test(s)) s = `${s}:${VAULT_PORT}`;
  const m = /^([a-z0-9.-]+|\[[0-9a-f:]+\]):(\d{1,5})$/i.exec(s);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) return null;
  return `${m[1].toLowerCase()}:${m[2]}`;
}

/** "K7QM-2XPA-9f3c1e" → the secret part and the certificate check. Exported for tests. */
export function parseCode(raw: string): { secret: string; fp: string } | null {
  const s = String(raw ?? '').trim().replace(/\s+/g, '');
  const m = /^([A-Za-z0-9]{4})-?([A-Za-z0-9]{4})-?([0-9a-fA-F]{6})$/.exec(s);
  return m ? { secret: `${m[1]}${m[2]}`.toUpperCase(), fp: m[3].toLowerCase() } : null;
}

const split = (addr: string) => { const i = addr.lastIndexOf(':'); return { host: addr.slice(0, i).replace(/^\[|\]$/g, ''), port: Number(addr.slice(i + 1)) }; };

/** Fetch the Pi's certificate (not trusted yet: the caller checks it against the pairing code). */
function peekCert(addr: string): Promise<{ pem: string; fp: string }> {
  const { host, port } = split(addr);
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, rejectUnauthorized: false, servername: /^[\d.]+$|:/.test(host) ? undefined : host, timeout: 8000 }, () => {
      const c = sock.getPeerCertificate(true);
      sock.end();
      if (!c?.raw) return reject(new Error('The Pi sent no certificate.'));
      const pem = `-----BEGIN CERTIFICATE-----\n${c.raw.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
      resolve({ pem, fp: crypto.createHash('sha256').update(c.raw).digest('hex') });
    });
    sock.on('timeout', () => { sock.destroy(); reject(new Error(`No answer from ${addr}.`)); });
    sock.on('error', (e) => reject(friendlyNetError(e, addr)));
  });
}

function friendlyNetError(e: unknown, addr: string): Error {
  const code = (e as NodeJS.ErrnoException)?.code ?? '';
  if (code === 'ECONNREFUSED') return new Error(`${addr} answered, but Ava Vault isn't running there. On the Pi: sudo systemctl status ava-vault`);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new Error(`Can't find ${split(addr).host} on your network. Use the Pi's address (like 192.168.1.50).`);
  if (['EHOSTUNREACH', 'ETIMEDOUT', 'ENETUNREACH', 'ECONNRESET'].includes(code)) return new Error(`Can't reach ${addr}. Is the Pi on and on the same network as this PC?`);
  return e instanceof Error ? e : new Error(String(e));
}

let saved: Saved | null | undefined;
async function load(): Promise<Saved | null> {
  if (saved !== undefined) return saved;
  try { saved = JSON.parse((await getSecret(SECRET)) ?? 'null'); } catch { saved = null; }
  return saved ?? null;
}

/** Pair with a Pi: check its certificate against the code, then trade the code for Ava's own key. */
export async function pairVault(address: string, code: string, deviceName: string): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const addr = cleanAddress(address);
  if (!addr) return { ok: false, error: "That address doesn't look right. It's like 192.168.1.50 (the installer shows it)." };
  const c = parseCode(code);
  if (!c) return { ok: false, error: "That code doesn't look right. It's like K7QM-2XPA-9f3c1e (the installer shows it; sudo ava-vault pair makes a new one)." };
  let cert: { pem: string; fp: string };
  try { cert = await peekCert(addr); } catch (e) { return { ok: false, error: (e as Error).message }; }
  if (!cert.fp.startsWith(c.fp)) return { ok: false, error: "The Pi's certificate doesn't match the code. Check the address, or make a new code on the Pi (sudo ava-vault pair)." };
  try {
    const r = await raw('POST', addr, '/pair', { cert: cert.pem, json: { code: c.secret, device: deviceName } });
    const j = JSON.parse(r.body.toString('utf8') || '{}');
    if (r.status !== 200 || !j.token) return { ok: false, error: j.error ?? `The Pi answered ${r.status}.` };
    const s: Saved = { token: j.token, cert: cert.pem, fp: cert.fp };
    if (!(await saveSecret(SECRET, JSON.stringify(s)))) return { ok: false, error: "Windows couldn't encrypt Ava's key for the Pi, so it wasn't saved." };
    saved = s;
    updateSettings({ vaultAddress: addr, vaultName: String(j.name ?? 'Pi') });
    statusCache = null;
    log('vault: paired with', addr, j.name);
    return { ok: true, name: String(j.name ?? 'Pi') };
  } catch (e) {
    return { ok: false, error: friendlyNetError(e, addr).message };
  }
}

export async function forgetVault() {
  saved = null;
  await deleteSecret(SECRET);
  updateSettings({ vaultAddress: '', vaultName: '' });
  statusCache = null;
}

export const vaultPaired = () => !!getSettings().vaultAddress;

interface RawResult { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }
interface RawOpts { cert: string; token?: string; query?: Record<string, string | number | boolean | undefined>; json?: unknown; upload?: { stream: Readable; size: number }; stream?: boolean; timeout?: number; headers?: Record<string, string> }

/** One HTTPS request to the Pi, trusting only its saved certificate. */
function raw(method: string, addr: string, p: string, o: RawOpts): Promise<RawResult & { res?: import('node:http').IncomingMessage }> {
  const { host, port } = split(addr);
  const qs = o.query ? Object.entries(o.query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&') : '';
  const body = o.json !== undefined ? Buffer.from(JSON.stringify(o.json)) : null;
  return new Promise((resolve, reject) => {
    const req = https.request({
      host, port, method, path: `${p}${qs ? `?${qs}` : ''}`,
      ca: o.cert, rejectUnauthorized: true,
      // The certificate is pinned (it's the only one trusted here), so the name in it doesn't need to match.
      checkServerIdentity: () => undefined,
      servername: /^[\d.]+$|:/.test(host) ? undefined : host,
      timeout: o.timeout ?? 30_000,
      headers: {
        ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': String(body.length) } : {}),
        ...(o.upload ? { 'Content-Type': 'application/octet-stream', 'Content-Length': String(o.upload.size) } : {}),
        ...(o.headers ?? {}),
      },
    }, (res) => {
      if (o.stream) return resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.alloc(0), res });
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('The Pi took too long to answer.'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (body) req.end(body);
    else if (o.upload) { o.upload.stream.on('error', (e) => req.destroy(e)); o.upload.stream.pipe(req); }
    else req.end();
  });
}

/**
 * A request to the paired Pi. If its address stopped working (the router gave it a new one), Ava tries its name on
 * the network (name.local) and keeps that if it's the same Pi (same certificate).
 */
async function call(method: string, p: string, o: Omit<RawOpts, 'cert' | 'token'> = {}): Promise<RawResult & { res?: import('node:http').IncomingMessage }> {
  const s = await load();
  const addr = getSettings().vaultAddress;
  if (!s || !addr) throw new Error('No Pi storage is set up yet. Pair one in Settings → Storage.');
  try {
    return await raw(method, addr, p, { ...o, cert: s.cert, token: s.token });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    const name = getSettings().vaultName;
    const alt = name ? `${name.toLowerCase()}.local:${split(addr).port}` : '';
    if (alt && alt !== addr && ['EHOSTUNREACH', 'ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'ENOTFOUND'].includes(code) && !o.upload) {
      try {
        const r = await raw(method, alt, p, { ...o, cert: s.cert, token: s.token });
        log('vault: the Pi moved; now using', alt);
        updateSettings({ vaultAddress: alt });
        return r;
      } catch { /* report the first problem */ }
    }
    throw friendlyNetError(e, addr);
  }
}

async function json<T = Record<string, unknown>>(method: string, p: string, o: Omit<RawOpts, 'cert' | 'token'> = {}): Promise<T> {
  const r = await call(method, p, o);
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(r.body.toString('utf8') || '{}'); } catch { /* not JSON */ }
  if (r.status === 401) throw new Error('The Pi no longer knows this PC (it was unpaired). Pair again in Settings → Storage.');
  if (r.status >= 400) throw new Error(String(j.error ?? `The Pi answered ${r.status}.`));
  return j as T;
}

let statusCache: { at: number; s: VaultStatus } | null = null;
export async function vaultStatus(fresh = false): Promise<VaultStatus> {
  const st = getSettings();
  if (!st.vaultAddress) return { paired: false, address: '', name: '', online: false, message: 'Not set up.' };
  if (!fresh && statusCache && Date.now() - statusCache.at < 15_000) return statusCache.s;
  let s: VaultStatus;
  try {
    const j = await json<{ root: string; free: number; total: number; indexed: number; pdf: boolean; version: string; name: string }>('GET', '/status', { timeout: 8000 });
    s = { paired: true, address: getSettings().vaultAddress, name: j.name, online: true, message: `${fmtBytes(j.free)} free of ${fmtBytes(j.total)}`, root: j.root, free: j.free, total: j.total, indexed: j.indexed, pdf: j.pdf, version: j.version };
  } catch (e) {
    s = { paired: true, address: st.vaultAddress, name: st.vaultName, online: false, message: (e as Error).message };
  }
  statusCache = { at: Date.now(), s };
  return s;
}

export const fmtBytes = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);

// ---- what Ava (and the phone) can do -----------------------------------------------------------------------------

export const vaultList = (p: string) => json<{ path: string; items: VaultItem[]; total: number }>('GET', '/list', { query: { path: p } });
export const vaultTrashList = (p = '.ava-trash') => json<{ path: string; items: VaultItem[]; total: number }>('GET', '/list', { query: { path: p, trash: 1 } });
export const vaultSearch = (q: string, under = '', inside = false, limit = 40) =>
  json<{ items: VaultItem[]; total?: number; complete?: boolean; ready?: boolean }>('GET', '/search', { query: { q, path: under, content: inside ? 1 : undefined, limit }, timeout: 40_000 });
export const vaultRead = (p: string, offset = 0) =>
  json<{ kind: string; path: string; size: number; text?: string; total?: number; next?: number | null; mime?: string; data?: string; note?: string }>('GET', '/read', { query: { path: p, offset }, timeout: 90_000 });
export const vaultMkdir = (p: string) => json('POST', '/mkdir', { json: { path: p } });
export const vaultMove = (moves: { from: string; to: string }[]) => json<{ results: { from: string; to?: string; ok: boolean; error?: string }[]; moved: number }>('POST', '/move', { json: { moves } });
export const vaultTrash = (paths: string[]) => json<{ results: { path: string; ok: boolean; trash?: string; error?: string }[]; days: number }>('POST', '/trash', { json: { paths } });
export const vaultRestore = (p: string) => json<{ path: string }>('POST', '/restore', { json: { path: p } });
export const vaultWrite = (p: string, text: string, overwrite = false) => json<{ item: VaultItem }>('POST', '/write', { json: { path: p, text, overwrite } });

/** Send a file (a stream of known size) into a folder on the Pi. Never overwrites: a taken name gets " (2)". */
export async function vaultUpload(folder: string, name: string, stream: Readable, size: number) {
  const r = await call('PUT', '/upload', { query: { path: folder, name }, upload: { stream, size }, timeout: 120_000 });
  const j = JSON.parse(r.body.toString('utf8') || '{}');
  if (r.status >= 400) throw new Error(j.error ?? `The Pi answered ${r.status}.`);
  return j as { item: VaultItem };
}

/** Copy a file from this PC to the Pi. */
export async function vaultUploadFile(pcPath: string, folder: string) {
  const st = fs.statSync(pcPath);
  if (!st.isFile()) throw new Error('That is not a file.');
  return vaultUpload(folder, path.basename(pcPath), fs.createReadStream(pcPath), st.size);
}

/** A download from the Pi as a stream (for the phone, with Range passed through, or to save on the PC). */
export async function vaultDownload(p: string, range?: string) {
  const r = await call('GET', '/download', { query: { path: p }, stream: true, timeout: 120_000, ...(range ? { headers: { Range: range } } : {}) });
  if (r.status >= 400) {
    const chunks: Buffer[] = [];
    for await (const c of r.res!) chunks.push(c as Buffer);
    let msg = `The Pi answered ${r.status}.`;
    try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')).error ?? msg; } catch { /* keep */ }
    throw new Error(msg);
  }
  return r;
}

/** Save a Pi file on this PC (in a folder of Ava Share), never overwriting. Returns where it went. */
export async function vaultDownloadTo(p: string, dir: string): Promise<string> {
  const r = await vaultDownload(p);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(p).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'file';
  let dest = path.join(dir, base);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(dir, `${path.parse(base).name} (${i})${path.parse(base).ext}`);
  const tmp = `${dest}.part`;
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(tmp);
    r.res!.pipe(out);
    out.on('finish', () => resolve());
    out.on('error', reject);
    r.res!.on('error', reject);
  });
  fs.renameSync(tmp, dest);
  return dest;
}

// ---- notes (stored and managed by the Pi; the tablet saves ink, Ava adds marks) -------------------------------------

export interface NoteSummary { id: string; title: string; folder: string; tags: string[]; updated: string; urev: number; arev: number; pages: number; marks: number; path: string }
export interface NoteMark { id?: string; page: number; from: number; to: number; kind: 'fix' | 'gap' | 'note'; text: string; done?: boolean }
export interface NoteAva {
  marks: NoteMark[];
  diagrams: { id?: string; page: number; line: number; svg: string; caption?: string }[];
  texts: { id?: string; kind: 'tidy' | 'transcript'; page?: number; markdown: string }[];
  quizzes: { id?: string; items: { q: string; a: string }[] }[];
}
export const notesIndex = () => json<{ notes: NoteSummary[]; folders: string[] }>('GET', '/notes');
export const noteGet = (id: string) => json<Record<string, unknown> & { id: string; title: string; ava: NoteAva; pages: unknown[] }>('GET', '/notes/get', { query: { id } });
export const noteAva = (id: string, change: { add?: Partial<NoteAva>; done?: string[]; remove?: string[] }) => json<{ ava: NoteAva; arev: number }>('POST', '/notes/ava', { json: { id, ...change } });

/** Ask the Pi for a one-time code to pair the tablet directly, and its public address (if it has one). */
export const vaultPairCode = () => json<{ code: string; public_url: string | null; name: string }>('POST', '/pair-code', { json: {} });

/** The tablet's note requests when it goes through the PC (no direct route to the Pi): passed on as they are. */
export async function notesProxy(method: 'GET' | 'POST' | 'PUT', sub: string, query: Record<string, string>, body?: unknown): Promise<{ status: number; body: unknown }> {
  const allowed = ['/notes', '/notes/get', '/notes/put', '/notes/ava', '/notes/delete', '/notes/folder'];
  if (!allowed.includes(sub)) return { status: 404, body: { error: 'Unknown request.' } };
  const r = await call(method, sub, { query, ...(body !== undefined ? { json: body } : {}), timeout: 60_000 });
  let j: unknown = {};
  try { j = JSON.parse(r.body.toString('utf8') || '{}'); } catch { /* not JSON */ }
  return { status: r.status, body: j };
}

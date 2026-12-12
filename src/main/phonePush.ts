// The phone, part 1: paired devices, notifications (Web Push) and the shared folder. Kept apart from the phone
// server so the desktop side (reminders, "send this to my phone") can use it without depending on the server.
import { app, shell } from 'electron';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import webpush from 'web-push';
import type { ToolHandler } from './agent';
import { log } from './log';
import { getSecret, saveSecret } from './secrets';
import { getSettings } from './settings';

export interface PhoneDevice {
  id: string; name: string; tokenHash: string; created: number; lastSeen: number;
  push?: { endpoint: string; keys: { p256dh: string; auth: string } };
}

const file = () => path.join(app.getPath('userData'), 'phone.json');
let devices: PhoneDevice[] | null = null;
type Listener = () => void;
const listeners = new Set<Listener>();
export const onDevicesChange = (fn: Listener) => { listeners.add(fn); return () => listeners.delete(fn); };

export function listDevices(): PhoneDevice[] {
  if (!devices) { try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); devices = Array.isArray(j.devices) ? j.devices : []; } catch { devices = []; } }
  return devices!;
}
function saveDevices() {
  try { fs.writeFileSync(file(), JSON.stringify({ devices: listDevices() }, null, 1)); } catch (e) { log('phone: could not save devices', e); }
  for (const l of listeners) l();
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');

/** A new device and its secret token (only the token's hash is kept). */
export function addDevice(name: string): { device: PhoneDevice; token: string } {
  const token = randomBytes(32).toString('base64url');
  const device: PhoneDevice = { id: randomBytes(6).toString('hex'), name: name.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Phone', tokenHash: hash(token), created: Date.now(), lastSeen: Date.now() };
  listDevices().push(device);
  saveDevices();
  return { device, token };
}

/** The device a token belongs to (constant-time compare), or null. */
export function deviceForToken(token: string | null | undefined): PhoneDevice | null {
  if (!token || token.length < 20) return null;
  const h = Buffer.from(hash(token), 'hex');
  for (const d of listDevices()) {
    const dh = Buffer.from(d.tokenHash, 'hex');
    if (dh.length === h.length && timingSafeEqual(dh, h)) {
      if (Date.now() - d.lastSeen > 60_000) { d.lastSeen = Date.now(); saveDevices(); }
      return d;
    }
  }
  return null;
}

export function removeDevice(id: string) {
  devices = listDevices().filter((d) => d.id !== id);
  saveDevices();
}

export function setPush(id: string, sub: PhoneDevice['push'] | null) {
  const d = listDevices().find((x) => x.id === id);
  if (!d) return;
  if (sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) && sub.keys?.p256dh && sub.keys?.auth) d.push = { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } };
  else delete d.push;
  saveDevices();
}

// ---- Web Push ----------------------------------------------------------------------------------------------------
let vapid: { publicKey: string; privateKey: string } | null = null;
export async function vapidKeys() {
  if (vapid) return vapid;
  const saved = await getSecret('phone:vapid');
  if (saved) { try { vapid = JSON.parse(saved); } catch { /* make new ones */ } }
  if (!vapid) {
    vapid = webpush.generateVAPIDKeys();
    await saveSecret('phone:vapid', JSON.stringify(vapid));
  }
  return vapid!;
}

/** Notify every paired phone that allowed notifications. */
// ---- notifications the Android app collects itself (it has no Web Push): live over the event stream, and from this
// list when it checks in the background ------------------------------------------------------------------------------
export interface PhoneNotice { seq: number; title: string; body: string; tag?: string; url?: string; at: number }
const notices: PhoneNotice[] = [];
let noticeSeq = Date.now();
const noticeListeners = new Set<(n: PhoneNotice) => void>();
export const onNotice = (fn: (n: PhoneNotice) => void) => { noticeListeners.add(fn); return () => noticeListeners.delete(fn); };
/** Notices newer than `since` (kept for a day, at most 50). */
export function noticesSince(since: number): { items: PhoneNotice[]; seq: number } {
  const cut = Date.now() - 24 * 3600_000;
  while (notices.length && notices[0].at < cut) notices.shift();
  return { items: notices.filter((n) => n.seq > since), seq: noticeSeq };
}

export async function notifyPhone(title: string, body: string, opts: { url?: string; tag?: string } = {}) {
  if (!getSettings().phoneOn || !getSettings().phoneNotify) return;
  const n: PhoneNotice = { seq: ++noticeSeq, title: title.slice(0, 80), body: body.slice(0, 300), tag: opts.tag, url: opts.url, at: Date.now() };
  notices.push(n); if (notices.length > 50) notices.shift();
  for (const fn of noticeListeners) { try { fn(n); } catch { /* fine */ } }
  const targets = listDevices().filter((d) => d.push);
  if (!targets.length) return;
  try {
    const k = await vapidKeys();
    webpush.setVapidDetails('mailto:ava-desktop@users.noreply.github.com', k.publicKey, k.privateKey);
  } catch (e) { log('phone push: no keys', e); return; }
  const payload = JSON.stringify({ title: title.slice(0, 80), body: body.slice(0, 300), url: opts.url ?? '/', tag: opts.tag });
  await Promise.all(targets.map(async (d) => {
    try { await webpush.sendNotification(d.push!, payload, { TTL: 3600, urgency: 'high' }); }
    catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { delete d.push; saveDevices(); } // the phone unsubscribed
      log('phone push failed', d.name, code ?? '', e instanceof Error ? e.message : '');
    }
  }));
}

// ---- the shared folder -------------------------------------------------------------------------------------------
/** %USERPROFILE%\Ava Share, with "From phone" (uploads) and "To phone" (sent from the PC). */
export function shareDir(sub?: 'From phone' | 'To phone' | 'From Pi'): string {
  const root = path.join(app.getPath('home'), 'Ava Share');
  const p = sub ? path.join(root, sub) : root;
  fs.mkdirSync(p, { recursive: true });
  return p;
}
export const openShareFolder = () => shell.openPath(shareDir());

/** A file name safe on Windows, and not already taken in dir. Exported for tests. */
export function safeName(dir: string, raw: string): string {
  let n = (String(raw ?? '').split(/[\\/]/).pop() ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 150) || 'file';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  const ext = path.extname(n), base = n.slice(0, n.length - ext.length);
  let out = n, i = 2;
  while (fs.existsSync(path.join(dir, out))) out = `${base} (${i++})${ext}`;
  return out;
}

/** Copy a file into "To phone" and notify the phone. */
export async function sendFileToPhone(src: string): Promise<string> {
  const st = await fs.promises.stat(src);
  if (!st.isFile()) throw new Error('That is not a file.');
  if (st.size > 2 * 1024 ** 3) throw new Error('That file is over 2 GB.');
  const dir = shareDir('To phone');
  const name = safeName(dir, path.basename(src));
  await fs.promises.copyFile(src, path.join(dir, name));
  await notifyPhone('Ava sent you a file', name, { url: '/#files', tag: 'file' });
  return name;
}

/** Claude's tool: send a file or a message to the phone. */
export const sendToPhoneTool: ToolHandler = {
  name: 'send_to_phone',
  description: "Send something to the user's phone (paired with Ava): a file from their PC (path; it goes to the phone's Files tab, with a notification) or a short message (text; a notification). Use when they ask to send/put/share something to their phone, or to be told on their phone when something finishes.",
  shape: (z) => ({ path: z.string().optional(), text: z.string().optional(), title: z.string().optional() }),
  async run(input) {
    const i = (input ?? {}) as { path?: string; text?: string; title?: string };
    if (!getSettings().phoneOn || !listDevices().length) return { text: 'No phone is paired. They can pair one in Ava → Settings → Phone.', isError: true };
    try {
      if (i.path) {
        const p = i.path.replace(/^~(?=[\\/])/, app.getPath('home'));
        if (!path.isAbsolute(p)) return { text: 'Give the full path of the file.', isError: true };
        const name = await sendFileToPhone(p);
        return { text: `Sent "${name}" to their phone (Files tab).${listDevices().some((d) => d.push) ? '' : ' Notifications are off on the phone, so they will only see it in the app.'}` };
      }
      if (i.text) {
        await notifyPhone(i.title || 'Ava', i.text, { tag: 'msg' });
        return { text: listDevices().some((d) => d.push) ? 'Sent to their phone.' : 'Their phone has notifications turned off; nothing was shown.' };
      }
      return { text: 'Give a path or a text.', isError: true };
    } catch (e) { return { text: e instanceof Error ? e.message : String(e), isError: true }; }
  },
};

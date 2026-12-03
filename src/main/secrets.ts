// The Anthropic API key, encrypted with Windows DPAPI through Electron's safeStorage: only your Windows user
// account can decrypt it. Same rule as Roamies (sidecar/secrets.mjs): there is no plain-text fallback. If
// encryption isn't available, the key is not saved and you can use the ANTHROPIC_API_KEY variable instead.
import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { KeyStatus } from '../shared/api';

const file = () => path.join(app.getPath('userData'), 'secrets.json');

function readStore(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, string>) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(store, null, 2));
}

const envKey = () => process.env.ANTHROPIC_API_KEY?.trim() || null;

async function canEncrypt(): Promise<boolean> {
  try {
    return await safeStorage.isAsyncEncryptionAvailable();
  } catch {
    return false;
  }
}

export async function getApiKey(): Promise<string | null> {
  const env = envKey();
  if (env) return env;
  const enc = readStore().anthropic;
  if (!enc || !(await canEncrypt())) return null;
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'));
    if (shouldReEncrypt) await store(result); // Windows rotated its key; save under the new one
    return result;
  } catch {
    return null; // saved under another Windows user, or the file was damaged
  }
}

export async function keyStatus(): Promise<KeyStatus> {
  const canStore = await canEncrypt();
  if (envKey()) return { hasKey: true, source: 'env', canStore };
  return (await getApiKey()) ? { hasKey: true, source: 'store', canStore } : { hasKey: false, source: 'none', canStore };
}

async function store(key: string) {
  const s = readStore();
  s.anthropic = (await safeStorage.encryptStringAsync(key)).toString('base64');
  writeStore(s);
}

export async function saveApiKey(key: string): Promise<{ ok: boolean; error?: string }> {
  const k = key.trim();
  if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(k)) return { ok: false, error: "That doesn't look like an Anthropic key (it should start with sk-ant-)." };
  if (!(await canEncrypt())) return { ok: false, error: "Windows encryption isn't available, so the key can't be saved safely. Set ANTHROPIC_API_KEY instead." };
  await store(k);
  return { ok: true };
}

export function clearApiKey() {
  const s = readStore();
  delete s.anthropic;
  writeStore(s);
}

// ---- Other secrets (e.g. private calendar links), encrypted the same way ----------------------------------------

export async function saveSecret(name: string, value: string): Promise<boolean> {
  if (!(await canEncrypt())) return false;
  const s = readStore();
  s[`x:${name}`] = (await safeStorage.encryptStringAsync(value)).toString('base64');
  writeStore(s);
  return true;
}

export async function getSecret(name: string): Promise<string | null> {
  const enc = readStore()[`x:${name}`];
  if (!enc || !(await canEncrypt())) return null;
  try {
    return (await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'))).result;
  } catch {
    return null;
  }
}

export function deleteSecret(name: string) {
  const s = readStore();
  delete s[`x:${name}`];
  writeStore(s);
}

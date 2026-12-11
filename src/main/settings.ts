// User settings, kept as plain JSON in %APPDATA%\Ava\settings.json. Never put secrets here (see secrets.ts).
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface Settings {
  /** Which account answers: your Claude subscription (through Claude Code's sign-in) or an Anthropic API key. */
  authMode: 'claude' | 'apikey';
  /** Fast = Claude Haiku 5.5 (quickest), Balanced = Claude Sonnet 5.5, Best = Claude Opus 5.5. */
  speed: 'fast' | 'balanced' | 'best';
  /** A specific model id that overrides speed (only set by editing settings.json). */
  modelOverride: string;
  /** Read answers aloud with a Windows voice. */
  speak: boolean;
  /** Name of the Windows voice to use ('' = the default voice). */
  voice: string;
  /** Hold Ctrl+Alt to talk. */
  holdToTalk: boolean;
  /** Let Claude open apps, websites and files (it still asks each time). */
  allowOpen: boolean;
  /** Let Claude use apps: read their controls, click, type (it asks before each app). */
  allowControl: boolean;
  /** The animated companion: off, in the corner above the clock, or following the cursor. */
  companion: 'off' | 'corner' | 'cursor';
  /** Set once the tray icon has been moved next to the clock on Windows 11. */
  trayPromoted: boolean;
  /** Global show/hide shortcut, in Electron accelerator syntax. */
  hotkey: string;
  /** Hide the popup when you click elsewhere. */
  hideOnBlur: boolean;
  /** Tap Ctrl+Shift to open the prompt at the cursor. */
  tapToAsk: boolean;
  /** Attach a screenshot to cursor questions by default (Tab toggles it in the prompt). */
  screenContext: boolean;
  /** Set after the first-run "I'm in your tray" notice has been shown once. */
  welcomed: boolean;
  /** Let Claude search the web and read pages (for current facts, weather, news). */
  webSearch: boolean;
  /** Morning briefing: on, at what time (HH:MM, local), for which city's weather, and the last day it ran. */
  briefingOn: boolean;
  briefingTime: string;
  briefingCity: string;
  briefingLast: string;
  /** Heads-up this many minutes before calendar events (0 = off). */
  headsUpMinutes: number;
  /** Global shortcuts (Electron accelerators; '' = none). The panel's is `hotkey`. */
  shortcuts: Shortcuts;
  /** Use Ava from a paired phone (a private server on this PC, reached through Tailscale). */
  phoneOn: boolean;
  phoneNotify: boolean;
  phonePort: number;
  /** How the phone reaches Ava: a Cloudflare Tunnel Ava runs itself, Tailscale Funnel (public, no Tailscale on the phone), or Tailscale Serve. */
  phoneVia: 'cloudflare' | 'tailscale' | 'funnel';
  /** The paired Pi storage (Ava Vault) as host:port, and its name; '' when there is none. */
  vaultAddress: string;
  vaultName: string;
  /** The Cloudflare Tunnel's public address, e.g. https://ava.example.com (its token is a DPAPI secret). */
  phoneUrl: string;
  /** Say "Hey Ava" to start a conversation (listened for on this PC by Windows' speech recognition). */
  wakeWord: boolean;
  /** Wake word muted from the tray (stays muted until unmuted). */
  wakeMuted: boolean;
  /** How easily the wake phrase triggers: low = fewest false wakes, high = hears you most easily. */
  wakeSensitivity: 'low' | 'normal' | 'high';
  /** How long a spoken conversation waits through pauses before it decides you've finished. */
  talkPatience: 'short' | 'normal' | 'long';
  /** Talk back and forth through Gemini Live (needs a Gemini API key); otherwise Windows' own speech recognition. */
  geminiVoice: boolean;
  /** Gemini Live models to try, in order ([] = Ava's defaults; only set by editing settings.json). */
  geminiModels: string[];
  /** Longest spoken conversation before it goes to Claude anyway, in seconds. */
  talkMaxSeconds: number;
}

export interface Shortcuts { area: string; overlay: string; clipboard: string; note: string }
export const DEFAULT_SHORTCUTS: Shortcuts = { area: 'Control+Shift+A', overlay: 'Control+Alt+S', clipboard: 'Control+Alt+C', note: 'Control+Alt+N' };

const DEFAULTS: Settings = {
  authMode: 'claude',
  speed: 'fast',
  modelOverride: '',
  speak: false,
  voice: '',
  holdToTalk: true,
  allowOpen: false,
  allowControl: false,
  companion: 'corner',
  trayPromoted: false,
  hotkey: 'Control+Alt+Space',
  hideOnBlur: true,
  tapToAsk: true,
  screenContext: false,
  welcomed: false,
  webSearch: true,
  briefingOn: true,
  briefingTime: '08:30',
  briefingCity: '',
  briefingLast: '',
  headsUpMinutes: 10,
  shortcuts: DEFAULT_SHORTCUTS,
  phoneOn: false,
  phoneNotify: true,
  phonePort: 47123,
  phoneVia: 'funnel',
  phoneUrl: '',
  vaultAddress: '',
  vaultName: '',
  wakeWord: false,
  wakeMuted: false,
  wakeSensitivity: 'normal',
  talkPatience: 'normal',
  geminiVoice: true,
  geminiModels: [],
  talkMaxSeconds: 30,
};

const file = () => path.join(app.getPath('userData'), 'settings.json');
let cache: Settings | null = null;

export function getSettings(): Settings {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    cache = { ...DEFAULTS, ...raw, shortcuts: { ...DEFAULT_SHORTCUTS, ...(raw && typeof raw.shortcuts === 'object' ? raw.shortcuts : {}) } };
    // Phones already set up through Tailscale (before 1.4) keep working until you switch.
    if (raw && raw.phoneVia === undefined && raw.phoneOn) cache!.phoneVia = 'tailscale';
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache!;
}

export const MODELS = { fast: 'claude-haiku-5-5', balanced: 'claude-sonnet-5-5', best: 'claude-opus-5-5' } as const;
/** The model answers use. */
export const currentModel = () => getSettings().modelOverride.trim() || MODELS[getSettings().speed] || MODELS.fast;

export function updateSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  cache = next;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  // Write to a temp file then rename, so a crash mid-write can't leave half a file.
  const tmp = file() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, file());
  return next;
}

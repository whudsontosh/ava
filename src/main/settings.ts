// User settings, kept as plain JSON in %APPDATA%\Ghostline\settings.json. Never put secrets here (see secrets.ts).
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface Settings {
  /** Which account answers: your Claude subscription (through Claude Code's sign-in) or an Anthropic API key. */
  authMode: 'claude' | 'apikey';
  /** Claude model id. Sonnet is the fast, capable default; switch to claude-opus-5-5 for harder work. */
  model: string;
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
}

const DEFAULTS: Settings = {
  authMode: 'claude',
  model: 'claude-sonnet-5-5',
  hotkey: 'Control+Alt+Space',
  hideOnBlur: true,
  tapToAsk: true,
  screenContext: false,
  welcomed: false,
};

const file = () => path.join(app.getPath('userData'), 'settings.json');
let cache: Settings | null = null;

export function getSettings(): Settings {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    cache = { ...DEFAULTS, ...raw };
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache!;
}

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

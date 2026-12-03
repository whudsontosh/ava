import type { Visual } from './visuals';

// The bridge between the UI (renderer) and the app (main process).
// The preload script exposes exactly this object as `window.ghost`; nothing else from Node reaches the page.

export interface KeyStatus {
  /** A key is saved (or set through the ANTHROPIC_API_KEY environment variable). */
  hasKey: boolean;
  /** Where it came from, so the UI can say "using environment key". */
  source: 'store' | 'env' | 'none';
  /** False when Windows can't encrypt (very rare); then keys can't be saved at all. */
  canStore: boolean;
}

/** Which account answers, and whether it's ready. */
export interface AuthStatus {
  mode: 'claude' | 'apikey';
  /** The chosen account can answer right now. */
  ready: boolean;
  /** Claude Code's own sign-in (your Claude subscription). */
  claude: { available: boolean; loggedIn: boolean; method: string; error?: string };
  key: KeyStatus;
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error' | 'disabled';
  version?: string;
  percent?: number;
  message?: string;
}

export interface AppInfo {
  version: string;
  model: string;
  hotkey: string;
}

export type ChatEvent =
  | { type: 'delta'; id: string; text: string }
  | { type: 'visuals'; id: string; visuals: Visual[] }
  | { type: 'done'; id: string; stopped: boolean }
  | { type: 'error'; id: string; message: string; code?: 'auth' | 'rate' | 'network' | 'other' };

export interface GhostApi {
  info(): Promise<AppInfo>;
  authStatus(): Promise<AuthStatus>;
  /** Opens Claude Code's own sign-in window; resolves when signed in (or it times out). */
  signIn(): Promise<{ ok: boolean; error?: string }>;
  signOut(): Promise<void>;
  setAuthMode(mode: 'claude' | 'apikey'): Promise<void>;
  setKey(key: string): Promise<{ ok: boolean; error?: string }>;
  clearKey(): Promise<void>;
  updateState(): Promise<UpdateState>;
  installUpdate(): Promise<void>;
  onUpdate(cb: (u: UpdateState) => void): () => void;
  /** Start a reply. Text streams back through onChat events with the returned id. */
  send(text: string): Promise<{ id: string }>;
  stop(): Promise<void>;
  clear(): Promise<void>;
  hide(): Promise<void>;
  onChat(cb: (e: ChatEvent) => void): () => void;
  /** Fired each time the window is shown, so the UI can play its intro and focus the input. */
  onShown(cb: () => void): () => void;
}

/** Sent each time the cursor prompt opens. Coordinates are in the overlay page's pixels. */
export interface OverlayOpen {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The overlay moved to another screen: clear what was drawn on the old one. */
  reset: boolean;
  hasKey: boolean;
  /** Whether "include my screen" is on. */
  screen: boolean;
}

/** The cursor overlay's bridge (window.overlay). */
export interface OverlayApi {
  onOpen(cb: (o: OverlayOpen) => void): () => void;
  onChat(cb: (e: ChatEvent) => void): () => void;
  /** The overlay lost keyboard focus (the user clicked into another app). */
  onBlur(cb: () => void): () => void;
  /** Ask from the cursor prompt. withScreen attaches the screenshot taken when the prompt opened. */
  ask(text: string, withScreen: boolean): Promise<{ id: string }>;
  stop(): Promise<void>;
  /** Forget the overlay's conversation (a fresh topic). */
  reset(): Promise<void>;
  setScreen(on: boolean): Promise<void>;
  /** True while the mouse is over a card or the prompt, so clicks land there instead of passing through. */
  setInteractive(on: boolean): void;
  /** Nothing left on screen: the overlay can hide. */
  idle(): void;
  /** Open the chat panel (for the API key or a longer conversation). */
  openPanel(): void;
}

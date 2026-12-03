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
  /** False when the key reader couldn't load (then Ctrl+Shift+Space replaces the Ctrl+Shift tap). */
  tapAvailable: boolean;
}

/** Answer events: streamed text, visuals, and the end (or an error). */
export type ChatEvent =
  | { type: 'delta'; id: string; text: string }
  | { type: 'visuals'; id: string; visuals: Visual[] }
  | { type: 'done'; id: string; stopped: boolean }
  | { type: 'error'; id: string; message: string; code?: 'auth' | 'rate' | 'network' | 'other' };

/** Settings the panel shows and changes. */
export interface PanelSettings {
  speed: 'fast' | 'balanced' | 'best';
  speak: boolean;
  voice: string;
  holdToTalk: boolean;
  tapToAsk: boolean;
  screenContext: boolean;
  allowOpen: boolean;
  allowControl: boolean;
  companion: 'off' | 'corner' | 'cursor';
  openAtLogin: boolean;
}

export interface MemoryList {
  facts: { id: string; text: string }[];
  reminders: { id: string; text: string; due: string; repeat?: string; task?: string }[];
  skills: { id: string; name: string; description: string; steps: string }[];
}

export interface HistoryItem { q: string; a: string; at: string; visuals?: number }

export interface McpServerInfo { name: string; where: string; enabled: boolean }

/** The tray panel's bridge (window.ghost). */
export interface GhostApi {
  info(): Promise<AppInfo>;
  authStatus(): Promise<AuthStatus>;
  /** Opens Claude Code's own sign-in window; resolves when signed in (or it times out). */
  signIn(): Promise<{ ok: boolean; error?: string }>;
  signOut(): Promise<void>;
  setAuthMode(mode: 'claude' | 'apikey'): Promise<void>;
  setKey(key: string): Promise<{ ok: boolean; error?: string }>;
  clearKey(): Promise<void>;
  settings(): Promise<PanelSettings>;
  set<K extends keyof PanelSettings>(key: K, value: PanelSettings[K]): Promise<PanelSettings>;
  memory(): Promise<MemoryList>;
  forget(id: string): Promise<void>;
  onMemory(cb: () => void): () => void;
  mcpList(): Promise<McpServerInfo[]>;
  mcpEnable(name: string, on: boolean): Promise<McpServerInfo[]>;
  mcpImport(): Promise<{ added: string[]; error?: string }>;
  mcpOpenFile(): void;
  history(): Promise<HistoryItem[]>;
  clearHistory(): Promise<void>;
  onHistory(cb: () => void): () => void;
  /** Ask from the panel; the answer appears on screen. */
  quickAsk(text: string): void;
  /** Start "ask about an area" from the panel. */
  askArea(): void;
  updateState(): Promise<UpdateState>;
  checkUpdates(): Promise<void>;
  installUpdate(): Promise<void>;
  onUpdate(cb: (u: UpdateState) => void): () => void;
  hide(): void;
  quit(): void;
  /** Fired each time the panel opens. */
  onShown(cb: () => void): () => void;
  /** Fired when the account changes (sign in or out elsewhere, an answer said the sign-in expired). */
  onAuth(cb: () => void): () => void;
}

/** A ring drawn on the real screen (overlay pixels). */
export interface Mark { x: number; y: number; w: number; h: number; label?: string }

/** Things the app tells the overlay besides answer text. */
export type OverlayEvent =
  | { type: 'marks'; marks: Mark[] }
  | { type: 'confirm'; id: string; title: string; detail: string }
  | { type: 'reminder'; id: string; text: string }
  /** Ask about an area: the frozen screen to drag a rectangle on. */
  | { type: 'select'; image: string }
  | { type: 'voice'; state: 'listening' | 'transcribing' | 'idle'; error?: string; text?: string }
  /** A banner while Ghostline is using an app (null hides it). */
  | { type: 'status'; text: string | null };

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
  /** Ask about an area: the chosen rectangle (its picture is attached to the question). */
  region?: { x: number; y: number; w: number; h: number };
  /** Text to put in the prompt; submitted at once when submit is true (voice, quick ask from the panel). */
  text?: string;
  submit?: boolean;
  /** Opened by "hold Ctrl+Alt to talk": show the listening state instead of a typing prompt. */
  listening?: boolean;
  /** Read answers aloud, and with which voice. */
  speak: boolean;
  voice: string;
}

/** The cursor overlay's bridge (window.overlay). */
export interface OverlayApi {
  onOpen(cb: (o: OverlayOpen) => void): () => void;
  onChat(cb: (e: ChatEvent) => void): () => void;
  onEvent(cb: (e: OverlayEvent) => void): () => void;
  /** The overlay lost keyboard focus (the user clicked into another app). */
  onBlur(cb: () => void): () => void;
  /** Ask from the cursor prompt. withScreen attaches the screenshot taken when the prompt opened. */
  ask(text: string, withScreen: boolean): Promise<{ id: string }>;
  stop(): Promise<void>;
  /** Forget the overlay's conversation (a fresh topic). */
  reset(): Promise<void>;
  setScreen(on: boolean): Promise<void>;
  /** Answer an "Allow?" card. */
  confirm(id: string, allow: boolean): void;
  /** The rectangle dragged in "ask about an area" (overlay pixels), or null when cancelled. */
  areaChosen(rect: { x: number; y: number; w: number; h: number } | null): void;
  /** Recorded speech (16 kHz mono WAV) to transcribe. */
  voiceAudio(wav: ArrayBuffer): void;
  /** True while the mouse is over a card or the prompt, so clicks land there instead of passing through. */
  setInteractive(on: boolean): void;
  /** Nothing left on screen: the overlay can hide. */
  idle(): void;
  /** Open Ghostline's panel (account, settings). */
  openPanel(): void;
}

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
  /** Mac: updates are downloaded and installed by hand ('ready' means a download is waiting). */
  manual?: boolean;
}

export interface AppInfo {
  version: string;
  model: string;
  /** False when the key reader couldn't load (then Ctrl+Shift+Space replaces the Ctrl+Shift tap). */
  tapAvailable: boolean;
  /** process.platform of the computer Ava runs on. */
  platform?: string;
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
  webSearch: boolean;
  briefingOn: boolean;
  briefingTime: string;
  briefingCity: string;
  headsUpMinutes: number;
  /** Global shortcuts (Electron accelerators): panel, area, overlay, clipboard, note. */
  shortcuts: Record<ShortcutName, string>;
  /** "Hey Ava": listen for the wake phrase (on this PC); muted from the tray; how easily it triggers. */
  wakeWord: boolean;
  wakeMuted: boolean;
  wakeSensitivity: 'low' | 'normal' | 'high';
  talkPatience: 'short' | 'normal' | 'long';
  /** Talk back and forth through Gemini Live when a Gemini key is saved. */
  geminiVoice: boolean;
}

/** Settings → Voice: the wake word listener and the Gemini key (whether there is one, never the key). */
export interface VoiceState {
  wake: string;
  wakeAvailable: boolean;
  gemini: 'env' | 'store' | 'none';
  /** The last conversation: which Gemini model answered, or why none did. */
  lastModel: string;
  lastError: string;
}

export type ShortcutName = 'panel' | 'area' | 'overlay' | 'clipboard' | 'note';
export interface WorkflowInfo { id: string; name: string; description: string; steps: string[] }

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
  calendars(): Promise<CalendarInfo[]>;
  addCalendar(name: string, url: string): Promise<{ ok: boolean; error?: string }>;
  removeCalendar(id: string): Promise<CalendarInfo[]>;
  /** Open the schedule display for the next 7 days. */
  showSchedule(): void;
  openMindmaps(): void;
  /** The Projects window (long chats with their own context). */
  openProjects(): void;
  /** The Workspace window (maths working-out). */
  openWorkspace(): void;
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
  /** Change a global shortcut ('' removes it). Fails if another app already uses it. */
  setShortcut(name: ShortcutName, accel: string): Promise<{ ok: boolean; error?: string; settings: PanelSettings }>;
  workflows(): Promise<WorkflowInfo[]>;
  runWorkflow(id: string): void;
  deleteWorkflow(id: string): Promise<WorkflowInfo[]>;
  onWorkflows(cb: () => void): () => void;
  openMods(): void;
  briefingNow(): void;
  /** Open the Home window. */
  openHome(): void;
  checkEmail(): void;
  selfTest(): Promise<SelfTestItem[]>;
  voiceState(): Promise<VoiceState>;
  setGeminiKey(key: string): Promise<{ ok: boolean; error?: string; state: VoiceState }>;
  clearGeminiKey(): Promise<VoiceState>;
  testGemini(): Promise<{ ok: boolean; model?: string; error?: string }>;
  /** Start a spoken conversation now (as if you said "Hey Ava"). */
  talkNow(): void;
  onVoice(cb: () => void): () => void;
  hide(): void;
  quit(): void;
  /** Fired each time the panel opens. */
  onShown(cb: () => void): () => void;
  /** Fired when the account changes (sign in or out elsewhere, an answer said the sign-in expired). */
  onAuth(cb: () => void): () => void;
  /** Ava on your phone (Settings → Phone). */
  phone(): Promise<PhoneState>;
  phoneSet(key: 'on' | 'notify', value: boolean): Promise<PhoneState>;
  phoneSet(key: 'via', value: 'cloudflare' | 'tailscale' | 'funnel'): Promise<PhoneState>;
  /** Turn on Tailscale Funnel for the phone address. */
  phoneFunnel(): Promise<PhoneState & { output?: string }>;
  /** Save the Cloudflare tunnel's token and/or its public address, then (re)connect. */
  phoneTunnel(token: string | null, address: string | null): Promise<PhoneState & { error?: string }>;
  phoneTunnelForget(): Promise<PhoneState>;
  /** Check the public address leads back to this Ava. */
  phoneCheck(): Promise<PhoneState>;
  /** Study mode. */
  study(): Promise<StudyView>;
  studyStart(minutes: number, pomodoro?: boolean): Promise<StudyView>;
  studyStop(): Promise<StudyView>;
  studyCancelStop(): Promise<StudyView>;
  studySettings(p: Partial<StudyView['settings']>): Promise<StudyView & { error?: string }>;
  /** Running Windows programs, to add to the blocklist. */
  studyApps(): Promise<string[]>;
  onStudy(cb: () => void): void;
  /** Pi storage (Ava Vault). */
  vault(fresh?: boolean): Promise<VaultState>;
  vaultPair(address: string, code: string): Promise<VaultState & { error?: string }>;
  vaultForget(): Promise<VaultState>;
  /** Open Ava Share\From Pi in Explorer. */
  vaultOpenFolder(): void;
  /** Run "tailscale serve" so the phone has an HTTPS address. */
  phoneServe(): Promise<PhoneState & { output?: string }>;
  /** A one-time pairing link and its QR code. */
  phonePair(): Promise<{ url: string; qr: string; until: number } | { error: string }>;
  phoneRemove(id: string): Promise<PhoneState>;
  phoneTest(): Promise<void>;
  phoneFolder(): void;
  onPhone(cb: () => void): () => void;
}

export interface PhoneState {
  on: boolean;
  notify: boolean;
  /** Ava's phone server is listening (on 127.0.0.1 only). */
  up: boolean;
  port: number;
  tailscale: { installed: boolean; running: boolean; dnsName: string; serving: boolean; url: string; message: string; loginUrl?: string; funnel?: boolean };
  /** How the phone reaches Ava, and the address it uses ('' until ready). */
  via: 'cloudflare' | 'tailscale' | 'funnel';
  url: string;
  tunnel: { status: 'off' | 'no-program' | 'no-token' | 'starting' | 'connected' | 'error'; message: string; hasToken: boolean; program: boolean; connections: number; tunnelId?: string; url: string; check: { ok: boolean; message: string; at: number } | null };
  devices: { id: string; name: string; created: number; lastSeen: number; push: boolean; connected: boolean }[];
  folder: string;
}

/** A ring drawn on the real screen (overlay pixels). */
export interface Mark { x: number; y: number; w: number; h: number; label?: string }

/** Things the app tells the overlay besides answer text. */
export type OverlayEvent =
  | { type: 'marks'; marks: Mark[] }
  | { type: 'confirm'; id: string; title: string; detail: string }
  | { type: 'reminder'; id: string; text: string; kind?: string }
  /** Ask about an area: the frozen screen to drag a rectangle on. */
  | { type: 'select'; image: string }
  | { type: 'voice'; state: 'listening' | 'transcribing' | 'idle'; error?: string; text?: string }
  /** A spoken conversation ("Hey Ava"): live = streamed to Gemini Live; local = recorded until a pause, then Windows' recognizer. */
  | { type: 'talk'; state: 'start'; mode: 'live' | 'local'; note?: string; pauseMs?: number; noSpeechMs?: number; maxMs?: number }
  /** What you said / what Ava (Gemini) said so far in this turn. */
  | { type: 'talk'; state: 'line'; who: 'you' | 'ava'; text: string }
  /** Gemini's voice: 24 kHz 16-bit mono PCM, base64. */
  | { type: 'talk'; state: 'audio'; data: string }
  /** You talked over Gemini: stop its voice. */
  | { type: 'talk'; state: 'hush' }
  /** The conversation is over: text goes to Claude (like a typed question); otherwise show error, if any. */
  | { type: 'talk'; state: 'end'; text?: string; error?: string }
  /** A banner while Ava is using an app (null hides it). */
  | { type: 'status'; text: string | null }
  /** A visual shown on its own, not as part of an answer (the schedule opened from the panel). */
  | { type: 'visual'; visual: import('./visuals').Visual };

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
  /** Opened by the clipboard shortcut: what was copied (the full text stays in the app and goes with the question). */
  clip?: { chars: number; preview: string };
  /** Opened by the quick-note shortcut: Enter saves a note instead of asking. */
  note?: boolean;
  /** Opened by "hold Ctrl+Alt to talk": show the listening state instead of a typing prompt. */
  listening?: boolean;
  /** Read answers aloud, and with which voice. */
  speak: boolean;
  voice: string;
}

/** The cursor overlay's bridge (window.overlay). */
export interface MindNode {
  id: string; text: string; children: MindNode[];
  color?: import('./visuals').Tone; collapsed?: boolean; note?: string;
}
export interface MindMap { id: string; title: string; updated: number; root: MindNode }
export interface MindMapInfo { id: string; title: string; updated: number; nodes: number }

/** The Mind Maps window's bridge (window.maps). */
export interface MapsApi {
  list(): Promise<MindMapInfo[]>;
  get(id: string): Promise<MindMap | null>;
  save(map: { id: string; root: MindNode }): Promise<MindMap>;
  create(title: string): Promise<MindMap>;
  remove(id: string): Promise<void>;
  /** Ask Claude to grow a node with new ideas (the answer appears on the overlay). */
  expand(mapId: string, nodeId: string): void;
  /** Claude changed a map (or one was deleted). */
  onChanged(cb: (id: string) => void): () => void;
  /** Show this map (opened from a tool or the panel). */
  onShow(cb: (id: string) => void): () => void;
  close(): void;
  minimize(): void;
  toggleMaximize(): void;
}

/** Settings → Storage: the paired Pi. */
export interface VaultState {
  paired: boolean; address: string; name: string; online: boolean; message: string;
  root?: string; free?: number; total?: number; indexed?: number; pdf?: boolean; version?: string;
}

/** A Workspace page (maths working-out), as the Workspace window sees it. */
export interface WsStep {
  id: string; parent: string | null; label: string; input: string; latex: string;
  kind: 'expr' | 'equation' | 'solutions' | 'matrix' | 'number' | 'text' | 'note';
  value?: string; why?: string; note?: string; check: 'exact' | 'checked' | 'failed' | 'unchecked' | 'given'; by: 'engine' | 'ava'; at: string;
}
export interface WsPage {
  id: string; title: string; steps: WsStep[];
  sliders: { name: string; value: number; min: number; max: number; step: number }[];
  graph: {
    plots: { id: string; expr: string; label: string; step?: string }[];
    x: [number, number]; y: [number, number] | null;
    tangent: { plot: string; at: number } | null; area: { plot: string; from: number; to: number } | null;
    points: { x: number; y: number; label: string }[];
  };
  updated: string;
}
export interface WsApi {
  list(): Promise<{ id: string; title: string; steps: number; updated: string }[]>;
  get(id: string): Promise<WsPage | null>;
  current(): Promise<WsPage>;
  open(id: string): Promise<WsPage | null>;
  create(title?: string): Promise<WsPage>;
  rename(id: string, title: string): Promise<WsPage | null>;
  remove(id: string): Promise<WsPage>;
  removeStep(id: string, step: string): Promise<WsPage | null>;
  slider(id: string, name: string, value: number): Promise<void>;
  view(id: string, x: [number, number], y: [number, number] | null): Promise<void>;
  ask(text: string, withScreen: boolean): Promise<{ id: string } | { error: string }>;
  stop(): Promise<void>;
  confirm(id: string, yes: boolean): void;
  onChat(cb: (e: ChatEvent) => void): () => void;
  onConfirm(cb: (c: { id: string; title: string; detail: string }) => void): () => void;
  onStatus(cb: (t: string | null) => void): () => void;
  onChanged(cb: (id: string) => void): () => void;
  onShow(cb: (id: string) => void): () => void;
  close(): void; minimize(): void; toggleMaximize(): void;
}

/** A project as the Projects window and the phone see it (no chat messages). */
export interface ProjectInfo {
  id: string; name: string; instructions: string; notes: string; speed: '' | 'fast' | 'balanced' | 'best';
  facts: { id: string; text: string; at: string }[];
  threads: { id: string; title: string; updated: string; turns: number }[];
  files: { name: string; size: number; mtime: number }[];
  updated: string;
}
export interface ProjectMessage { role: 'user' | 'ava'; text: string; at: string; visuals?: Visual[]; visualsAt?: number; from?: 'pc' | 'phone' }

/** The Projects window's bridge (window.projects). */
export interface ProjectsApi {
  list(): Promise<ProjectInfo[]>;
  get(id: string): Promise<ProjectInfo | null>;
  create(name: string): Promise<ProjectInfo>;
  update(id: string, patch: Partial<Pick<ProjectInfo, 'name' | 'instructions' | 'notes' | 'speed'>>): Promise<ProjectInfo | null>;
  remove(id: string): Promise<boolean>;
  forget(id: string, factId: string): Promise<ProjectInfo | null>;
  addFile(id: string, name: string, text: string): Promise<{ error: string } | { name: string; project: ProjectInfo | null }>;
  removeFile(id: string, name: string): Promise<ProjectInfo | null>;
  newThread(id: string): Promise<string | null>;
  latestThread(id: string): Promise<string | null>;
  renameThread(id: string, threadId: string, title: string): Promise<ProjectInfo | null>;
  removeThread(id: string, threadId: string): Promise<ProjectInfo | null>;
  messages(id: string, threadId: string): Promise<ProjectMessage[]>;
  /** Make this the window's chat (the next question goes there). */
  open(id: string, threadId: string): Promise<boolean>;
  ask(text: string): Promise<{ id: string } | { error: string }>;
  stop(): Promise<void>;
  confirm(id: string, yes: boolean): void;
  onChat(cb: (e: ChatEvent) => void): () => void;
  onConfirm(cb: (c: { id: string; title: string; detail: string }) => void): () => void;
  onStatus(cb: (text: string | null) => void): () => void;
  onChanged(cb: (projectId: string) => void): () => void;
  onShow(cb: (s: { project: string; thread?: string }) => void): () => void;
  close(): void;
  minimize(): void;
  toggleMaximize(): void;
}

/** One line of Settings → Self-test (ok null = not checked / informational). */
export interface SelfTestItem { name: string; ok: boolean | null; detail: string }

export interface CalendarInfo { id: string; name: string; color: string }

/** One tile in Home's tools section. New tools are added to the list in src/main/home.ts and show up by themselves. */
export interface HomeTool {
  id: string; name: string; desc: string; keys?: string;
  group: 'Ask' | 'Plan' | 'Capture' | 'Automate' | 'System';
  /** ready = usable now; off = switched off in Settings; soon = in development. */
  status: 'ready' | 'off' | 'soon';
}
export interface HomeEvent { title: string; start: string; end: string; allDay: boolean; location?: string; calendar?: string }
export interface HomeData {
  version: string; model: string; speed: string; signedIn: boolean | null; city: string;
  weather: import('../main/weather').Weather | null; weatherError: string;
  week: HomeEvent[]; syncedAt: number | null; syncing: boolean; syncError: string;
  inbox: { unread: number; items: { from: string; subject: string; when: string; needs: string }[]; note?: string } | null;
  reminders: { id: string; text: string; due: string; repeat?: string; task?: string }[];
  notes: string[]; maps: MindMapInfo[]; workflows: WorkflowInfo[];
  history: { q: string; at: string }[]; facts: number; skills: { name: string; description: string }[];
  tools: HomeTool[];
  system: { helper: 'ready' | 'off' | 'missing' | 'n/a'; control: boolean; web: boolean; screen: boolean; monitors: string[]; update: UpdateState; briefing: string; headsUp: number; shortcuts: Record<ShortcutName, string> };
}
/** The Home window's bridge (window.home). */
export interface HomeApi {
  data(): Promise<HomeData>;
  /** Run a tool or an item action: a tool id, or "workflow:<id>", "map:<id>", "ask:<text>", "selftest". */
  action(id: string): Promise<SelfTestItem[] | null>;
  setCity(city: string): Promise<void>;
  /** Fetch this week's calendar and the inbox through Claude (your Claude account's connections). */
  sync(): void;
  refreshWeather(): void;
  onChanged(cb: () => void): () => void;
  close(): void;
  minimize(): void;
  toggleMaximize(): void;
}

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
  /** A conversation's microphone audio, streamed (16 kHz 16-bit mono PCM). */
  talkAudio(pcm: ArrayBuffer): void;
  /** The conversation's own recording ended (Windows speech mode). */
  talkDone(): void;
  /** True while the mouse is over a card or the prompt, so clicks land there instead of passing through. */
  setInteractive(on: boolean): void;
  /** Nothing left on screen: the overlay can hide. */
  idle(): void;
  /** Open Ava's panel (account, settings). */
  openPanel(): void;
  /** Save a quick note (no Claude); resolves to what was saved, for the confirmation. */
  saveNote(text: string): Promise<string>;
  /** The schedule for other days (◂ TODAY ▸ on a schedule card). */
  schedule(from: string, to: string): Promise<import('./visuals').ScheduleData>;
}

/** Study mode, as the panel sees it (src/main/study.ts studyState). */
export interface StudyView {
  now: number;
  active: boolean;
  locked: boolean;
  phase: 'study' | 'break' | null;
  phaseEnds: number | null;
  session: { id: string; start: number; end: number; source: string; pomodoro: { work: number; brk: number } | null; endAt?: number } | null;
  settings: {
    sites: string[]; apps: string[]; android: { pkg: string; label: string }[]; delayMin: number;
    pomodoro: { on: boolean; work: number; brk: number };
    schedule: { id: string; days: number[]; start: string; end: string; on: boolean }[];
    mute: boolean;
  };
  stats: { today: { day: string; minutes: number; attempts: number }; week: { day: string; minutes: number; attempts: number }[]; recent: { at: number; what: string; device: string }[] };
  nextScheduled: number | null;
  skipped: string[];
}

// ---- Mods window ------------------------------------------------------------------------------------------------------
/** A mod as the Mods window edits it (the .avamod file's contents). Steps are kept loose here; main checks them. */
export interface ModData {
  format?: string; id?: string; name: string; icon: string; description: string; enabled: boolean;
  triggers: Record<string, unknown>[]; inputs: { id: string; label: string; kind: 'text' | 'long' | 'choice'; choices?: string[]; default?: string }[];
  steps: Record<string, unknown>[]; updated?: number;
}
export interface ModView {
  mod: ModData & { id: string };
  triggers: string[];
  needs: { level: 'danger' | 'warn' | 'info'; text: string }[];
  scripts: boolean;
  approved: boolean;
  hotkeyProblem: string | null;
}
export interface ModRunEvent { id: string; state: 'start' | 'log' | 'end'; log?: { at: string; text: string; state: 'run' | 'ok' | 'skip' | 'fail' | 'note' }; ok?: boolean; text?: string }
export interface ModsApi {
  list(): Promise<ModView[]>;
  save(mod: ModData): Promise<{ ok: boolean; error?: string; view?: ModView }>;
  check(mod: ModData): Promise<{ ok: boolean; error?: string; lines?: string[]; needs?: ModView['needs'] }>;
  remove(id: string): Promise<void>;
  enable(id: string, on: boolean): Promise<void>;
  run(id: string, inputs: Record<string, string>): Promise<string>;
  stop(): Promise<void>;
  importFile(): Promise<{ ok: boolean; error?: string; view?: ModView }>;
  exportFile(id: string): Promise<{ ok: boolean; error?: string }>;
  ask(text: string): Promise<void>;
  tools(): Promise<string[]>;
  info(): Promise<{ mac: boolean; running: string | null; control: boolean }>;
  confirm(id: string, yes: boolean): void;
  onChanged(cb: () => void): () => void;
  onRun(cb: (e: ModRunEvent) => void): () => void;
  onShow(cb: (s: { show?: string; run?: string }) => void): () => void;
  onConfirm(cb: (c: { id: string; title: string; detail: string }) => void): () => void;
  close(): void; minimize(): void; toggleMaximize(): void;
}

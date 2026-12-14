# Ava

A desktop AI companion for Windows and macOS powered by Claude, inspired by [Roamies](https://github.com/KenKaiii/Roamies)
and written fresh. (The Mac version is new: see [Ava on a Mac](#ava-on-a-mac).) Named after the AI in *Ex Machina*; formerly called Ghostline (0.6.0 renamed it and
moves your data from `%APPDATA%\Ghostline` to `%APPDATA%\Ava` on first start, leaving the old folder as a backup).

It lives as a small button in the tray next to the clock. Everything else happens at your cursor:

| Do this | To |
|---|---|
| **Tap Ctrl+Shift** (press both, let go) | Ask anything: a prompt opens at your mouse |
| **Ctrl+Shift+A** | Ask about an area: the screen freezes, drag over what you mean |
| **Hold Ctrl+Alt**, speak, let go | Talk instead of typing |
| Say **"Hey Ava"** (once switched on) | Start a spoken conversation |
| **Tab** in the prompt | Let Ava see your screen (it can then ring things on it) |
| **Ctrl+Alt+S** | Hide / show the cards |
| **Esc** | Stop the answer (or the voice), then clear |
| Click the tray button / **Ctrl+Alt+Space** | The panel: sign-in, memory, settings |

Answers appear right at the cursor with visuals Claude picks for the question: mind maps, flow diagrams, charts,
timelines, tables, step-by-step demos and 3D models. And like Roamies, it can:

- **Use your apps** (Settings → *Control apps*): see what's open, read a window's buttons and fields, then click,
  type, press keys and scroll for you, checking a screenshot after each batch. Full mouse control: left, right and
  middle clicks, double and triple clicks, Ctrl/Shift/Alt+click, long press, hovering, and dragging (drag and drop,
  sliders, selecting text or cells, moving and resizing windows, drawing along a path), inside an app or anywhere
  on screen (taskbar, desktop). It puts your pointer back where it was after each click or drag. It asks before it uses each app,
  Esc stops it, and it never touches terminals, system tools, credential prompts, password managers or password fields.
- **Workspace** (panel → *Workspace*, the tray, Home, or just ask "show me the working"): maths you watch being
  worked out. Ava puts the question in (typed, spoken, or read from your screen with 📷 SCREEN), then a maths engine
  does each step exactly: derivatives, integrals, solving, substitution, limits, Taylor series, partial fractions,
  matrices (determinant, inverse, eigenvalues), systems of equations, units and statistics. Steps Ava works out by
  hand (integration by parts, substitutions, rearranging) are checked with numbers, and each card says ✓ exact,
  ✓ checked, ✗ looks wrong or ? not checked. Steps branch, and the graph shows functions, tangents, shaded areas and
  points, with sliders for letters like a, b, k.
- **Pi storage** (Settings → *Storage*): keep files on a Raspberry Pi at home. Ava can find them (by name or what's
  inside), read them (text, PDF, Word, images), save notes there, and sort folders; your phone browses and uploads to
  it through Ava. Changes ask first, and "delete" goes to a trash that keeps things for 30 days. See
  [pi/README.md](pi/README.md).
- **Notes** (Android app → *Notes* tab, made for a tablet with a pen such as a Samsung with an S Pen): handwritten
  notes on lined, grid or blank pages, sorted into folders and tags, and kept on your Pi. The app is native, so the
  pen draws with low latency; it writes with pressure, your palm is ignored, a finger scrolls, and the pen's side button erases. Tap **AVA** to check a page:
  *Fix mistakes* (numbered pins on the lines, which you tick done or remove), *Fill gaps*, *Tidy into text* (a typed
  copy with real maths), *Quiz me* and *Add diagrams*, or just ask by typing or speaking. Notes save on the tablet
  first, so you can write offline; they go to the Pi when it can be reached, straight to it if you ran
  `sudo ava-vault public on` there (your PC can be off), otherwise through Ava on your PC. Checking with Ava needs
  your PC on.
- **Study mode** (panel → Home → *Study mode*, the Android app's *Study* tab, or ask Ava: "study mode for 2 hours"):
  for a set time, the apps and sites you block are shut out on this PC and on your phone and tablet. On Windows,
  blocked programs are closed as they open and blocked sites are turned away in every browser (a proxy
  auto-config file Ava serves, set only during the lock; no admin needed). On Android, a blocked app is sent home
  with a cover saying why, sites are blocked by a local DNS filter, and Do Not Disturb goes on. Pomodoro breaks
  unlock everything for a few minutes; sessions can start on a schedule; ending early takes a delay you choose
  (5 minutes by default; Ava can't skip it either). Stats show minutes studied and blocked tries per day. Calls,
  alarms, Windows itself and Ava are never blocked. Quitting Ava lifts the lock on this PC only.
- **Projects** (panel → *Projects*, the tray, Home, or just ask "open my kitchen project"): long chats in a window
  of their own. Each project keeps instructions for Claude, pinned notes, text files and its own memory of decisions,
  and holds any number of chats. A chat is saved by Claude Code, so it carries on where you left off, even after a
  restart; you can pick it up on your phone too (Ask tab → pick the project). Each project can use its own model.
- **Walk you through things**: it rings the button to click, waits for you to click it, then points at the next step.
- **Point at things** on your screen when you let it see it (Tab in the prompt, or Ctrl+Shift+A for an area).
- **Remember** what you tell it, set **reminders**, run **scheduled tasks** ("every weekday at 8, summarize the
  news"), and save **skills** ("remember how to do this").
- **Talk and listen**: hold Ctrl+Alt to speak; answers can be read aloud.
- **Open sites, files and apps** (off until you turn it on; asks every time).
- **Use your MCP connections** (Settings → *Connections*, or import them from Claude Desktop), asking before each one.
- Keep you company: a small animated **companion** sits by the clock (or follows your cursor) and shows what it's
  doing: listening, thinking, talking, using an app.
- Keep a **history** of recent answers in the panel.

Home (0.9): the panel's **Home** button (or the tray) opens one window with everything at a glance: a live night
city with the real weather outside (rain, snow, fog, storms, stars), the clock and day, this week's calendar with
each day's forecast, the inbox, what's next, reminders, a 7-day forecast, the month, notes, mods, mind maps,
recent questions, what Ava knows, her status with a self-test, and every tool, including ones in development. Weather
comes from Open-Meteo (free, no account; set your city in Home or Settings → Daily). **Sync** reads this week's
calendar and your inbox through your Claude account (read-only), automatically when it's over two hours old.

Ava on your phone (1.0): Settings → **Phone** links an Android phone to Ava, from anywhere (home Wi-Fi or mobile
data). It shows your Home (weather, today, inbox, the week, reminders, the forecast, notes), lets you ask Ava from the
phone (answers with visuals, and Ava's "Allow?" questions appear there to answer), sends **notifications** (reminders,
meeting heads-ups, the morning briefing, answers that finish while the app is closed), and has a **PC** tab: see your
screen, run mods, open a link on the PC, get or set the PC clipboard, and lock the PC. **Files** go both ways:
send photos and files from the phone into `%USERPROFILE%\Ava Share\From phone`, and download what's in Ava Share,
including anything you ask Ava on the PC to "send to my phone".

Settings → Phone offers three ways for the phone to reach Ava:

**Tailscale Funnel** (1.4, free, no domain; Tailscale on the PC only):

1. Install [Tailscale](https://tailscale.com/download) on the PC and sign in. The phone doesn't need it.
2. Press **Turn on public address**. Ava runs `tailscale funnel`, which makes `https://your-pc.your-tailnet.ts.net`
   reachable from the internet (the first time, a page may open to allow Funnel). Funnel traffic goes through
   Tailscale's relays with a speed limit, so big files are slower than with Cloudflare.

**Cloudflare Tunnel** (1.4, no app needed on the phone besides Ava itself):

1. Put a domain on Cloudflare (Cloudflare Registrar sells them at cost) and, in the dashboard, go to
   **Networking → Tunnels → Create Tunnel**. Copy the long token (it starts with `eyJ`) from the install command;
   don't run the command, Ava runs the tunnel itself with its bundled `cloudflared.exe`.
2. On the tunnel, **Routes → Add route → Published application**: a hostname like `ava.yourdomain.com`, service URL
   `http://localhost:47123`.
3. Paste the token and the address into Settings → Phone and press **Connect**. Ava checks that the address leads
   back to it, then **Pair a phone** works as below.

**Tailscale** (as before, Tailscale on the phone too; phones set up before 1.4 stay on it):

1. Install [Tailscale](https://tailscale.com/download) (free) on the PC and the phone, and sign in to both with the
   same account. It's a private network between your own devices: nothing is opened to the internet.
2. Press **Set up address**. Ava runs `tailscale serve`, which gives it an HTTPS address like
   `https://your-pc.your-tailnet.ts.net` that only your devices can reach. The first time, Tailscale may ask you to
   turn on HTTPS for your network; a page opens for that.

Then press **Pair a phone**. Install [Ava for Android](https://github.com/whudsontosh/ava-android/releases/latest)
on the phone, open it and tap **Scan pairing code**. Since 2.0 it's a native app (smoother, and the Notes pen has
low latency); it collects Ava's notifications itself from `/api/notifications` and the live event stream, at once
with **Stay connected** on, otherwise within about 15 minutes. (You can still scan the code with the phone's camera
and use the web version in Chrome, with Web Push notifications.)

Each phone gets its own key (only a hash of it is kept on the PC); unpair it in Settings → Phone. The PC has to be on
and Ava running.

Getting more done (0.7):

- **Clipboard actions** (`Ctrl+Alt+C`): copy any text, press the shortcut, and pick Summarize, Rewrite, Fix,
  Translate, Explain or Reply (or type your own). The result goes back on your clipboard, ready to paste.
- **Quick notes** (`Ctrl+Alt+N`, or start a question with `note:`): saved instantly, without Claude, into the
  *Notes* mind map under Inbox. Ask "sort my notes" and Ava files them into topics.
- **Morning briefing**: at a time you choose (Settings → Daily), today's schedule, reminders, the weather for your
  city and what in your inbox needs you. Also on the panel's *Briefing* button and the tray.
- **Check email**: Ava reads your Gmail through your Claude account and shows what needs you as a table, with drafts
  on request. Reading never asks; sending, replying, forwarding or deleting asks every single time.
- **Meeting heads-ups**: a notification and a card 5–30 minutes before events (Settings → Daily).
- **Mods** (Windows and Mac): your own routines, in the Mods window (tray → Mods, Home, or the panel). A mod starts
  from a button (Home and the tray), a hotkey, a phrase you type or say ("start study prep"), a schedule, or an event
  (Ava starting, study mode starting or ending, a break, an app opening). It can ask you for a few details first,
  then runs its steps: open sites, apps and files; click by visible text, type and press keys; ask Claude and keep
  the answer; use any of Ava's own tools (study mode, notes, Pi storage, the Workspace…); if/else; Yes/No questions;
  cards, notifications (also on your phone) and the clipboard; and scripts (PowerShell or cmd on Windows, zsh or
  bash on a Mac). Build one step by step, edit its file directly, or describe it and Ava writes it: you see what it
  can do before it's saved. Each mod is one `.avamod` file (format `ava-mod/1`), so you can EXPORT one and send it
  to a friend, who IMPORTs it (it arrives turned off). Safety: a script runs only after you approve its exact text on
  that computer (changing it asks again; approvals never travel with the file), values reach scripts as `AVA_<NAME>`
  environment variables rather than being pasted into code, and mods go through the same Allow cards, hands-off apps
  and blocked keys as Ava herself. Esc or STOP ends a run. Old workflows became mods with a button automatically.
- **Reads text on screen**: Windows' built-in text recognition lets Ava read and click things apps don't expose
  (games, canvases, PDFs, remote desktops): "click Export PDF" just works.
- **Web search** for anything current (news, weather, prices, docs).
- **Your own shortcuts**: Settings → Shortcuts; click one and press the new keys.
- **Self-test**: Settings → System → Run self-test checks sign-in, screenshots, mouse accuracy, text reading,
  speech and the microphone on your PC.
- **Multi-monitor**: Ava always looks at the monitor your mouse is on, and "the front window" means the top window
  on that monitor.

Made for you specifically:

- **Your schedule, on its own display.** Ask "what's my week look like?", "my schedule for the 10th to the 20th",
  or click *My schedule* in the panel. Claude reads your Google Calendar through the connection on your Claude
  account (reading never asks; adding or changing events still does), adds Ava's reminders and tasks, and
  shows a big table: date, time, event, place. Today is highlighted, overlaps are flagged, and ◂ TODAY ▸ moves
  through the days. Other calendars (Outlook, iCloud, shared ones) can be added by their private iCal link in
  Settings → Calendars, stored encrypted.
- **Mind maps you keep.** "Make a mind map of my business plan I can add to" opens it in the **Mind Maps** window
  (also in the panel and the tray menu). Edit it yourself: Tab adds a child, Enter a sibling, F2 or double-click
  renames, Delete removes, Space folds, drag a node onto another to move it, colours and notes per idea, Ctrl+Z
  undo. Everything autosaves. Ask Ava to "add marketing ideas to my business plan map" or hit
  *Expand with Claude* on a node, and the window updates live.

## Install

1. Open the repo's **Releases** page on GitHub and download the newest `Ava-Setup-x.y.z.exe`.
2. Run it. Windows SmartScreen may say it "protected your PC" because the installer isn't code-signed:
   click **More info → Run anyway**. It installs for your user only (no admin prompt) and starts Ava.
3. In the panel that opens, click **SIGN IN WITH CLAUDE**. A Claude Code window opens along with your browser;
   finish signing in there with your Claude account. That's it.

Prefer pay-as-you-go? Click **Use an Anthropic API key instead** and paste a key from console.anthropic.com.

### Signing in

Ava answers through Anthropic's official **Claude Agent SDK**, which runs **Claude Code** (bundled inside the
app). "Sign in with Claude" runs Claude Code's own sign-in (`claude auth login`), so your password and tokens go
only to Anthropic and Claude Code. Ava never sees or stores them. Claude Code keeps the sign-in in
`%USERPROFILE%\.claude`, so if you already use Claude Code you're signed in already.

Why not a built-in "Sign in with Claude" page like Roamies? Anthropic's terms don't allow third-party apps to offer
their own Claude.ai login, or to collect, store or pass along Claude.ai credentials. Using Claude Code's own
sign-in keeps everything inside Anthropic's flow. Usage counts against your Claude plan's limits.

### Speed

Settings → **Speed** picks the model: **Fast** (Claude Haiku 5.5, the default), **Balanced** (Sonnet 5.5) or
**Best** (Opus 5.5). Ava keeps one Claude Code session running so follow-ups start instantly, starts it
when the app launches, asks for low effort (quick answers), and skips Claude Code's extra session-title request.
The first question after a cold start can still take a few seconds while Windows scans the bundled Claude Code.

### Voice

Hold **Ctrl+Alt** to talk: Ava records while you hold the keys, then turns speech into text with the speech
recognition **built into Windows** (offline, nothing to download, best with clear speech). If Windows has no speech
recognizer installed, add one under Settings → Time & language → Speech. "Read answers aloud" uses the voices
installed on your PC; pick one in Ava's Settings.

**"Hey Ava"** (Settings → Voice, off until you switch it on): a small helper (`ava-wake.exe`) listens for the wake
phrase with the same Windows speech recognition, on your PC. It only knows a few phrases ("hey / hi / okay Ava");
nothing is recorded or sent until it hears one. Then you get a chime and a LISTENING card at the cursor:

- **With a Gemini API key** (free at aistudio.google.com → Get API key), you talk to **Gemini Live**. It can ask a
  quick question back if something is unclear, then hands your whole request to Claude, which does the work and shows
  the answer as usual. Ava tries `gemini-3.8-live`, then `gemini-3.1-flash-live-preview` (change the list with
  `geminiModels` in settings.json). On Google's free tier, what you say may be used to improve Google's products.
- **Without a key** (or if Gemini can't be reached), Windows' recognizer hears your question until you pause.

Say it in one breath ("Hey Ava, what's on tomorrow?") or pause after "Hey Ava". Conversations end after 30 seconds
(`talkMaxSeconds`); whatever was said by then goes to Claude. Esc or "never mind" cancels. The listener pauses during
conversations and while you hold Ctrl+Alt, and the tray menu can mute it. **Talk to Ava now** (tray, Home, Settings)
starts a conversation without the wake word.

## Ava on a Mac

Ava runs on macOS 12 (Monterey) or later, on Apple silicon (M1 and later) and Intel Macs. Everything works the same
as on Windows: answers at the cursor, visuals, Projects, the Workspace, Pi storage, notes, the phone app, Study mode,
"Hey Ava", voice and app control.

**Install**

1. From the newest release, download **`Ava-x.y.z-arm64.dmg`** (Apple silicon) or **`Ava-x.y.z-x64.dmg`**
   (Intel). Not sure? Apple menu → About This Mac: "Chip: Apple M…" means arm64.
2. Open it and drag **Ava** into **Applications**.
3. Open Ava from Applications. Ava isn't signed with an Apple Developer ID, so macOS says it "could not verify"
   it: click **Done**, then open **System Settings → Privacy & Security**, scroll down and click **Open Anyway**
   next to Ava, then **Open Anyway** again (with your password or Touch ID). macOS remembers this; you only do it
   once per download.
4. Ava appears as an **A** icon in the menu bar (no Dock icon). Click it for the panel, right-click for the menu.
   Sign in with Claude: a Terminal window opens with Claude Code's own sign-in, and your browser opens to finish it.

**Permissions** (macOS asks for each the first time it's needed; you can change them in System Settings →
Privacy & Security):

| Permission | What it's for |
|---|---|
| **Screen & System Audio Recording** | Screenshots when you ask about your screen (Tab in the prompt, the area tool). Quit and reopen Ava after allowing it. |
| **Accessibility** | Control apps: clicking, typing and reading windows' buttons. Asked when you turn on *Control apps*. |
| **Microphone** | Hold Ctrl+Option to talk, and "Hey Ava". |
| **Speech Recognition** | Turning what you say into text, with the recognition built into macOS (on your Mac for English). |

**Keys on a Mac:** tap **Control+Shift** to ask, hold **Control+Option** to talk, **Control+Shift+A** for an area;
the other shortcuts are the same as on Windows with Control for Ctrl and Option for Alt.

**Updates:** a Mac without an Apple Developer ID can't install updates by itself. Ava checks for new versions and
shows **DOWNLOAD UPDATE** in the panel (and a notification); open the new disk image and drag Ava into Applications
to replace the old one. Your settings and data stay (they live in `~/Library/Application Support/Ava`). Because
the new copy has a new signature, macOS may ask you to switch **Accessibility** off and on again for Ava.

**Different on a Mac:**
- Ava controls apps through macOS's Accessibility API. The app's **menu bar** (File, Edit, View…) is part of what it
  reads. It never touches Terminal and other terminals, System Settings, Keychain Access, Passwords, Activity
  Monitor, password managers or security prompts, and never types into password fields.
- **Study mode** quits blocked apps (by name, e.g. *Discord*) and blocks sites through the proxy setting of each
  network service, which needs an administrator account (most Macs' main account is one). It's put back when the
  session ends or Ava quits.
- **Phone lock** from the phone app puts the Mac's display to sleep, which locks it when "Require password after
  sleep" is on (the default).
- The phone connection works the same way. For Funnel or Tailscale, install the Tailscale app for Mac; Cloudflare's
  tunnel program comes with Ava.

**Build it yourself** (on a Mac with Xcode's command line tools): `npm ci && npm run dist:mac`. That compiles the
Swift helpers in `native/mac/` and makes `release/Ava-x.y.z-<arch>.dmg` for your Mac's processor.

## Updates

The installed app checks for a new release a few seconds after it starts and every 4 hours, downloads it in the
background, then shows **RESTART TO UPDATE** in the panel's status bar and **Restart to update** in the tray menu.
If you don't restart, it installs itself the next time you quit. You can also use **Check for updates** in the
tray menu.

### Publishing a new version

```powershell
npm run release
```

That bumps the patch version (0.3.0 → 0.3.1), commits, tags and pushes. Changing the version in `package.json` on
`main` is what triggers a release: GitHub Actions (`.github/workflows/release.yml`) builds the installer on
Windows and publishes it, and installed copies pick it up on their next check. Use `npm version minor` or
`npm version major` + `git push --follow-tags` for bigger jumps.

**One-time setup:** because the repo is private, the app needs a read-only token to see its releases.

1. GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token.
2. Repository access: **Only select repositories → ava**. Permissions: **Contents → Read-only**. Nothing else.
3. In the repo: Settings → Secrets and variables → Actions → **New repository secret**, name `UPDATE_TOKEN`,
   paste the token.

The workflow writes it into each installer (never into the source). Builds made without it still work but can't
update themselves.

## Run from source

You need **Node.js 22+** (https://nodejs.org).

```powershell
git clone https://github.com/whudsontosh/ava.git
cd ava
npm install
npm start
```

Other commands:

- `npm run dev` opens DevTools for both windows and shows Claude Code's log.
- `npm test` checks the tap rules and the visual checker.
- `npm run dist` builds an installer locally into `release/` (no publishing; it can't update without the token).
- `electron . --test-overlay` / `--test-panel` open the prompt or the panel on launch.

## How it works

```
Ctrl+Shift tap ─▶ tap.ts (polls key state 60×/s via win32.ts) ─▶ overlay.ts opens the prompt at the cursor
                                                                    │  (screenshot taken first if SCREEN is on)
your question ─▶ agent.ts ─▶ Agent SDK ─▶ Claude Code ─▶ Claude
                                     ├─ show_visuals tool call ─▶ visuals.ts checks + clamps it ─┐
                                     └─ streamed text ───────────────────────────────────────────┴▶ overlay draws answer + cards
```

- **Claude never writes code that runs on your PC.** For visuals it fills in a structured description (a mind map's
  branches, a flow's nodes and links, a model's parts…). `src/main/visuals.ts` validates and size-limits it, and the
  overlay draws it with its own renderers. Same rule as Roamies' draw tool.
- **The overlay lets clicks through** everywhere except over a card or the prompt, so it never blocks your apps.
- **Windows focus rules:** an app normally can't take keyboard focus from a background key poll. `win32.ts` uses
  the same workaround as Roamies (attach to the foreground window's input, then a synthetic Alt tap if needed).
- **Key reading** uses [koffi](https://koffi.dev), a prebuilt FFI, so `npm install` needs no C++ build tools.
  If it can't load, Ava falls back to **Ctrl+Shift+Space**.

## Where things live

```
src/main/main.ts        tray button, panel window, shortcuts, IPC
src/main/overlay.ts     cursor overlay: prompt, area select, voice, screenshots, reminders, the Claude conversation
src/main/tools.ts       remember / forget / set_reminder / schedule_task / skills / point_at (+ walkthroughs) / open
src/main/mods.ts        mods: the ava-mod/1 format, checking, the store, script approvals (modRun.ts runs them,
                        modTriggers.ts starts them, modScript.ts runs scripts, modWindow.ts + ui/mods.html)
src/main/control.ts     using apps: windows / look / read_window / act, per-app permission, Esc to stop
src/main/hands.ts       drives ava-hands.exe (UI Automation + SendInput) and ava-ocr.exe (text recognition)
src/main/home.ts        the Home window: data, tools list, calendar/inbox sync
src/main/weather.ts     Open-Meteo weather (cached 15 min) and the moon
src/main/phone.ts       the phone app's server (127.0.0.1 only): pairing, API, live events, the phone's conversation
src/main/phonePush.ts   paired phones, notifications (Web Push, and the list the Android app collects), the Ava Share folder, send_to_phone
src/main/tailscale.ts   finds Tailscale, reads its status, runs `tailscale serve`
src/main/cloudflare.ts  Cloudflare Tunnel: runs the bundled cloudflared.exe with your tunnel token (the phone needs no VPN)
src/main/guard.ts       locks out addresses that guess wrong tokens or pairing codes
src/renderer/phone.ts   the phone web app (ui/phone.html, phone.css, phone-sw.js); ui/visual.html draws visuals inside the Android app
src/main/capture.ts     screenshots via Windows' own functions (the monitor under the mouse)
native/                 C# source of the helpers; native/build.ps1 compiles them on GitHub's Windows runners
src/main/companion.ts   the animated companion window
src/main/mcp.ts         MCP connections (mcp.json, import from Claude Desktop)
src/main/calendar.ts    schedule: iCal links (ical.js, repeats + time zones), reminders, events Claude passes in
src/main/mindmaps.ts    saved mind maps (mindmaps/*.json): create, edit by id or text, outline for Claude
src/main/mindmapWindow.ts  the Mind Maps window
src/main/mathEngine.ts  the Workspace's maths engine: nerdamer (symbolic) + mathjs (numbers, matrices, units, stats, checks)
src/main/workspaces.ts  Workspace pages: step tree, sliders, graph
src/main/workspaceTools.ts  Claude's workspace_ tools · workspaceWindow.ts the window (ui/workspace.html, src/renderer/workspace.ts)
src/main/vault.ts       Pi storage client: pairing (certificate checked against the code, then pinned), list/search/read/save/move/trash
src/main/vaultTools.ts  Claude's storage_ tools
src/main/notesTools.ts  Claude's note_ tools (marks, typed copy, quiz, diagrams with the SVG cleaned)
src/main/study.ts       study mode: sessions, Pomodoro, schedule, stats; on Windows closes blocked programs and serves the site-blocking proxy file
src/main/studyTools.ts  Claude's study_ tools
src/renderer/notes.ts   the phone's Notes tab: pen canvas, offline store (IndexedDB), sync with the Pi, Ava's panel
pi/                     the Pi side: ava_vault.py (the service) and install.sh (one-command setup)
src/main/projects.ts    projects (projects/<id>/): instructions, notes, memory, files, chats and their messages
src/main/projectChat.ts a conversation inside a project (saved Claude Code session, resumed later; window or phone)
src/main/projectWindow.ts  the Projects window (ui/projects.html, src/renderer/projects.ts)
src/main/history.ts     recent answers (history.json)
src/main/memory.ts      facts, reminders, scheduled tasks, skills (memory.json) + the clock that fires them
src/main/voice.ts       speech to text with Windows' recognizer
src/main/wake.ts        "Hey Ava": runs ava-wake.exe (native/Wake.cs), pauses it during conversations
src/main/talk.ts        a spoken conversation: Gemini Live or Windows speech, then the request goes to Claude
src/main/gemini.ts      Gemini Live client (WebSocket), its key, the ask_claude hand-over
src/main/audio.ts       WAV reading and 16 kHz PCM for Gemini
src/main/wintray.ts     puts the tray button next to the clock on Windows 11
src/main/agent.ts       Claude conversation through the Agent SDK: streaming, tools, screenshots, stop/reset
src/main/claudecode.ts  the bundled Claude Code: sign-in, sign-out, status, which account answers
src/main/updater.ts     auto-update from GitHub Releases
src/main/visuals.ts     the show_visuals tool schema + the checker
src/main/tap.ts         Ctrl+Shift tap and Ctrl+Alt hold detection
src/main/win32.ts       user32 calls: key state, bring-to-front
src/main/secrets.ts     API key (optional), DPAPI-encrypted, no plain-text fallback
.github/workflows/      release.yml: builds + publishes the installer on version tags
src/main/settings.ts    settings.json
src/preload/            the only bridges from the pages to the app (window.ghost, window.overlay)
src/shared/             types shared by both sides (api.ts, visuals.ts)
src/renderer/overlay.ts prompt, answer card, rings, Allow? cards, reminders, area select, recording, read-aloud
src/renderer/panel.ts   the tray panel (Home / Memory / History / Settings)
src/renderer/companion.ts  the companion's drawing
src/renderer/mindmap.ts the Mind Maps editor (SVG tree, pan/zoom, keyboard, drag, undo, autosave)
src/renderer/visuals2d.ts  mind map, flow, chart, timeline, table, steps, note and schedule renderers
src/renderer/model3d.ts WebGL renderer for 3D models (no dependencies)
ui/theme.css            ALL colours, fonts, tones and effects
ui/overlay.css, panel.css  layouts
docs/ROAMIES-GUIDE.md   where Roamies solves each feature on Windows
```

Your data is in `%APPDATA%\Ava\` (`settings.json`, `secrets.json`, `calendars.json`, `mindmaps\`, `projects\`). Project chats are also saved by Claude Code under `%USERPROFILE%\.claude\projects`. Claude Code's sign-in is in `%USERPROFILE%\.claude`.
**Use a specific model:** set `"modelOverride": "claude-opus-5-5"` (or any model id) in `settings.json` there and restart.

## Design direction

**Lab terminal** (since 1.2.0): a dark teal CRT console. A fine square survey grid on near-black teal, faint
scanlines, a dark vignette and a little grain; a glowing cyan title bar on every window; boxed tabs and table rows,
with a light highlight bar on the open one; small monospace capitals for labels (Share Tech Mono), thin tall numerals
for the clock and big readouts (Rajdhani), a quiet body face for answers (Barlow); square shapes. Cyan = you and
primary actions, mint = the assistant, amber = reminders and things that are off, red = busy / halt / danger.
The app mark is the "Wisp": an open A holding the companion (`ui/mark.svg`, `assets/icon.png`). Original styling
only. New UI should use the role variables in `ui/theme.css` (`--accent`, `--ai`, `--hot`, `--tone-*`…), never raw colours.

## Roadmap

1. ~~Shell: tray, hotkey, themed chat, Claude streaming~~ ✅
2. ~~Cursor prompt (Ctrl+Shift tap) with overlay answers and visuals~~ ✅
3. ~~Sign in with Claude, installer, auto-update~~ ✅
4. ~~Tray button + panel, area questions, voice in/out, pointing on screen, memory, reminders, opening things~~ ✅ (0.3.0)
5. ~~Using apps (click, type, keys, scroll), walkthroughs that wait for your click, companion, scheduled tasks,
   skills, MCP connections, history~~ ✅ (0.4.0)
6. **Next:** reading text off images/canvases with Windows OCR (for apps without accessible controls), a better
   speech model (local Whisper), rebindable shortcuts, more companion characters.

## Privacy and security

- Pi storage: the Pi's service listens on your home network only (port 47200), over HTTPS with its own certificate.
  Pairing checks that certificate against the code shown on the Pi, and from then on Ava trusts only it. Each paired
  PC has its own key (the Pi stores only a hash); wrong keys or codes lock an address out for 15 minutes. The phone
  reaches the Pi through Ava on your PC, unless you run `sudo ava-vault public on`: that gives
  the Pi a public HTTPS address through Tailscale Funnel so your tablet can reach it directly. It is open to the
  internet, but every request needs a paired key and the lockout still applies. `sudo ava-vault public off` closes it. Paths can't leave the storage folder, uploads never overwrite, and
  deletes go to `.ava-trash` for 30 days.

- Using apps is off until you switch it on, asks before each app (per conversation), shows a "USING …" banner while
  it works, and stops on Esc. The helper refuses terminals, Registry Editor, Task Manager, Settings, credential and
  UAC prompts, password managers, Windows Search and Ava itself, never types into password fields, and won't
  press Win+R, Win+X or Ctrl+Alt+Del. Claude is told to ask you before anything that sends, buys, posts or deletes.
- MCP servers you connect run through Claude Code; Ava asks before Claude first uses each one in a conversation.
- Opening apps, sites and files is off until you switch it on, then asks every time. Only plain web links, existing
  files and folders, and app names are accepted; programs and scripts are never run by path.
- Memory stays in `%APPDATA%\Ava\memory.json` on this PC; forget anything from the Memory tab.
- Voice is transcribed locally by Windows; the recording is deleted straight after.
- The wake word is off until you switch it on, and is recognized on this PC; only after "Hey Ava" does anything
  go online. With a Gemini key, that conversation's audio streams to Google's Gemini Live and stops when the request
  goes to Claude (30 s at most). The key is encrypted with Windows (DPAPI) like the Anthropic key.
- Screenshots are only taken and sent when **SCREEN** is on (or when you press Tab to turn it on).
- The phone server listens on 127.0.0.1 only; phones reach it through Tailscale Serve (HTTPS, your devices only),
  Tailscale Funnel (public HTTPS through Tailscale's relays) or a Cloudflare Tunnel (HTTPS through Cloudflare, which can see the traffic like any HTTPS proxy; nothing on the PC
  listens to the internet). With Funnel or the tunnel the address is public, so an address that sends 10 wrong keys or pairing
  codes in 15 minutes is locked out for 15 minutes, and a flood from many addresses locks out everyone not paired.
  The tunnel token is encrypted with Windows (DPAPI) and passed to cloudflared in its environment, not its command line.
  Pairing codes work once, for 10 minutes. Every request needs the phone's key; keys are stored hashed and can be
  revoked. Uploads only go into Ava Share\From phone (2 GB cap, never overwriting), downloads only come from Ava
  Share, and the phone's questions follow the same asks-first rules as on the PC, with the Allow? cards on the phone.
- Pages run sandboxed with `contextIsolation` and a strict Content-Security-Policy; no remote code, styles or fonts.
- Model text is HTML-escaped; only https links are clickable and they open in your browser.
- Claude Code runs with its built-in tools (files, shell, web) switched off, in an empty folder of its own, ignoring
  your Claude Code settings. The only tool it gets is `show_visuals`.
- Claude account credentials stay with Claude Code; an API key, if you use one, is encrypted with Windows DPAPI.
- The installer is large (~200 MB) because it bundles Claude Code.

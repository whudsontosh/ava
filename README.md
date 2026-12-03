# Ghostline

A Windows desktop AI companion powered by Claude, inspired by [Roamies](https://github.com/KenKaiii/Roamies)
and written fresh, Windows only.

**Tap Ctrl+Shift anywhere** and a prompt opens at your mouse cursor. Ask, and the answer appears right there as an
overlay on your desktop: a short reply plus visuals Claude picks for the question, like mind maps, flow diagrams,
charts, timelines, tables, step-by-step demonstrations and 3D models you can spin.

There is also a chat panel (Ctrl+Alt+Space or the tray icon) for longer conversations.

## Install

1. Open the repo's **Releases** page on GitHub and download the newest `Ghostline-Setup-x.y.z.exe`.
2. Run it. Windows SmartScreen may say it "protected your PC" because the installer isn't code-signed:
   click **More info → Run anyway**. It installs for your user only (no admin prompt) and starts Ghostline.
3. In the panel that opens, click **SIGN IN WITH CLAUDE**. A Claude Code window opens along with your browser;
   finish signing in there with your Claude account. That's it.

Prefer pay-as-you-go? Click **Use an Anthropic API key instead** and paste a key from console.anthropic.com.

### Signing in

Ghostline answers through Anthropic's official **Claude Agent SDK**, which runs **Claude Code** (bundled inside the
app). "Sign in with Claude" runs Claude Code's own sign-in (`claude auth login`), so your password and tokens go
only to Anthropic and Claude Code. Ghostline never sees or stores them. Claude Code keeps the sign-in in
`%USERPROFILE%\.claude`, so if you already use Claude Code you're signed in already.

Why not a built-in "Sign in with Claude" page like Roamies? Anthropic's terms don't allow third-party apps to offer
their own Claude.ai login, or to collect, store or pass along Claude.ai credentials. Using Claude Code's own
sign-in keeps everything inside Anthropic's flow. Usage counts against your Claude plan's limits.

## Updates

The installed app checks for a new release a few seconds after it starts and every 4 hours, downloads it in the
background, then shows **RESTART TO UPDATE** in the panel's status bar and **Restart to update** in the tray menu.
If you don't restart, it installs itself the next time you quit. You can also use **Check for updates** in the
tray menu.

### Publishing a new version

```powershell
npm run release
```

That bumps the patch version (0.2.0 → 0.2.1), commits, tags and pushes. GitHub Actions
(`.github/workflows/release.yml`) builds the installer on Windows and publishes the release, and installed copies
pick it up on their next check. Use `npm version minor` / `npm version major` + `git push --follow-tags` for
bigger jumps.

**One-time setup:** because the repo is private, the app needs a read-only token to see its releases.

1. GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token.
2. Repository access: **Only select repositories → ghostline**. Permissions: **Contents → Read-only**. Nothing else.
3. In the repo: Settings → Secrets and variables → Actions → **New repository secret**, name `UPDATE_TOKEN`,
   paste the token.

The workflow writes it into each installer (never into the source). Builds made without it still work but can't
update themselves.

## Run from source

You need **Node.js 22+** (https://nodejs.org).

```powershell
git clone https://github.com/whudsontosh/ghostline.git
cd ghostline
npm install
npm start
```

| Action | How |
|---|---|
| Ask at the cursor | **Tap Ctrl+Shift**: press both, let go (within 0.6 s, nothing else pressed). Ctrl+Shift+T and other shortcuts are unaffected. |
| Let Claude see your screen | **Tab** in the prompt toggles **SCREEN** (remembered). Sends a screenshot of the screen under the cursor with your question. |
| Send / new line | **Enter** / Shift+Enter |
| Stop an answer, then clear the overlay | **Esc**, then **Esc** again |
| Keep a card | **◇** pins it (dragging a card pins it too). Pinned cards survive the next question. |
| Start a new topic | **⟲** on the answer card (follow-up questions remember the conversation until then) |
| Chat panel / account | **Ctrl+Alt+Space** or click the tray icon; **⚿** in the panel for sign-in (Windows 11 may tuck the tray icon behind the **^** arrow) |
| Settings | Right-click the tray icon: updates, Ctrl+Shift tap on/off, start with Windows, hide on click-away, data folder, quit |

Other commands:

- `npm run dev` opens DevTools for both windows and shows Claude Code's log.
- `npm test` checks the tap rules and the visual checker.
- `npm run dist` builds an installer locally into `release/` (no publishing; it can't update without the token).
- `electron . --test-overlay` opens the cursor prompt on launch.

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
  If it can't load, Ghostline falls back to **Ctrl+Shift+Space**.

## Where things live

```
src/main/main.ts        tray, panel window, hotkeys, IPC, starts the tap watcher and overlay
src/main/overlay.ts     cursor overlay window, screenshots, the overlay's Claude conversation + prompt
src/main/agent.ts       Claude conversation through the Agent SDK: streaming, tools, screenshots, stop/reset
src/main/claudecode.ts  the bundled Claude Code: sign-in, sign-out, status, which account answers
src/main/updater.ts     auto-update from GitHub Releases
src/main/visuals.ts     the show_visuals tool schema + the checker
src/main/tap.ts         Ctrl+Shift tap detection
src/main/win32.ts       user32 calls: key state, bring-to-front
src/main/secrets.ts     API key (optional), DPAPI-encrypted, no plain-text fallback
.github/workflows/      release.yml: builds + publishes the installer on version tags
src/main/settings.ts    settings.json
src/preload/            the only bridges from the pages to the app (window.ghost, window.overlay)
src/shared/             types shared by both sides (api.ts, visuals.ts)
src/renderer/overlay.ts prompt, answer card, card placement, drag, pin, click-through
src/renderer/visuals2d.ts  mind map, flow, chart, timeline, table, steps, note renderers (SVG/HTML)
src/renderer/model3d.ts WebGL renderer for 3D models (no dependencies)
ui/theme.css            ALL colours, fonts, tones and effects
ui/overlay.css, app.css layouts
docs/ROAMIES-GUIDE.md   where Roamies solves each feature on Windows
```

Your data is in `%APPDATA%\Ghostline\` (`settings.json`, `secrets.json`). Claude Code's sign-in is in `%USERPROFILE%\.claude`.
**Change the model or panel hotkey:** edit `settings.json` there (e.g. `"model": "claude-opus-5-5"`) and restart.

## Design direction

**Blade Runner-style neo-noir** for everything going forward: amber haze rising from below, cold teal from above,
slow rain, smoke and film grain; thin, widely spaced display type (Michroma) over a quiet body face (Barlow) and
mono readouts (IBM Plex Mono); mostly square shapes with small chamfers and viewfinder corner ticks; neon that
flickers rather than glitches; cards that power on like a CRT. Amber = you and primary actions, teal = the
assistant, pink = busy / halt / danger. Original styling only: no logos, fonts or assets from the films. New UI
should use the role variables in `ui/theme.css` (`--accent`, `--ai`, `--hot`, `--tone-*`…), never raw colours.

## Roadmap

1. ~~Shell: tray, hotkey, themed chat, Claude streaming~~ ✅
2. ~~Cursor prompt (Ctrl+Shift tap) with overlay answers and visuals~~ ✅
3. ~~Sign in with Claude, installer, auto-update~~ ✅
4. **Area capture:** drag a rectangle to snip part of the screen; Claude looks and suggests fixes.
5. **Tools:** open apps and sites, read and write files, run commands, all behind a confirm-first safety gate.
6. **MCP servers:** Spotify, calendar, Home Assistant, your own scripts.
7. **Later:** voice in/out, pointing at things on screen, reminders, an animated companion, controlling other apps.

## Privacy and security

- Screenshots are only sent when **SCREEN** is on. (One is taken locally each time the prompt opens, so turning
  SCREEN on with Tab has a picture ready. It stays in memory only, and is replaced the next time the prompt opens.)
- Pages run sandboxed with `contextIsolation` and a strict Content-Security-Policy; no remote code, styles or fonts.
- Model text is HTML-escaped; only https links are clickable and they open in your browser.
- Claude Code runs with its built-in tools (files, shell, web) switched off, in an empty folder of its own, ignoring
  your Claude Code settings. The only tool it gets is `show_visuals`.
- Claude account credentials stay with Claude Code; an API key, if you use one, is encrypted with Windows DPAPI.
- The installer is large (~200 MB) because it bundles Claude Code.

# Learning from Roamies

Roamies (https://github.com/KenKaiii/Roamies) is the reference for how to do the hard parts. Ava borrows
**ideas and approaches**, not code. Roamies is AGPL-3.0: copying its code into Ava would make Ava
AGPL too. That's fine for personal use; it only matters if you distribute it. Rewrite in your own words and you avoid
the question.

Paths below are inside `showcase/tauri/` of the Roamies repo.

## Done: cursor prompt + overlay visuals

| What | Where in Roamies | Ava |
|---|---|---|
| Tap two modifiers to type a question | `src-tauri/src/tap.rs` (the tap rules), `mods_down` / `other_input_down` in `src-tauri/src/main.rs` | `src/main/tap.ts` + `src/main/win32.ts` (GetAsyncKeyState via koffi) |
| Prompt beside the cursor | `roamies/ask-bar.js` | `openAsk()` in `src/renderer/overlay.ts` |
| Getting keyboard focus from the background | `force_front` in `src-tauri/hands-win/src/win.rs` | `forceFront()` in `src/main/win32.ts` |
| See-through overlay that lets clicks through | `set_hit_rects` (`roamies/host.js`), `src-tauri/src/linux.rs` | `setIgnoreMouseEvents(…, { forward: true })` + `.hit` elements |
| Structured drawings, never model-written code | `sidecar/draw.mjs` (schema + limits), `draw` in `sidecar/tools.mjs` | `src/main/visuals.ts` (show_visuals schema + checker) |
| Cards: mind map, flow, bars, graph, timeline, table | `roamies/ink.js` | `src/renderer/visuals2d.ts` |
| 3D models with motion | `roamies/ink3d.js` | `src/renderer/model3d.ts` |

## Done in 0.3.0

| What | Where in Roamies | Ava |
|---|---|---|
| Menu bar / tray panel for settings | `showcase/panel/` | `ui/panel.html`, `src/renderer/panel.ts` |
| Tray icon next to the clock on Windows 11 | `sidecar/wintray.mjs` | `src/main/wintray.ts` |
| Ask about an area (Ctrl+Shift+A on Windows) | `hands-win/src/select.rs`, `voice-win/src/ink.rs` | `openAreaSelect()` in `src/main/overlay.ts` + the select layer in `src/renderer/overlay.ts` |
| Hold the talk keys to speak | `voice-win/` (Parakeet model, ~670 MB) | `src/main/voice.ts` (Windows' built-in recognizer, no download) + `HoldDetector` in `tap.ts` |
| Spoken replies | `sidecar/fish.mjs` (Fish Audio, paid key) | `speechSynthesis` with Windows voices (free) |
| Pointing at things on screen | `sidecar/pointing.mjs`, the screen marks in `sidecar/draw.mjs` | `point_at` in `src/main/tools.ts` → rings in the overlay |
| Memory and reminders | `sidecar/store.mjs`, `sidecar/snooze.mjs` | `src/main/memory.ts` + `remember` / `set_reminder` tools |
| Opening apps, sites and files, off until enabled, asking first | `open` in `sidecar/tools.mjs`, `sidecar/safety.mjs` | `open` + `classify()` in `src/main/tools.ts`, the Allow? card |
| Show/hide shortcut, Esc to stop | `src-tauri/src/main.rs` | `Ctrl+Alt+S`, Esc in the overlay |

## Done in 0.4.0

| What | Where in Roamies | Ava |
|---|---|---|
| Seeing windows, reading controls, clicking/typing/scrolling in apps | `hands-win/src/` (`uia.rs`, `act.rs`, `win.rs`, `capture.rs`) | `native/Hands.cs` → `ava-hands.exe` (UI Automation + SendInput, compiled in CI), `src/main/hands.ts`, `src/main/control.ts` |
| Apps it never touches (`HANDS_OFF`), no typing into password fields | `hands-win/src/logic.rs`, `act.rs` | `HANDS_OFF`, `IsPassword` checks in `native/Hands.cs` |
| Borrowing and returning the cursor | `act.rs` ("borrow"/"return") | cursor restored after each click/scroll in `native/Hands.cs` |
| Walkthroughs that wait for your click | `INK_WAIT` in `src-tauri/src/main.rs` | `point_at` with `wait_for_click`, `waitForClick()` in `src/main/overlay.ts` |
| Animated companion characters | `roamies/jarvis.js`, `roamies/12-sidekick.js` | `src/main/companion.ts`, `src/renderer/companion.ts` (an original wisp) |
| MCP connections, import from Claude Desktop | `sidecar/mcp.mjs` | `src/main/mcp.ts`, `canUseTool` in `agent.ts` |
| Scheduled jobs | `sidecar/jobs.mjs` | `schedule_task` (reminders with a task) |
| Skills | `sidecar/skills.mjs` | `save_skill` / `use_skill` in `memory.ts` |

Still to borrow: Windows OCR for text inside images and canvases (`hands-win/src/ocr.rs`), finding controls by visible
text across apps (`find-text`), and Roamies' voice model (`voice-win/`, Parakeet).

## Ava's own (0.5.0 – 0.7.0)

Not in Roamies; made for one user's needs.

| What | Ava |
|---|---|
| Schedule display: a pinned, centred table with day navigation | `show_schedule` in `src/main/overlay.ts`, `src/main/calendar.ts`, `R.schedule` in `visuals2d.ts` |
| Calendar source: Google Calendar via the claude.ai connector (Claude Code loads it); iCal links as a backup | read-only calendar tools auto-allowed in `allowMcp`; `ical.js` for links |
| Saved, editable mind maps with live Claude edits | `mind_map` tool, `src/main/mindmaps.ts`, `src/main/mindmapWindow.ts`, `src/renderer/mindmap.ts` |
| Screen text (OCR) to read and click by visible words (0.7) | `native/Ocr.cs` → `ava-ocr.exe` (Windows.Media.Ocr) on pixels captured by `src/main/capture.ts`, `src/main/textfind.ts`, `at_text` in `act`, `{text}` marks |
| Clipboard actions, quick notes, briefing, heads-ups, email triage, workflows, shortcuts, self-test (0.7) | `overlay.ts`, `notes.ts`, `routine.ts`, `permissions.ts`, `workflows.ts`, `selftest.ts` |
| Screenshots by real screen position on Windows (multi-monitor fix, 0.7) | `src/main/capture.ts` (user32/gdi32 via koffi), `grab()` in `overlay.ts` |

## Reference: area capture on Windows

| What | Where in Roamies | Ava approach |
|---|---|---|
| Drag-to-select an area (Windows) | `src-tauri/hands-win/src/select.rs` | Same idea in Electron: grab the screen **first** (so it "freezes"), show it full-screen in a borderless overlay window, dimmed, with the dragged rectangle shown bright. Esc or right-click cancels. Crop and save PNG. |
| Grabbing pixels | `src-tauri/hands-win/src/capture.rs` (GDI `BitBlt`, `PrintWindow` for one window) | Electron `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: <display size × scaleFactor> })` per display. |
| Freehand "circle an area" + hotkey | `src-tauri/voice-win/src/ink.rs`, hotkey registration in `src-tauri/src/main.rs` (~line 2200) | Not needed: rectangle only. Register a second `globalShortcut` (e.g. Ctrl+Shift+S). |
| Sending the picture to the model | `sidecar/pointing.mjs` (maps image pixels ↔ screen points), `sidecar/cardimage.mjs` | Add an image content block (base64 PNG) to the user message in `agent.ts`. Downscale big snips to ≤1568 px on the long edge first. |
| Overlay must not appear in its own screenshot | `src-tauri/src/snapshot.rs` (macOS fade trick) | Hide Ava's window before grabbing; show the overlay only after the grab. |

**Gotchas Roamies hit:** multiple monitors with different DPI scaling (convert with each display's `scaleFactor`);
the overlay window must be focusable to catch Esc; a failed capture should say why instead of silently doing nothing.

## Then: tools + safety

| What | Where in Roamies |
|---|---|
| Tool definitions (name, description, zod schema, run) | `sidecar/tools.mjs`: `read_file`, `list_files`, `write_file`, `run_command`, `open`, … |
| The safety gate every risky tool passes through | `sidecar/safety.mjs` and its tests in `sidecar/test/safety.test.mjs` |
| Apps the agent must never type into (password managers, etc.) | `HANDS_OFF` in `src-tauri/hands-win/src/logic.rs` |
| The agent loop + system prompt | `sidecar/brain.mjs`, `sidecar/agentrun.mjs` |

Rules worth copying: risky things are **off until you switch them on**; overwriting files, running commands that
change things, and acting in other apps **ask first**; paths containing keys (`.ssh`, `.env`, `auth.json`) are
off limits; every rule change gets a test.

For Ava: the Anthropic SDK's tool use (`tools: [...]`, then loop on `stop_reason === 'tool_use'`), with a
`confirm()` that pops a themed yes/no card in the chat window before anything risky runs.

## Then: MCP servers

| What | Where in Roamies |
|---|---|
| MCP client, config file, importing Claude Desktop's list | `sidecar/mcp.mjs` (reads `%APPDATA%\Claude\claude_desktop_config.json`) |
| Screening an MCP server before adding it | `checkMcpServer` / `checkMcpCall` in `sidecar/safety.mjs` |

For Ava: the official `@modelcontextprotocol/sdk` client, an `mcp.json` in the data folder in the same
`{ "mcpServers": { … } }` shape Claude Desktop uses, so you can copy entries across.

## Later

| Feature | Where in Roamies |
|---|---|
| Speech-to-text on Windows (local Parakeet model) | `src-tauri/voice-win/` |
| Spoken replies | `sidecar/fish.mjs`, `sidecar/speech.mjs` |
| Memory, commitments, reminders | `sidecar/store.mjs`, `sidecar/snooze.mjs` |
| Scheduled background jobs | `sidecar/jobs.mjs` |
| Saved "how to do X" skills | `sidecar/skills.mjs` |
| Reading another app's controls | `src-tauri/hands-win/src/uia.rs` (UI Automation) |
| Reading text off the screen | `src-tauri/hands-win/src/ocr.rs` (Windows OCR) |
| Clicking and typing in other apps | `src-tauri/hands-win/src/act.rs` |
| Keeping the tray icon visible on Windows 11 | `sidecar/wintray.mjs` (registry `NotifyIconSettings`) |
| Encrypted secrets on Windows | `sidecar/secrets.mjs` (DPAPI, the same thing Electron's `safeStorage` uses) |

Clicking and typing in other apps is the hardest item on this list. In Electron it needs a native helper (a small
Rust or C# program, like Roamies' `hands-win`) because Node can't drive UI Automation well on its own.

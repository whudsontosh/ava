# Learning from Roamies

Roamies (https://github.com/KenKaiii/Roamies) is the reference for how to do the hard parts. Ghostline borrows
**ideas and approaches**, not code. Roamies is AGPL-3.0: copying its code into Ghostline would make Ghostline
AGPL too. That's fine for personal use; it only matters if you distribute it. Rewrite in your own words and you avoid
the question.

Paths below are inside `showcase/tauri/` of the Roamies repo.

## Done: cursor prompt + overlay visuals

| What | Where in Roamies | Ghostline |
|---|---|---|
| Tap two modifiers to type a question | `src-tauri/src/tap.rs` (the tap rules), `mods_down` / `other_input_down` in `src-tauri/src/main.rs` | `src/main/tap.ts` + `src/main/win32.ts` (GetAsyncKeyState via koffi) |
| Prompt beside the cursor | `roamies/ask-bar.js` | `openAsk()` in `src/renderer/overlay.ts` |
| Getting keyboard focus from the background | `force_front` in `src-tauri/hands-win/src/win.rs` | `forceFront()` in `src/main/win32.ts` |
| See-through overlay that lets clicks through | `set_hit_rects` (`roamies/host.js`), `src-tauri/src/linux.rs` | `setIgnoreMouseEvents(…, { forward: true })` + `.hit` elements |
| Structured drawings, never model-written code | `sidecar/draw.mjs` (schema + limits), `draw` in `sidecar/tools.mjs` | `src/main/visuals.ts` (show_visuals schema + checker) |
| Cards: mind map, flow, bars, graph, timeline, table | `roamies/ink.js` | `src/renderer/visuals2d.ts` |
| 3D models with motion | `roamies/ink3d.js` | `src/renderer/model3d.ts` |

Not yet borrowed: Roamies also draws **on the real screen** (rings, arrows and labels on actual buttons, found by
OCR / UI Automation) and waits for clicks in walkthroughs. That needs the screenshot-to-screen coordinate mapping in
`sidecar/pointing.mjs` plus `hands-win` (`ocr.rs`, `uia.rs`): a good next step after area capture.

## Next: area capture → AI fixes

| What | Where in Roamies | Ghostline approach |
|---|---|---|
| Drag-to-select an area (Windows) | `src-tauri/hands-win/src/select.rs` | Same idea in Electron: grab the screen **first** (so it "freezes"), show it full-screen in a borderless overlay window, dimmed, with the dragged rectangle shown bright. Esc or right-click cancels. Crop and save PNG. |
| Grabbing pixels | `src-tauri/hands-win/src/capture.rs` (GDI `BitBlt`, `PrintWindow` for one window) | Electron `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: <display size × scaleFactor> })` per display. |
| Freehand "circle an area" + hotkey | `src-tauri/voice-win/src/ink.rs`, hotkey registration in `src-tauri/src/main.rs` (~line 2200) | Not needed: rectangle only. Register a second `globalShortcut` (e.g. Ctrl+Shift+S). |
| Sending the picture to the model | `sidecar/pointing.mjs` (maps image pixels ↔ screen points), `sidecar/cardimage.mjs` | Add an image content block (base64 PNG) to the user message in `agent.ts`. Downscale big snips to ≤1568 px on the long edge first. |
| Overlay must not appear in its own screenshot | `src-tauri/src/snapshot.rs` (macOS fade trick) | Hide Ghostline's window before grabbing; show the overlay only after the grab. |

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

For Ghostline: the Anthropic SDK's tool use (`tools: [...]`, then loop on `stop_reason === 'tool_use'`), with a
`confirm()` that pops a themed yes/no card in the chat window before anything risky runs.

## Then: MCP servers

| What | Where in Roamies |
|---|---|
| MCP client, config file, importing Claude Desktop's list | `sidecar/mcp.mjs` (reads `%APPDATA%\Claude\claude_desktop_config.json`) |
| Screening an MCP server before adding it | `checkMcpServer` / `checkMcpCall` in `sidecar/safety.mjs` |

For Ghostline: the official `@modelcontextprotocol/sdk` client, an `mcp.json` in the data folder in the same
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

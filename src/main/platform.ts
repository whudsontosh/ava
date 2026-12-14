// Which system Ava runs on, and the few words and names that differ between Windows and macOS.
// Coordinates: on Windows Ava works in real screen pixels; on a Mac in points (the space macOS itself uses for the
// mouse, windows and the Accessibility API, and the same as Electron's), so nothing is scaled on a Mac.
export const isMac = process.platform === 'darwin';
export const isWin = process.platform === 'win32';

/** "Windows" or "macOS", for messages. */
export const OS = isMac ? 'macOS' : isWin ? 'Windows' : 'this system';
/** "PC" or "Mac", for messages ("on this PC"). */
export const MACHINE = isMac ? 'Mac' : 'PC';

/** A helper program's file name: ava-hands.exe on Windows, ava-hands on a Mac. */
export const helperFile = (base: string) => (isWin ? `${base}.exe` : base);

/** Whether Ava's helpers exist for this system (control apps, read text, voice, wake word). */
export const helpersSupported = isWin || isMac;

/** Key names as shown to people: Ctrl/Alt/Win on Windows, ⌃/⌥/⌘ names on a Mac. */
export const KEYS = isMac
  ? { tap: 'Ctrl+Shift', hold: 'Ctrl+Option', ctrl: 'Control', alt: 'Option', win: 'Command' }
  : { tap: 'Ctrl+Shift', hold: 'Ctrl+Alt', ctrl: 'Ctrl', alt: 'Alt', win: 'Win' };

/** A line for Claude's system prompt so it uses the right shortcuts and app names. */
export const platformPrompt = () => isMac
  ? "The user's computer is a Mac (macOS). Use Mac shortcuts (cmd for copy, paste, save, find; cmd+tab to switch apps; cmd+space is off limits), Mac app names (Finder, Safari, Notes, Calendar, Mail, Preview, TextEdit) and Mac paths (~/Documents). The File/Edit/View menus are in the menu bar at the top of the screen, and read_window lists them first."
  : '';

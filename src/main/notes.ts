// Quick notes: "note: …" in the prompt (or the note shortcut) saves straight into the "Notes" mind map, under
// Inbox, without asking Claude. Ask Ava to "sort my notes" and Claude files them into topics with mind_map.
import { applyOps, createMap, findMap, listMaps, saveMap } from './mindmaps';

export const NOTES_TITLE = 'Notes';

/** Save a note; returns the text as saved. */
export function saveNote(raw: string, now = new Date()): string {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!text) throw new Error('Nothing to save.');
  let map = listMaps().find((m) => m.title.toLowerCase() === NOTES_TITLE.toLowerCase()) ? findMap(NOTES_TITLE) : null;
  if (!map) map = createMap(NOTES_TITLE, [{ text: 'Inbox', color: 'teal', children: [] }], 'claude');
  const hasInbox = map.root.children.some((c) => c.text.toLowerCase() === 'inbox');
  const stamp = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const ops = [
    ...(hasInbox ? [] : [{ op: 'add' as const, text: 'Inbox', color: 'teal' }]),
    { op: 'add' as const, parent: 'Inbox', text, note: `Saved ${stamp} ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` },
  ];
  const { root } = applyOps(map.root, ops);
  saveMap({ id: map.id, root }, 'claude');
  return text;
}

// Claude's tools for the user's handwritten notes (stored on the Pi, written on the tablet). Ava never changes the
// ink: she adds marks next to lines (fix / gap / note), typed versions, diagrams and quizzes on a separate layer.
// Pages have numbered lines: Ava's copy of a page shows the numbers in the left margin.
import type { ToolHandler, ToolResult } from './agent';
import { noteAva, noteGet, notesIndex, vaultPaired, vaultSearch } from './vault';

/** Page geometry shared with the tablet (src/renderer/notes.ts): 1000 × 1414 units, lines from y = 110, 40 apart. */
export const PAGE = { w: 1000, h: 1414, top: 110, row: 40, rows: 32 } as const;

const ok = (text: string): ToolResult => ({ text });
const err = (text: string): ToolResult => ({ text, isError: true });

let onChange: (id: string) => void = () => {};
/** Tell the tablet a note changed (marks added…). */
export function onNoteChange(cb: (id: string) => void) { onChange = cb; }

const SVG_TAGS = new Set(['svg', 'g', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan', 'defs', 'marker', 'title', 'desc', 'lineargradient', 'radialgradient', 'stop', 'use']);
/** A diagram Ava drew: SVG with drawing elements only (no scripts, links, styles that load things, or embedded HTML). Exported for tests. */
export function cleanSvg(raw: string): string | null {
  const s = String(raw ?? '').trim();
  if (!/^<svg[\s>]/i.test(s) || s.length > 80_000) return null;
  if (/<script|<foreignobject|<iframe|<!entity|<!doctype|javascript:|data:|\bon[a-z]+\s*=|@import|url\s*\(\s*['"]?(?!#)/i.test(s)) return null;
  if (/\b(?:xlink:)?href\s*=\s*["'](?!#)/i.test(s)) return null;
  for (const m of s.matchAll(/<\s*\/?\s*([a-zA-Z][\w:-]*)/g)) if (!SVG_TAGS.has(m[1].toLowerCase())) return null;
  return /\bxmlns=/.test(s) ? s : s.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
}

function guarded(run: (i: Record<string, unknown>) => Promise<ToolResult>) {
  return async (input: unknown): Promise<ToolResult> => {
    if (!vaultPaired()) return err("Notes are kept on the user's Pi, and no Pi is set up (Settings → Storage).");
    try { return await run((input ?? {}) as Record<string, unknown>); } catch (e) { return err((e as Error).message); }
  };
}
const changed = (id: string) => { try { onChange(id); } catch { /* fine */ } };

export function makeNotesTools(): ToolHandler[] {
  return [
    {
      name: 'note_mark',
      description: `Mark lines of a handwritten note page (the numbers in the page's left margin): kind fix = a mistake (give the correct version), gap = something missing or unclear (say what to add), note = a helpful comment. The mark shows beside those lines in red / amber / blue on the user's tablet; their ink is never changed. Keep text short (one or two sentences, maths like x^2 is fine).`,
      shape: (z) => ({
        note: z.string().describe('The note id'), page: z.number().int().min(1),
        from_line: z.number().int().min(1).max(PAGE.rows), to_line: z.number().int().min(1).max(PAGE.rows).optional(),
        kind: z.enum(['fix', 'gap', 'note']), text: z.string().min(1).max(600),
      }),
      run: guarded(async (i) => {
        const from = Number(i.from_line), to = Math.max(from, Number(i.to_line ?? from));
        await noteAva(String(i.note), { add: { marks: [{ page: Number(i.page), from, to, kind: i.kind as 'fix', text: String(i.text) }] } });
        changed(String(i.note));
        return ok(`Marked page ${i.page}, line${to > from ? `s ${from}–${to}` : ` ${from}`} (${i.kind}).`);
      }),
    },
    {
      name: 'note_text',
      description: 'Save text with a note: kind tidy = a clean typed version of the handwriting (Markdown; maths as $…$), kind transcript = a plain transcript of one page (save one whenever you read a page, so the user can search their handwriting).',
      shape: (z) => ({ note: z.string(), kind: z.enum(['tidy', 'transcript']), page: z.number().int().min(1).optional(), markdown: z.string().min(1).max(60_000) }),
      run: guarded(async (i) => {
        await noteAva(String(i.note), { add: { texts: [{ kind: i.kind as 'tidy', page: i.page as number | undefined, markdown: String(i.markdown) }] } });
        changed(String(i.note));
        return ok(i.kind === 'tidy' ? 'Saved the typed version (it shows in the note and is searchable).' : `Saved the transcript of page ${i.page ?? 1}.`);
      }),
    },
    {
      name: 'note_diagram',
      description: 'Add a labelled diagram to a note page, shown beside the given line. SVG only: viewBox="0 0 600 400", drawing elements (path, line, rect, circle, text…), dark strokes (#1d3557 or similar) on a transparent background, font-size 16 or more, no images, links or scripts.',
      shape: (z) => ({ note: z.string(), page: z.number().int().min(1), line: z.number().int().min(1).max(PAGE.rows), svg: z.string().min(20).max(80_000), caption: z.string().max(200).optional() }),
      run: guarded(async (i) => {
        const svg = cleanSvg(String(i.svg));
        if (!svg) return err('That SVG was refused: use plain drawing elements only (svg, g, path, line, polyline, polygon, rect, circle, ellipse, text, tspan, defs, marker), no scripts, links, images or external styles.');
        await noteAva(String(i.note), { add: { diagrams: [{ page: Number(i.page), line: Number(i.line), svg, caption: i.caption as string | undefined }] } });
        changed(String(i.note));
        return ok(`Added the diagram to page ${i.page} at line ${i.line}.`);
      }),
    },
    {
      name: 'note_quiz',
      description: 'Make a practice quiz from a note (or a folder of notes): 5 to 12 questions with short answers. The user taps each to reveal the answer.',
      shape: (z) => ({ note: z.string(), items: z.array(z.object({ q: z.string().min(1).max(500), a: z.string().min(1).max(800) })).min(1).max(20) }),
      run: guarded(async (i) => {
        await noteAva(String(i.note), { add: { quizzes: [{ items: i.items as { q: string; a: string }[] }] } });
        changed(String(i.note));
        return ok(`Added a ${(i.items as unknown[]).length}-question quiz to the note.`);
      }),
    },
    {
      name: 'notes_find',
      description: "Find the user's notes by title, folder, tag, or words inside them (handwriting is searchable once you've saved a transcript). Returns note ids for note_read.",
      shape: (z) => ({ query: z.string().min(1), inside: z.boolean().optional().describe('Search the text inside notes too (slower)') }),
      run: guarded(async (i) => {
        const q = String(i.query).toLowerCase();
        const words = q.split(/\s+/).filter(Boolean);
        const idx = await notesIndex();
        const hits = idx.notes.filter((n) => words.every((w) => `${n.title} ${n.folder} ${n.tags.map((t) => `#${t}`).join(' ')}`.toLowerCase().includes(w)));
        let inside: string[] = [];
        if (i.inside || !hits.length) {
          const r = await vaultSearch(String(i.query), 'Notes', true, 30).catch(() => ({ items: [] as { path: string; snippet?: string }[] }));
          inside = r.items.filter((x) => x.path.endsWith('.md')).map((x) => {
            const id = /\[(n[0-9a-z]+)\]\.md$/.exec(x.path)?.[1];
            const n = idx.notes.find((m) => m.id === id);
            return n && !hits.includes(n) ? `${n.id} · ${n.folder ? `${n.folder}/` : ''}${n.title}${x.snippet ? ` — “…${x.snippet}…”` : ''}` : '';
          }).filter(Boolean);
        }
        const lines = [...hits.slice(0, 30).map((n) => `${n.id} · ${n.folder ? `${n.folder}/` : ''}${n.title}${n.tags.length ? ` (${n.tags.map((t) => `#${t}`).join(' ')})` : ''} · ${n.pages} page${n.pages === 1 ? '' : 's'}, ${n.updated?.slice(0, 10)}`), ...inside];
        return ok(lines.length ? lines.join('\n') : `No notes match "${i.query}". (${idx.notes.length} notes in all${idx.folders.length ? `; folders: ${idx.folders.join(', ')}` : ''}.)`);
      }),
    },
    {
      name: 'note_read',
      description: "Read what's known about a note as text: title, folder, tags, the typed version and page transcripts (if saved), open marks and quizzes. You can't see the handwriting this way: the tablet sends page pictures when the user asks from there.",
      shape: (z) => ({ note: z.string() }),
      run: guarded(async (i) => {
        const n = await noteGet(String(i.note));
        const a = n.ava ?? { marks: [], texts: [], quizzes: [], diagrams: [] };
        const parts = [`${n.title} (${String(n.folder || 'no folder')}${Array.isArray(n.tags) && n.tags.length ? `; ${(n.tags as string[]).map((t) => `#${t}`).join(' ')}` : ''}), ${n.pages?.length ?? 0} page(s)`];
        for (const t of a.texts ?? []) parts.push(`${t.kind === 'tidy' ? 'Typed version' : `Transcript of page ${t.page ?? 1}`}:\n${t.markdown}`);
        const open = (a.marks ?? []).filter((m) => !m.done);
        if (open.length) parts.push(`Open marks:\n${open.map((m) => `- page ${m.page} lines ${m.from}-${m.to} [${m.kind}] ${m.text}`).join('\n')}`);
        if ((a.quizzes ?? []).length) parts.push(`${a.quizzes.length} quiz(zes) saved.`);
        if (!(a.texts ?? []).length) parts.push("(No transcript yet: ask the user to open the note on their tablet and ask you from there, so you can see the pages.)");
        return ok(parts.join('\n\n'));
      }),
    },
  ];
}

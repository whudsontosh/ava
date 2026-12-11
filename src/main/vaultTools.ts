// Claude's tools for the Pi storage (see vault.ts). Reading and searching just happen; anything that changes files
// asks first (moves and renames once per batch, the trash every time), and nothing is deleted outright: the Pi's
// trash keeps things for 30 days.
import { nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { ToolHandler, ToolResult } from './agent';
import { shareDir } from './phonePush';
import { fitScale } from './shots';
import type { ToolContext } from './tools';
import {
  fmtBytes, vaultDownloadTo, vaultList, vaultMkdir, vaultMove, vaultPaired, vaultRead, vaultRestore, vaultSearch, vaultStatus,
  vaultTrash, vaultUploadFile, vaultWrite, type VaultItem,
} from './vault';

const ok = (text: string, images?: ToolResult['images']): ToolResult => ({ text, ...(images ? { images } : {}) });
const err = (text: string): ToolResult => ({ text, isError: true });
const line = (i: VaultItem) => `${i.type === 'dir' ? '📁 ' : ''}${i.path || i.name}${i.type === 'dir' ? '/' : ` · ${fmtBytes(i.size)}`}${i.mtime ? ` · ${i.mtime.slice(0, 10)}` : ''}${i.snippet ? `\n    “…${i.snippet}…”` : ''}`;
const list = (items: { from: string; to?: string }[], n = 12) => items.slice(0, n).map((m) => `${m.from} → ${m.to}`).join('\n') + (items.length > n ? `\n…and ${items.length - n} more` : '');

/** Wrap a tool so "not set up" and network problems come back as a plain message Claude can relay. */
function guarded(run: (input: Record<string, unknown>) => Promise<ToolResult>) {
  return async (input: unknown): Promise<ToolResult> => {
    if (!vaultPaired()) return err("The user hasn't set up Pi storage yet. They can do it in Ava → Settings → Storage (the Pi needs one install command, shown there).");
    try { return await run((input ?? {}) as Record<string, unknown>); } catch (e) { return err(e instanceof Error ? e.message : String(e)); }
  };
}

export function makeVaultTools(ctx: ToolContext): ToolHandler[] {
  return [
    {
      name: 'storage_find',
      description: "Search the user's Pi storage (their files on a Raspberry Pi at home). By file and folder name by default; inside: true also searches inside text files, PDFs and Word files (slower). Use for 'find my…', 'where did I put…'.",
      shape: (z) => ({
        query: z.string().min(1).describe('Words to look for (all must match)'),
        folder: z.string().optional().describe('Only inside this folder'),
        inside: z.boolean().optional().describe('Search file contents too'),
      }),
      run: guarded(async (i) => {
        const r = await vaultSearch(String(i.query), String(i.folder ?? ''), !!i.inside, 40);
        if (!r.items.length) return ok(`Nothing matching "${i.query}"${i.inside ? ' inside files' : ' in file names'}.${i.inside ? '' : ' Try inside: true to search contents.'}${r.complete === false ? ' (The search ran out of time before checking every file.)' : ''}`);
        return ok(`${r.items.length}${r.total && r.total > r.items.length ? ` of ${r.total}` : ''} found:\n${r.items.map(line).join('\n')}${r.complete === false ? '\n(Ran out of time before checking every file: narrow it with folder.)' : ''}`);
      }),
    },
    {
      name: 'storage_list',
      description: "List a folder in the user's Pi storage (the top level if no folder). Also shows free space at the top level.",
      shape: (z) => ({ folder: z.string().optional() }),
      run: guarded(async (i) => {
        const folder = String(i.folder ?? '');
        const r = await vaultList(folder);
        const head = folder ? `${r.path}/ (${r.total} items)` : await vaultStatus().then((s) => `Pi storage "${s.name}" · ${s.message} · ${r.total} items at the top`);
        return ok(`${head}\n${r.items.map(line).join('\n') || '(empty)'}${r.total > r.items.length ? `\n…${r.total - r.items.length} more` : ''}`);
      }),
    },
    {
      name: 'storage_read',
      description: 'Read a file from the Pi storage: text, Markdown, code, CSV, PDF and Word (.docx) come back as text (40,000 characters at a time; use offset for more); images come back as a picture you can see.',
      shape: (z) => ({ path: z.string().min(1), offset: z.number().int().min(0).optional() }),
      run: guarded(async (i) => {
        const r = await vaultRead(String(i.path), Number(i.offset ?? 0));
        if (r.kind === 'image' && r.data) {
          let img = nativeImage.createFromBuffer(Buffer.from(r.data, 'base64'));
          if (img.isEmpty()) return err("That image couldn't be opened.");
          const { width, height } = img.getSize();
          const k = fitScale(width, height);
          if (k < 1) img = img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' });
          return ok(`${r.path} (${width}×${height}, ${fmtBytes(r.size)})`, [{ data: img.toJPEG(85).toString('base64'), mimeType: 'image/jpeg' }]);
        }
        if (r.kind === 'binary') return ok(`${r.path} is a ${fmtBytes(r.size)} file that can't be read as text${r.note ? ` (${r.note})` : ''}. You can copy it to the PC with storage_copy_to_pc.`);
        const text = r.text ?? '';
        if (!text.trim()) return ok(`${r.path} has no text${r.kind === 'pdf' ? ' (probably a scanned PDF: it holds pictures of pages, not text)' : ''}.`);
        return ok(`${r.path} (${r.kind}, ${fmtBytes(r.size)})\n\n${text}${r.next != null ? `\n\n[${(r.total ?? 0) - r.next} more characters: call again with offset ${r.next}]` : ''}`);
      }),
    },
    {
      name: 'storage_save_text',
      description: 'Save text as a file in the Pi storage (notes, summaries, lists, Markdown, CSV). Folders are made as needed. If the name is taken it saves as "name (2)" unless overwrite is true (which asks the user).',
      shape: (z) => ({ path: z.string().min(1).describe('Folder and file name, e.g. Notes/2026-12 plan.md'), text: z.string().max(2_000_000), overwrite: z.boolean().optional() }),
      run: guarded(async (i) => {
        if (i.overwrite && !(await ctx.confirm('Replace a file on your Pi?', `${i.path} will be replaced with the new text.`))) return err('The user said no.');
        const r = await vaultWrite(String(i.path), String(i.text), !!i.overwrite);
        return ok(`Saved ${r.item.path} (${fmtBytes(r.item.size)}).`);
      }),
    },
    {
      name: 'storage_copy_to_pi',
      description: "Copy a file from this PC to the Pi storage (asks the user first). For files the user points to, e.g. in Downloads or Ava Share. Never overwrites.",
      shape: (z) => ({ pc_path: z.string().min(1).describe('Full path on this PC'), folder: z.string().describe('Folder on the Pi ("" for the top)') }),
      run: guarded(async (i) => {
        const p = String(i.pc_path);
        let st: fs.Stats;
        try { st = fs.statSync(p); } catch { return err(`There's no file at ${p}.`); }
        if (!st.isFile()) return err(`${p} is a folder; copy files one at a time.`);
        if (!(await ctx.confirm('Copy this file to your Pi?', `${p} (${fmtBytes(st.size)}) → Pi: ${String(i.folder || '/')}`))) return err('The user said no.');
        ctx.status(`Copying ${path.basename(p)} to the Pi`);
        try { const r = await vaultUploadFile(p, String(i.folder ?? '')); return ok(`Copied to ${r.item.path}.`); } finally { ctx.status(null); }
      }),
    },
    {
      name: 'storage_copy_to_pc',
      description: "Copy a file from the Pi storage to this PC (into Ava Share\\From Pi in the user's folder), e.g. to open, edit or attach it. Returns where it went.",
      shape: (z) => ({ path: z.string().min(1) }),
      run: guarded(async (i) => {
        ctx.status(`Copying ${path.basename(String(i.path))} from the Pi`);
        try { const dest = await vaultDownloadTo(String(i.path), shareDir('From Pi')); return ok(`Copied to ${dest}. You can open it with the open tool.`); } finally { ctx.status(null); }
      }),
    },
    {
      name: 'storage_organize',
      description: 'Make folders and move or rename files and folders in the Pi storage, in one batch (asks the user once, showing the plan). A "to" ending in "/" or naming an existing folder means "into that folder"; otherwise it is the new path (a rename). Never overwrites: a taken name gets " (2)". Plan first (list or find), then call once with every move.',
      shape: (z) => ({
        folders: z.array(z.string()).max(200).optional().describe('Folders to create first'),
        moves: z.array(z.object({ from: z.string(), to: z.string() })).max(1000).optional(),
      }),
      run: guarded(async (i) => {
        const folders = ((i.folders as string[]) ?? []).filter(Boolean);
        const moves = ((i.moves as { from: string; to: string }[]) ?? []).filter((m) => m.from);
        if (!folders.length && !moves.length) return err('Nothing to do.');
        const plan = [folders.length ? `New folders: ${folders.join(', ')}` : '', moves.length ? `${moves.length} move${moves.length === 1 ? '' : 's'}:\n${list(moves)}` : ''].filter(Boolean).join('\n\n');
        if (!(await ctx.confirm(`Reorganize files on your Pi?`, plan))) return err('The user said no.');
        for (const f of folders) await vaultMkdir(f);
        if (!moves.length) return ok(`Made ${folders.length} folder(s).`);
        const r = await vaultMove(moves);
        const bad = r.results.filter((x) => !x.ok);
        return ok(`Moved ${r.moved} of ${moves.length}.${folders.length ? ` Made ${folders.length} folder(s).` : ''}${bad.length ? `\nProblems:\n${bad.map((b) => `${b.from}: ${b.error}`).join('\n')}` : ''}`);
      }),
    },
    {
      name: 'storage_trash',
      description: "Move files or folders in the Pi storage to its trash (asks the user every time). They can be restored for 30 days with storage_restore; after that the Pi empties them.",
      shape: (z) => ({ paths: z.array(z.string().min(1)).min(1).max(1000) }),
      run: guarded(async (i) => {
        const paths = i.paths as string[];
        const shown = paths.slice(0, 12).join('\n') + (paths.length > 12 ? `\n…and ${paths.length - 12} more` : '');
        if (!(await ctx.confirm(`Move ${paths.length === 1 ? 'this' : `these ${paths.length}`} to the Pi's trash?`, `${shown}\n\nThey can be restored for 30 days.`))) return err('The user said no.');
        const r = await vaultTrash(paths);
        const bad = r.results.filter((x) => !x.ok);
        return ok(`Moved ${r.results.length - bad.length} to the trash (restorable for ${r.days} days):\n${r.results.filter((x) => x.ok).map((x) => `${x.path} → ${x.trash}`).join('\n')}${bad.length ? `\nProblems:\n${bad.map((b) => `${b.path}: ${b.error}`).join('\n')}` : ''}`);
      }),
    },
    {
      name: 'storage_restore',
      description: "Put something back from the Pi's trash where it was. Without a path, lists what's in the trash.",
      shape: (z) => ({ trash_path: z.string().optional().describe('The .ava-trash/… path') }),
      run: guarded(async (i) => {
        if (!i.trash_path) {
          const days = await vaultList('.ava-trash').catch(() => ({ items: [] as VaultItem[] }));
          if (!days.items.length) return ok('The trash is empty.');
          const out: string[] = [];
          for (const d of days.items.slice(-10)) {
            const walk = async (p: string, depth: number): Promise<void> => {
              const l = await vaultList(p);
              for (const it of l.items) {
                if (it.name?.endsWith('.ava-trash.json')) continue;
                if (it.type === 'dir' && depth < 6 && !l.items.some((x) => x.name === `${it.name}.ava-trash.json`)) await walk(it.path, depth + 1);
                else out.push(line(it));
              }
            };
            await walk(d.path, 0);
          }
          return ok(`In the trash (newest days last):\n${out.slice(-200).join('\n')}`);
        }
        const r = await vaultRestore(String(i.trash_path));
        return ok(`Restored to ${r.path}.`);
      }),
    },
  ];
}

// Saved mind maps: one JSON file each in userData/mindmaps. Edited by you in the Mind Maps window and by Claude
// through the mind_map tool; whoever didn't make a change hears about it (onMapsChanged) so the window stays live.
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MindMap, MindMapInfo, MindNode } from '../shared/api';
import { TONES, type Tone } from '../shared/visuals';

export const MAP_LIMITS = { nodes: 400, text: 120, note: 1000, depth: 12, maps: 200 };

const dir = () => path.join(app.getPath('userData'), 'mindmaps');
const fileOf = (id: string) => path.join(dir(), `${id.replace(/[^a-z0-9]/gi, '')}.json`);
export const newId = () => randomBytes(4).toString('hex');

type Listener = (id: string, source: 'window' | 'claude') => void;
const listeners = new Set<Listener>();
export function onMapsChanged(fn: Listener) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = (id: string, source: 'window' | 'claude') => { for (const l of listeners) l(id, source); };

// ---- cleaning whatever comes in ------------------------------------------------------------------------------
const clip = (v: unknown, n: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** A safe copy of a node tree: ids unique, text trimmed, sizes capped. Exported for tests. */
export function cleanTree(raw: unknown): MindNode {
  const seen = new Set<string>();
  let count = 0;
  const walk = (n: unknown, depth: number): MindNode | null => {
    if (!n || typeof n !== 'object' || count >= MAP_LIMITS.nodes) return null;
    const o = n as Record<string, unknown>;
    count++;
    let id = clip(o.id, 16).replace(/[^a-z0-9]/gi, '');
    if (!id || seen.has(id)) id = newId();
    seen.add(id);
    const node: MindNode = { id, text: clip(o.text, MAP_LIMITS.text) || 'Idea', children: [] };
    if (TONES.includes(o.color as Tone)) node.color = o.color as Tone;
    if (o.collapsed === true) node.collapsed = true;
    const note = typeof o.note === 'string' ? o.note.trim().slice(0, MAP_LIMITS.note) : '';
    if (note) node.note = note;
    if (depth < MAP_LIMITS.depth && Array.isArray(o.children)) {
      for (const c of o.children) { const k = walk(c, depth + 1); if (k) node.children.push(k); }
    }
    return node;
  };
  return walk(raw, 0) ?? { id: newId(), text: 'Idea', children: [] };
}

export function countNodes(n: MindNode): number { return 1 + n.children.reduce((s, c) => s + countNodes(c), 0); }

// ---- storage -------------------------------------------------------------------------------------------------
export function listMaps(): MindMapInfo[] {
  let names: string[] = [];
  try { names = fs.readdirSync(dir()).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out: MindMapInfo[] = [];
  for (const f of names) {
    const m = getMap(f.slice(0, -5));
    if (m) out.push({ id: m.id, title: m.title, updated: m.updated, nodes: countNodes(m.root) });
  }
  return out.sort((a, b) => b.updated - a.updated);
}

export function getMap(id: string): MindMap | null {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
    const root = cleanTree(j.root);
    return { id: clip(j.id, 16) || id, title: root.text, updated: Number(j.updated) || 0, root };
  } catch { return null; }
}

function write(m: MindMap) {
  fs.mkdirSync(dir(), { recursive: true });
  const tmp = fileOf(m.id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 1));
  fs.renameSync(tmp, fileOf(m.id));
}

/** Save a whole map (from the window, or after Claude's edits). The title is always the centre node's text. */
export function saveMap(raw: { id: string; root: unknown }, source: 'window' | 'claude' = 'window'): MindMap {
  const root = cleanTree(raw.root);
  const id = clip(raw.id, 16).replace(/[^a-z0-9]/gi, '') || newId();
  const m: MindMap = { id, title: root.text, updated: Date.now(), root };
  write(m);
  changed(id, source);
  return m;
}

export function createMap(title: string, children: unknown[] = [], source: 'window' | 'claude' = 'window'): MindMap {
  if (listMaps().length >= MAP_LIMITS.maps) throw new Error(`You already have ${MAP_LIMITS.maps} mind maps; delete some first.`);
  return saveMap({ id: newId(), root: { text: clip(title, MAP_LIMITS.text) || 'New map', children } }, source);
}

export function deleteMap(id: string, source: 'window' | 'claude' = 'window') {
  try { fs.unlinkSync(fileOf(id)); } catch { /* already gone */ }
  changed(id, source);
}

/** A map by id, or by title (exact, then partial, case-insensitive), or the most recent. */
export function findMap(ref?: string): MindMap | null {
  const list = listMaps();
  if (!ref) return list[0] ? getMap(list[0].id) : null;
  const r = ref.trim().toLowerCase();
  const hit = list.find((m) => m.id === ref) ?? list.find((m) => m.title.toLowerCase() === r) ?? list.find((m) => m.title.toLowerCase().includes(r));
  return hit ? getMap(hit.id) : null;
}

// ---- edits by id or by text ------------------------------------------------------------------------------------
export type MapOp =
  | { op: 'add'; parent?: string; text: string; children?: unknown[]; color?: string; note?: string }
  | { op: 'rename'; node: string; text: string }
  | { op: 'move'; node: string; parent: string }
  | { op: 'delete'; node: string }
  | { op: 'color'; node: string; color: string }
  | { op: 'note'; node: string; text: string }
  | { op: 'collapse'; node: string; collapsed: boolean };

function locate(root: MindNode, ref: string | undefined): { node: MindNode; parent: MindNode | null } | null {
  if (!ref) return { node: root, parent: null };
  const r = ref.trim().toLowerCase();
  const all: { node: MindNode; parent: MindNode | null }[] = [];
  const walk = (n: MindNode, p: MindNode | null) => { all.push({ node: n, parent: p }); n.children.forEach((c) => walk(c, n)); };
  walk(root, null);
  return all.find((x) => x.node.id === ref) ?? all.find((x) => x.node.text.toLowerCase() === r) ?? all.find((x) => x.node.text.toLowerCase().includes(r)) ?? null;
}
const contains = (n: MindNode, target: MindNode): boolean => n === target || n.children.some((c) => contains(c, target));

/** Apply edits to a copy of the tree. Returns the new tree and a note per edit that couldn't be done. Exported for tests. */
export function applyOps(rootIn: MindNode, ops: MapOp[]): { root: MindNode; problems: string[]; added: string[] } {
  const root = cleanTree(JSON.parse(JSON.stringify(rootIn)));
  const problems: string[] = [];
  const added: string[] = [];
  ops.slice(0, 100).forEach((o, i) => {
    const where = `edit ${i + 1} (${o?.op ?? '?'})`;
    try {
      switch (o.op) {
        case 'add': {
          const p = locate(root, o.parent);
          if (!p) { problems.push(`${where}: no node "${o.parent}"`); return; }
          if (countNodes(root) >= MAP_LIMITS.nodes) { problems.push(`${where}: the map is full`); return; }
          const node = cleanTree({ text: o.text, children: o.children ?? [], color: o.color, note: o.note });
          // Fresh ids that can't clash with the map's.
          const reId = (n: MindNode) => { n.id = newId(); n.children.forEach(reId); };
          reId(node);
          p.node.children.push(node);
          p.node.collapsed = false;
          added.push(node.id);
          return;
        }
        case 'rename': case 'note': case 'color': case 'collapse': case 'delete': case 'move': {
          const t = locate(root, o.node);
          if (!t) { problems.push(`${where}: no node "${o.node}"`); return; }
          if (o.op === 'rename') t.node.text = clip(o.text, MAP_LIMITS.text) || t.node.text;
          else if (o.op === 'note') { const n = String(o.text ?? '').trim().slice(0, MAP_LIMITS.note); if (n) t.node.note = n; else delete t.node.note; }
          else if (o.op === 'color') { if (TONES.includes(o.color as Tone)) t.node.color = o.color as Tone; else delete t.node.color; }
          else if (o.op === 'collapse') t.node.collapsed = !!o.collapsed;
          else if (o.op === 'delete') {
            if (!t.parent) { problems.push(`${where}: can't delete the centre (delete the map instead)`); return; }
            t.parent.children = t.parent.children.filter((c) => c !== t.node);
          } else {
            const p = locate(root, o.parent);
            if (!p) { problems.push(`${where}: no node "${o.parent}"`); return; }
            if (!t.parent) { problems.push(`${where}: can't move the centre`); return; }
            if (contains(t.node, p.node)) { problems.push(`${where}: can't move a node inside itself`); return; }
            t.parent.children = t.parent.children.filter((c) => c !== t.node);
            p.node.children.push(t.node);
          }
          return;
        }
        default: problems.push(`${where}: unknown edit`);
      }
    } catch (e) { problems.push(`${where}: ${e instanceof Error ? e.message : String(e)}`); }
  });
  return { root, problems, added };
}

/** The map as an indented outline with ids, for Claude. */
export function outline(m: MindMap, maxLines = 200): string {
  const lines: string[] = [];
  const walk = (n: MindNode, d: number) => {
    if (lines.length >= maxLines) return;
    lines.push(`${'  '.repeat(d)}- ${n.text} [${n.id}]${n.color ? ` (${n.color})` : ''}${n.note ? ` — note: ${n.note.slice(0, 80)}` : ''}`);
    n.children.forEach((c) => walk(c, d + 1));
  };
  walk(m.root, 0);
  return lines.join('\n') + (countNodes(m.root) > maxLines ? '\n  …' : '');
}

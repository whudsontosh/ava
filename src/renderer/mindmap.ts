// The Mind Maps window: a list of saved maps and an editable, pannable, zoomable tree.
// Every change autosaves; Claude's edits (through the mind_map tool) arrive live and can be undone here.
(() => {
  const api = window.maps;
  const NS = 'http://www.w3.org/2000/svg';
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const svgEl = document.getElementById('svg') as unknown as SVGSVGElement;
  const world = document.getElementById('world') as unknown as SVGGElement;
  const linksG = document.getElementById('links') as unknown as SVGGElement;
  const nodesG = document.getElementById('nodes') as unknown as SVGGElement;
  const stage = $('stage');
  const edit = $<HTMLInputElement>('edit');
  const note = $<HTMLTextAreaElement>('note');

  const TONES: Tone[] = ['amber', 'teal', 'blue', 'pink', 'white', 'rust'];
  const BRANCH: Tone[] = ['white', 'blue', 'amber', 'teal', 'pink', 'rust'];
  const FONT = '400 13px Barlow, "Segoe UI", sans-serif';
  const ROOT_FONT = '400 13px "Share Tech Mono", Consolas, monospace';
  const H_GAP = 56, V_GAP = 12, MAX_W = 230;

  let map: MindMap | null = null;
  let list: MindMapInfo[] = [];
  let selected: string | null = null;
  let view = { x: 80, y: 0, k: 1 };
  let undo: string[] = [], redo: string[] = [];
  let saveTimer = 0, pendingSave = false;
  let editing: { id: string; isNew: boolean } | null = null;
  let fresh = new Set<string>();

  // ---- helpers ---------------------------------------------------------------------------------------------
  const ctx = document.createElement('canvas').getContext('2d')!;
  // The centre's font has CSS letter-spacing (.12em of 12px) that the canvas doesn't know about.
  const measure = (t: string, font: string) => { ctx.font = font; return ctx.measureText(t).width + (font === ROOT_FONT ? t.length * 1.44 : 0); };
  function wrap(text: string, max: number, font: string): string[] {
    const words = text.split(/\s+/).filter(Boolean);
    const out: string[] = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (measure(next, font) <= max || !cur) cur = next; else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return (out.length ? out : ['']).slice(0, 4);
  }
  const color = (t: Tone | undefined) => getComputedStyle(document.documentElement).getPropertyValue(`--tone-${t ?? 'teal'}`).trim() || '#5fd3e0';
  function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent: Element) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    parent.append(e);
    return e;
  }
  const uid = () => Math.random().toString(16).slice(2, 10);
  function walk(n: MindNode, fn: (n: MindNode, parent: MindNode | null, depth: number) => void, parent: MindNode | null = null, depth = 0) {
    fn(n, parent, depth);
    n.children.forEach((c) => walk(c, fn, n, depth + 1));
  }
  function find(id: string | null): { node: MindNode; parent: MindNode | null } | null {
    if (!map || !id) return null;
    let hit: { node: MindNode; parent: MindNode | null } | null = null;
    walk(map.root, (n, p) => { if (n.id === id) hit = { node: n, parent: p }; });
    return hit;
  }
  /** The colour a node shows: its own, or its main branch's. */
  function toneOf(id: string): Tone {
    if (!map) return 'teal';
    if (map.root.id === id) return map.root.color ?? 'teal';
    let res: Tone = 'teal';
    map.root.children.forEach((b, i) => {
      const inherit = (n: MindNode, t: Tone) => { const own = n.color ?? t; if (n.id === id) res = own; n.children.forEach((c) => inherit(c, own)); };
      inherit(b, b.color ?? BRANCH[i % BRANCH.length]);
    });
    return res;
  }

  // ---- layout and drawing ----------------------------------------------------------------------------------
  interface Box { node: MindNode; x: number; y: number; w: number; h: number; lines: string[]; depth: number; parent: Box | null }
  let boxes = new Map<string, Box>();

  function layout(): Box[] {
    if (!map) return [];
    const out: Box[] = [];
    const size = (n: MindNode, depth: number) => {
      const font = depth === 0 ? ROOT_FONT : FONT;
      const lines = wrap(n.text || ' ', MAX_W - 24, font);
      const w = Math.max(depth === 0 ? 120 : 64, Math.min(MAX_W, Math.max(...lines.map((l) => measure(l, font))) + 24 + (n.note ? 10 : 0)));
      return { lines, w, h: lines.length * 18 + (depth === 0 ? 20 : 14) };
    };
    // Height of each subtree, then place children centred on their parent.
    const sub = new Map<string, number>();
    const measureTree = (n: MindNode, depth: number): number => {
      const own = size(n, depth).h;
      const kids = n.collapsed ? [] : n.children;
      const total = kids.reduce((s, c) => s + measureTree(c, depth + 1), 0) + Math.max(0, kids.length - 1) * V_GAP;
      const h = Math.max(own, total);
      sub.set(n.id, h);
      return h;
    };
    measureTree(map.root, 0);
    const place = (n: MindNode, depth: number, x: number, top: number, parent: Box | null) => {
      const s = size(n, depth);
      const h = sub.get(n.id)!;
      const b: Box = { node: n, x, y: top + h / 2 - s.h / 2, w: s.w, h: s.h, lines: s.lines, depth, parent };
      out.push(b);
      if (n.collapsed) return;
      const kids = n.children;
      const total = kids.reduce((acc, c) => acc + sub.get(c.id)!, 0) + Math.max(0, kids.length - 1) * V_GAP;
      let y = top + h / 2 - total / 2;
      for (const c of kids) { place(c, depth + 1, x + s.w + H_GAP, y, b); y += sub.get(c.id)! + V_GAP; }
    };
    place(map.root, 0, 0, 0, null);
    return out;
  }

  function draw() {
    linksG.replaceChildren(); nodesG.replaceChildren();
    $('empty').hidden = !!map;
    svgEl.style.visibility = map ? 'visible' : 'hidden';
    if (!map) { boxes = new Map(); syncTools(); return; }
    const all = layout();
    boxes = new Map(all.map((b) => [b.node.id, b]));
    for (const b of all) {
      if (b.parent) {
        const p = b.parent;
        const x1 = p.x + p.w, y1 = p.y + p.h / 2, x2 = b.x, y2 = b.y + b.h / 2, mx = (x1 + x2) / 2;
        svg('path', { class: 'link', d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`, stroke: color(toneOf(b.node.id)) }, linksG);
      }
    }
    for (const b of all) {
      const tone = color(toneOf(b.node.id));
      const g = svg('g', { class: `node${b.depth === 0 ? ' root' : ''}${b.node.id === selected ? ' sel' : ''}${fresh.has(b.node.id) ? ' fresh' : ''}`, 'data-id': b.node.id, transform: `translate(${b.x},${b.y})` }, nodesG);
      g.style.color = tone;
      svg('rect', { class: 'box', width: b.w, height: b.h, stroke: tone, rx: b.depth === 0 ? 0 : 2 }, g);
      if (b.depth > 0) svg('rect', { x: 0, y: 0, width: 3, height: b.h, fill: tone, stroke: 'none' }, g);
      b.lines.forEach((l, i) => {
        const t = svg('text', { x: b.depth === 0 ? b.w / 2 : 12, y: (b.depth === 0 ? 10 : 7) + 9 + i * 18, 'text-anchor': b.depth === 0 ? 'middle' : 'start' }, g);
        if (b.depth === 0) t.setAttribute('fill', tone);
        t.textContent = l;
      });
      if (b.node.note) svg('circle', { class: 'note-dot', cx: b.w - 8, cy: 8, r: 2.5, fill: tone }, g);
      if (b.node.collapsed && b.node.children.length) {
        svg('circle', { class: 'fold', cx: b.w + 10, cy: b.h / 2, r: 9, stroke: tone }, g);
        const n = svg('text', { class: 'fold-n', x: b.w + 10, y: b.h / 2 + 0.5 }, g);
        let count = 0; walk(b.node, () => count++);
        n.textContent = String(count - 1);
      }
    }
    fresh = new Set();
    applyView();
    syncTools();
  }

  function applyView() {
    const r = stage.getBoundingClientRect();
    if (!view.y && map) view.y = r.height / 2 - (boxes.get(map.root.id)?.h ?? 0) / 2 - (boxes.get(map.root.id)?.y ?? 0);
    world.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`);
    $('zoom').textContent = `${Math.round(view.k * 100)}%`;
  }
  function fit() {
    if (!map || !boxes.size) return;
    const r = stage.getBoundingClientRect();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of boxes.values()) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w + 24); y1 = Math.max(y1, b.y + b.h); }
    const pad = 70;
    const k = Math.max(0.25, Math.min(1.4, (r.width - pad * 2) / (x1 - x0), (r.height - pad * 2 - 40) / (y1 - y0)));
    view = { k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - 40 - (y1 - y0) * k) / 2 - y0 * k + 10 };
    applyView();
  }
  function zoomAt(f: number, cx: number, cy: number) {
    const k = Math.max(0.2, Math.min(2.5, view.k * f));
    view.x = cx - ((cx - view.x) * k) / view.k;
    view.y = cy - ((cy - view.y) * k) / view.k;
    view.k = k;
    applyView();
  }
  /** Keep the selected node on screen. */
  function reveal(id: string) {
    const b = boxes.get(id); if (!b) return;
    const r = stage.getBoundingClientRect();
    const sx = view.x + b.x * view.k, sy = view.y + b.y * view.k, sw = b.w * view.k, sh = b.h * view.k;
    const m = 60;
    if (sx < m) view.x += m - sx; else if (sx + sw > r.width - m) view.x -= sx + sw - (r.width - m);
    if (sy < m) view.y += m - sy; else if (sy + sh > r.height - m - 40) view.y -= sy + sh - (r.height - m - 40);
    applyView();
  }

  // ---- toolbar ---------------------------------------------------------------------------------------------
  const swatches = $('swatches');
  for (const t of TONES) {
    const b = document.createElement('button');
    b.style.background = color(t); b.title = t; b.dataset.tone = t;
    b.onclick = () => { const f = find(selected); if (!f) return; change(() => { if (f.node.color === t) delete f.node.color; else f.node.color = t; }); };
    swatches.append(b);
  }
  function syncTools() {
    const f = find(selected);
    $('tools').classList.toggle('off', !f);
    $('tools').hidden = !map;
    swatches.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.classList.toggle('on', !!f && f.node.color === b.dataset.tone));
    const isRoot = !!f && !f.parent;
    (document.querySelector('[data-act="sibling"]') as HTMLButtonElement).disabled = isRoot;
    (document.querySelector('[data-act="delete"]') as HTMLButtonElement).disabled = isRoot;
    (document.querySelector('[data-act="collapse"]') as HTMLButtonElement).textContent = f?.node.collapsed ? 'UNFOLD' : 'FOLD';
    $('note-box').hidden = !f;
    if (f && document.activeElement !== note) note.value = f.node.note ?? '';
    ($('undo') as HTMLButtonElement).disabled = !undo.length;
    ($('redo') as HTMLButtonElement).disabled = !redo.length;
  }
  document.querySelectorAll<HTMLButtonElement>('.tools [data-act]').forEach((b) => b.addEventListener('click', () => act(b.dataset.act!)));

  function act(what: string) {
    const f = find(selected);
    if (!f || !map) return;
    switch (what) {
      case 'child': addNode(f.node); break;
      case 'sibling': if (f.parent) addNode(f.parent, f.parent.children.indexOf(f.node) + 1); else addNode(f.node); break;
      case 'rename': startEdit(f.node.id, false); break;
      case 'collapse': if (f.node.children.length) change(() => { f.node.collapsed = !f.node.collapsed; }); break;
      case 'delete': removeNode(f.node.id); break;
      case 'expand': flush(); api.expand(map.id, f.node.id); flash('ASKING CLAUDE…'); break;
    }
  }

  // ---- editing ---------------------------------------------------------------------------------------------
  /** Every change: remember the old state for undo, redraw, save soon. */
  function change(fn: () => void, opts: { redraw?: boolean } = {}) {
    if (!map) return;
    undo.push(JSON.stringify(map.root)); if (undo.length > 100) undo.shift();
    redo = [];
    fn();
    if (opts.redraw !== false) draw();
    scheduleSave();
  }
  function addNode(parent: MindNode, at = parent.children.length) {
    const n: MindNode = { id: uid(), text: '', children: [] };
    change(() => { parent.collapsed = false; parent.children.splice(at, 0, n); selected = n.id; fresh.add(n.id); });
    reveal(n.id);
    startEdit(n.id, true);
  }
  function removeNode(id: string) {
    const f = find(id);
    if (!f?.parent) return;
    const sibs = f.parent.children, i = sibs.indexOf(f.node);
    change(() => { sibs.splice(i, 1); selected = (sibs[i] ?? sibs[i - 1] ?? f.parent!).id; });
  }
  function startEdit(id: string, isNew: boolean) {
    const b = boxes.get(id); if (!b) return;
    const g = nodesG.querySelector(`[data-id="${id}"]`); if (!g) return;
    const r = g.getBoundingClientRect();
    editing = { id, isNew };
    edit.hidden = false;
    edit.value = b.node.text;
    edit.placeholder = isNew ? 'New idea' : '';
    edit.style.left = `${r.left}px`; edit.style.top = `${r.top}px`;
    edit.style.width = `${Math.max(180, r.width + 40)}px`; edit.style.height = `${Math.max(30, r.height)}px`;
    edit.style.fontSize = `${13 * view.k}px`;
    edit.focus(); edit.select();
  }
  function endEdit(save: boolean, then?: 'child' | 'sibling') {
    if (!editing) return;
    const { id, isNew } = editing;
    editing = null;
    edit.hidden = true;
    const f = find(id);
    if (!f) return;
    const text = edit.value.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (isNew && (!save || !text)) {
      // A new node left empty disappears (and so does its undo step).
      if (f.parent) { f.parent.children = f.parent.children.filter((c) => c !== f.node); selected = f.parent.id; }
      undo.pop(); draw(); scheduleSave();
    } else if (save && text && text !== f.node.text) {
      if (isNew) { f.node.text = text; draw(); scheduleSave(); } else change(() => { f.node.text = text; });
    } else draw();
    svgEl.focus();
    if (then && find(id) && text) { selected = id; act(then); }
  }
  edit.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); endEdit(true, editing?.isNew ? 'sibling' : undefined); }
    else if (e.key === 'Tab') { e.preventDefault(); endEdit(true, 'child'); }
    else if (e.key === 'Escape') { e.preventDefault(); endEdit(false); }
  });
  edit.addEventListener('blur', () => { if (editing) endEdit(true); });

  let noteBase: string | null = null;
  note.addEventListener('focus', () => { noteBase = map ? JSON.stringify(map.root) : null; });
  note.addEventListener('input', () => {
    const f = find(selected); if (!f) return;
    const v = note.value.slice(0, 1000);
    if (v.trim()) f.node.note = v; else delete f.node.note;
    scheduleSave();
  });
  note.addEventListener('blur', () => {
    if (noteBase && map && noteBase !== JSON.stringify(map.root)) { undo.push(noteBase); redo = []; draw(); }
    noteBase = null;
  });
  note.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') svgEl.focus(); });

  function history(from: string[], to: string[]) {
    if (!map || !from.length) return;
    to.push(JSON.stringify(map.root));
    map.root = JSON.parse(from.pop()!);
    if (!find(selected)) selected = map.root.id;
    draw(); scheduleSave();
  }
  $('undo').onclick = () => history(undo, redo);
  $('redo').onclick = () => history(redo, undo);

  // ---- saving ----------------------------------------------------------------------------------------------
  function scheduleSave() {
    pendingSave = true;
    $('saved').textContent = 'SAVING…';
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, 400);
  }
  async function flush() {
    clearTimeout(saveTimer);
    if (!map || !pendingSave) return;
    pendingSave = false;
    try {
      const saved = await api.save({ id: map.id, root: map.root });
      map.title = saved.title; map.updated = saved.updated;
      $('saved').textContent = 'SAVED';
      const it = list.find((m) => m.id === map!.id);
      if (it) { it.title = saved.title; it.updated = saved.updated; let c = 0; walk(saved.root, () => c++); it.nodes = c; }
      list.sort((a, b) => b.updated - a.updated);
      drawList();
    } catch (e) { $('saved').textContent = 'COULD NOT SAVE'; console.error(e); }
  }
  let flashTimer = 0;
  function flash(t: string) { $('saved').textContent = t; clearTimeout(flashTimer); flashTimer = window.setTimeout(() => { $('saved').textContent = ''; }, 4000); }
  window.addEventListener('beforeunload', () => { if (pendingSave) void flush(); });

  // ---- the list of maps ------------------------------------------------------------------------------------
  function drawList() {
    const ul = $('maps');
    ul.replaceChildren(...list.map((m) => {
      const li = document.createElement('li');
      if (m.id === map?.id) li.className = 'on';
      const t = document.createElement('span'); t.className = 't';
      const b = document.createElement('b'); b.textContent = m.title;
      const s = document.createElement('small'); s.textContent = `${m.nodes} IDEAS · ${new Date(m.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toUpperCase()}`;
      t.append(b, s);
      const del = document.createElement('button'); del.textContent = '✕'; del.title = 'Delete this map';
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!del.classList.contains('sure')) { del.classList.add('sure'); del.textContent = 'DELETE?'; setTimeout(() => { del.classList.remove('sure'); del.textContent = '✕'; }, 3000); return; }
        await api.remove(m.id);
        list = list.filter((x) => x.id !== m.id);
        if (map?.id === m.id) { map = null; selected = null; if (list[0]) await openMap(list[0].id); else draw(); }
        drawList();
      };
      li.append(t, del);
      li.onclick = () => void openMap(m.id);
      return li;
    }));
  }
  async function openMap(id: string) {
    if (map?.id === id) return;
    await flush();
    const m = await api.get(id);
    if (!m) return;
    map = m; selected = m.root.id; undo = []; redo = [];
    view = { x: 80, y: 0, k: 1 };
    draw(); fit(); drawList();
    $('saved').textContent = '';
    svgEl.focus();
  }
  async function newMap() {
    const m = await api.create('New map');
    list.unshift({ id: m.id, title: m.title, updated: m.updated, nodes: 1 });
    await openMap(m.id);
    startEdit(m.root.id, false);
  }
  $('new').onclick = () => void newMap();
  $('empty-new').onclick = () => void newMap();

  // Claude changed a map: refresh the list, and the open map (its old state stays in undo).
  api.onChanged(async (id) => {
    list = await api.list();
    if (map?.id === id) {
      const m = await api.get(id);
      if (!m) { map = null; selected = null; if (list[0]) await openMap(list[0].id); else draw(); }
      else if (!editing) {
        const before = new Set<string>(); walk(map.root, (n) => before.add(n.id));
        undo.push(JSON.stringify(map.root)); redo = [];
        map = m;
        walk(m.root, (n) => { if (!before.has(n.id)) fresh.add(n.id); });
        if (!find(selected)) selected = m.root.id;
        draw();
        flash('UPDATED BY CLAUDE');
      }
    }
    drawList();
  });
  api.onShow((id) => { void (async () => { await flush(); list = await api.list(); drawList(); if (map?.id === id) map = null; await openMap(id); })(); });

  // ---- pointer: select, pan, drag nodes onto others ----------------------------------------------------------
  svgEl.setAttribute('tabindex', '0');
  let gesture: { kind: 'pan' | 'node'; sx: number; sy: number; vx: number; vy: number; id?: string; moved: boolean; target?: string | null } | null = null;
  svgEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (editing) endEdit(true);
    svgEl.focus();
    const g = (e.target as Element).closest('.node') as SVGGElement | null;
    svgEl.setPointerCapture(e.pointerId);
    if (g) {
      selected = g.dataset.id!;
      gesture = { kind: 'node', sx: e.clientX, sy: e.clientY, vx: 0, vy: 0, id: selected, moved: false };
      nodesG.querySelectorAll('.node.sel').forEach((n) => n.classList.remove('sel'));
      g.classList.add('sel');
      syncTools();
    } else {
      gesture = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
      svgEl.classList.add('panning');
    }
  });
  svgEl.addEventListener('pointermove', (e) => {
    if (!gesture) return;
    const dx = e.clientX - gesture.sx, dy = e.clientY - gesture.sy;
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
    if (gesture.kind === 'pan') { view.x = gesture.vx + dx; view.y = gesture.vy + dy; applyView(); return; }
    const f = find(gesture.id!);
    if (!f?.parent) return; // the centre doesn't move
    const g = nodesG.querySelector<SVGGElement>(`[data-id="${gesture.id}"]`);
    const b = boxes.get(gesture.id!);
    if (!g || !b) return;
    g.classList.add('dragging');
    g.setAttribute('transform', `translate(${b.x + dx / view.k},${b.y + dy / view.k})`);
    const under = document.elementFromPoint(e.clientX, e.clientY)?.closest('.node') as SVGGElement | null;
    const tid = under?.dataset.id ?? null;
    const ok = tid && tid !== gesture.id && !isInside(tid, gesture.id!) && tid !== f.parent.id;
    nodesG.querySelectorAll('.node.drop').forEach((n) => n.classList.remove('drop'));
    gesture.target = ok ? tid : null;
    if (ok) under!.classList.add('drop');
  });
  const isInside = (id: string, ancestor: string) => { const a = find(ancestor); let hit = false; if (a) walk(a.node, (n) => { if (n.id === id) hit = true; }); return hit; };
  svgEl.addEventListener('pointerup', () => {
    const gst = gesture; gesture = null;
    svgEl.classList.remove('panning');
    if (!gst) return;
    if (gst.kind === 'pan' && !gst.moved) { selected = null; draw(); return; }
    if (gst.kind === 'node') {
      if (gst.moved && gst.target) {
        const f = find(gst.id!), t = find(gst.target);
        if (f?.parent && t) change(() => { f.parent!.children = f.parent!.children.filter((c) => c !== f.node); t.node.children.push(f.node); t.node.collapsed = false; });
      } else if (gst.moved) draw();
    }
  });
  svgEl.addEventListener('dblclick', (e) => {
    // (Pointer capture can retarget the click to the canvas, so look at what's actually under the mouse.)
    const g = document.elementFromPoint(e.clientX, e.clientY)?.closest('.node') as SVGGElement | null;
    if (g) startEdit(g.dataset.id!, false);
    else if (map) { selected = map.root.id; addNode(map.root); }
  });
  svgEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.shiftKey) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    else { view.x -= e.deltaX || e.deltaY; applyView(); }
  }, { passive: false });
  $('zoom-in').onclick = () => { const r = stage.getBoundingClientRect(); zoomAt(1.2, r.width / 2, r.height / 2); };
  $('zoom-out').onclick = () => { const r = stage.getBoundingClientRect(); zoomAt(1 / 1.2, r.width / 2, r.height / 2); };
  $('fit').onclick = fit;

  // ---- keyboard ----------------------------------------------------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (editing || document.activeElement === note) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) history(redo, undo); else history(undo, redo); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); history(redo, undo); return; }
    if (mod && e.key === '0') { e.preventDefault(); fit(); return; }
    if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); void newMap(); return; }
    if (!map) return;
    const f = find(selected);
    if (!f) { if (['Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { e.preventDefault(); selected = map.root.id; draw(); } return; }
    const go = (id: string | undefined) => { if (!id) return; selected = id; draw(); reveal(id); };
    switch (e.key) {
      case 'Tab': e.preventDefault(); act('child'); break;
      case 'Enter': e.preventDefault(); act('sibling'); break;
      case 'F2': e.preventDefault(); act('rename'); break;
      case 'Delete': case 'Backspace': e.preventDefault(); act('delete'); break;
      case ' ': e.preventDefault(); act('collapse'); break;
      case 'ArrowLeft': e.preventDefault(); go(f.parent?.id); break;
      case 'ArrowRight': e.preventDefault(); if (f.node.collapsed) act('collapse'); else go(f.node.children[Math.floor((f.node.children.length - 1) / 2)]?.id); break;
      case 'ArrowUp': case 'ArrowDown': {
        e.preventDefault();
        // The nearest node above / below in the same column.
        const b = boxes.get(f.node.id)!;
        const cands = [...boxes.values()].filter((o) => o.depth === b.depth && (e.key === 'ArrowUp' ? o.y < b.y : o.y > b.y));
        cands.sort((p, q) => Math.abs(p.y - b.y) - Math.abs(q.y - b.y));
        go(cands[0]?.node.id);
        break;
      }
      default:
        // Typing a letter starts renaming the selected node.
        if (e.key.length === 1 && !mod && !e.altKey) { startEdit(f.node.id, false); edit.value = e.key; e.preventDefault(); }
    }
  });

  // ---- window --------------------------------------------------------------------------------------------------
  $('w-min').onclick = () => api.minimize();
  $('w-max').onclick = () => api.toggleMaximize();
  $('w-close').onclick = async () => { await flush(); api.close(); };
  window.addEventListener('resize', () => { if (editing) endEdit(true); });

  // ---- start ---------------------------------------------------------------------------------------------------
  void (async () => {
    // Text is measured on a canvas, so the fonts must be loaded first.
    await Promise.all([document.fonts.load(ROOT_FONT), document.fonts.load(FONT)]).catch(() => undefined);
    await document.fonts.ready;
    list = await api.list();
    drawList();
    if (list[0] && !map) await openMap(list[0].id);
    else draw();
  })();
})();

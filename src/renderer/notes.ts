// The Notes tab of Ava's phone/tablet app: handwritten notes with a pen (pressure, palm rejection, the pen's button
// erases), kept on the device first and synced to the Pi, straight to it if the tablet is paired with it (works with
// the PC off), otherwise through the PC. Ava (on the PC) checks pages and adds marks, typed versions, diagrams and
// quizzes on a layer of her own; the ink is never changed.
(() => {
  type Bridge = { call(path: string, opts?: { method?: string; body?: unknown }): Promise<any>; token(): string; toast(t: string): void; on(type: string, fn: (d: any) => void): void };
  const phone = (window as unknown as { avaPhone: Bridge }).avaPhone;
  if (!phone) return;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  };

  // Page geometry (the same numbers as src/main/notesTools.ts PAGE): lines from y = 110, 40 apart.
  const PW = 1000, PH = 1414, TOP = 110, ROW = 40, ROWS = 32, MARGIN = 80;

  interface Stroke { t: 'pen' | 'hl'; c: string; w: number; pts: number[] }
  interface Page { id: string; strokes: Stroke[] }
  interface Mark { id: string; page: number; from: number; to: number; kind: 'fix' | 'gap' | 'note'; text: string; done?: boolean }
  interface Ava { marks: Mark[]; diagrams: { id: string; page: number; line: number; svg: string; caption?: string }[]; texts: { id: string; kind: 'tidy' | 'transcript'; page?: number; markdown: string; at?: string }[]; quizzes: { id: string; items: { q: string; a: string }[]; at?: string }[] }
  interface Note {
    id: string; title: string; folder: string; tags: string[]; paper: 'lined' | 'grid' | 'blank'; dark: boolean; pages: Page[];
    created?: string; updated?: string; urev: number; arev: number; ava: Ava;
    _dirty?: boolean; _deleted?: boolean; _local?: number;
  }
  const emptyAva = (): Ava => ({ marks: [], diagrams: [], texts: [], quizzes: [] });
  const rid = (p: string) => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

  // ---- local storage (IndexedDB): everything works on the device first ---------------------------------------------
  let dbp: Promise<IDBDatabase> | null = null;
  function db(): Promise<IDBDatabase> {
    return dbp ??= new Promise((resolve, reject) => {
      const r = indexedDB.open('ava-notes', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('notes', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const d = await db();
    return new Promise((resolve, reject) => { const r = fn(d.transaction(store, mode).objectStore(store)); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  }
  const allNotes = () => tx<Note[]>('notes', 'readonly', (s) => s.getAll() as IDBRequest<Note[]>);
  const getNote = (id: string) => tx<Note | undefined>('notes', 'readonly', (s) => s.get(id) as IDBRequest<Note | undefined>);
  const putNote = (n: Note) => tx('notes', 'readwrite', (s) => s.put(n));
  const dropNote = (id: string) => tx('notes', 'readwrite', (s) => s.delete(id));
  const kvGet = <T>(k: string) => tx<T | undefined>('kv', 'readonly', (s) => s.get(k) as IDBRequest<T | undefined>);
  const kvSet = (k: string, v: unknown) => tx('kv', 'readwrite', (s) => s.put(v, k));

  // ---- the route to the Pi: straight to it, or through the PC ----------------------------------------------------------
  type Direct = { url: string; token: string; name?: string };
  let direct: Direct | null = null;
  let route: 'direct' | 'pc' | 'offline' = 'offline';
  let piMissing = false;
  class Offline extends Error {}
  async function pi(method: 'GET' | 'POST' | 'PUT', sub: string, query: Record<string, string> = {}, body?: unknown): Promise<{ status: number; json: any }> {
    const qs = new URLSearchParams(query).toString();
    const opts = (auth: string): RequestInit => ({ method, headers: { Authorization: `Bearer ${auth}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(sub === '/notes/put' ? 60_000 : 12_000) });
    if (direct) {
      try {
        const r = await fetch(`${direct.url}${sub}${qs ? `?${qs}` : ''}`, opts(direct.token));
        if (r.status === 401) { direct = null; await kvSet('direct', null); phone.toast('Your Pi no longer knows this tablet: connect again.'); }
        else { route = 'direct'; return { status: r.status, json: await r.json().catch(() => ({})) }; }
      } catch { /* try through the PC */ }
    }
    try {
      const r = await fetch(`/api/notes/via?sub=${encodeURIComponent(sub)}${qs ? `&${qs}` : ''}`, opts(phone.token()));
      const j = await r.json().catch(() => ({}));
      if (r.status === 409 && sub === '/notes' && /pair it|Pi first/i.test(j.error ?? '')) { piMissing = true; throw new Offline(j.error); }
      if (r.status === 502) throw new Offline(j.error || 'The PC can\'t reach the Pi.');
      route = 'pc'; piMissing = false;
      return { status: r.status, json: j };
    } catch (e) { route = 'offline'; throw e instanceof Offline ? e : new Offline('Offline'); }
  }

  // ---- sync ----------------------------------------------------------------------------------------------------------
  let syncing = false, lastSync = 0, syncTimer = 0, syncError = '';
  let folders: string[] = [];
  const scheduleSync = (ms = 4000) => { clearTimeout(syncTimer); syncTimer = window.setTimeout(() => void sync(), ms); };
  async function sync() {
    if (syncing) return scheduleSync(3000);
    syncing = true;
    try {
      const idx = (await pi('GET', '/notes')).json as { notes: { id: string; urev: number; arev: number }[]; folders: string[] };
      folders = idx.folders ?? []; await kvSet('folders', folders);
      const local = await allNotes();
      const sent = new Set<string>();
      // 1. send what changed here
      for (const n of local.filter((x) => x._dirty || x._deleted)) {
        if (n._deleted) { if (n.urev > 0) await pi('POST', '/notes/delete', {}, { id: n.id }).catch(() => null); await dropNote(n.id); continue; }
        const r = await pi('PUT', '/notes/put', {}, { id: n.id, title: n.title, folder: n.folder, tags: n.tags, paper: n.paper, dark: n.dark, pages: n.pages, base_urev: n.urev });
        if (r.status === 200) {
          sent.add(n.id);
          // The open editor's copy must learn the new version too, or its next save would look like a clash.
          const cur = open?.id === n.id ? open : await getNote(n.id);
          if (cur) { cur.urev = r.json.urev; cur.arev = r.json.arev; cur.updated = r.json.updated; if ((cur._local ?? 0) <= (n._local ?? 0)) cur._dirty = false; await putNote(cur); }
        } else if (r.status === 409 && r.json.note) {
          // Changed on another device too: keep both. The other device's version keeps the note; this one becomes a copy.
          const theirs = { ...r.json.note } as Note;
          const mine: Note = { ...n, id: rid('n'), title: `${n.title} (this tablet's copy)`, urev: 0, arev: 0, ava: emptyAva(), _dirty: true };
          await putNote(theirs); await putNote(mine);
          phone.toast(`"${n.title}" was changed on another device too: kept both.`);
        } else syncError = r.json.error || `The Pi answered ${r.status}.`;
      }
      // 2. take what changed elsewhere (or Ava's marks)
      const now = new Map((await allNotes()).map((n) => [n.id, n]));
      for (const s of idx.notes) {
        const l = now.get(s.id);
        if (!l || (!l._dirty && (s.urev > l.urev || s.arev > l.arev))) {
          const full = (await pi('GET', '/notes/get', { id: s.id })).json as Note;
          if (full?.id) {
            full.ava = { ...emptyAva(), ...(full.ava ?? {}) };
            if (open?.id === full.id) refreshOpen(full);
            else await putNote(full);
          }
        } else if (l._dirty === false && s.arev !== l.arev) { /* handled above */ }
      }
      // 3. deleted elsewhere (not a note this sync just sent: the list above was fetched before it was there)
      const there = new Set(idx.notes.map((s) => s.id));
      for (const l of now.values()) if (!there.has(l.id) && !sent.has(l.id) && !l._dirty && l.urev > 0) { await dropNote(l.id); if (open?.id === l.id) closeEditor(); }
      lastSync = Date.now(); syncError = '';
    } catch (e) {
      syncError = e instanceof Offline ? e.message : String((e as Error).message ?? e);
    } finally {
      syncing = false;
      void drawLibrary();
    }
  }

  // ---- library -------------------------------------------------------------------------------------------------------
  let folderSel: string | null = null; // null = all
  const tagSel = new Set<string>();
  const thumbs = new Map<string, string>();
  async function drawLibrary() {
    const notes = (await allNotes()).filter((n) => !n._deleted);
    const fs = [...new Set([...folders, ...notes.map((n) => n.folder).filter(Boolean)])].sort();
    // folders, with parents
    const all = new Set<string>();
    for (const f of fs) { const parts = f.split('/'); for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/')); }
    const fl = $('nb-folders'); fl.replaceChildren();
    const row = (label: string, value: string | null, depth: number, count: number) => {
      const li = el('li', folderSel === value ? 'on' : '', undefined, fl);
      li.style.paddingLeft = `${8 + depth * 14}px`;
      el('span', '', label, li); el('small', '', String(count), li);
      li.addEventListener('click', () => { folderSel = value; void drawLibrary(); });
    };
    const inside = (f: string, n: Note) => n.folder === f || n.folder.startsWith(`${f}/`);
    row('All notes', null, 0, notes.length);
    row('Not in a folder', '', 0, notes.filter((n) => !n.folder).length);
    for (const f of [...all].sort()) row(f.split('/').pop()!, f, f.split('/').length - 1, notes.filter((n) => inside(f, n)).length);
    // tags
    const tags = [...new Set(notes.flatMap((n) => n.tags))].sort();
    const tl = $('nb-tags'); tl.replaceChildren();
    for (const t of tags) { const b = el('button', `nb-tag${tagSel.has(t) ? ' on' : ''}`, `#${t}`, tl); b.addEventListener('click', () => { if (tagSel.has(t)) tagSel.delete(t); else tagSel.add(t); void drawLibrary(); }); }
    if (!tags.length) el('span', 'nb-muted', 'Add tags in a note’s ⋯ menu.', tl);
    // list
    const q = $<HTMLInputElement>('nb-search').value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const shown = notes.filter((n) => (folderSel === null || (folderSel === '' ? !n.folder : inside(folderSel, n)))
      && [...tagSel].every((t) => n.tags.includes(t))
      && words.every((w) => `${n.title} ${n.folder} ${n.tags.map((t) => `#${t}`).join(' ')} ${n.ava.texts.map((t) => t.markdown).join(' ')}`.toLowerCase().includes(w)))
      .sort((a, b) => (b.updated ?? String(b._local ?? '')).localeCompare(a.updated ?? String(a._local ?? '')) || (b._local ?? 0) - (a._local ?? 0));
    $('nb-where').textContent = (folderSel === null ? 'ALL NOTES' : folderSel === '' ? 'NOT IN A FOLDER' : folderSel.toUpperCase()) + (q ? ` · “${q}”` : '');
    const ul = $('nb-list'); ul.replaceChildren();
    for (const n of shown) {
      const li = el('li', 'nb-card', undefined, ul);
      const img = el('img', `th${n.dark ? ' dark' : ''}`, undefined, li) as HTMLImageElement;
      img.alt = ''; img.src = thumb(n);
      const m = el('div', 'meta', undefined, li);
      el('b', '', n.title || 'Untitled', m);
      el('small', '', `${n.folder || 'No folder'} · ${n.pages.length} page${n.pages.length === 1 ? '' : 's'}`, m);
      const open = n.ava.marks.filter((x) => !x.done).length;
      const extra = el('small', '', '', m);
      if (n.tags.length) extra.append(n.tags.map((t) => `#${t}`).join(' '));
      if (open) el('span', 'marks', ` · ${open} mark${open === 1 ? '' : 's'}`, extra);
      if (n._dirty) el('span', 'unsynced', ' · not on the Pi yet', extra);
      li.addEventListener('click', () => void openNote(n.id));
    }
    if (!shown.length) el('li', 'nb-empty', notes.length ? 'No notes match.' : 'No notes yet. Tap + NOTE and start writing.', ul);
    // sync line
    const waiting = notes.filter((n) => n._dirty).length;
    const s = $('nb-sync');
    s.classList.toggle('bad', route === 'offline');
    s.textContent = piMissing ? 'Notes are kept on your Pi: set it up in Ava → Settings → Storage on your PC. Until then they stay on this device.'
      : route === 'direct' ? `Saved straight to ${direct?.name ?? 'your Pi'}${lastSync ? ` · synced ${ago(lastSync)}` : ''}`
      : route === 'pc' ? `Saved to your Pi through your PC${lastSync ? ` · synced ${ago(lastSync)}` : ''}`
      : `Offline: notes are saved on this device${waiting ? ` (${waiting} waiting)` : ''} and go to your Pi when it can be reached.${syncError && syncError !== 'Offline' ? ` (${syncError})` : ''}`;
    $('nb-direct').hidden = !!direct || piMissing;
  }
  const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  function thumb(n: Note): string {
    const key = `${n.id}:${n.urev}:${n._local ?? 0}:${n.dark}:${n.paper}`;
    if (thumbs.has(key)) return thumbs.get(key)!;
    const c = document.createElement('canvas'); c.width = 340; c.height = 238;
    const x = c.getContext('2d')!;
    x.scale(340 / PW, 340 / PW);
    paintPage(x, n, n.pages[0], false);
    const url = c.toDataURL('image/jpeg', 0.7);
    thumbs.set(key, url);
    return url;
  }
  $('nb-search').addEventListener('input', () => void drawLibrary());
  $('nb-new').addEventListener('click', async () => {
    const d = new Date();
    const n: Note = { id: rid('n'), title: `Notes ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`, folder: folderSel ?? '', tags: [], paper: 'lined', dark: false, pages: [{ id: rid('p'), strokes: [] }], urev: 0, arev: 0, ava: emptyAva(), _dirty: true, _local: Date.now() };
    await putNote(n);
    await openNote(n.id);
    scheduleSync();
  });
  $('nb-new-folder').addEventListener('click', async () => {
    const name = window.prompt('New folder (use / for a folder inside another, e.g. "Courses/MATH 201")', folderSel ?? '');
    const f = (name ?? '').split('/').map((x) => x.trim()).filter(Boolean).join('/').slice(0, 120);
    if (!f) return;
    folders = [...new Set([...folders, f])]; await kvSet('folders', folders);
    folderSel = f;
    void pi('POST', '/notes/folder', {}, { folder: f }).catch(() => null);
    void drawLibrary();
  });
  $('nb-direct').addEventListener('click', async () => {
    try {
      const r = await phone.call('/api/notes/direct', { body: {} });
      const p = await fetch(`${r.url}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: r.code, device: 'Tablet (Ava app)' }) });
      const j = await p.json().catch(() => ({}));
      if (!p.ok || !j.token) throw new Error(j.error || `Your Pi answered ${p.status}`);
      direct = { url: r.url, token: j.token, name: j.name || r.name };
      await kvSet('direct', direct);
      phone.toast(`Connected straight to ${direct.name}: notes now save there even when your PC is off.`);
      void sync();
    } catch (e) { phone.toast((e as Error).message); }
  });

  // ---- drawing a page --------------------------------------------------------------------------------------------------
  function paintPage(x: CanvasRenderingContext2D, n: Note, page: Page | undefined, forAva: boolean) {
    x.fillStyle = n.dark ? '#11181a' : '#fbfaf6';
    x.fillRect(0, 0, PW, PH);
    const line = n.dark ? 'rgba(120, 200, 210, .22)' : 'rgba(60, 120, 200, .22)';
    x.lineWidth = 1.5;
    if (n.paper === 'lined') {
      x.strokeStyle = line;
      for (let i = 0; i <= ROWS; i++) { const y = TOP + i * ROW; x.beginPath(); x.moveTo(0, y); x.lineTo(PW, y); x.stroke(); }
      x.strokeStyle = n.dark ? 'rgba(255, 120, 120, .25)' : 'rgba(220, 60, 60, .3)';
      x.beginPath(); x.moveTo(MARGIN, 0); x.lineTo(MARGIN, PH); x.stroke();
    } else if (n.paper === 'grid') {
      x.strokeStyle = line; x.lineWidth = 1;
      for (let y = TOP % ROW; y <= PH; y += ROW) { x.beginPath(); x.moveTo(0, y); x.lineTo(PW, y); x.stroke(); }
      for (let xx = 0; xx <= PW; xx += ROW) { x.beginPath(); x.moveTo(xx, 0); x.lineTo(xx, PH); x.stroke(); }
    }
    if (forAva) {
      // Line numbers in the left margin, for Ava's marks only.
      x.font = '22px sans-serif'; x.fillStyle = n.dark ? 'rgba(255, 200, 120, .9)' : 'rgba(200, 40, 40, .85)';
      for (let i = 1; i <= ROWS; i++) x.fillText(String(i), 8, TOP + (i - 1) * ROW + 29);
    }
    if (!page) return;
    for (const s of page.strokes) if (s.t === 'hl') drawStroke(x, s, n.dark);
    for (const s of page.strokes) if (s.t !== 'hl') drawStroke(x, s, n.dark);
  }

  function inkColor(c: string, dark: boolean) { return dark && c === '#1b1b1f' ? '#eaf2f0' : c; }
  function drawStroke(x: CanvasRenderingContext2D, s: Stroke, dark: boolean, from = 0) {
    const p = s.pts;
    x.lineCap = 'round'; x.lineJoin = 'round';
    if (s.t === 'hl') {
      x.save(); x.globalAlpha = 0.33; x.globalCompositeOperation = dark ? 'screen' : 'multiply';
      x.strokeStyle = s.c; x.lineWidth = s.w;
      x.beginPath(); x.moveTo(p[0], p[1]);
      for (let i = 3; i < p.length; i += 3) x.lineTo(p[i], p[i + 1]);
      if (p.length === 3) x.lineTo(p[0] + 0.1, p[1]);
      x.stroke(); x.restore();
      return;
    }
    x.strokeStyle = inkColor(s.c, dark);
    if (p.length <= 3) { x.fillStyle = x.strokeStyle; x.beginPath(); x.arc(p[0], p[1], s.w * (0.4 + 0.9 * p[2]) / 2, 0, Math.PI * 2); x.fill(); return; }
    // Smooth curve through the midpoints; the width follows the pen's pressure.
    for (let i = Math.max(3, from); i < p.length; i += 3) {
      const x0 = p[i - 3], y0 = p[i - 2], x1 = p[i], y1 = p[i + 1];
      const xm0 = i >= 6 ? (p[i - 6] + x0) / 2 : x0, ym0 = i >= 6 ? (p[i - 5] + y0) / 2 : y0;
      const xm1 = (x0 + x1) / 2, ym1 = (y0 + y1) / 2;
      x.lineWidth = s.w * (0.4 + 0.9 * (p[i - 1] + p[i + 2]) / 2);
      x.beginPath(); x.moveTo(xm0, ym0); x.quadraticCurveTo(x0, y0, xm1, ym1); x.stroke();
    }
  }

  // ---- the editor ------------------------------------------------------------------------------------------------------
  let open: Note | null = null;
  let tool: 'pen' | 'hl' | 'erase' = 'pen';
  const PEN_COLORS = ['#1b1b1f', '#1d4ed8', '#c62828', '#15803d', '#7c3aed'];
  const HL_COLORS = ['#ffe14d', '#7CFC9a', '#ff8fd0', '#7fd3ff'];
  let penColor = PEN_COLORS[0], hlColor = HL_COLORS[0];
  const WIDTHS = [2.2, 3.6, 6];
  let width = WIDTHS[1];
  let penSeen = localStorage.getItem('ava-pen-seen') === '1';
  let fingerDraw = localStorage.getItem('ava-finger-draw') ? localStorage.getItem('ava-finger-draw') === '1' : !penSeen;
  type Op = { kind: 'add'; page: number; stroke: Stroke } | { kind: 'erase'; page: number; gone: { i: number; s: Stroke }[] };
  let undo: Op[] = [], redo: Op[] = [];
  const pageEls: { root: HTMLElement; canvas: HTMLCanvasElement; over: HTMLElement }[] = [];

  async function openNote(id: string) {
    const n = await getNote(id);
    if (!n) return;
    n.ava = { ...emptyAva(), ...(n.ava ?? {}) };
    open = n; undo = []; redo = [];
    $('nb-lib').hidden = true; $('nb-ed').hidden = false;
    $<HTMLInputElement>('nb-title').value = n.title;
    fillMore();
    buildPages();
    drawAvaPanes();
  }
  function closeEditor() { open = null; $('nb-ed').hidden = true; $('nb-lib').hidden = false; $('nb-pop').hidden = true; void drawLibrary(); }
  $('nb-back').addEventListener('click', () => { void flush(); closeEditor(); scheduleSync(500); });

  function refreshOpen(n: Note) {
    if (!open || open.id !== n.id) return;
    // Ava's layer always comes in. The ink, title and so on only if nothing is unsaved here (otherwise this
    // tablet's version is newer and goes to the Pi next).
    if (open._dirty) { open.ava = n.ava; open.arev = n.arev; drawOverlays(); }
    else { const keep = open; open = { ...n, ava: n.ava }; if (JSON.stringify(keep.pages) !== JSON.stringify(n.pages) || keep.paper !== n.paper || keep.dark !== n.dark) buildPages(); else drawOverlays(); $<HTMLInputElement>('nb-title').value = open.title; }
    drawAvaPanes();
    void putNote(open);
  }

  function buildPages() {
    const box = $('nb-pages'); box.replaceChildren(); pageEls.length = 0;
    if (!open) return;
    open.pages.forEach((_, i) => {
      const root = el('div', `nb-page${open!.dark ? ' dark' : ''}`, undefined, box);
      const canvas = el('canvas', '', undefined, root) as HTMLCanvasElement;
      const over = el('div', 'over', undefined, root);
      el('span', 'pno', `${i + 1} / ${open!.pages.length}`, root);
      pageEls.push({ root, canvas, over });
      wireCanvas(canvas, i);
    });
    const add = el('button', 'nb-addpage', '+ PAGE', box);
    add.addEventListener('click', () => { if (!open) return; open.pages.push({ id: rid('p'), strokes: [] }); changed(); buildPages(); pageEls[pageEls.length - 1]?.root.scrollIntoView({ behavior: 'smooth' }); });
    requestAnimationFrame(() => { pageEls.forEach((_, i) => redraw(i)); drawOverlays(); });
  }
  const ro = new ResizeObserver(() => { pageEls.forEach((_, i) => redraw(i)); });
  ro.observe($('nb-pages'));

  function redraw(i: number) {
    const pe = pageEls[i]; if (!pe || !open) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.round(pe.canvas.clientWidth * dpr), h = Math.round(pe.canvas.clientHeight * dpr);
    if (!w || !h) return;
    if (pe.canvas.width !== w || pe.canvas.height !== h) { pe.canvas.width = w; pe.canvas.height = h; }
    const x = pe.canvas.getContext('2d', { desynchronized: true }) as CanvasRenderingContext2D;
    x.setTransform(w / PW, 0, 0, h / PH, 0, 0);
    paintPage(x, open, open.pages[i], false);
  }

  // Pen input
  let lastPenAt = 0;
  function wireCanvas(c: HTMLCanvasElement, pageIndex: number) {
    let cur: Stroke | null = null;
    let erasing = false;
    let pan: { id: number; y: number } | null = null;
    const toPage = (e: PointerEvent) => { const r = c.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * PW, ((e.clientY - r.top) / r.height) * PH]; };
    const pressure = (e: PointerEvent) => (e.pointerType === 'pen' ? Math.max(0.05, e.pressure || 0.5) : 0.5);
    const eraseAt = (x: number, y: number) => {
      if (!open) return;
      const page = open.pages[pageIndex];
      const R = 14;
      const gone: { i: number; s: Stroke }[] = [];
      page.strokes = page.strokes.filter((s, i) => {
        for (let k = 0; k < s.pts.length; k += 3) if (Math.abs(s.pts[k] - x) < R + s.w && Math.abs(s.pts[k + 1] - y) < R + s.w) { gone.push({ i, s }); return false; }
        return true;
      });
      if (gone.length) { undo.push({ kind: 'erase', page: pageIndex, gone }); redo = []; redraw(pageIndex); changed(); }
    };
    c.addEventListener('pointerdown', (e) => {
      if (!open) return;
      if (e.pointerType === 'pen') {
        lastPenAt = Date.now();
        if (!penSeen) { penSeen = true; localStorage.setItem('ava-pen-seen', '1'); if (!localStorage.getItem('ava-finger-draw')) { fingerDraw = false; fillMore(); } }
      }
      $('nb-pop').hidden = true;
      if (e.pointerType === 'touch' && (!fingerDraw || Date.now() - lastPenAt < 600)) {
        // Fingers scroll (and a palm resting while writing is ignored).
        if (Date.now() - lastPenAt >= 600) pan = { id: e.pointerId, y: e.clientY };
        return;
      }
      try { c.setPointerCapture(e.pointerId); } catch { /* fine */ }
      const [x, y] = toPage(e);
      // The S Pen's side button (or a pen's eraser end) erases.
      const penButton = e.pointerType === 'pen' && ((e.buttons & 2) !== 0 || (e.buttons & 32) !== 0);
      erasing = tool === 'erase' || penButton;
      if (erasing) { eraseAt(x, y); return; }
      cur = { t: tool === 'hl' ? 'hl' : 'pen', c: tool === 'hl' ? hlColor : penColor, w: tool === 'hl' ? 22 : width, pts: [round1(x), round1(y), round2(pressure(e))] };
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      if (pan && e.pointerId === pan.id) { $('nb-pages').scrollTop -= e.clientY - pan.y; pan.y = e.clientY; return; }
      if (!open || (!cur && !erasing)) return;
      if (e.pointerType === 'pen') lastPenAt = Date.now();
      const evs = (e.getCoalescedEvents?.() ?? []).length ? e.getCoalescedEvents() : [e];
      const x2 = (pageEls[pageIndex].canvas.getContext('2d', { desynchronized: true }) as CanvasRenderingContext2D);
      for (const ev of evs) {
        const [x, y] = toPage(ev);
        if (erasing) { eraseAt(x, y); continue; }
        if (!cur) continue;
        const p = cur.pts;
        if (Math.hypot(x - p[p.length - 3], y - p[p.length - 2]) < 0.8) continue;
        p.push(round1(x), round1(y), round2(pressure(ev)));
        if (cur.t !== 'hl') drawStroke(x2, cur, open.dark, p.length - 3);
      }
      if (cur?.t === 'hl') { redraw(pageIndex); drawStroke(x2, cur, open.dark); }
    });
    const end = (e: PointerEvent) => {
      if (pan && e.pointerId === pan.id) { pan = null; return; }
      if (erasing) { erasing = false; return; }
      if (!cur || !open) return;
      open.pages[pageIndex].strokes.push(cur);
      undo.push({ kind: 'add', page: pageIndex, stroke: cur }); redo = [];
      cur = null;
      redraw(pageIndex);
      changed();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const round2 = (v: number) => Math.round(v * 100) / 100;

  // Undo / redo
  function applyUndo(from: Op[], to: Op[]) {
    const op = from.pop(); if (!op || !open) return;
    const page = open.pages[op.page];
    if (from === undo) {
      if (op.kind === 'add') page.strokes = page.strokes.filter((s) => s !== op.stroke);
      else for (const g of [...op.gone].sort((a, b) => a.i - b.i)) page.strokes.splice(g.i, 0, g.s);
    } else {
      if (op.kind === 'add') page.strokes.push(op.stroke);
      else { const set = new Set(op.gone.map((g) => g.s)); page.strokes = page.strokes.filter((s) => !set.has(s)); }
    }
    to.push(op);
    redraw(op.page); changed();
  }
  $('nb-undo').addEventListener('click', () => applyUndo(undo, redo));
  $('nb-redo').addEventListener('click', () => applyUndo(redo, undo));

  // Saving: on the device right away, to the Pi a few seconds later.
  let saveTimer = 0;
  function changed() {
    if (!open) return;
    open._dirty = true; open._local = Date.now();
    clearTimeout(saveTimer); saveTimer = window.setTimeout(() => void flush(), 700);
    scheduleSync(5000);
  }
  async function flush() { clearTimeout(saveTimer); if (open) await putNote(open); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { void flush(); if (open?._dirty) void sync(); } });

  // Tools
  function drawToolbar() {
    document.querySelectorAll<HTMLButtonElement>('.nb-tool').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
    const cs = $('nb-colors'); cs.replaceChildren();
    for (const c of tool === 'hl' ? HL_COLORS : PEN_COLORS) {
      const b = el('button', `nb-sw${(tool === 'hl' ? hlColor : penColor) === c ? ' on' : ''}`, undefined, cs); b.style.background = c; b.title = c;
      b.addEventListener('click', () => { if (tool === 'hl') hlColor = c; else { penColor = c; tool = 'pen'; } drawToolbar(); });
    }
    const ws = $('nb-widths'); ws.replaceChildren();
    WIDTHS.forEach((w) => { const b = el('button', `nb-wd${w === width ? ' on' : ''}`, undefined, ws); const i = el('i', '', undefined, b); i.style.width = i.style.height = `${w * 2}px`; b.addEventListener('click', () => { width = w; if (tool === 'erase') tool = 'pen'; drawToolbar(); }); });
  }
  document.querySelectorAll<HTMLButtonElement>('.nb-tool').forEach((b) => b.addEventListener('click', () => { tool = b.dataset.tool as typeof tool; drawToolbar(); }));
  drawToolbar();

  // Title and settings
  $('nb-title').addEventListener('input', () => { if (open) { open.title = $<HTMLInputElement>('nb-title').value.trim() || 'Untitled'; changed(); } });
  $('nb-more').addEventListener('click', () => { $('nb-more-panel').hidden = !$('nb-more-panel').hidden; });
  function fillMore() {
    if (!open) return;
    const sel = $<HTMLSelectElement>('nb-folder'); sel.replaceChildren(new Option('No folder', ''));
    for (const f of [...new Set([...folders, open.folder].filter(Boolean))].sort()) sel.append(new Option(f, f));
    sel.value = open.folder;
    $<HTMLInputElement>('nb-tagsin').value = open.tags.join(', ');
    $<HTMLSelectElement>('nb-paper').value = open.paper;
    $<HTMLInputElement>('nb-dark').checked = open.dark;
    $<HTMLInputElement>('nb-finger').checked = fingerDraw;
  }
  $('nb-folder').addEventListener('change', (e) => { if (open) { open.folder = (e.target as HTMLSelectElement).value; changed(); } });
  $('nb-tagsin').addEventListener('change', (e) => { if (open) { open.tags = [...new Set((e.target as HTMLInputElement).value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean))].slice(0, 30); changed(); } });
  $('nb-paper').addEventListener('change', (e) => { if (open) { open.paper = (e.target as HTMLSelectElement).value as Note['paper']; changed(); pageEls.forEach((_, i) => redraw(i)); } });
  $('nb-dark').addEventListener('change', (e) => { if (open) { open.dark = (e.target as HTMLInputElement).checked; changed(); buildPages(); } });
  $('nb-finger').addEventListener('change', (e) => { fingerDraw = (e.target as HTMLInputElement).checked; localStorage.setItem('ava-finger-draw', fingerDraw ? '1' : '0'); });
  const del = $('nb-delete');
  del.addEventListener('click', async () => {
    if (!open) return;
    if (del.textContent !== 'TAP AGAIN TO DELETE') { del.textContent = 'TAP AGAIN TO DELETE'; setTimeout(() => { del.textContent = 'DELETE NOTE'; }, 3000); return; }
    open._deleted = true; await putNote(open);
    phone.toast('Deleted (it stays in the Pi\'s trash for 30 days).');
    closeEditor(); void sync();
  });

  // ---- Ava's layer: marks beside lines, diagrams ---------------------------------------------------------------------
  function drawOverlays() {
    if (!open) return;
    pageEls.forEach((pe, i) => {
      pe.over.replaceChildren();
      const marks = open!.ava.marks.filter((m) => m.page === i + 1);
      marks.forEach((m, k) => {
        const d = el('div', `mk ${m.kind}${m.done ? ' done' : ''}`, undefined, pe.over);
        d.style.top = `${((TOP + (m.from - 1) * ROW) / PH) * 100}%`;
        d.style.height = `${(((m.to - m.from + 1) * ROW) / PH) * 100}%`;
        const pin = el('div', 'pin', String(k + 1), d);
        el('div', 'bar', undefined, d);
        pin.addEventListener('click', (e) => { e.stopPropagation(); popMark(m, pin); });
      });
      for (const g of open!.ava.diagrams.filter((x) => x.page === i + 1)) {
        const f = el('figure', 'dg', undefined, pe.over);
        f.style.top = `${((TOP + (g.line - 1) * ROW) / PH) * 100}%`;
        f.style.margin = '0';
        const img = el('img', '', undefined, f) as HTMLImageElement;
        img.alt = g.caption ?? 'Diagram from Ava';
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(g.svg)}`;
        if (g.caption) el('figcaption', '', g.caption, f);
        const x = el('button', 'x', '✕', f); x.title = 'Remove this diagram';
        x.addEventListener('click', () => void avaChange({ remove: [g.id] }));
      }
    });
  }
  function popMark(m: Mark, at: HTMLElement) {
    const pop = $('nb-pop');
    pop.replaceChildren();
    el('div', `k ${m.kind}`, { fix: 'MISTAKE', gap: 'MISSING / UNCLEAR', note: 'NOTE' }[m.kind] + ` · LINE${m.to > m.from ? `S ${m.from}–${m.to}` : ` ${m.from}`}`, pop);
    const body = el('div', '', undefined, pop); body.innerHTML = renderMarkdown(m.text); mathify(body);
    const row = el('div', 'row', undefined, pop);
    const done = el('button', 'nb-btn primary', m.done ? 'NOT DONE' : '✓ DONE', row);
    const rm = el('button', 'nb-btn', 'REMOVE', row);
    done.addEventListener('click', () => { pop.hidden = true; void avaChange(m.done ? { remove: [] } : { done: [m.id] }); });
    rm.addEventListener('click', () => { pop.hidden = true; void avaChange({ remove: [m.id] }); });
    const r = at.getBoundingClientRect(), host = $('nb-ed').getBoundingClientRect();
    pop.hidden = false;
    pop.style.top = `${Math.min(r.bottom - host.top + 6, host.height - pop.offsetHeight - 10)}px`;
    pop.style.left = `${Math.max(8, r.left - host.left - pop.offsetWidth + 20)}px`;
  }
  document.addEventListener('click', (e) => { const pop = $('nb-pop'); if (!pop.hidden && !pop.contains(e.target as Node) && !(e.target as HTMLElement).classList.contains('pin')) pop.hidden = true; });

  async function avaChange(change: { done?: string[]; remove?: string[] }) {
    if (!open) return;
    // Show it now; tell the Pi.
    const a = open.ava;
    for (const id of change.done ?? []) { const m = a.marks.find((x) => x.id === id); if (m) m.done = true; }
    const gone = new Set(change.remove ?? []);
    a.marks = a.marks.filter((x) => !gone.has(x.id)); a.diagrams = a.diagrams.filter((x) => !gone.has(x.id)); a.quizzes = a.quizzes.filter((x) => !gone.has(x.id)); a.texts = a.texts.filter((x) => !gone.has(x.id));
    drawOverlays(); drawAvaPanes(); await putNote(open);
    try { const r = await pi('POST', '/notes/ava', {}, { id: open.id, ...change }); if (r.status === 200) { open.arev = r.json.arev; open.ava = { ...emptyAva(), ...r.json.ava }; await putNote(open); } }
    catch { phone.toast('Saved here; the Pi gets it when it can be reached.'); }
  }

  // ---- Ava's panel ---------------------------------------------------------------------------------------------------
  $('nb-ava-btn').addEventListener('click', () => { const p = $('nb-ava'); p.hidden = !p.hidden; $('nb-ava-btn').classList.toggle('on', !p.hidden); pageEls.forEach((_, i) => redraw(i)); });
  $('nb-ava-x').addEventListener('click', () => { $('nb-ava').hidden = true; $('nb-ava-btn').classList.remove('on'); });
  document.querySelectorAll<HTMLButtonElement>('.nb-ava-tabs button[data-pane]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll<HTMLButtonElement>('.nb-ava-tabs button[data-pane]').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll<HTMLElement>('.nb-pane').forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.pane; });
  }));
  function showPane(name: string) { document.querySelector<HTMLButtonElement>(`.nb-ava-tabs button[data-pane="${name}"]`)?.click(); }

  /** $…$ and $$…$$ in text become typeset maths. */
  function mathify(root: HTMLElement) {
    const k = (window as unknown as { katex?: { render(t: string, e: HTMLElement, o: object): void } }).katex;
    if (!k) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) { const t = walker.currentNode as Text; if (t.data.includes('$') && !t.parentElement?.closest('code, pre')) nodes.push(t); }
    for (const t of nodes) {
      const parts = t.data.split(/(\$\$[^$]+\$\$|\$[^$\n]+\$)/g);
      if (parts.length < 2) continue;
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        const m = /^\$\$([^$]+)\$\$$|^\$([^$\n]+)\$$/.exec(part);
        if (!m) { frag.append(part); continue; }
        const span = document.createElement('span');
        try { k.render(m[1] ?? m[2], span, { displayMode: !!m[1], throwOnError: false }); } catch { span.textContent = part; }
        frag.append(span);
      }
      t.replaceWith(frag);
    }
  }

  function drawAvaPanes() {
    if (!open) return;
    const typed = $('nb-typed'); typed.replaceChildren();
    const texts = [...open.ava.texts].sort((a, b) => (a.kind === 'tidy' ? -1 : 0) - (b.kind === 'tidy' ? -1 : 0) || (a.page ?? 0) - (b.page ?? 0));
    for (const t of texts) {
      const box = el('div', 'tbox', undefined, typed);
      el('small', '', t.kind === 'tidy' ? 'TYPED VERSION' : `PAGE ${t.page ?? 1} · AS AVA READ IT`, box);
      const b = el('div', '', undefined, box); b.innerHTML = renderMarkdown(t.markdown); mathify(b);
    }
    if (!texts.length) el('p', 'nb-muted', 'Nothing typed yet. Ask Ava to ¶ TIDY this note.', typed);
    const qz = $('nb-quiz'); qz.replaceChildren();
    for (const q of [...open.ava.quizzes].reverse()) {
      q.items.forEach((it, i) => {
        const c = el('div', 'nb-qz', undefined, qz);
        el('div', 'n', `QUESTION ${i + 1} OF ${q.items.length} · TAP FOR THE ANSWER`, c);
        const qq = el('div', '', undefined, c); qq.innerHTML = renderMarkdown(it.q); mathify(qq);
        const a = el('div', 'ans', undefined, c); a.innerHTML = renderMarkdown(it.a); mathify(a);
        c.addEventListener('click', () => c.classList.toggle('open'));
      });
    }
    if (!open.ava.quizzes.length) el('p', 'nb-muted', 'No quiz yet. Ask Ava for a ? QUIZ from this note.', qz);
  }

  /** A page as Ava sees it: with line numbers in the margin. */
  function pageForAva(i: number): string {
    const c = document.createElement('canvas'); c.width = PW; c.height = PH;
    const x = c.getContext('2d')!;
    paintPage(x, open!, open!.pages[i], true);
    return c.toDataURL('image/jpeg', 0.82).split(',')[1];
  }
  function currentPage(): number {
    const box = $('nb-pages').getBoundingClientRect();
    let best = 0, bestVis = -1;
    pageEls.forEach((pe, i) => { const r = pe.root.getBoundingClientRect(); const vis = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top); if (vis > bestVis) { bestVis = vis; best = i; } });
    return best;
  }

  const live = new Map<string, { el: HTMLElement; text: string }>();
  async function ask(mode: string, text: string) {
    if (!open) return;
    const chat = $('nb-chat');
    showPane('ask');
    el('div', 'q', text || { fix: 'Check this page for mistakes', gaps: 'What is missing or unclear?', tidy: 'Tidy this note into text', quiz: 'Quiz me on this note', diagram: 'Add a diagram' }[mode] || mode, chat);
    const a = el('div', 'a thinking', undefined, chat);
    chat.scrollTop = chat.scrollHeight;
    try {
      // Ava's marks attach to the note on the Pi, so it has to be there first.
      await flush();
      if (open._dirty || open.urev === 0) await sync();
      const fresh = await getNote(open.id);
      if (!fresh || fresh._dirty || fresh.urev === 0) throw new Error(piMissing ? 'Notes need your Pi: set it up in Ava → Settings → Storage.' : "This note isn't on your Pi yet (the Pi can't be reached). Try again in a moment.");
      const p = currentPage();
      const all = $<HTMLInputElement>('nb-allpages').checked || mode === 'tidy' || mode === 'quiz';
      const which = all ? open.pages.map((_, i) => i).slice(0, 6) : [p];
      const r = await phone.call('/api/notes/ask', { body: { id: open.id, title: open.title, folder: open.folder, page: p + 1, pageCount: open.pages.length, mode, text, pages: which.map((i) => ({ page: i + 1, data: pageForAva(i) })) } });
      live.set(r.id, { el: a, text: '' });
    } catch (e) {
      a.classList.remove('thinking');
      const msg = (e as Error).message;
      el('p', 'err', /fetch|network|Failed/i.test(msg) ? 'Ava needs your PC: it seems to be off or unreachable. Your notes are still saving.' : msg, a);
    }
  }
  document.querySelectorAll<HTMLButtonElement>('.nb-quick button').forEach((b) => b.addEventListener('click', () => void ask(b.dataset.mode!, '')));
  $('nb-askf').addEventListener('submit', (e) => { e.preventDefault(); const t = $<HTMLInputElement>('nb-askin').value.trim(); if (!t) return; $<HTMLInputElement>('nb-askin').value = ''; void ask('chat', t); });
  $('nb-speak').addEventListener('change', (e) => localStorage.setItem('ava-notes-speak', (e.target as HTMLInputElement).checked ? '1' : '0'));
  $<HTMLInputElement>('nb-speak').checked = localStorage.getItem('ava-notes-speak') === '1';

  phone.on('chat', (e: { id: string; type: string; text?: string; message?: string; stopped?: boolean }) => {
    const l = live.get(e.id); if (!l) return;
    if (e.type === 'delta') { l.text += e.text ?? ''; l.el.innerHTML = renderMarkdown(l.text); mathify(l.el); l.el.classList.add('thinking'); }
    if (e.type === 'done' || e.type === 'error') {
      l.el.classList.remove('thinking'); live.delete(e.id);
      if (e.type === 'error') el('p', 'err', e.message ?? 'Something went wrong.', l.el);
      if (e.type === 'done' && $<HTMLInputElement>('nb-speak').checked && l.text.trim() && 'speechSynthesis' in window) {
        speechSynthesis.cancel();
        speechSynthesis.speak(new SpeechSynthesisUtterance(l.text.replace(/[#*_`>$\\]/g, '').slice(0, 1500)));
      }
    }
    const chat = $('nb-chat'); chat.scrollTop = chat.scrollHeight;
  });
  // Ava changed a note (marks, typed text, diagram, quiz): fetch her layer.
  phone.on('note', async (d: { id: string }) => {
    try {
      const r = await pi('GET', '/notes/get', { id: d.id });
      if (r.status !== 200) return;
      const local = await getNote(d.id);
      if (!local) return;
      local.ava = { ...emptyAva(), ...(r.json.ava ?? {}) }; local.arev = r.json.arev;
      await putNote(local);
      if (open?.id === d.id) { open.ava = local.ava; open.arev = local.arev; drawOverlays(); drawAvaPanes(); }
    } catch { /* next sync */ }
  });

  // Talking to Ava: Android's own speech recognition (in Chrome).
  const SR = (window as unknown as { webkitSpeechRecognition?: new () => any; SpeechRecognition?: new () => any }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
  let rec: any = null;
  $('nb-mic').hidden = !SR;
  $('nb-mic').addEventListener('click', () => {
    if (!SR) return;
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = false;
    const input = $<HTMLInputElement>('nb-askin');
    $('nb-mic').classList.add('on');
    rec.onresult = (ev: any) => { let t = ''; for (const r of ev.results) t += r[0].transcript; input.value = t; if (ev.results[ev.results.length - 1].isFinal && t.trim()) { input.value = ''; void ask('chat', t.trim()); } };
    rec.onend = () => { rec = null; $('nb-mic').classList.remove('on'); };
    rec.onerror = () => { rec = null; $('nb-mic').classList.remove('on'); phone.toast('Couldn’t hear you: check the microphone permission for Ava.'); };
    rec.start();
  });

  // ---- start -----------------------------------------------------------------------------------------------------------
  let started = false;
  let timer = 0;
  (window as unknown as { avaNotes: { open(): void } }).avaNotes = {
    async open() {
      if (!started) {
        started = true;
        direct = (await kvGet<Direct>('direct')) ?? null;
        folders = (await kvGet<string[]>('folders')) ?? [];
      }
      void drawLibrary();
      void sync();
      clearInterval(timer);
      timer = window.setInterval(() => { if (!document.hidden && document.body.classList.contains('notes-on')) void sync(); }, 30_000);
    },
  };
})();

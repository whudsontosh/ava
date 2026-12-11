// The Projects window: projects and chats on the left, the chat in the middle, the project's context on the right.
(() => {
  const api = window.projects;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  };
  type Info = import('../shared/api').ProjectInfo;
  type Msg = import('../shared/api').ProjectMessage;
  const ago = (iso: string) => {
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : Math.round(m / 1440) === 1 ? 'yesterday' : `${Math.round(m / 1440)} days ago`;
  };
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

  let projects: Info[] = [];
  let cur: Info | null = null;
  let thread: string | null = null;
  let busy: string | null = null;
  const live = new Map<string, { el: HTMLElement; body: HTMLElement; text: string }>();

  // ---- window buttons --------------------------------------------------------------------------------------------
  $('w-close').addEventListener('click', () => api.close());
  $('w-min').addEventListener('click', () => api.minimize());
  $('w-max').addEventListener('click', () => api.toggleMaximize());
  const CTX = 'ava-projects-ctx';
  let ctxOpen = (() => { try { return localStorage.getItem(CTX) !== '0'; } catch { return true; } })();
  function showCtx() { $('ctx').hidden = !ctxOpen || !cur; $('w-ctx').classList.toggle('on', ctxOpen && !!cur); }
  $('w-ctx').addEventListener('click', () => { ctxOpen = !ctxOpen; try { localStorage.setItem(CTX, ctxOpen ? '1' : '0'); } catch { /* fine */ } showCtx(); });

  // ---- confirm-to-delete buttons -----------------------------------------------------------------------------------
  function sureButton(parent: HTMLElement, title: string, action: () => void) {
    const b = el('button', 'x', '✕', parent);
    b.title = title;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!b.classList.contains('sure')) {
        b.classList.add('sure'); b.textContent = 'DELETE?';
        setTimeout(() => { b.classList.remove('sure'); b.textContent = '✕'; }, 3000);
        return;
      }
      action();
    });
    return b;
  }

  // ---- left side ---------------------------------------------------------------------------------------------------
  function drawProjects() {
    const ul = $('projects');
    ul.replaceChildren();
    if (!projects.length) el('li', 'empty-li', 'No projects yet.', ul);
    for (const p of projects) {
      const li = el('li', p.id === cur?.id ? 'on' : '', undefined, ul);
      const t = el('div', 't', undefined, li);
      el('b', '', p.name, t);
      el('small', '', `${p.threads.length} chat${p.threads.length === 1 ? '' : 's'} · ${ago(p.updated)}`, t);
      li.addEventListener('click', () => void openProject(p.id));
    }
  }

  function drawChats() {
    const ul = $('chats');
    ul.replaceChildren();
    $('chats-head').hidden = !cur;
    if (!cur) return;
    for (const t of cur.threads) {
      const li = el('li', t.id === thread ? 'on' : '', undefined, ul);
      const d = el('div', 't', undefined, li);
      el('b', '', t.title, d);
      el('small', '', `${t.turns} message${t.turns === 1 ? '' : 's'} · ${ago(t.updated)}`, d);
      const ren = el('button', '', '✎', li);
      ren.title = 'Rename';
      ren.addEventListener('click', (e) => { e.stopPropagation(); renameInline(d, t.title, async (v) => { if (cur) setProject(await api.renameThread(cur.id, t.id, v)); }); });
      sureButton(li, 'Delete this chat', async () => {
        if (!cur) return;
        const p = await api.removeThread(cur.id, t.id);
        if (t.id === thread) thread = null;
        setProject(p);
        if (!thread && cur) await openThread(cur.threads[0]?.id ?? (await api.newThread(cur.id)));
      });
      li.addEventListener('click', () => void openThread(t.id));
    }
  }

  function renameInline(host: HTMLElement, value: string, done: (v: string) => void) {
    const inp = el('input');
    inp.value = value; inp.maxLength = 60;
    host.replaceChildren(inp);
    inp.focus(); inp.select();
    let finished = false;
    const finish = (save: boolean) => { if (finished) return; finished = true; if (save && inp.value.trim() && inp.value.trim() !== value) done(inp.value.trim()); else drawChats(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); });
    inp.addEventListener('blur', () => finish(true));
    inp.addEventListener('click', (e) => e.stopPropagation());
  }

  $('new-project').addEventListener('click', () => { $('new-form').hidden = false; $<HTMLInputElement>('new-name').focus(); });
  $('empty-new').addEventListener('click', () => { $('new-form').hidden = false; $<HTMLInputElement>('new-name').focus(); });
  $('new-cancel').addEventListener('click', () => { $('new-form').hidden = true; });
  $('new-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $<HTMLInputElement>('new-name').value.trim();
    if (!name) return;
    $<HTMLInputElement>('new-name').value = '';
    $('new-form').hidden = true;
    const p = await api.create(name);
    projects = await api.list();
    await openProject(p.id);
    ctxOpen = true; showCtx();
    $<HTMLTextAreaElement>('p-instr').focus();
  });
  $('new-chat').addEventListener('click', async () => { if (!cur) return; const id = await api.newThread(cur.id); setProject(await api.get(cur.id)); if (id) await openThread(id); });

  // ---- opening -------------------------------------------------------------------------------------------------------
  async function openProject(id: string, threadId?: string) {
    const p = await api.get(id);
    if (!p) return;
    await flushSave();
    cur = p;
    fillCtx();
    drawProjects();
    $('empty').hidden = true;
    const t = threadId && p.threads.some((x) => x.id === threadId) ? threadId : await api.latestThread(id);
    setProject(await api.get(id));
    if (t) await openThread(t);
  }

  async function openThread(id: string | null) {
    if (!cur || !id) return;
    if (busy) { await api.stop(); setBusy(null); }
    thread = id;
    await api.open(cur.id, id);
    drawChats();
    const msgs = await api.messages(cur.id, id);
    const log = $('log');
    log.replaceChildren();
    live.clear();
    log.hidden = false; $('ask').hidden = false;
    if (!msgs.length) {
      const h = el('div', 'hello', undefined, log);
      el('b', '', cur.name.toUpperCase(), h);
      el('span', '', 'A fresh chat in this project. Ava knows the project\'s instructions, notes, files and memory, and this chat picks up where you left off next time.', h);
    }
    for (const m of msgs) drawMessage(m);
    crumb();
    scroll(true);
    $<HTMLTextAreaElement>('ask-text').focus();
  }

  function crumb() {
    const t = cur?.threads.find((x) => x.id === thread);
    $('crumb').textContent = cur ? `// ${cur.name.toUpperCase()}${t ? ` › ${t.title}` : ''}` : '';
  }

  function setProject(p: Info | null) {
    if (!p) return;
    cur = p;
    const i = projects.findIndex((x) => x.id === p.id);
    if (i >= 0) projects[i] = p; else projects.unshift(p);
    drawProjects(); drawChats(); drawFilesFacts(); crumb(); showCtx();
  }

  // ---- the chat --------------------------------------------------------------------------------------------------------
  function scroll(force = false) {
    const log = $('log');
    if (force || log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTo(0, log.scrollHeight);
  }
  function drawVisuals(host: HTMLElement, visuals: Visual[]) {
    for (const v of visuals) {
      const box = el('div', 'vis', undefined, host);
      const title = (v as { title?: string }).title;
      if (title) el('h4', '', title.toUpperCase(), box);
      const inner = el('div', '', undefined, box);
      try { window.GL.render[v.kind]?.(inner, v, Math.min(820, $('log').clientWidth - 90)); } catch (err) { inner.textContent = 'This visual could not be shown.'; console.error(err); }
    }
  }
  function drawMessage(m: Msg) {
    const log = $('log');
    if (m.role === 'user') {
      const q = el('div', 'q', undefined, log);
      if (m.from === 'phone') el('span', 'from', 'FROM YOUR PHONE', q);
      q.append(m.text);
      return;
    }
    const a = el('div', 'a', undefined, log);
    const at = m.visuals?.length ? Math.min(m.visualsAt ?? 0, m.text.length) : m.text.length;
    if (m.text.slice(0, at).trim()) el('div', '', undefined, a).innerHTML = renderMarkdown(m.text.slice(0, at));
    if (m.visuals?.length) drawVisuals(a, m.visuals);
    if (m.text.slice(at).trim()) el('div', '', undefined, a).innerHTML = renderMarkdown(m.text.slice(at));
    el('small', 'when', when(m.at), a);
  }

  function setBusy(id: string | null) {
    busy = id;
    $('stop').hidden = !id;
    $<HTMLButtonElement>('send').disabled = !!id;
  }

  $('ask').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ta = $<HTMLTextAreaElement>('ask-text');
    const q = ta.value.trim();
    if (!q || busy || !cur || !thread) return;
    ta.value = ''; ta.style.height = '';
    const log = $('log');
    log.querySelector('.hello')?.remove();
    el('div', 'q', q, log);
    const a = el('div', 'a thinking', undefined, log);
    const body = el('div', '', undefined, a);
    scroll(true);
    const r = await api.ask(q);
    if ('error' in r) { a.classList.remove('thinking'); el('p', 'err', r.error, a); return; }
    live.set(r.id, { el: a, body, text: '' });
    setBusy(r.id);
  });
  $('ask-text').addEventListener('input', (e) => { const t = e.target as HTMLTextAreaElement; t.style.height = ''; t.style.height = `${Math.min(220, t.scrollHeight)}px`; });
  $('ask-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $<HTMLFormElement>('ask').requestSubmit(); } });
  $('stop').addEventListener('click', () => void api.stop());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && busy) void api.stop(); });

  api.onChat((e) => {
    const a = live.get(e.id);
    if (!a) return;
    if (e.type === 'delta') { a.text += e.text; a.body.innerHTML = renderMarkdown(a.text); scroll(); }
    if (e.type === 'visuals') {
      drawVisuals(a.el, e.visuals);
      a.body = el('div', '', undefined, a.el); a.text = '';
      scroll();
    }
    if (e.type === 'done' || e.type === 'error') {
      a.el.classList.remove('thinking');
      if (e.type === 'error') el('p', 'err', e.message, a.el);
      if (e.type === 'done' && e.stopped) el('p', 'when', 'Stopped.', a.el);
      else el('small', 'when', when(new Date().toISOString()), a.el);
      live.delete(e.id);
      if (busy === e.id) setBusy(null);
      $('status').hidden = true;
      scroll();
    }
  });
  api.onConfirm((c) => {
    const log = $('log');
    const box = el('div', 'confirm', undefined, log);
    el('b', '', c.title, box); el('span', '', c.detail, box);
    const row = el('div', 'row', undefined, box);
    const no = el('button', 'btn', "DON'T", row), yes = el('button', 'btn primary', 'ALLOW', row);
    const answer = (v: boolean) => { box.classList.add('done'); api.confirm(c.id, v); };
    yes.addEventListener('click', () => answer(true));
    no.addEventListener('click', () => answer(false));
    scroll(true);
  });
  api.onStatus((t) => { $('status').hidden = !t; $('status').textContent = t ? `▲ ${t.toUpperCase()}  ·  ESC TO STOP` : ''; });

  // ---- the project's context ------------------------------------------------------------------------------------------
  function fillCtx() {
    if (!cur) return;
    $<HTMLInputElement>('p-name').value = cur.name;
    $<HTMLSelectElement>('p-speed').value = cur.speed;
    $<HTMLTextAreaElement>('p-instr').value = cur.instructions;
    $<HTMLTextAreaElement>('p-notes').value = cur.notes;
    drawFilesFacts();
    showCtx();
  }
  function drawFilesFacts() {
    if (!cur) return;
    const files = $('files');
    files.replaceChildren();
    if (!cur.files.length) el('li', 'none', 'None yet. Add or drop text files here.', files);
    for (const f of cur.files) {
      const li = el('li', '', undefined, files);
      el('span', '', f.name, li); el('small', '', size(f.size), li);
      const b = el('button', '', '✕', li); b.title = 'Remove';
      b.addEventListener('click', async () => { if (cur) setProject(await api.removeFile(cur.id, f.name)); });
    }
    const facts = $('facts');
    facts.replaceChildren();
    if (!cur.facts.length) el('li', 'none', 'Nothing yet. Ava saves decisions and facts here as you work.', facts);
    for (const f of cur.facts) {
      const li = el('li', '', undefined, facts);
      el('span', '', f.text, li);
      const b = el('button', '', '✕', li); b.title = 'Forget';
      b.addEventListener('click', async () => { if (cur) setProject(await api.forget(cur.id, f.id)); });
    }
  }

  // Autosave: shortly after typing stops, and when leaving a field.
  let saveTimer = 0;
  let pending: Partial<Pick<Info, 'name' | 'instructions' | 'notes' | 'speed'>> = {};
  async function flushSave() {
    clearTimeout(saveTimer);
    if (!cur || !Object.keys(pending).length) return;
    const patch = pending, id = cur.id;
    pending = {};
    const p = await api.update(id, patch);
    if (p && cur?.id === id) setProject(p);
    $('saved').textContent = 'SAVED';
    setTimeout(() => { $('saved').textContent = ''; }, 1500);
  }
  function queue(k: keyof typeof pending, v: string) {
    (pending as Record<string, string>)[k] = v;
    $('saved').textContent = '…';
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void flushSave(), 700);
  }
  $('p-name').addEventListener('input', (e) => queue('name', (e.target as HTMLInputElement).value));
  $('p-instr').addEventListener('input', (e) => queue('instructions', (e.target as HTMLTextAreaElement).value));
  $('p-notes').addEventListener('input', (e) => queue('notes', (e.target as HTMLTextAreaElement).value));
  $('p-speed').addEventListener('change', (e) => { queue('speed', (e.target as HTMLSelectElement).value); void flushSave(); });
  for (const id of ['p-name', 'p-instr', 'p-notes']) $(id).addEventListener('blur', () => void flushSave());
  window.addEventListener('beforeunload', () => void flushSave());

  // Files: the + ADD button, or drop files on the context column.
  async function addFiles(list: FileList | File[]) {
    if (!cur) return;
    const err = $('file-err');
    err.hidden = true;
    for (const f of Array.from(list)) {
      if (f.size > 1_000_000) { err.textContent = `${f.name}: files up to 1 MB.`; err.hidden = false; continue; }
      const r = await api.addFile(cur.id, f.name, await f.text());
      if ('error' in r) { err.textContent = `${f.name}: ${r.error}`; err.hidden = false; } else if (r.project) setProject(r.project);
    }
  }
  $('add-file').addEventListener('click', () => $<HTMLInputElement>('file-pick').click());
  $('file-pick').addEventListener('change', (e) => { const i = e.target as HTMLInputElement; if (i.files) void addFiles(i.files); i.value = ''; });
  const ctx = $('ctx');
  ctx.addEventListener('dragover', (e) => { e.preventDefault(); ctx.classList.add('drop'); });
  ctx.addEventListener('dragleave', () => ctx.classList.remove('drop'));
  ctx.addEventListener('drop', (e) => { e.preventDefault(); ctx.classList.remove('drop'); if (e.dataTransfer?.files.length) void addFiles(e.dataTransfer.files); });
  // Dropping a file anywhere else shouldn't navigate the window away.
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  const del = $('delete-project');
  del.addEventListener('click', async () => {
    if (!cur) return;
    if (!del.classList.contains('sure')) {
      del.classList.add('sure'); del.textContent = `DELETE "${cur.name.toUpperCase()}" AND ALL ITS CHATS?`;
      setTimeout(() => { del.classList.remove('sure'); del.textContent = 'DELETE PROJECT'; }, 4000);
      return;
    }
    const id = cur.id;
    pending = {};
    await api.remove(id);
    cur = null; thread = null;
    projects = await api.list();
    $('log').hidden = true; $('ask').hidden = true; $('empty').hidden = false;
    del.classList.remove('sure'); del.textContent = 'DELETE PROJECT';
    drawProjects(); drawChats(); crumb(); showCtx();
    if (projects[0]) await openProject(projects[0].id);
  });

  // ---- live changes from elsewhere (Claude's tools, the phone) -------------------------------------------------------
  api.onChanged(async (id) => {
    projects = await api.list();
    if (cur?.id === id) {
      const p = projects.find((x) => x.id === id) ?? null;
      if (!p) { cur = null; thread = null; $('log').hidden = true; $('ask').hidden = true; $('empty').hidden = false; drawProjects(); drawChats(); showCtx(); return; }
      // Don't overwrite what's being typed in the context fields.
      const focused = document.activeElement?.id;
      if (focused !== 'p-notes' && !('notes' in pending)) $<HTMLTextAreaElement>('p-notes').value = p.notes;
      if (focused !== 'p-instr' && !('instructions' in pending)) $<HTMLTextAreaElement>('p-instr').value = p.instructions;
      setProject(p);
      // A message added from the phone in this chat: show it.
      if (!busy && thread && p.threads.some((t) => t.id === thread)) {
        const count = $('log').querySelectorAll('.q').length;
        const t = p.threads.find((x) => x.id === thread)!;
        if (t.turns > count) { const msgs = await api.messages(p.id, thread); for (const m of msgs.slice(count * 2)) drawMessage(m); scroll(); }
      }
    } else drawProjects();
  });
  api.onShow((s) => void openProject(s.project, s.thread));

  void (async () => {
    projects = await api.list();
    drawProjects();
    showCtx();
    if (projects[0] && !cur) await openProject(projects[0].id);
  })();
})();

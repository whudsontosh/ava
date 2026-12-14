// Ava's phone app (runs in Chrome on the phone, served by Ava on your PC through Tailscale).
(() => {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  };
  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : Math.round(m / 1440) === 1 ? 'yesterday' : `${Math.round(m / 1440)} days ago`; };
  const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
  const KEY = 'ava-token';
  let token = localStorage.getItem(KEY) ?? '';

  async function call(path: string, opts: { method?: string; body?: unknown } = {}) {
    const r = await fetch(path, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      headers: { Authorization: `Bearer ${token}`, ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 401) { localStorage.removeItem(KEY); token = ''; showPair(); throw new Error('not paired'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Your PC answered ${r.status}`);
    return j;
  }
  // The Notes tab (notes.ts) uses the same connection to the PC.
  const bridgeListeners = new Map<string, Array<(d: unknown) => void>>();
  (window as unknown as { avaPhone: unknown }).avaPhone = {
    call, token: () => token, toast: (t: string) => toast(t),
    on: (type: string, fn: (d: unknown) => void) => { if (!bridgeListeners.has(type)) bridgeListeners.set(type, []); bridgeListeners.get(type)!.push(fn); },
  };
  let toastTimer = 0;
  function toast(t: string) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { e.hidden = true; }, 4000); }

  // ---- pairing ------------------------------------------------------------------------------------------------
  function showPair(code?: string) {
    $('app').hidden = true; $('pair').hidden = false;
    $('pair-form').hidden = !code;
    if (code) $('pair-text').textContent = 'Almost there: name this phone and pair it with your PC.';
  }
  $('pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = new URLSearchParams(location.hash.slice(1)).get('pair') ?? '';
    try {
      const r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, name: $<HTMLInputElement>('pair-name').value }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Pairing failed.');
      token = j.token; localStorage.setItem(KEY, token);
      history.replaceState(null, '', '/');
      void start();
    } catch (err) { $('pair-err').textContent = err instanceof Error ? err.message : String(err); }
  });

  // ---- tabs -----------------------------------------------------------------------------------------------------
  function go(tab: string) {
    document.querySelectorAll<HTMLElement>('.tab').forEach((t) => { t.hidden = t.dataset.tab !== tab; });
    document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.go === tab));
    if (tab === 'files') { void loadFiles(); void loadPi(); }
    if (tab === 'ask') { setTimeout(() => $('log').scrollTo(0, 1e9), 0); void loadProjects(); }
    document.body.classList.toggle('notes-on', tab === 'notes');
    if (tab === 'notes') (window as unknown as { avaNotes?: { open(): void } }).avaNotes?.open();
  }
  document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => b.addEventListener('click', () => go(b.dataset.go!)));
  navigator.serviceWorker?.addEventListener('message', (e) => { const u = String(e.data?.url ?? ''); const t = /#(\w+)/.exec(u)?.[1]; if (t) go(t === 'home' ? 'home' : t); });

  // ---- home ---------------------------------------------------------------------------------------------------------
  let home: HomeData | null = null;
  async function loadHome() {
    try { home = await call('/api/home'); } catch { return; }
    const d = home!;
    const w = d.weather;
    $('h-temp').textContent = w ? `${Math.round(w.now.temp)}°` : '';
    $('h-cond').textContent = w ? `${w.now.text} · feels ${Math.round(w.now.feels)}°` : d.city ? 'Weather unavailable' : 'Set your city on the PC: Home → weather';
    const now = new Date();
    const evs = d.week.map((e) => ({ ...e, s: new Date(e.start), en: new Date(e.end || e.start) }));
    const next = evs.find((e) => !e.allDay && e.s > now);
    const nx = $('h-next'); nx.replaceChildren();
    if (next) { nx.append('Next: '); el('b', '', next.title, nx); nx.append(` · ${next.s.toDateString() === now.toDateString() ? time(next.s) : next.s.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + time(next.s)}`); }
    else nx.textContent = 'Nothing else on your calendar this week.';
    // today
    const sod = new Date(); sod.setHours(0, 0, 0, 0); const eod = new Date(sod.getTime() + 864e5);
    const today = evs.filter((e) => e.s < eod && e.en > sod);
    $('today').replaceChildren(...today.map((e) => { const li = el('li'); el('span', 'w', e.allDay ? 'All day' : time(e.s), li); el('span', 'x', e.title + (e.location ? ` · ${e.location}` : ''), li); return li; }));
    if (!today.length) el('li', 'empty', 'Nothing today.', $('today'));
    // inbox
    $('unread').textContent = d.inbox ? String(d.inbox.unread) : '–';
    $('unread-l').textContent = d.inbox ? 'unread' : 'Sync to check your inbox';
    $('mail').replaceChildren(...(d.inbox?.items ?? []).map((m) => { const li = el('li'); const x = el('span', 'x', m.subject, li); el('small', '', ` · ${m.from}`, x); if (m.needs) el('span', `tag ${m.needs.toLowerCase().split(/\W/)[0]}`, m.needs, li); return li; }));
    $('synced').textContent = d.syncing ? 'Syncing…' : d.syncError ? `Sync failed: ${d.syncError}` : d.syncedAt ? `Synced ${ago(d.syncedAt)}` : 'Not synced yet.';
    $<HTMLButtonElement>('sync').disabled = d.syncing;
    // week
    const wk = $('week'); wk.replaceChildren();
    for (let i = 0; i < 7; i++) {
      const d0 = new Date(sod.getFullYear(), sod.getMonth(), sod.getDate() + i), d1 = new Date(d0.getTime() + 864e5);
      const list = evs.filter((e) => e.s < d1 && e.en > d0);
      const box = el('div', `day${i === 0 ? ' today' : ''}`, undefined, wk);
      const h = el('h3', '', i === 0 ? 'Today' : d0.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }), box);
      const f = w?.days.find((x) => x.date === `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`);
      if (f) el('span', '', `${f.text}, ${Math.round(f.hi)}° / ${Math.round(f.lo)}°`, h);
      const ul = el('ul', '', undefined, box);
      for (const e of list) { const li = el('li', e.allDay ? 'all' : '', undefined, ul); el('b', '', e.allDay ? 'All day' : time(e.s), li); el('span', '', e.title, li); }
      if (!list.length) el('li', 'empty', 'Free', ul).style.borderLeftColor = 'transparent';
    }
    // reminders
    $('rems').replaceChildren(...d.reminders.map((r) => { const li = el('li'); const due = new Date(r.due); el('span', 'w', due.toDateString() === now.toDateString() ? time(due) : due.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + time(due), li); el('span', 'x', r.text, li); if (r.repeat) el('span', 'tag', r.repeat, li); return li; }));
    if (!d.reminders.length) el('li', 'empty', 'No reminders.', $('rems'));
    // forecast
    $('fc').replaceChildren(...(w?.days ?? []).map((x, i) => { const li = el('li'); el('span', '', i === 0 ? 'Today' : new Date(`${x.date}T12:00`).toLocaleDateString(undefined, { weekday: 'short' }), li); el('span', 'c', `${x.text}${x.pop >= 20 ? ` · ${Math.round(x.pop)}%` : ''}`, li); el('span', 'lo', `${Math.round(x.lo)}°`, li); el('span', 'hi', `${Math.round(x.hi)}°`, li); return li; }));
    // notes
    $('notes').replaceChildren(...d.notes.map((n) => { const li = el('li'); el('span', 'x', n, li); return li; }));
    if (!d.notes.length) el('li', 'empty', 'No notes yet.', $('notes'));
    // workflows (PC tab)
    $('flows').replaceChildren(...d.workflows.map((f) => {
      const li = el('li');
      const x = el('span', 'x', f.name, li); el('small', '', f.description ? ` · ${f.description}` : '', x);
      const b = el('button', 'go', 'RUN', li);
      b.addEventListener('click', async () => { b.disabled = true; try { await call('/api/workflow', { body: { id: f.id } }); toast(`Starting ${f.name}…`); } catch (e) { toast((e as Error).message); } finally { b.disabled = false; } });
      return li;
    }));
    if (!d.workflows.length) el('li', 'empty', 'Ask Ava on your PC to make a mod with a button.', $('flows'));
    $('pc-info').textContent = `Ava ${d.version} · ${d.system.monitors.join(', ')}`;
  }
  $('sync').addEventListener('click', async () => { await call('/api/sync', { body: {} }).catch(() => {}); toast('Syncing your calendar and inbox…'); setTimeout(() => void loadHome(), 2000); });
  $('note-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const i = $<HTMLInputElement>('note-text'); const t = i.value.trim(); if (!t) return;
    try { await call('/api/note', { body: { text: t } }); i.value = ''; toast('Note saved'); void loadHome(); } catch (err) { toast((err as Error).message); }
  });

  // ---- ask --------------------------------------------------------------------------------------------------------------
  const log = $('log');
  const answers = new Map<string, { el: HTMLElement; text: string; body: HTMLElement }>();
  let busy: string | null = null;
  function setBusy(id: string | null) {
    busy = id;
    const b = $<HTMLButtonElement>('ask-send');
    b.textContent = id ? 'STOP' : 'SEND';
    b.classList.toggle('stop', !!id);
  }
  function scroll() { log.scrollTo(0, log.scrollHeight); }
  $('ask-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) { await call('/api/stop', { body: {} }).catch(() => {}); return; }
    const ta = $<HTMLTextAreaElement>('ask-text');
    const q = ta.value.trim(); if (!q) return;
    ta.value = ''; ta.style.height = '';
    log.querySelector('.hello')?.remove();
    el('div', 'q', q, log);
    const a = el('div', 'a thinking', undefined, log);
    const body = el('div', '', undefined, a);
    scroll();
    try {
      const r = await call('/api/ask', { body: { text: q, ...(where.project ? { project: where.project, thread: where.thread } : {}) } });
      answers.set(r.id, { el: a, text: '', body });
      setBusy(r.id);
    } catch (err) { a.classList.remove('thinking'); el('p', 'err', (err as Error).message, a); }
  });
  $('ask-text').addEventListener('input', (e) => { const t = e.target as HTMLTextAreaElement; t.style.height = ''; t.style.height = `${Math.min(140, t.scrollHeight)}px`; });
  $('ask-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); $<HTMLFormElement>('ask-form').requestSubmit(); } });
  $('ask-new').addEventListener('click', async () => {
    if (where.project) {
      try { const r = await call('/api/project-chat', { body: { project: where.project } }); where.thread = r.thread; await loadProjects(); await showProjectChat(); } catch (err) { toast((err as Error).message); }
      return;
    }
    await call('/api/reset', { body: {} }).catch(() => {}); log.replaceChildren(); el('p', 'hello', 'New conversation. Ask anything.', log); answers.clear(); setBusy(null);
  });

  // ---- projects: ask inside one of your projects (same chats as the Projects window on the PC) -----------------------
  type PhoneProject = { id: string; name: string; threads: { id: string; title: string; turns: number }[] };
  let projects: PhoneProject[] = [];
  const where: { project: string; thread: string } = { project: '', thread: '' };
  const quickLog: Node[] = [];
  async function loadProjects() {
    try { projects = (await call('/api/projects')).projects; } catch { return; }
    const sel = $<HTMLSelectElement>('ask-where');
    sel.replaceChildren(new Option('Quick chat', ''), ...projects.map((p) => new Option(`▣ ${p.name}`, p.id)));
    sel.value = projects.some((p) => p.id === where.project) ? where.project : '';
    fillThreads();
  }
  function fillThreads() {
    const p = projects.find((x) => x.id === where.project);
    const sel = $<HTMLSelectElement>('ask-thread');
    sel.hidden = !p;
    if (!p) return;
    sel.replaceChildren(...p.threads.map((t) => new Option(t.title, t.id)));
    if (where.thread && p.threads.some((t) => t.id === where.thread)) sel.value = where.thread;
  }
  async function showProjectChat() {
    const p = projects.find((x) => x.id === where.project);
    if (!p) return;
    const r = await call(`/api/project-chat?project=${encodeURIComponent(p.id)}&thread=${encodeURIComponent(where.thread)}`);
    where.thread = r.thread;
    fillThreads();
    log.replaceChildren(); answers.clear(); setBusy(null);
    const msgs = r.messages as import('../shared/api').ProjectMessage[];
    if (!msgs.length) el('p', 'hello', `A fresh chat in ${p.name}. Ava knows the project's instructions, notes, files and memory.`, log);
    for (const m of msgs) {
      if (m.role === 'user') { const q = el('div', 'q', undefined, log); if (m.from === 'pc') el('span', 'from', 'FROM YOUR PC', q); q.append(m.text); continue; }
      const a = el('div', 'a', undefined, log);
      const at = m.visuals?.length ? Math.min(m.visualsAt ?? 0, m.text.length) : m.text.length;
      if (m.text.slice(0, at).trim()) el('div', '', undefined, a).innerHTML = renderMarkdown(m.text.slice(0, at));
      for (const v of m.visuals ?? []) { const box = el('div', 'vis', undefined, a); const host = el('div', '', undefined, box); try { window.GL.render[v.kind]?.(host, v, Math.min(600, log.clientWidth - 48)); } catch { host.textContent = 'This visual could not be shown here.'; } }
      if (m.text.slice(at).trim()) el('div', '', undefined, a).innerHTML = renderMarkdown(m.text.slice(at));
    }
    setTimeout(scroll, 0);
  }
  $('ask-where').addEventListener('change', async (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (!where.project) quickLog.splice(0, quickLog.length, ...Array.from(log.childNodes));
    where.project = v; where.thread = '';
    $('ask-new').title = v ? 'New chat in this project' : 'New conversation';
    if (v) { try { await showProjectChat(); } catch (err) { toast((err as Error).message); } return; }
    fillThreads();
    log.replaceChildren(...quickLog); answers.clear(); setBusy(null);
    if (!log.childNodes.length) el('p', 'hello', 'Ask anything. Ava can use your PC while you\'re away, and asks you here first.', log);
  });
  $('ask-thread').addEventListener('change', (e) => { where.thread = (e.target as HTMLSelectElement).value; void showProjectChat().catch((err) => toast((err as Error).message)); });

  function onChat(e: import('../shared/api').ChatEvent) {
    const a = answers.get(e.id);
    if (!a) return;
    if (e.type === 'delta') { a.text += e.text; a.body.innerHTML = renderMarkdown(a.text); scroll(); }
    if (e.type === 'visuals') {
      for (const v of e.visuals) {
        const box = el('div', 'vis');
        if ((v as { title?: string }).title) el('h4', '', String((v as { title?: string }).title).toUpperCase(), box);
        const host = el('div', '', undefined, box);
        a.el.append(box);
        try { window.GL.render[v.kind]?.(host, v, Math.min(600, log.clientWidth - 48)); } catch (err) { host.textContent = 'This visual could not be shown here.'; console.error(err); }
      }
      // Text after the visuals goes below them.
      a.body = el('div', '', undefined, a.el); a.text = '';
      scroll();
    }
    if (e.type === 'done' || e.type === 'error') {
      a.el.classList.remove('thinking');
      if (e.type === 'error') el('p', 'err', e.message, a.el);
      if (e.type === 'done' && e.stopped) el('p', 'hint', 'Stopped.', a.el);
      answers.delete(e.id);
      if (busy === e.id) setBusy(null);
      $('status').hidden = true;
      scroll();
    }
  }
  function onConfirm(c: { id: string; title: string; detail: string }) {
    if (document.querySelector(`.confirm[data-id="${c.id}"]`)) return;
    go('ask');
    const box = el('div', 'confirm', undefined, log);
    box.dataset.id = c.id;
    el('b', '', c.title, box); el('span', '', c.detail, box);
    const row = el('div', 'row', undefined, box);
    const no = el('button', '', "DON'T", row), yes = el('button', 'yes', 'ALLOW', row);
    const answer = async (v: boolean) => { box.classList.add('done'); await call('/api/confirm', { body: { id: c.id, yes: v } }).catch(() => {}); };
    yes.addEventListener('click', () => void answer(true));
    no.addEventListener('click', () => void answer(false));
    scroll();
  }

  // ---- live connection ------------------------------------------------------------------------------------------------
  let es: EventSource | null = null;
  function connect() {
    es?.close();
    es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    es.onopen = () => { $('dot').className = 'dot on'; };
    es.onerror = () => { $('dot').className = 'dot off'; };
    es.onmessage = (m) => {
      let msg: { type: string; data: any };
      try { msg = JSON.parse(m.data); } catch { return; }
      for (const fn of bridgeListeners.get(msg.type) ?? []) { try { fn(msg.data); } catch (err) { console.error(err); } }
      if (msg.type === 'chat') onChat(msg.data);
      else if (msg.type === 'confirm') onConfirm(msg.data);
      else if (msg.type === 'confirm-done') document.querySelector(`.confirm[data-id="${msg.data.id}"]`)?.classList.add('done');
      else if (msg.type === 'status') { const s = $('status'); s.hidden = !msg.data; s.textContent = msg.data ?? ''; }
      else if (msg.type === 'toast') toast(String(msg.data));
    };
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (!es || es.readyState === 2) connect(); void loadHome(); } });

  // ---- PC ---------------------------------------------------------------------------------------------------------------
  async function shot() {
    const img = $<HTMLImageElement>('shot');
    $('shot-hint').textContent = 'Getting your screen…';
    try {
      const r = await fetch(`/api/screen?token=${encodeURIComponent(token)}&t=${Date.now()}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'No screen');
      const url = URL.createObjectURL(await r.blob());
      if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      img.src = url; $<HTMLImageElement>('viewer-img').src = url;
    } catch (e) { img.removeAttribute('src'); $('shot-hint').textContent = (e as Error).message; }
  }
  $('shot-btn').addEventListener('click', () => void shot());
  $('shot-wrap').addEventListener('click', () => { if ($<HTMLImageElement>('shot').src) $('viewer').hidden = false; else void shot(); });
  $('viewer').addEventListener('click', () => { $('viewer').hidden = true; });
  $('open-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = $<HTMLInputElement>('open-url').value.trim();
    try { await call('/api/open', { body: { url: u } }); toast('Opened on your PC'); $<HTMLInputElement>('open-url').value = ''; } catch (err) { toast((err as Error).message); }
  });
  $('clip-get').addEventListener('click', async () => { try { const r = await call('/api/clipboard'); $<HTMLTextAreaElement>('clip').value = r.text; toast(r.text ? 'Got your PC clipboard' : "Your PC's clipboard is empty"); } catch (e) { toast((e as Error).message); } });
  $('clip-set').addEventListener('click', async () => { try { await call('/api/clipboard', { body: { text: $<HTMLTextAreaElement>('clip').value } }); toast('On your PC clipboard: paste with Ctrl+V'); } catch (e) { toast((e as Error).message); } });
  $('clip-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($<HTMLTextAreaElement>('clip').value); toast('Copied on this phone'); } catch { toast("This phone didn't allow copying"); } });
  $('lock').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('lock');
    if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'TAP AGAIN TO LOCK'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'LOCK MY PC'; }, 3000); return; }
    delete b.dataset.sure; b.textContent = 'LOCK MY PC';
    try { await call('/api/lock', { body: {} }); toast('Your PC is locked'); } catch (e) { toast((e as Error).message); }
  });
  $('push-test').addEventListener('click', async () => { try { await call('/api/push-test', { body: {} }); toast('Sent a test notification'); } catch (e) { toast((e as Error).message); } });

  // ---- files -------------------------------------------------------------------------------------------------------------
  async function loadFiles() {
    let r: { files: { path: string; name: string; folder: string; size: number; mtime: number }[]; folder: string };
    try { r = await call('/api/files'); } catch { return; }
    $('share-folder').textContent = `On your PC: ${r.folder}`;
    const row = (f: (typeof r.files)[number]) => {
      const li = el('li');
      const x = el('span', 'x', f.name, li); el('small', '', ` · ${size(f.size)} · ${ago(f.mtime)}`, x);
      const a = el('a', 'go', 'GET', li) as HTMLAnchorElement;
      a.href = `/api/file?path=${encodeURIComponent(f.path)}&token=${encodeURIComponent(token)}`;
      a.download = f.name;
      return li;
    };
    const to = r.files.filter((f) => f.folder !== 'From phone'), from = r.files.filter((f) => f.folder === 'From phone');
    $('to-phone').replaceChildren(...to.slice(0, 60).map(row));
    if (!to.length) el('li', 'empty', 'Ask Ava on your PC to "send this to my phone", or drop files into the Ava Share folder.', $('to-phone'));
    $('from-phone').replaceChildren(...from.slice(0, 60).map(row));
    if (!from.length) el('li', 'empty', 'Nothing sent yet.', $('from-phone'));
  }
  $('up').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    for (const f of files) {
      const li = el('li', '', undefined, $('uploads'));
      el('span', 'x', f.name, li);
      const bar = el('span', 'bar', undefined, li); const fill = el('i', '', undefined, bar);
      await new Promise<void>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api/upload?name=${encodeURIComponent(f.name)}`);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (p) => { if (p.lengthComputable) fill.style.width = `${(p.loaded / p.total) * 100}%`; };
        xhr.onload = () => { bar.remove(); el('span', 'tag', xhr.status === 200 ? 'ON YOUR PC' : 'FAILED', li); resolve(); };
        xhr.onerror = () => { bar.remove(); el('span', 'tag', 'FAILED', li); resolve(); };
        xhr.send(f);
      });
    }
    void loadFiles();
  });

  // ---- Pi storage (through the PC) ---------------------------------------------------------------------------------------
  let piPath = '';
  type PiItem = { name?: string; path: string; type: string; size: number; mtime: string | null };
  async function loadPi(q = '') {
    let r: { paired: boolean; path?: string; items?: PiItem[]; total?: number; name?: string; free?: number; totalBytes?: number; error?: string; search?: string };
    try { r = await call(`/api/vault?path=${encodeURIComponent(piPath)}${q ? `&q=${encodeURIComponent(q)}` : ''}`); } catch (e) { r = { paired: true, error: (e as Error).message }; }
    $('pi-card').hidden = !r.paired;
    if (!r.paired) return;
    if (r.name) $('pi-title').textContent = `ON MY PI · ${r.name.toUpperCase()}`;
    if (r.free !== undefined && r.totalBytes) $('pi-free').textContent = `${size(r.free)} free of ${size(r.totalBytes)}`;
    const crumbs = $('pi-crumbs');
    crumbs.replaceChildren();
    const go = (p: string, label: string) => { const b = el('button', '', label, crumbs) as HTMLButtonElement; b.type = 'button'; b.addEventListener('click', () => { piPath = p; $<HTMLInputElement>('pi-q').value = ''; void loadPi(); }); };
    go('', 'PI');
    let acc = '';
    for (const part of piPath.split('/').filter(Boolean)) { acc = acc ? `${acc}/${part}` : part; el('span', '', '/', crumbs); go(acc, part); }
    if (r.search) { el('span', '', ` · results for "${r.search}"`, crumbs); }
    const ul = $('pi-list');
    ul.replaceChildren();
    if (r.error) { el('li', 'empty', r.error, ul); return; }
    for (const it of r.items ?? []) {
      const name = it.name ?? it.path.split('/').pop() ?? it.path;
      const li = el('li', it.type === 'dir' ? 'dir' : '', undefined, ul);
      const x = el('span', 'x', r.search ? it.path : name, li);
      if (it.type !== 'dir') {
        el('small', '', ` · ${size(it.size)}${it.mtime ? ` · ${it.mtime.slice(0, 10)}` : ''}`, x);
        const a = el('a', 'go', 'GET', li) as HTMLAnchorElement;
        a.href = `/api/vault/file?path=${encodeURIComponent(it.path)}&token=${encodeURIComponent(token)}`;
        a.download = name;
      } else li.addEventListener('click', () => { piPath = it.path; $<HTMLInputElement>('pi-q').value = ''; void loadPi(); });
    }
    if (!(r.items ?? []).length) el('li', 'empty', r.search ? 'Nothing found.' : 'This folder is empty.', ul);
    if ((r.total ?? 0) > (r.items ?? []).length) el('li', 'empty', `…and ${(r.total ?? 0) - (r.items ?? []).length} more`, ul);
  }
  $('pi-search').addEventListener('submit', (e) => { e.preventDefault(); void loadPi($<HTMLInputElement>('pi-q').value.trim()); });
  $('pi-up').addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    const into = piPath;
    for (const f of files) {
      const li = el('li', '', undefined, $('pi-uploads'));
      el('span', 'x', f.name, li);
      const bar = el('span', 'bar', undefined, li); const fill = el('i', '', undefined, bar);
      await new Promise<void>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `/api/vault/upload?path=${encodeURIComponent(into)}&name=${encodeURIComponent(f.name)}`);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (p) => { if (p.lengthComputable) fill.style.width = `${(p.loaded / p.total) * 100}%`; };
        const done = (okay: boolean) => { bar.remove(); el('span', 'tag', okay ? 'ON THE PI' : 'FAILED', li); resolve(); };
        xhr.onload = () => { done(xhr.status === 200); if (xhr.status !== 200) { try { toast(JSON.parse(xhr.responseText).error); } catch { /* fine */ } } };
        xhr.onerror = () => done(false);
        xhr.send(f);
      });
    }
    void loadPi();
  });

  // ---- notifications ---------------------------------------------------------------------------------------------------
  const b64 = (s: string) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
  async function pushState() {
    const cta = $('notif-cta');
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !isSecureContext) { cta.hidden = true; return; }
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    const sub = await reg.pushManager.getSubscription();
    cta.hidden = Notification.permission === 'granted' && !!sub;
    if (sub && Notification.permission === 'granted') await call('/api/push', { body: { subscription: sub.toJSON() } }).catch(() => {});
  }
  $('notif-on').addEventListener('click', async () => {
    try {
      if ((await Notification.requestPermission()) !== 'granted') { toast('Notifications are blocked for this app in Android settings.'); return; }
      const reg = await navigator.serviceWorker.ready;
      const { key } = await call('/api/push-key');
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }));
      await call('/api/push', { body: { subscription: sub.toJSON() } });
      $('notif-cta').hidden = true;
      toast('Notifications are on');
    } catch (e) { toast(`Couldn't turn on notifications: ${(e as Error).message}`); }
  });

  // ---- start ---------------------------------------------------------------------------------------------------------------
  setInterval(() => { $('clock').textContent = time(new Date()); $('h-time').textContent = time(new Date()); }, 1000);
  $('clock').textContent = time(new Date()); $('h-time').textContent = time(new Date());

  async function start() {
    $('pair').hidden = true; $('app').hidden = false;
    try { const me = await call('/api/me'); $('pc').textContent = me.pc; } catch { return; }
    connect();
    await loadHome();
    setInterval(() => { if (!document.hidden) void loadHome(); }, 60_000);
    void pushState().catch(() => {});
    const t = /#(\w+)/.exec(location.hash)?.[1];
    if (t && ['home', 'ask', 'pc', 'files'].includes(t)) go(t);
  }

  const code = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (code) showPair(code);
  else if (!token) showPair();
  else void start();
})();

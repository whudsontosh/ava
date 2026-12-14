// The tray panel: Home (sign-in, quick ask, shortcuts, up next), Memory (reminders and facts) and Settings.
// Talks to the app only through window.ghost (src/shared/api.ts).
(() => {
  const g = window.ghost;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  type Settings = import('../shared/api').PanelSettings;
  type Update = import('../shared/api').UpdateState;
  type Auth = import('../shared/api').AuthStatus;

  let settings: Settings | null = null;
  let auth: Auth | null = null;

  // ---- tabs ----------------------------------------------------------------------------------------------------
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('.tabs button')];
  function showTab(name: string) {
    tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
    for (const p of ['home', 'memory', 'history', 'settings']) $(`page-${p}`).hidden = p !== name;
    if (name === 'memory') void loadMemory();
    if (name === 'history') void loadHistory();
    if (name === 'home') setTimeout(() => $<HTMLInputElement>('ask-text').focus(), 0);
  }
  tabs.forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab!)));
  $('close').addEventListener('click', () => g.hide());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') g.hide(); });

  // ---- account -------------------------------------------------------------------------------------------------
  async function loadAuth() {
    auth = await g.authStatus();
    const a = auth;
    const signedIn = a.claude.loggedIn;
    const method = a.claude.method && a.claude.method !== 'none' ? ` · ${a.claude.method.toUpperCase()}` : '';
    $('dot').className = 'dot ' + (a.ready ? 'ok' : 'warn');
    $('foot-left').textContent = a.ready ? (a.mode === 'apikey' ? 'READY · API KEY' : 'READY · CLAUDE') : 'NOT SIGNED IN';
    // Home: a sign-in card until there's an account.
    $('home-signin').hidden = a.ready;
    // Settings
    $('acct-claude').hidden = a.mode !== 'claude';
    $('acct-key').hidden = a.mode !== 'apikey';
    const st = $('acct-state');
    st.className = 'state' + (signedIn ? ' ok' : '');
    st.textContent = signedIn ? `SIGNED IN WITH CLAUDE${method}` : a.claude.error ? a.claude.error : 'NOT SIGNED IN';
    $('acct-signin').hidden = signedIn;
    $('acct-signout').hidden = !signedIn;
    const ks = $('key-state');
    ks.className = 'state' + (a.key.hasKey ? ' ok' : '');
    ks.textContent = a.key.hasKey ? (a.key.source === 'env' ? 'USING ANTHROPIC_API_KEY' : 'API KEY SAVED (ENCRYPTED)') : 'NO KEY YET';
    $('key-forget').hidden = a.key.source !== 'store';
  }

  async function signIn(btn: HTMLButtonElement, state: HTMLElement) {
    btn.disabled = true;
    $('acct-err').textContent = '';
    state.className = 'state wait';
    state.textContent = 'FINISH SIGNING IN IN YOUR BROWSER';
    const r = await g.signIn();
    btn.disabled = false;
    state.className = 'state';
    state.textContent = '';
    if (!r.ok) $('acct-err').textContent = r.error ?? '';
    await loadAuth();
  }
  $('home-signin-btn').addEventListener('click', () => signIn($<HTMLButtonElement>('home-signin-btn'), $('home-signin-state')));
  $('acct-signin').addEventListener('click', () => signIn($<HTMLButtonElement>('acct-signin'), $('acct-state')));
  $('acct-signout').addEventListener('click', async () => { await g.signOut(); await loadAuth(); });
  $('acct-to-key').addEventListener('click', async () => { await g.setAuthMode('apikey'); await loadAuth(); $('key-input').focus(); });
  $('acct-to-claude').addEventListener('click', async () => { await g.setAuthMode('claude'); await loadAuth(); });
  $<HTMLFormElement>('acct-key').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('key-input');
    const r = await g.setKey(input.value);
    input.value = '';
    $('acct-err').textContent = r.ok ? '' : r.error ?? 'Could not save the key.';
    await loadAuth();
  });
  $('key-forget').addEventListener('click', async () => { await g.clearKey(); await loadAuth(); });

  // ---- quick ask -----------------------------------------------------------------------------------------------
  $<HTMLFormElement>('ask').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('ask-text');
    if (!input.value.trim()) return;
    if (auth && !auth.ready) { $('home-signin').hidden = false; return; }
    g.quickAsk(input.value);
    input.value = '';
  });
  $('ask-area').addEventListener('click', () => g.askArea());

  // ---- memory --------------------------------------------------------------------------------------------------
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  function item(main: string, opts: { when?: string; rep?: string; id: string; desc?: string }) {
    const li = document.createElement('li');
    if (opts.when) { const w = document.createElement('span'); w.className = 'when'; w.textContent = opts.when; li.append(w); }
    const t = document.createElement('span'); t.className = 'what'; t.textContent = main;
    if (opts.rep) { const r = document.createElement('span'); r.className = 'rep'; r.textContent = ` · ${opts.rep}`; t.append(r); }
    if (opts.desc) { const d = document.createElement('span'); d.className = 'desc'; d.textContent = opts.desc; t.append(d); }
    const x = document.createElement('button'); x.textContent = '✕'; x.title = 'Forget'; x.setAttribute('aria-label', 'Forget');
    x.addEventListener('click', async () => { await g.forget(opts.id); await loadMemory(); });
    li.append(t, x);
    return li;
  }
  async function loadMemory() {
    const m = await g.memory();
    const label = (r: { text: string; task?: string }) => (r.task ? `⟳ ${r.text}` : r.text);
    $('mem-reminders').replaceChildren(...m.reminders.map((r) => item(label(r), { when: when(r.due), rep: r.repeat, id: r.id, desc: r.task })));
    $('mem-skills').replaceChildren(...m.skills.map((k) => item(k.name, { id: k.id, desc: k.description })));
    $('mem-skills-empty').hidden = m.skills.length > 0;
    $('mem-facts').replaceChildren(...m.facts.map((f) => item(f.text, { id: f.id })));
    $('mem-facts').classList.add('facts');
    $('mem-reminders-empty').hidden = m.reminders.length > 0;
    $('mem-facts-empty').hidden = m.facts.length > 0;
    // Home: the next three reminders.
    $('upnext').replaceChildren(...m.reminders.slice(0, 3).map((r) => item(label(r), { when: when(r.due), rep: r.repeat, id: r.id })));
    $('upnext-block').hidden = m.reminders.length === 0;
  }
  g.onMemory(() => void loadMemory());

  // ---- MCP connections ---------------------------------------------------------------------------------------
  function showMcp(list: import('../shared/api').McpServerInfo[]) {
    $('mcp').replaceChildren(...list.map((m) => {
      const li = document.createElement('li');
      const t = document.createElement('span'); t.className = 'what'; t.textContent = m.name;
      const w = document.createElement('span'); w.className = 'where'; w.textContent = m.where; t.append(w);
      const tog = document.createElement('label'); tog.className = 'tog';
      const box = document.createElement('input'); box.type = 'checkbox'; box.checked = m.enabled;
      box.addEventListener('change', async () => showMcp(await g.mcpEnable(m.name, box.checked)));
      tog.append(box, document.createElement('i'));
      li.append(t, tog);
      return li;
    }));
    $('mcp-empty').hidden = list.length > 0;
  }
  $('mcp-import').addEventListener('click', async () => {
    const r = await g.mcpImport();
    $('mcp-state').textContent = r.error ? r.error.toUpperCase() : r.added.length ? `ADDED ${r.added.join(', ').toUpperCase()}` : 'NOTHING NEW TO IMPORT';
    showMcp(await g.mcpList());
  });
  $('mcp-edit').addEventListener('click', () => g.mcpOpenFile());

  // ---- schedule, mind maps, calendar links ---------------------------------------------------------------------
  $('open-schedule').addEventListener('click', () => g.showSchedule());
  $('check-email').addEventListener('click', () => g.checkEmail());
  $('open-home').addEventListener('click', () => g.openHome());
  async function loadWorkflows() {
    const list = await g.workflows();
    $('wf').replaceChildren(...list.map((w) => {
      const li = document.createElement('li');
      const t = document.createElement('span'); t.className = 'what';
      const b = document.createElement('b'); b.textContent = w.name;
      const sm = document.createElement('small'); sm.textContent = w.description || w.steps.join(' · '); sm.title = w.steps.join('\n');
      t.append(b, sm);
      const run = document.createElement('button'); run.className = 'run'; run.textContent = 'RUN';
      run.addEventListener('click', () => g.runWorkflow(w.id));
      const x = document.createElement('button'); x.textContent = '✕'; x.title = 'Delete this workflow';
      x.addEventListener('click', async () => {
        if (x.dataset.sure) { await g.deleteWorkflow(w.id); void loadWorkflows(); return; }
        x.dataset.sure = '1'; x.textContent = 'DELETE?'; setTimeout(() => { delete x.dataset.sure; x.textContent = '✕'; }, 3000);
      });
      li.append(t, run, x);
      return li;
    }));
    $('wf-empty').hidden = list.length > 0;
  }
  g.onWorkflows(() => void loadWorkflows());
  document.getElementById('wf-open')?.addEventListener('click', () => g.openMods());
  void loadWorkflows();
  $('selftest-btn').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('selftest-btn'), ul = $('selftest');
    btn.disabled = true; btn.textContent = 'CHECKING…'; ul.hidden = false; ul.replaceChildren();
    const items: import('../shared/api').SelfTestItem[] = await g.selfTest().catch((e) => [{ name: 'Self-test', ok: false, detail: String(e) }]);
    // The microphone can only be seen from a page.
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const mics = devs.filter((d) => d.kind === 'audioinput').length;
      items.push({ name: 'Microphone', ok: mics > 0, detail: mics ? `${mics} microphone(s) found.` : 'No microphone found: plug one in or check Windows sound settings.' });
    } catch { items.push({ name: 'Microphone', ok: null, detail: 'Could not check.' }); }
    ul.replaceChildren(...items.map((it) => {
      const li = document.createElement('li'); li.className = it.ok === true ? 'ok' : it.ok === false ? 'bad' : 'info';
      const m = document.createElement('span'); m.className = 'mark'; m.textContent = it.ok === true ? '✓' : it.ok === false ? '✗' : '–';
      const b = document.createElement('b'); b.textContent = it.name;
      const sm = document.createElement('small'); sm.textContent = it.detail;
      li.append(m, b, sm);
      return li;
    }));
    btn.disabled = false; btn.textContent = 'RUN AGAIN';
  });
  $('open-maps').addEventListener('click', () => g.openMindmaps());
  $('open-projects').addEventListener('click', () => g.openProjects());
  $('open-workspace').addEventListener('click', () => g.openWorkspace());
  function showCals(list: import('../shared/api').CalendarInfo[]) {
    $('cals').replaceChildren(...list.map((c) => {
      const li = document.createElement('li');
      li.style.setProperty('--c', `var(--tone-${c.color})`);
      const t = document.createElement('span'); t.className = 'what'; t.textContent = c.name;
      const x = document.createElement('button'); x.textContent = '✕'; x.title = 'Remove'; x.setAttribute('aria-label', `Remove ${c.name}`);
      x.addEventListener('click', async () => showCals(await g.removeCalendar(c.id)));
      li.append(t, x);
      return li;
    }));
  }
  $('cal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $<HTMLInputElement>('cal-url'), name = $<HTMLInputElement>('cal-name');
    if (!url.value.trim()) return;
    $('cal-state').textContent = 'CHECKING THE LINK…';
    const r = await g.addCalendar(name.value, url.value);
    $('cal-state').textContent = r.ok ? 'CALENDAR ADDED' : (r.error ?? 'COULD NOT ADD IT').toUpperCase();
    if (r.ok) { url.value = ''; name.value = ''; showCals(await g.calendars()); }
  });
  $('cal-help').addEventListener('click', () => {
    $('cal-state').textContent = 'GOOGLE: SETTINGS › YOUR CALENDAR › "SECRET ADDRESS IN ICAL FORMAT". OUTLOOK: SETTINGS › CALENDAR › SHARED CALENDARS › PUBLISH › ICS. ICLOUD: SHARE CALENDAR › PUBLIC CALENDAR.';
  });

  // ---- history -------------------------------------------------------------------------------------------------
  async function loadHistory() {
    const list = await g.history();
    $('hist').replaceChildren(...list.map((h) => {
      const li = document.createElement('li');
      const w = document.createElement('span'); w.className = 'h-when'; w.textContent = when(h.at);
      const q = document.createElement('div'); q.className = 'h-q'; q.textContent = `› ${h.q}`;
      const a = document.createElement('div'); a.className = 'h-a'; a.textContent = h.a || (h.visuals ? `(${h.visuals} visual${h.visuals > 1 ? 's' : ''})` : '');
      const copy = document.createElement('button'); copy.className = 'btn h-copy'; copy.textContent = 'COPY';
      copy.addEventListener('click', (e) => { e.stopPropagation(); void navigator.clipboard.writeText(h.a); copy.textContent = 'COPIED'; setTimeout(() => (copy.textContent = 'COPY'), 1200); });
      li.append(w, q, a, copy);
      li.addEventListener('click', () => li.classList.toggle('open'));
      return li;
    }));
    $('hist-empty').hidden = list.length > 0;
  }
  $('hist-clear').addEventListener('click', async () => { await g.clearHistory(); await loadHistory(); });
  g.onHistory(() => { if (!$('page-history').hidden) void loadHistory(); });

  // ---- settings ------------------------------------------------------------------------------------------------
  const toggles = [...document.querySelectorAll<HTMLInputElement>('input[data-set]')];
  const selects = [...document.querySelectorAll<HTMLSelectElement>('select[data-set]')];
  const speedBtns = [...document.querySelectorAll<HTMLButtonElement>('#speed button')];
  const compBtns = [...document.querySelectorAll<HTMLButtonElement>('#companion button')];
  function showSettings(s: Settings) {
    settings = s;
    for (const t of toggles) {
      const v = s[t.dataset.set as keyof Settings];
      if (t.type === 'checkbox') t.checked = !!v;
      else if (document.activeElement !== t) t.value = String(v ?? '');
    }
    for (const sel of selects) if (document.activeElement !== sel) sel.value = String(s[sel.dataset.set as keyof Settings] ?? '');
    showShortcuts(s);
    speedBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === s.speed)));
    compBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === s.companion)));
    $('key-talk').hidden = !s.holdToTalk;
    $('wake-row').hidden = !s.wakeWord;
    void loadVoice();
    ($('voice').parentElement as HTMLElement).hidden = !s.speak;
    const sel = $<HTMLSelectElement>('voice');
    if (sel.value !== s.voice) sel.value = s.voice;
  }
  for (const t of toggles) t.addEventListener('change', async () => showSettings(await g.set(t.dataset.set as keyof Settings, (t.type === 'checkbox' ? t.checked : t.value) as never)));
  for (const sel of selects) sel.addEventListener('change', async () => showSettings(await g.set(sel.dataset.set as keyof Settings, (sel.dataset.str !== undefined ? sel.value : Number(sel.value)) as never)));

  // ---- shortcuts: click one, press the new keys (Esc cancels, Backspace removes it) --------------------------------
  const SC_LABELS: [import('../shared/api').ShortcutName, string][] = [
    ['panel', 'Open this panel'], ['area', 'Ask about an area'], ['clipboard', 'Clipboard actions'], ['note', 'Quick note'], ['overlay', 'Hide / show cards'],
  ];
  const pretty = (a: string) => a ? a.replace(/Control/g, 'Ctrl').replace(/Super/g, 'Win').split('+').join(' + ') : '—';
  const kbd = (a: string) => a ? a.replace(/Control/g, 'Ctrl').replace(/Super/g, 'Win').split('+').map((k) => `<kbd>${k.replace(/[<>&]/g, '')}</kbd>`).join('+') : '<em>off</em>';
  let recording: string | null = null;
  function showShortcuts(s: Settings) {
    document.querySelectorAll<HTMLElement>('#keys [data-key]').forEach((li) => {
      const a = s.shortcuts?.[li.dataset.key as keyof Settings['shortcuts']] ?? '';
      li.hidden = !a;
      (li.firstElementChild as HTMLElement).innerHTML = kbd(a);
    });
    if (recording) return;
    $('shortcuts').replaceChildren(...SC_LABELS.map(([name, label]) => {
      const li = document.createElement('li');
      const w = document.createElement('span'); w.className = 'what'; w.textContent = label;
      const k = document.createElement('button'); k.className = 'key'; k.textContent = pretty(s.shortcuts?.[name] ?? ''); k.title = 'Click, then press the new shortcut';
      const x = document.createElement('button'); x.className = 'clear'; x.textContent = '✕'; x.title = 'Turn this shortcut off';
      x.addEventListener('click', () => void change(name, ''));
      k.addEventListener('click', () => {
        recording = name; k.classList.add('rec'); k.textContent = 'PRESS KEYS…';
        const onKey = (e: KeyboardEvent) => {
          e.preventDefault(); e.stopPropagation();
          if (e.key === 'Escape') return done(null);
          if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
          const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean) as string[];
          const code = e.code;
          const key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^F\d{1,2}$/.test(code) ? code
            : ({ Space: 'Space', Tab: 'Tab', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete', Minus: 'Minus', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Backquote: '`' } as Record<string, string>)[code];
          if (!key) return;
          if (!mods.length && !/^F\d/.test(key)) { $('sc-state').textContent = 'HOLD CTRL, ALT, SHIFT OR WIN WITH THE KEY'; return; }
          done([...mods, key].join('+'));
        };
        const done = (accel: string | null) => {
          window.removeEventListener('keydown', onKey, true);
          recording = null;
          if (accel === null) { showShortcuts(settings!); return; }
          void change(name, accel);
        };
        window.addEventListener('keydown', onKey, true);
      });
      li.append(w, k, x);
      return li;
    }));
  }
  async function change(name: import('../shared/api').ShortcutName, accel: string) {
    const r = await g.setShortcut(name, accel);
    $('sc-state').textContent = r.ok ? (accel ? `SET: ${pretty(accel).toUpperCase()}` : 'TURNED OFF') : (r.error ?? 'COULD NOT SET IT').toUpperCase();
    showSettings(r.settings);
  }
  speedBtns.forEach((b) => b.addEventListener('click', async () => showSettings(await g.set('speed', b.dataset.v as Settings['speed']))));
  compBtns.forEach((b) => b.addEventListener('click', async () => showSettings(await g.set('companion', b.dataset.v as Settings['companion']))));

  // Voices: the Windows voices installed on this PC.
  function fillVoices() {
    const sel = $<HTMLSelectElement>('voice');
    const voices = speechSynthesis.getVoices();
    const opts = [new Option('Default voice', '')].concat(voices.map((v) => new Option(`${v.name}${v.lang ? ' · ' + v.lang : ''}`, v.name)));
    sel.replaceChildren(...opts);
    if (settings) sel.value = settings.voice;
  }
  speechSynthesis.addEventListener('voiceschanged', fillVoices);
  fillVoices();
  $<HTMLSelectElement>('voice').addEventListener('change', async (e) => showSettings(await g.set('voice', (e.target as HTMLSelectElement).value)));
  $('voice-test').addEventListener('click', () => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance("Ava online. Ask me anything.");
    const v = speechSynthesis.getVoices().find((x) => x.name === $<HTMLSelectElement>('voice').value);
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  });
  // Wake word and Gemini Live.
  async function loadVoice() {
    const v = await g.voiceState();
    $('wake-tog').hidden = !v.wakeAvailable;
    const ws = $('wake-state');
    ws.textContent = settings?.wakeWord ? v.wake.toUpperCase() : '';
    ws.className = 'state' + (/^Listening/.test(v.wake) ? ' ok' : '');
    const gs = $('gemini-state');
    gs.className = 'state' + (v.gemini !== 'none' ? ' ok' : '');
    gs.textContent = v.gemini === 'env' ? 'GEMINI KEY FROM GEMINI_API_KEY'
      : v.gemini === 'store' ? `GEMINI KEY SAVED (ENCRYPTED)${v.lastModel && !v.lastError ? ' · LAST: ' + v.lastModel.toUpperCase() : ''}`
      : 'NO GEMINI KEY: WINDOWS SPEECH HEARS YOU';
    $('gemini-forget').hidden = v.gemini !== 'store';
    $('gemini-input').hidden = v.gemini !== 'none';
    $('gemini-save').hidden = v.gemini !== 'none';
    $('gemini-test').hidden = v.gemini === 'none';
    $('gemini-err').textContent = v.lastError ? `Last time: ${v.lastError}` : '';
  }
  $<HTMLFormElement>('gemini-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('gemini-input');
    if (!input.value.trim()) return;
    const r = await g.setGeminiKey(input.value);
    input.value = '';
    await loadVoice();
    $('gemini-err').textContent = r.ok ? '' : (r.error ?? "Couldn't save the key.");
  });
  $('gemini-forget').addEventListener('click', async () => { await g.clearGeminiKey(); await loadVoice(); });
  $('gemini-test').addEventListener('click', async () => {
    const st = $('gemini-state');
    st.className = 'state wait'; st.textContent = 'CONNECTING TO GEMINI LIVE';
    const r = await g.testGemini();
    await loadVoice();
    if (r.ok) { st.className = 'state ok'; st.textContent = `GEMINI LIVE WORKS (${(r.model ?? '').toUpperCase()})`; }
    else $('gemini-err').textContent = r.error ?? 'Gemini Live did not answer.';
  });
  $('talk-now').addEventListener('click', () => g.talkNow());
  g.onVoice(() => void loadVoice());
  $('quit').addEventListener('click', () => g.quit());

  // ---- updates -------------------------------------------------------------------------------------------------
  function showUpdate(u: Update) {
    const badge = $<HTMLButtonElement>('update-badge');
    badge.hidden = !['downloading', 'ready'].includes(u.status);
    badge.classList.toggle('dl', u.status === 'downloading');
    const restart = u.manual ? 'DOWNLOAD UPDATE' : 'RESTART TO UPDATE';
    badge.textContent = u.status === 'ready' ? `${restart} · V${u.version}` : `UPDATING ${u.percent ?? 0}%`;
    const st = $('upd-state'), btn = $<HTMLButtonElement>('upd-btn');
    st.textContent = {
      idle: '', checking: 'CHECKING…', available: `V${u.version} FOUND`, downloading: `DOWNLOADING ${u.percent ?? 0}%`,
      ready: u.manual ? `V${u.version} OUT` : `V${u.version} READY`, none: 'UP TO DATE', error: 'UPDATE CHECK FAILED', disabled: 'UPDATES OFF IN THIS BUILD',
    }[u.status];
    st.title = u.message ?? '';
    btn.textContent = u.status === 'ready' ? restart : 'CHECK FOR UPDATES';
    btn.disabled = u.status === 'disabled' || u.status === 'checking' || u.status === 'downloading';
  }
  $('update-badge').addEventListener('click', () => g.installUpdate());
  $('upd-btn').addEventListener('click', async () => {
    const u = await g.updateState();
    if (u.status === 'ready') void g.installUpdate(); else void g.checkUpdates();
  });
  g.onUpdate(showUpdate);

  // ---- phone ------------------------------------------------------------------------------------------------------
  let qrTimer = 0;
  function showPhone(p: import('../shared/api').PhoneState) {
    $<HTMLInputElement>('ph-on').checked = p.on;
    $<HTMLInputElement>('ph-notify').checked = p.notify;
    const ts = p.tailscale;
    const cf = p.via === 'cloudflare', fn = p.via === 'funnel';
    $('ph-via').hidden = !p.on;
    $('ph-fn').hidden = !p.on || !fn;
    const f1 = ts.installed && ts.running, f2 = f1 && !!ts.funnel;
    $('ph-f1').classList.toggle('done', f1);
    $('ph-f2').classList.toggle('done', f2);
    $('ph-f2').setAttribute('aria-disabled', String(!f1));
    $('ph-f3').setAttribute('aria-disabled', String(!f2 || !p.up));
    document.querySelectorAll<HTMLButtonElement>('#ph-via button').forEach((b) => { const on = b.dataset.via === p.via; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    $('ph-cf').hidden = !p.on || !cf;
    $('ph-steps').hidden = !p.on || cf || fn;
    $('ph-cf-svc').textContent = `http://localhost:${p.port}`;
    const t = p.tunnel;
    $('ph-cf-forget').hidden = !t.hasToken;
    $<HTMLInputElement>('ph-cf-token').placeholder = t.hasToken ? `Token saved${t.tunnelId ? ` (tunnel ${t.tunnelId.slice(0, 8)}…)` : ''}. Paste a new one to replace it.` : 'Tunnel token (eyJ…)';
    const urlIn = $<HTMLInputElement>('ph-cf-url');
    if (document.activeElement !== urlIn && !urlIn.value) urlIn.value = t.url.replace('https://', '');
    $('ph-c1').classList.toggle('done', t.hasToken);
    $('ph-c2').classList.toggle('done', !!t.check?.ok);
    $('ph-c3').classList.toggle('done', t.status === 'connected' && !!t.url);
    $('ph-c4').setAttribute('aria-disabled', String(t.status !== 'connected' || !t.url || !p.up));
    $('ph-more').hidden = !p.on || !p.devices.length;
    const s1 = ts.installed && ts.running, s2 = s1 && ts.serving;
    $('ph-s1').classList.toggle('done', s1);
    $('ph-s2').classList.toggle('done', s2);
    $('ph-s2').setAttribute('aria-disabled', String(!s1));
    $('ph-s3').setAttribute('aria-disabled', String(!s2 || !p.up));
    const st = $('ph-state');
    st.className = 'state';
    if (!p.on) st.textContent = '';
    else if (cf && p.up) {
      const ok = t.status === 'connected';
      st.className = ok && t.check?.ok ? 'state ok' : t.status === 'starting' ? 'state wait' : 'state';
      st.textContent = (ok && t.check ? t.check.message : t.message || (ok ? 'TUNNEL CONNECTED' : 'NOT CONNECTED')).toUpperCase();
    }
    else if (fn && p.up) {
      st.className = f2 ? 'state ok' : 'state';
      st.textContent = (f2 ? `${ts.url.replace('https://', '')} · PUBLIC` : !f1 ? ts.message || 'TAILSCALE IS NOT RUNNING' : 'TAILSCALE IS ON. NEXT, TURN ON THE PUBLIC ADDRESS.').toUpperCase();
    }
    else if (!p.up) st.textContent = `AVA COULD NOT START ITS PHONE SERVER ON PORT ${p.port}. ANOTHER APP MAY BE USING IT.`;
    else if (!s1) st.textContent = (ts.message || 'TAILSCALE IS NOT RUNNING').toUpperCase();
    else if (!s2) st.textContent = 'TAILSCALE IS ON. NEXT, SET UP THE ADDRESS.';
    else { st.className = 'state ok'; st.textContent = ts.url.replace('https://', '').toUpperCase(); }
    $('ph-devices').replaceChildren(...(p.on ? p.devices : []).map((d) => {
      const li = document.createElement('li');
      if (d.connected) li.className = 'live';
      const t = document.createElement('span'); t.className = 'what'; t.textContent = d.name;
      const sm = document.createElement('small');
      sm.textContent = `${d.connected ? 'Connected now' : d.lastSeen ? `Last seen ${new Date(d.lastSeen).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Paired'}${d.push ? ' · notifications on' : ''}`;
      t.append(sm);
      const x = document.createElement('button'); x.textContent = '✕'; x.title = 'Unpair'; x.setAttribute('aria-label', `Unpair ${d.name}`);
      x.addEventListener('click', async () => showPhone(await g.phoneRemove(d.id)));
      li.append(t, x);
      return li;
    }));
  }
  const loadPhone = async () => showPhone(await g.phone());

  // ---- Study mode ----
  type SV = import('../shared/api').StudyView;
  let study: SV | null = null;
  let sched: SV['settings']['schedule'] = [];
  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  const mins = (ms: number) => { const m = Math.max(0, Math.ceil(ms / 60_000)); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`; };
  const at = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  function drawSched() {
    $('study-sched').replaceChildren(...sched.map((x, i) => {
      const li = document.createElement('li');
      const days = document.createElement('span'); days.className = 'days';
      DAYS.forEach((d, n) => {
        const b = document.createElement('button'); b.textContent = d; b.className = x.days.includes(n) ? 'on' : '';
        b.addEventListener('click', () => { x.days = x.days.includes(n) ? x.days.filter((y) => y !== n) : [...x.days, n].sort(); drawSched(); });
        days.append(b);
      });
      const mk = (v: string, set: (s: string) => void) => { const inp = document.createElement('input'); inp.type = 'time'; inp.value = v; inp.addEventListener('change', () => set(inp.value)); return inp; };
      const x2 = document.createElement('button'); x2.textContent = '✕'; x2.title = 'Remove'; x2.addEventListener('click', () => { sched.splice(i, 1); drawSched(); });
      li.append(days, mk(x.start, (v) => { x.start = v; }), document.createTextNode('to'), mk(x.end, (v) => { x.end = v; }), x2);
      return li;
    }));
    if (!sched.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'No times yet: study mode starts by itself at the times you add.'; $('study-sched').append(li); }
  }
  function showStudy(s: SV & { error?: string }, fillForm = false) {
    study = s;
    const st = s.settings;
    $('study-off').hidden = s.active; $('study-on').hidden = !s.active;
    $('study-delay-label').textContent = st.delayMin ? `${st.delayMin} minute${st.delayMin === 1 ? '' : 's'}` : 'no wait';
    $('study-pom-label').textContent = `(${st.pomodoro.work} min study, ${st.pomodoro.brk} min break)`;
    $<HTMLInputElement>('study-pom').checked = st.pomodoro.on;
    if (s.session) {
      const end = Math.min(s.session.end, s.session.endAt ?? Infinity);
      $('study-left').textContent = mins(end - Date.now());
      $('study-phase').textContent = s.session.endAt ? `UNLOCKS AT ${at(s.session.endAt)}` : s.phase === 'break' ? `BREAK · BACK AT ${at(s.phaseEnds!)}` : s.session.pomodoro ? `STUDYING · BREAK AT ${at(s.phaseEnds!)}` : `LEFT · UNTIL ${at(end)}`;
      $('study-stop').hidden = !!s.session.endAt; $('study-cancel').hidden = !s.session.endAt;
    }
    const max = Math.max(60, ...s.stats.week.map((d) => d.minutes));
    $('study-week').replaceChildren(...s.stats.week.map((d) => {
      const c = document.createElement('div'); c.title = `${d.day}: ${d.minutes} min studied, ${d.attempts} blocked tries`;
      const bar = document.createElement('i'); bar.style.height = `${Math.round((d.minutes / max) * 100)}%`;
      const l = document.createElement('span'); l.textContent = DAYS[new Date(`${d.day}T12:00`).getDay()];
      c.append(bar, l); return c;
    }));
    const st2 = $('study-state');
    st2.className = s.error ? 'state' : 'state ok';
    st2.textContent = (s.error ?? `TODAY ${s.stats.today.minutes} MIN · ${s.stats.today.attempts} BLOCKED TRIES · WEEK ${s.stats.week.reduce((a, d) => a + d.minutes, 0)} MIN${s.nextScheduled && !s.active ? ` · NEXT ${new Date(s.nextScheduled).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }).toUpperCase()}` : ''}`).toUpperCase();
    if (fillForm) {
      $<HTMLTextAreaElement>('study-sites').value = st.sites.join('\n');
      $<HTMLTextAreaElement>('study-apps').value = st.apps.join('\n');
      $<HTMLInputElement>('study-work').value = String(st.pomodoro.work);
      $<HTMLInputElement>('study-brk').value = String(st.pomodoro.brk);
      $<HTMLInputElement>('study-delay').value = String(st.delayMin);
      $<HTMLInputElement>('study-mute').checked = st.mute;
      $('study-android').textContent = st.android.length ? `Blocked on the phone and tablet: ${st.android.map((a) => a.label).join(', ')} (change them in the Ava app's Study tab).` : 'Phone and tablet apps are picked in the Ava app\'s Study tab.';
      sched = st.schedule.map((x) => ({ ...x, days: [...x.days] }));
      drawSched();
    }
  }
  const loadStudy = async (fill = false) => showStudy(await g.study(), fill);
  document.querySelectorAll<HTMLButtonElement>('[data-study]').forEach((b) => b.addEventListener('click', async () => showStudy(await g.studyStart(Number(b.dataset.study), $<HTMLInputElement>('study-pom').checked))));
  $('study-more').addEventListener('click', async () => { if (study?.session) showStudy(await g.studyStart(Math.ceil((Math.min(study.session.end, study.session.endAt ?? Infinity) - Date.now()) / 60_000) + 30)); });
  $('study-stop').addEventListener('click', async () => showStudy(await g.studyStop()));
  $('study-cancel').addEventListener('click', async () => showStudy(await g.studyCancelStop()));
  $('study-pom').addEventListener('change', async () => showStudy(await g.studySettings({ pomodoro: { ...study!.settings.pomodoro, on: $<HTMLInputElement>('study-pom').checked } })));
  $('study-sched-add').addEventListener('click', () => { sched.push({ id: Math.random().toString(36).slice(2, 10), days: [1, 2, 3, 4], start: '19:00', end: '21:00', on: true }); drawSched(); });
  $('study-running').addEventListener('focus', async () => {
    const sel = $<HTMLSelectElement>('study-running');
    if (sel.options.length > 1) return;
    for (const a of await g.studyApps()) { const o = document.createElement('option'); o.value = a; o.textContent = a; sel.append(o); }
  });
  $('study-running').addEventListener('change', () => {
    const sel = $<HTMLSelectElement>('study-running'); const ta = $<HTMLTextAreaElement>('study-apps');
    if (sel.value && !ta.value.split('\n').includes(sel.value)) ta.value = (ta.value.trim() ? `${ta.value.trim()}\n` : '') + sel.value;
    sel.value = '';
  });
  $('study-save').addEventListener('click', async () => {
    const lines = (id: string) => $<HTMLTextAreaElement>(id).value.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
    const r = await g.studySettings({
      sites: lines('study-sites'), apps: lines('study-apps'), delayMin: Number($<HTMLInputElement>('study-delay').value),
      pomodoro: { on: $<HTMLInputElement>('study-pom').checked, work: Number($<HTMLInputElement>('study-work').value), brk: Number($<HTMLInputElement>('study-brk').value) },
      mute: $<HTMLInputElement>('study-mute').checked, schedule: sched,
    });
    showStudy(r, true);
    if (!r.error) { $('study-state').textContent = 'SAVED'; }
  });
  g.onStudy(() => void loadStudy());
  setInterval(() => { if (study?.active) showStudy(study); }, 20_000);

  // ---- Storage (Pi) ----
  type VS = import('../shared/api').VaultState;
  const gb = (n?: number) => (n === undefined ? '' : n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : `${(n / 1e9).toFixed(1)} GB`);
  function showVault(v: VS & { error?: string }) {
    $('vault-setup').hidden = v.paired;
    $('vault-on').hidden = !v.paired;
    const st = $('vault-state');
    if (v.error) { st.className = 'state'; st.textContent = v.error.toUpperCase(); return; }
    if (!v.paired) { st.className = 'state'; st.textContent = ''; return; }
    $('vault-name').textContent = (v.name || 'Pi').toUpperCase();
    $('vault-where').textContent = `${v.address}${v.root ? ` · ${v.root}` : ''}`;
    const used = v.total && v.free !== undefined ? 1 - v.free / v.total : 0;
    ($('vault-meter').querySelector('i') as HTMLElement).style.width = `${Math.round(used * 100)}%`;
    $('vault-meter').classList.toggle('full', used > 0.9);
    st.className = v.online ? 'state ok' : 'state';
    st.textContent = (v.online ? `ONLINE · ${gb(v.free)} FREE OF ${gb(v.total)} · ${v.indexed ?? 0} FILES${v.pdf === false ? ' · PDF READING OFF (sudo apt install poppler-utils)' : ''}` : v.message).toUpperCase();
  }
  const loadVault = async (fresh = false) => showVault(await g.vault(fresh));
  $('vault-copy').addEventListener('click', () => { void navigator.clipboard.writeText($('vault-cmd').textContent ?? ''); $('vault-copy').textContent = 'COPIED'; setTimeout(() => { $('vault-copy').textContent = 'COPY'; }, 1500); });
  $('vault-pair').addEventListener('click', async () => {
    const st = $('vault-state'); st.className = 'state wait'; st.textContent = 'PAIRING WITH THE PI';
    const r = await g.vaultPair($<HTMLInputElement>('vault-addr').value, $<HTMLInputElement>('vault-code').value);
    if (!r.error) { $<HTMLInputElement>('vault-code').value = ''; }
    showVault(r);
  });
  $('vault-test').addEventListener('click', async () => { const st = $('vault-state'); st.className = 'state wait'; st.textContent = 'CHECKING'; await loadVault(true); });
  $('vault-open').addEventListener('click', () => g.vaultOpenFolder());
  const vf = $('vault-forget');
  vf.addEventListener('click', async () => {
    if (vf.textContent !== 'SURE?') { vf.textContent = 'SURE?'; setTimeout(() => { vf.textContent = 'FORGET'; }, 3000); return; }
    vf.textContent = 'FORGET';
    showVault(await g.vaultForget());
  });
  $<HTMLInputElement>('ph-on').addEventListener('change', async (e) => {
    const on = (e.target as HTMLInputElement).checked;
    if (!on) { $('ph-qr').hidden = true; }
    showPhone(await g.phoneSet('on', on));
  });
  $<HTMLInputElement>('ph-notify').addEventListener('change', async (e) => showPhone(await g.phoneSet('notify', (e.target as HTMLInputElement).checked)));
  $('ph-get').addEventListener('click', () => window.open('https://tailscale.com/download/windows'));
  document.querySelectorAll<HTMLButtonElement>('#ph-via button').forEach((b) => b.addEventListener('click', async () => showPhone(await g.phoneSet('via', b.dataset.via as 'cloudflare' | 'tailscale' | 'funnel'))));
  $('ph-cf-open').addEventListener('click', () => window.open('https://dash.cloudflare.com/'));
  $('ph-cf-save').addEventListener('click', async () => {
    const tok = $<HTMLInputElement>('ph-cf-token'), url = $<HTMLInputElement>('ph-cf-url');
    const st = $('ph-state'); st.className = 'state wait'; st.textContent = 'CONNECTING TO CLOUDFLARE';
    const r = await g.phoneTunnel(tok.value.trim() || null, url.value.trim() || null);
    tok.value = '';
    showPhone(r);
    if (r.error) { st.className = 'state'; st.textContent = r.error.toUpperCase(); return; }
    // Give the tunnel a moment, then check the address end to end.
    setTimeout(async () => showPhone(await g.phoneCheck()), 4000);
  });
  $('ph-cf-check').addEventListener('click', async () => { const st = $('ph-state'); st.className = 'state wait'; st.textContent = 'CHECKING THE ADDRESS'; showPhone(await g.phoneCheck()); });
  $('ph-cf-forget').addEventListener('click', async () => showPhone(await g.phoneTunnelForget()));
  $('ph-pair-cf').addEventListener('click', () => $('ph-pair').click());
  $('ph-pair-fn').addEventListener('click', () => $('ph-pair').click());
  document.querySelectorAll('.ph-app').forEach((b) => b.addEventListener('click', () => window.open('https://github.com/whudsontosh/ava-android/releases/latest')));
  $('ph-fn-get').addEventListener('click', () => window.open('https://tailscale.com/download/windows'));
  $('ph-fn-on').addEventListener('click', async () => {
    const st = $('ph-state'); st.className = 'state wait'; st.textContent = 'TURNING ON THE PUBLIC ADDRESS';
    const r = await g.phoneFunnel();
    showPhone(r);
    if (!r.tailscale.funnel && r.tailscale.loginUrl) {
      st.className = 'state'; st.textContent = 'TAILSCALE NEEDS FUNNEL ALLOWED FOR YOUR ACCOUNT. A PAGE OPENED: ALLOW IT, THEN PRESS THE BUTTON AGAIN.';
      window.open(r.tailscale.loginUrl);
    } else if (!r.tailscale.funnel) { st.className = 'state'; st.textContent = (r.output || r.tailscale.message || 'TAILSCALE DID NOT TURN IT ON.').slice(0, 300).toUpperCase(); }
  });
  $('ph-serve').addEventListener('click', async () => {
    const st = $('ph-state'); st.className = 'state wait'; st.textContent = 'SETTING UP THE ADDRESS';
    const r = await g.phoneServe();
    showPhone(r);
    if (!r.tailscale.serving && r.tailscale.loginUrl) {
      st.className = 'state'; st.textContent = 'TAILSCALE NEEDS HTTPS TURNED ON FOR YOUR NETWORK. A PAGE OPENED: ENABLE IT, THEN PRESS SET UP ADDRESS AGAIN.';
      window.open(r.tailscale.loginUrl);
    } else if (!r.tailscale.serving) { st.className = 'state'; st.textContent = (r.output || r.tailscale.message || 'TAILSCALE DID NOT SET IT UP.').slice(0, 300).toUpperCase(); }
  });
  $('ph-pair').addEventListener('click', async () => {
    const r = await g.phonePair();
    if ('error' in r) { $('ph-state').className = 'state'; $('ph-state').textContent = r.error.toUpperCase(); return; }
    $<HTMLImageElement>('ph-qr-img').src = r.qr;
    $('ph-qr-note').textContent = 'Scan with your phone camera. This code works once, for 10 minutes.';
    $('ph-qr').hidden = false;
    clearTimeout(qrTimer);
    qrTimer = window.setTimeout(() => { $('ph-qr').hidden = true; }, r.until - Date.now());
  });
  $('ph-test').addEventListener('click', async () => { await g.phoneTest(); $('ph-state').textContent = 'TEST SENT. IT SHOULD ARRIVE IN A FEW SECONDS.'; });
  $('ph-folder').addEventListener('click', () => g.phoneFolder());
  g.onPhone(async () => {
    const p = await g.phone();
    // A new phone just paired: the code is used up.
    if (p.devices.length > $('ph-devices').childElementCount) $('ph-qr').hidden = true;
    showPhone(p);
  });

  // ---- startup / each open --------------------------------------------------------------------------------------
  async function refresh() {
    const [info, s, u] = await Promise.all([g.info(), g.settings(), g.updateState()]);
    $('ver').textContent = `V${info.version}`;
    if (!info.tapAvailable) document.querySelector('#keys li')!.firstElementChild!.innerHTML = '<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd>';
    showSettings(s);
    showUpdate(u);
    showMcp(await g.mcpList());
    showCals(await g.calendars());
    await Promise.all([loadAuth(), loadMemory(), loadPhone(), loadVault(), loadStudy(true)]);
  }
  g.onShown(() => {
    const shell = $('shell');
    shell.classList.remove('intro');
    void shell.offsetWidth;
    shell.classList.add('intro');
    void refresh();
    if (!$('page-home').hidden) setTimeout(() => $<HTMLInputElement>('ask-text').focus(), 0);
  });
  g.onAuth(() => void loadAuth());
  // The rain, smoke and flicker only run while the panel is on screen.
  const syncMotion = () => document.body.classList.toggle('still', document.hidden);
  document.addEventListener('visibilitychange', syncMotion);
  syncMotion();
  void refresh();
})();

// The cursor overlay page: the prompt that opens at the cursor, the answer card and the visual cards around it,
// rings drawn on the real screen, "Allow?" cards, reminders, ask-about-an-area selection, and voice.
// The window covers the whole screen but lets clicks through everywhere except over our own things (.hit).
(() => {
  const api = window.overlay;
  const layer = document.getElementById('layer')!;
  const marksLayer = document.getElementById('marks')!;
  const KIND_NAME: Record<Visual['kind'], string> = { card: 'NOTE', mindmap: 'MIND MAP', flow: 'FLOW', chart: 'CHART', timeline: 'TIMELINE', table: 'TABLE', steps: 'DEMO', model: 'MODEL', schedule: 'SCHEDULE' };
  const WIDTH: Record<'small' | 'normal' | 'large', number> = { small: 300, normal: 390, large: 520 };
  const GAP = 14;
  const ASK_W = 400;

  let view = { width: window.innerWidth, height: window.innerHeight };
  let cursor = { x: 200, y: 200 };
  let hasKey = true;
  let screenOn = false;
  let speak = false;
  let voiceName = '';
  let ask: { el: HTMLElement; input: HTMLTextAreaElement } | null = null;
  let answer: { id: string; el: HTMLElement; body: HTMLElement; text: string; queued: boolean; done: boolean } | null = null;
  let listening: HTMLElement | null = null;
  let selecting: HTMLElement | null = null;
  let serial = 0;
  const cleanups = new WeakMap<HTMLElement, () => void>();

  // ---- click-through: interactive only while the mouse is over something of ours ------------------------------
  let interactive: boolean | null = null;
  function setInteractive(on: boolean) {
    if (on === interactive) return;
    interactive = on;
    api.setInteractive(on);
  }
  let dragging = false;
  document.addEventListener('mousemove', (e) => {
    if (dragging || selecting) return;
    const over = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('.hit');
    setInteractive(!!over);
  });

  // ---- layout: find a free spot near an anchor ----------------------------------------------------------------
  type Rect = { x: number; y: number; w: number; h: number };
  const rectOf = (el: HTMLElement): Rect => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
  const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;
  function place(el: HTMLElement, anchor: { x: number; y: number }) {
    const w = el.offsetWidth, h = Math.min(el.offsetHeight, view.height - 2 * GAP);
    const taken = [...layer.querySelectorAll<HTMLElement>('.panel, .region'), ...marksLayer.querySelectorAll<HTMLElement>('.mark')].filter((p) => p !== el && !p.classList.contains('closing')).map((p) => {
      if (p.classList.contains('mark')) {
        // A ring plus its label underneath (or above).
        const r = rectOf(p);
        return { x: r.x - 40, y: r.y - 30, w: r.w + 80, h: r.h + 60 };
      }
      const r = rectOf(p);
      if (p === answer?.el && !answer.done) r.h = Math.max(r.h, 220); // room for the answer to grow
      return r;
    });
    let best: { x: number; y: number; d: number } | null = null;
    for (let y = GAP; y + h <= view.height - GAP + 1; y += 16) {
      for (let x = GAP; x + w <= view.width - GAP + 1; x += 16) {
        const r = { x, y, w, h };
        if (taken.some((t) => overlaps(r, t))) continue;
        const d = Math.hypot(x + w / 2 - anchor.x, y + h / 2 - anchor.y);
        if (!best || d < best.d) best = { x, y, d };
      }
    }
    el.style.left = (best ? best.x : Math.max(GAP, Math.min(view.width - w - GAP, anchor.x + 20))) + 'px';
    el.style.top = (best ? best.y : Math.max(GAP, Math.min(view.height - h - GAP, anchor.y + 20))) + 'px';
  }
  /** Next to a point, flipped to stay on screen. */
  function beside(el: HTMLElement, at: { x: number; y: number }, w: number, h = 90) {
    let x = at.x + 14, y = at.y + 18;
    if (x + w > view.width - GAP) x = at.x - w - 14;
    if (y + h > view.height - GAP) y = at.y - h - 10;
    el.style.left = Math.max(GAP, x) + 'px';
    el.style.top = Math.max(GAP, y) + 'px';
  }

  // ---- panels: shared chrome (header, drag, pin, close) -------------------------------------------------------
  function panel(opts: { kind: string; title: string; width: number; cls?: string; tools?: HTMLElement[]; pin?: boolean }) {
    const el = document.createElement('section');
    el.className = `panel hit ${opts.cls ?? ''}`;
    el.style.width = opts.width + 'px';
    const head = document.createElement('header');
    head.className = 'p-head';
    const kind = document.createElement('span'); kind.className = 'p-kind'; kind.textContent = opts.kind;
    const title = document.createElement('span'); title.className = 'p-title'; title.textContent = opts.title;
    const tools = document.createElement('span'); tools.className = 'p-tools';
    for (const t of opts.tools ?? []) tools.append(t);
    if (opts.pin !== false) {
      const pin = button('◇', 'Keep on screen', () => { el.classList.toggle('pinned'); pin.textContent = el.classList.contains('pinned') ? '◆' : '◇'; });
      tools.append(pin);
    }
    tools.append(button('✕', 'Close', () => closePanel(el)));
    head.append(kind, title, tools);
    const body = document.createElement('div');
    body.className = 'p-body';
    el.append(head, body);
    drag(el, head);
    layer.append(el);
    return { el, body };
  }
  function button(text: string, title: string, onClick: () => void, cls = 'p-btn') {
    const b = document.createElement('button');
    b.className = cls; b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return b;
  }
  function drag(el: HTMLElement, handle: HTMLElement) {
    handle.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      dragging = true;
      const sx = e.clientX - el.offsetLeft, sy = e.clientY - el.offsetTop;
      handle.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
      const move = (ev: PointerEvent) => {
        el.style.left = Math.max(0, Math.min(view.width - 40, ev.clientX - sx)) + 'px';
        el.style.top = Math.max(0, Math.min(view.height - 30, ev.clientY - sy)) + 'px';
      };
      const up = () => {
        dragging = false; el.classList.remove('dragging'); el.classList.add('pinned');
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }
  function closePanel(el: HTMLElement) {
    if (el.classList.contains('closing')) return;
    el.classList.add('closing');
    cleanups.get(el)?.();
    if (answer?.el === el) { if (!answer.done) api.stop(); answer = null; speechSynthesis.cancel(); }
    const confirmId = el.dataset.confirm;
    if (confirmId) api.confirm(confirmId, false);
    setTimeout(() => { el.remove(); maybeIdle(); }, 140);
  }
  function clearUnpinned() {
    layer.querySelectorAll<HTMLElement>('.panel:not(.pinned):not(.ask):not(.confirm)').forEach(closePanel);
    layer.querySelectorAll('.region').forEach((r) => r.remove());
    marksLayer.replaceChildren();
  }
  function clearAll() {
    speechSynthesis.cancel();
    layer.querySelectorAll<HTMLElement>('.panel').forEach(closePanel);
    layer.querySelectorAll('.region').forEach((r) => r.remove());
    marksLayer.replaceChildren();
    closeAsk();
    if (talk) { talkHalt(); api.talkDone(); }
    stopListening(false);
  }
  function maybeIdle() {
    if (!ask && !listening && !selecting && !banner && !layer.querySelector('.panel:not(.closing)') && !marksLayer.childElementCount) { setInteractive(false); api.idle(); }
  }

  // ---- the prompt at the cursor -------------------------------------------------------------------------------
  const CLIP_ACTIONS: [string, string][] = [
    ['SUMMARIZE', 'Summarize my clipboard'],
    ['REWRITE', 'Rewrite my clipboard so it reads clearly and naturally'],
    ['FIX', 'Fix the spelling and grammar in my clipboard'],
    ['TRANSLATE', 'Translate my clipboard into English (or, if it is English, into French)'],
    ['EXPLAIN', 'Explain my clipboard simply'],
    ['REPLY', 'Draft a reply to the message in my clipboard'],
  ];
  function openAsk(at: { x: number; y: number }, text = '', extra: { clip?: { chars: number; preview: string }; note?: boolean } = {}) {
    closeAsk();
    const el = document.createElement('form');
    el.className = `panel ask hit${extra.note ? ' noting' : ''}`;
    const mark = document.createElement('span'); mark.className = 'a-mark'; mark.textContent = extra.note ? '✎' : '›';
    const input = document.createElement('textarea');
    input.rows = 1; input.spellcheck = true;
    input.placeholder = extra.note ? 'Quick note… (Enter saves it)' : extra.clip ? 'What should I do with it? (or pick one below)' : hasKey ? 'Ask anything… (note: … saves a note)' : 'Sign in first: press Enter to open Ava';
    input.value = text;
    const eye = document.createElement('button');
    eye.type = 'button'; eye.className = 'a-eye'; eye.title = 'Let Ava see your screen (Tab)';
    el.append(mark, input, eye);
    if (extra.note) eye.hidden = true;
    if (extra.clip) {
      const c = document.createElement('div'); c.className = 'a-clip';
      const what = document.createElement('div'); what.className = 'a-clip-what';
      what.textContent = `CLIPBOARD · ${extra.clip.chars.toLocaleString()} CHARS`;
      const pv = document.createElement('div'); pv.className = 'a-clip-preview'; pv.textContent = extra.clip.preview;
      const row = document.createElement('div'); row.className = 'a-clip-acts';
      for (const [label, q] of CLIP_ACTIONS) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = q;
        b.addEventListener('click', () => void submit(q));
        row.append(b);
      }
      c.append(what, pv, row);
      el.append(c);
    }
    layer.append(el);
    const sync = () => { eye.textContent = screenOn ? 'SCREEN ●' : 'SCREEN ○'; eye.classList.toggle('on', screenOn); };
    sync();
    const toggleScreen = () => { screenOn = !screenOn; sync(); api.setScreen(screenOn); input.focus(); };
    eye.addEventListener('click', toggleScreen);
    el.style.width = ASK_W + 'px';
    beside(el, at, ASK_W, 60);

    const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void submit(); }
      else if (e.key === 'Tab') { e.preventDefault(); toggleScreen(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAsk(); layer.querySelectorAll('.region').forEach((r) => r.remove()); maybeIdle(); }
    });
    el.addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
    ask = { el, input };
    autosize();
    // Focus at once, so nothing typed straight after the tap is lost (and again next frame, in case the window
    // only just got focus).
    input.focus();
    requestAnimationFrame(() => { if (document.activeElement !== input) input.focus(); });
  }
  function closeAsk() {
    if (!ask) return;
    ask.el.remove();
    ask = null;
  }

  let noteMode = false;
  async function submit(textArg?: string) {
    const q = (textArg ?? ask?.input.value ?? '').trim();
    // Quick notes are saved right away, without Claude: "note: call the bank" (or the note shortcut).
    const nm = /^(?:note|n)\s*:\s*([\s\S]+)$/i.exec(q);
    if ((noteMode && q) || nm) {
      const saved = await api.saveNote(nm ? nm[1] : q);
      noteMode = false;
      closeAsk();
      showReminder(saved, 'NOTE SAVED');
      setTimeout(() => layer.querySelectorAll<HTMLElement>('.panel.reminder').forEach((p) => { if (p.textContent?.includes(saved)) closePanel(p); }), 2600);
      return;
    }
    if (!hasKey) { api.openPanel(); closeAsk(); maybeIdle(); return; }
    if (!q) return;
    const at = ask ? { x: ask.el.offsetLeft, y: ask.el.offsetTop } : { x: Math.max(GAP, Math.min(view.width - ASK_W - GAP, cursor.x + 14)), y: Math.max(GAP, Math.min(view.height - 120, cursor.y + 18)) };
    const withScreen = screenOn;
    closeAsk();
    // A new question clears the last answer's cards (pinned ones stay) but keeps the selected area's frame.
    layer.querySelectorAll<HTMLElement>('.panel:not(.pinned):not(.confirm)').forEach(closePanel);
    marksLayer.replaceChildren();
    speechSynthesis.cancel();

    const copy = button('⧉', 'Copy answer', () => { if (answer) void navigator.clipboard.writeText(answer.text); });
    const fresh = button('⟲', 'New topic (forget this conversation)', () => { void api.reset(); clearAll(); maybeIdle(); });
    const { el, body } = panel({ kind: 'AVA', title: '', width: ASK_W, cls: 'answer', tools: [copy, fresh] });
    const qEl = document.createElement('div'); qEl.className = 'q'; qEl.textContent = q;
    const status = document.createElement('div'); status.className = 'status'; status.textContent = withScreen ? 'LOOKING' : 'THINKING';
    const text = document.createElement('div'); text.className = 'body a-text';
    body.append(qEl, status, text);
    el.style.left = at.x + 'px'; el.style.top = at.y + 'px';
    el.classList.add('busy');
    const keepInside = new ResizeObserver(() => {
      const r = rectOf(el);
      if (r.y + r.h > view.height - GAP) el.style.top = Math.max(GAP, view.height - GAP - r.h) + 'px';
      const now = rectOf(el);
      layer.querySelectorAll<HTMLElement>('.panel.visual.in:not(.pinned):not(.closing)').forEach((vEl) => {
        if (overlaps(now, rectOf(vEl))) place(vEl, { x: now.x + now.w / 2, y: now.y + now.h / 2 });
      });
    });
    keepInside.observe(el);
    cleanups.set(el, () => keepInside.disconnect());

    const { id } = await api.ask(q, withScreen);
    answer = { id, el, body: text, text: '', queued: false, done: false };
  }

  // ---- answers and visuals ------------------------------------------------------------------------------------
  api.onChat((e) => {
    if (!answer || e.id !== answer.id) return;
    const a = answer;
    if (e.type === 'delta') {
      a.text += e.text;
      a.el.querySelector('.status')?.remove();
      if (!a.queued) {
        a.queued = true;
        requestAnimationFrame(() => { a.queued = false; a.body.innerHTML = renderMarkdown(a.text.trim()); });
      }
    } else if (e.type === 'visuals') {
      a.el.querySelector('.status')?.replaceChildren(document.createTextNode('DRAWING'));
      e.visuals.forEach((v, i) => setTimeout(() => showVisual(v, a.el), i * 90));
    } else if (e.type === 'done') {
      a.done = true;
      a.el.classList.remove('busy');
      a.el.querySelector('.status')?.remove();
      const t = a.text.trim();
      a.body.innerHTML = renderMarkdown(t || (e.stopped ? '— halted —' : ''));
      if (!t && !e.stopped && !layer.querySelector('.panel.visual')) a.body.textContent = '(no answer)';
      if (speak && t && !e.stopped) say(t);
    } else {
      a.done = true;
      a.el.classList.remove('busy');
      a.el.querySelector('.status')?.remove();
      if (a.text.trim()) a.body.innerHTML = renderMarkdown(a.text.trim());
      const err = document.createElement('div'); err.className = 'a-error'; err.textContent = e.message;
      a.body.append(err);
      a.el.classList.add('error');
      if (e.code === 'auth') {
        hasKey = false;
        a.body.append(button('OPEN SIGN-IN', 'Open Ava to sign in', () => api.openPanel(), 'c-btn'));
      }
    }
  });

  function showVisual(v: Visual, near: HTMLElement) {
    // The schedule gets its own big display, centred and kept on screen until closed.
    const sched = v.kind === 'schedule';
    if (sched) layer.querySelectorAll<HTMLElement>('.panel.v-schedule').forEach(closePanel);
    const width = sched ? Math.min(760, view.width - 2 * GAP) : WIDTH[v.size ?? 'normal'];
    const n = String(++serial).padStart(2, '0');
    const { el, body } = panel({ kind: `${KIND_NAME[v.kind]} · ${n}`, title: v.title ?? '', width, cls: `visual v-${v.kind}${sched ? ' pinned' : ''}` });
    el.style.left = '-9999px';
    try {
      const cleanup = window.GL.render[v.kind]?.(body, v, width - 28);
      if (cleanup) cleanups.set(el, cleanup);
    } catch (err) {
      body.textContent = `Couldn't draw this ${v.kind}.`;
      console.error(err);
    }
    requestAnimationFrame(() => {
      if (sched) {
        el.querySelector('.p-tools .p-btn')!.textContent = '◆';
        el.style.left = Math.round((view.width - el.offsetWidth) / 2) + 'px';
        el.style.top = Math.max(GAP, Math.round((view.height - Math.min(el.offsetHeight, view.height - 2 * GAP)) / 2.4)) + 'px';
        el.classList.add('in');
        return;
      }
      const r = rectOf(near);
      place(el, { x: r.x + r.w / 2, y: r.y + r.h / 2 });
      el.classList.add('in');
    });
  }

  // ---- reading answers aloud (Windows voices, built into the browser engine) ----------------------------------
  function say(markdown: string) {
    const plain = markdown
      .replace(/```[\s\S]*?```/g, ' (code on screen) ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'a link')
      .replace(/[*_#>|]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (!plain) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(plain.slice(0, 1200));
    const v = speechSynthesis.getVoices().find((x) => x.name === voiceName);
    if (v) u.voice = v;
    u.rate = 1.05;
    speechSynthesis.speak(u);
  }

  // ---- rings on the real screen (point_at) ---------------------------------------------------------------------
  function showMarks(marks: { x: number; y: number; w: number; h: number; label?: string }[]) {
    marksLayer.replaceChildren();
    marks.forEach((m, i) => {
      const ring = document.createElement('div');
      ring.className = 'mark';
      ring.style.left = m.x - m.w / 2 - 6 + 'px';
      ring.style.top = m.y - m.h / 2 - 6 + 'px';
      ring.style.width = m.w + 12 + 'px';
      ring.style.height = m.h + 12 + 'px';
      ring.style.animationDelay = `${i * 120}ms`;
      if (m.label) {
        const tag = document.createElement('span');
        tag.className = 'mark-label';
        tag.textContent = m.label;
        if (m.y + m.h / 2 + 40 > view.height) tag.classList.add('above');
        ring.append(tag);
      }
      marksLayer.append(ring);
    });
    // Move cards that would hide what's being pointed at.
    requestAnimationFrame(() => {
      const rings = [...marksLayer.querySelectorAll<HTMLElement>('.mark')].map((m) => { const r = rectOf(m); return { x: r.x - 40, y: r.y - 30, w: r.w + 80, h: r.h + 60 }; });
      layer.querySelectorAll<HTMLElement>('.panel:not(.closing):not(.pinned)').forEach((p) => {
        if (rings.some((r) => overlaps(rectOf(p), r))) place(p, { x: p.offsetLeft + p.offsetWidth / 2, y: p.offsetTop + p.offsetHeight / 2 });
      });
    });
  }

  // ---- "Allow?" cards ------------------------------------------------------------------------------------------
  function showConfirm(id: string, title: string, detail: string) {
    const { el, body } = panel({ kind: 'ALLOW?', title, width: 340, cls: 'confirm', pin: false });
    el.dataset.confirm = id;
    const d = document.createElement('div'); d.className = 'c-detail'; d.textContent = detail;
    const row = document.createElement('div'); row.className = 'c-row';
    const yes = button('ALLOW', 'Allow it', () => { delete el.dataset.confirm; api.confirm(id, true); closePanel(el); }, 'c-btn yes');
    const no = button('DENY', "Don't allow it", () => { delete el.dataset.confirm; api.confirm(id, false); closePanel(el); }, 'c-btn');
    row.append(yes, no);
    body.append(d, row);
    const near = answer?.el;
    const r = near ? rectOf(near) : { x: cursor.x, y: cursor.y, w: 0, h: 0 };
    el.style.left = '-9999px';
    requestAnimationFrame(() => { place(el, { x: r.x + r.w / 2, y: r.y + r.h }); yes.focus(); });
  }

  // ---- reminders -----------------------------------------------------------------------------------------------
  function showReminder(text: string, kind = 'REMINDER') {
    const { el, body } = panel({ kind, title: '', width: 320, cls: 'reminder pinned', pin: false });
    const t = document.createElement('div'); t.className = 'r-text'; t.textContent = text;
    body.append(t, button('GOT IT', 'Dismiss', () => closePanel(el), 'c-btn yes'));
    el.style.left = view.width - 320 - 24 + 'px';
    el.style.top = '24px';
  }

  // ---- ask about an area: drag a rectangle on the frozen screen -----------------------------------------------
  function startSelect(image: string) {
    clearUnpinned();
    closeAsk();
    selecting?.remove();
    const root = document.createElement('div');
    root.className = 'select hit';
    const img = document.createElement('img');
    img.src = image; img.draggable = false; img.alt = '';
    const shade = document.createElement('div'); shade.className = 'sel-shade';
    const box = document.createElement('div'); box.className = 'sel-box'; box.hidden = true;
    const size = document.createElement('span'); size.className = 'sel-size'; box.append(size);
    const hint = document.createElement('div'); hint.className = 'sel-hint'; hint.textContent = 'DRAG OVER WHAT YOU WANT TO ASK ABOUT · ESC CANCELS';
    root.append(img, shade, box, hint);
    layer.append(root);
    selecting = root;
    setInteractive(true);
    let start: { x: number; y: number } | null = null;
    let rect = { x: 0, y: 0, w: 0, h: 0 };
    const finish = (r: typeof rect | null) => {
      root.remove();
      selecting = null;
      api.areaChosen(r);
      if (r) {
        const frame = document.createElement('div');
        frame.className = 'region';
        Object.assign(frame.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
        layer.append(frame);
      } else maybeIdle();
    };
    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) { finish(null); return; }
      start = { x: e.clientX, y: e.clientY };
      root.setPointerCapture(e.pointerId);
      shade.classList.add('off');
      box.hidden = false;
    });
    root.addEventListener('pointermove', (e) => {
      if (!start) return;
      rect = { x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY), w: Math.abs(e.clientX - start.x), h: Math.abs(e.clientY - start.y) };
      Object.assign(box.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' });
      size.textContent = `${Math.round(rect.w)} × ${Math.round(rect.h)}`;
    });
    root.addEventListener('pointerup', () => { if (start) finish(rect.w >= 8 && rect.h >= 8 ? rect : null); start = null; });
    root.addEventListener('contextmenu', (e) => { e.preventDefault(); finish(null); });
    root.tabIndex = -1;
    root.focus();
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } });
  }

  // ---- voice: record while Ctrl+Alt is held, then hand the audio over to be transcribed ------------------------
  let rec: { ctx: AudioContext; stream: MediaStream; node: ScriptProcessorNode; chunks: Float32Array[]; rate: number } | null = null;
  async function startListening(at: { x: number; y: number }) {
    stopListening(false);
    closeAsk();
    const el = document.createElement('div');
    el.className = 'panel listen';
    const dot = document.createElement('span'); dot.className = 'l-dot';
    const label = document.createElement('span'); label.className = 'l-text'; label.textContent = 'LISTENING';
    const barsEl = document.createElement('span'); barsEl.className = 'l-bars';
    for (let i = 0; i < 5; i++) barsEl.append(document.createElement('i'));
    el.append(dot, label, barsEl);
    layer.append(el);
    beside(el, at, 210, 44);
    listening = el;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const chunks: Float32Array[] = [];
      const bars = [...barsEl.querySelectorAll<HTMLElement>('i')];
      node.onaudioprocess = (ev) => {
        const d = ev.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(d));
        let peak = 0;
        for (let i = 0; i < d.length; i += 64) peak = Math.max(peak, Math.abs(d[i]));
        bars.forEach((b, i) => { b.style.transform = `scaleY(${Math.min(1, 0.15 + peak * (2.5 + (i % 3)))})`; });
      };
      src.connect(node);
      node.connect(ctx.destination);
      rec = { ctx, stream, node, chunks, rate: ctx.sampleRate };
    } catch {
      listenMessage("Couldn't use the microphone. Check Windows Settings → Privacy → Microphone.");
    }
  }
  function stopListening(send: boolean) {
    const r = rec;
    rec = null;
    if (r) {
      r.node.disconnect();
      r.stream.getTracks().forEach((t) => t.stop());
      void r.ctx.close();
      if (send) api.voiceAudio(toWav(r.chunks, r.rate));
    }
    if (!send) { listening?.remove(); listening = null; }
  }
  function listenMessage(text: string) {
    if (!listening) return;
    listening.classList.add('err');
    listening.querySelector('.l-text')!.textContent = text;
    listening.querySelector('.l-bars')?.remove();
    const el = listening;
    setTimeout(() => { if (listening === el) { el.remove(); listening = null; maybeIdle(); } }, 3200);
  }
  /** Float samples at `rate` → 16 kHz mono 16-bit WAV (what Windows' recognizer wants). */
  function toWav(chunks: Float32Array[], rate: number): ArrayBuffer {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const ratio = rate / 16000;
    const n = Math.floor(total / ratio);
    const all = new Float32Array(total);
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const str = (p: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true);
    v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      // Average the samples that fold into each output sample (a simple low-pass while downsampling).
      const a = Math.floor(i * ratio), b = Math.min(total, Math.floor((i + 1) * ratio));
      let s = 0;
      for (let j = a; j < b; j++) s += all[j];
      const x = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return buf;
  }

  // ---- a spoken conversation ("Hey Ava") ------------------------------------------------------------------------
  // live: the microphone streams to Gemini Live through the app (16 kHz 16-bit PCM, ~100 ms pieces); Gemini's voice
  //       comes back as 24 kHz PCM and plays here, so the browser engine's echo cancellation hears it.
  // local: record until you pause, then Windows' recognizer (the same path as hold Ctrl+Alt).
  type Talk = {
    el: HTMLElement; mode: 'live' | 'local';
    ctx: AudioContext | null; stream: MediaStream | null; node: ScriptProcessorNode | null;
    play: AudioContext | null; playAt: number; sources: AudioBufferSourceNode[];
    chunks: Float32Array[]; rate: number; heard: boolean; quietSince: number; started: number; floor: number;
  };
  let talk: Talk | null = null;

  function chime() {
    try {
      const c = new AudioContext();
      const g = c.createGain();
      g.connect(c.destination);
      [[660, 0], [990, 0.09]].forEach(([f, t]) => {
        const o = c.createOscillator();
        o.type = 'sine'; o.frequency.value = f;
        const e = c.createGain();
        e.gain.setValueAtTime(0, c.currentTime + t);
        e.gain.linearRampToValueAtTime(0.07, c.currentTime + t + 0.015);
        e.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + t + 0.12);
        o.connect(e); e.connect(g);
        o.start(c.currentTime + t); o.stop(c.currentTime + t + 0.13);
      });
      setTimeout(() => void c.close(), 600);
    } catch { /* no audio output */ }
  }

  /** Float samples at any rate → 16 kHz 16-bit, carried across pieces so nothing clicks. */
  function resampler(inRate: number) {
    const step = inRate / 16000;
    let t = 0, prev = 0;
    return (x: Float32Array): Int16Array => {
      const out: number[] = [];
      while (t < x.length - 1) {
        const i = Math.floor(t), f = t - i;
        const a = i < 0 ? prev : x[i], b = x[i + 1];
        const v = Math.max(-1, Math.min(1, a + (b - a) * f));
        out.push(v < 0 ? v * 0x8000 : v * 0x7fff);
        t += step;
      }
      t -= x.length;
      prev = x[x.length - 1];
      return Int16Array.from(out);
    };
  }

  function talkCard(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'panel listen talk';
    const head = document.createElement('div'); head.className = 't-head';
    const dot = document.createElement('span'); dot.className = 'l-dot';
    const label = document.createElement('span'); label.className = 'l-text'; label.textContent = 'LISTENING';
    const barsEl = document.createElement('span'); barsEl.className = 'l-bars';
    for (let i = 0; i < 5; i++) barsEl.append(document.createElement('i'));
    head.append(dot, label, barsEl);
    const you = document.createElement('p'); you.className = 't-you';
    const ava = document.createElement('p'); ava.className = 't-ava';
    const note = document.createElement('p'); note.className = 't-note';
    const hint = document.createElement('p'); hint.className = 't-hint'; hint.textContent = 'Ask away · Esc cancels';
    el.append(head, you, ava, note, hint);
    layer.append(el);
    beside(el, cursor, 340, 120);
    return el;
  }
  const talkLabel = (t: string) => { const l = talk?.el.querySelector('.l-text'); if (l) l.textContent = t; };

  let waits = { pause: 2200, noSpeech: 14000, max: 60000 };
  async function talkStart(mode: 'live' | 'local', note?: string, w?: typeof waits) {
    if (w) waits = w;
    if (talk) talkMicOff(talk); else {
      stopListening(false);
      closeAsk();
      const el = talkCard();
      listening = el;
      talk = { el, mode, ctx: null, stream: null, node: null, play: null, playAt: 0, sources: [], chunks: [], rate: 48000, heard: false, quietSince: 0, started: 0, floor: 0.01 };
      chime();
    }
    const t = talk;
    t.mode = mode; t.chunks = []; t.heard = false; t.quietSince = 0; t.started = performance.now();
    const n = t.el.querySelector<HTMLElement>('.t-note')!;
    n.textContent = note ?? '';
    talkLabel('LISTENING');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (talk !== t) { stream.getTracks().forEach((x) => x.stop()); return; }
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const node = ctx.createScriptProcessor(2048, 1, 1);
      const bars = [...t.el.querySelectorAll<HTMLElement>('.l-bars i')];
      const down = resampler(ctx.sampleRate);
      let piece: Int16Array[] = [], pieceLen = 0;
      node.onaudioprocess = (ev) => {
        if (talk !== t) return;
        const d = ev.inputBuffer.getChannelData(0);
        let sum = 0, peak = 0;
        for (let i = 0; i < d.length; i += 4) { sum += d[i] * d[i]; peak = Math.max(peak, Math.abs(d[i])); }
        const rms = Math.sqrt(sum / (d.length / 4));
        bars.forEach((b, i) => { b.style.transform = `scaleY(${Math.min(1, 0.15 + peak * (2.5 + (i % 3)))})`; });
        if (t.mode === 'live') {
          const x = down(d);
          piece.push(x); pieceLen += x.length;
          if (pieceLen >= 1600) {
            const all = new Int16Array(pieceLen);
            let o = 0;
            for (const p of piece) { all.set(p, o); o += p.length; }
            api.talkAudio(all.buffer);
            piece = []; pieceLen = 0;
          }
          return;
        }
        // Windows speech: record until a pause after you've spoken.
        t.chunks.push(new Float32Array(d));
        const now = performance.now();
        const since = now - t.started;
        if (since < 350) { t.floor = Math.max(t.floor, rms); return; }
        const speech = rms > Math.max(0.02, t.floor * 2.5);
        if (speech) { t.heard = true; t.quietSince = 0; }
        else if (t.heard && !t.quietSince) t.quietSince = now;
        // Windows speech: a pause this long means you've finished (Settings → Voice → Wait through pauses).
        if (t.heard && t.quietSince && now - t.quietSince > waits.pause) talkLocalSend(t);
        else if (!t.heard && since > waits.noSpeech) { talkHalt(); api.talkDone(); listenMessage("Didn't hear a question."); }
        else if (since > waits.max) talkLocalSend(t);
      };
      src.connect(node);
      node.connect(ctx.destination);
      t.ctx = ctx; t.stream = stream; t.node = node; t.rate = ctx.sampleRate;
    } catch {
      talkHalt();
      api.talkDone();
      listenMessage("Couldn't use the microphone. Check Windows Settings → Privacy → Microphone.");
    }
  }

  function talkMicOff(t: Talk) {
    t.node?.disconnect();
    t.stream?.getTracks().forEach((x) => x.stop());
    if (t.ctx) void t.ctx.close();
    t.node = null; t.stream = null; t.ctx = null;
  }
  function talkHush(t: Talk) {
    for (const s of t.sources) { try { s.stop(); } catch { /* already done */ } }
    t.sources = []; t.playAt = 0;
  }
  /** Stop listening and talking; the card stays (for a message, or the hand-over). */
  function talkHalt() {
    const t = talk;
    if (!t) return;
    talk = null;
    talkMicOff(t);
    talkHush(t);
    if (t.play) { const p = t.play; setTimeout(() => void p.close(), 300); }
  }
  function talkLocalSend(t: Talk) {
    const chunks = t.chunks, rate = t.rate;
    talkHalt();
    api.talkDone();
    listening = t.el;
    t.el.classList.add('busy');
    t.el.querySelector('.t-hint')?.remove();
    talkLabel('TRANSCRIBING');
    api.voiceAudio(toWav(chunks, rate));
  }

  function talkPlay(b64: string) {
    const t = talk;
    if (!t) return;
    if (!t.play) t.play = new AudioContext({ sampleRate: 24000 });
    const bin = atob(b64);
    const n = bin.length >> 1;
    const buf = t.play.createBuffer(1, n, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (v >= 0x8000) v -= 0x10000;
      ch[i] = v / 0x8000;
    }
    const src = t.play.createBufferSource();
    src.buffer = buf;
    src.connect(t.play.destination);
    const at = Math.max(t.play.currentTime + 0.04, t.playAt);
    src.start(at);
    t.playAt = at + buf.duration;
    t.sources.push(src);
    src.onended = () => { t.sources = t.sources.filter((x) => x !== src); if (!t.sources.length && talk === t) talkLabel('LISTENING'); };
    talkLabel('AVA');
  }

  function talkLine(who: 'you' | 'ava', text: string) {
    const p = talk?.el.querySelector<HTMLElement>(who === 'you' ? '.t-you' : '.t-ava');
    if (p) p.textContent = text;
    talk?.el.querySelector('.t-hint')?.remove();
  }

  function talkEnd(text?: string, error?: string) {
    const el = talk?.el ?? (listening?.classList.contains('talk') ? listening : null);
    talkHalt();
    if (text) {
      el?.remove();
      if (listening === el) listening = null;
      void submit(text);
      return;
    }
    if (error && el) { listening = el; listenMessage(error); return; }
    el?.remove();
    if (listening === el) listening = null;
    maybeIdle();
  }

  // ---- "using an app" banner ---------------------------------------------------------------------------------
  let banner: HTMLElement | null = null;
  function showStatus(text: string | null) {
    if (!text) { banner?.remove(); banner = null; maybeIdle(); return; }
    if (!banner) {
      banner = document.createElement('div');
      banner.className = 'banner';
      const dot = document.createElement('span'); dot.className = 'l-dot';
      const t = document.createElement('span'); t.className = 'b-text';
      banner.append(dot, t);
      layer.append(banner);
    }
    banner.querySelector('.b-text')!.textContent = text;
  }

  // ---- messages from the app -----------------------------------------------------------------------------------
  api.onEvent((e) => {
    switch (e.type) {
      case 'marks': showMarks(e.marks); break;
      case 'confirm': showConfirm(e.id, e.title, e.detail); break;
      case 'reminder': showReminder(e.text, e.kind); break;
      case 'select': startSelect(e.image); break;
      case 'status': showStatus(e.text); break;
      case 'visual': showVisual(e.visual, document.body); break;
      case 'talk':
        if (e.state === 'start') void talkStart(e.mode, e.note, { pause: e.pauseMs ?? 2200, noSpeech: e.noSpeechMs ?? 14000, max: e.maxMs ?? 60000 });
        else if (e.state === 'line') talkLine(e.who, e.text);
        else if (e.state === 'audio') talkPlay(e.data);
        else if (e.state === 'hush') { if (talk) { talkHush(talk); talkLabel('LISTENING'); } }
        else talkEnd(e.text, e.error);
        break;
      case 'voice':
        if (e.state === 'listening') void startListening(cursor);
        else if (e.state === 'transcribing') {
          if (!rec) { listening?.remove(); listening = null; maybeIdle(); break; }
          stopListening(true);
          if (listening) { listening.querySelector('.l-text')!.textContent = 'TRANSCRIBING'; listening.classList.add('busy'); }
        } else {
          if (e.error) listenMessage(e.error);
          else { listening?.remove(); listening = null; }
          if (e.text) void submit(e.text);
          else if (!e.error) maybeIdle();
        }
        break;
    }
  });

  api.onOpen((o) => {
    view = { width: o.width, height: o.height };
    cursor = { x: o.x, y: o.y };
    hasKey = o.hasKey;
    screenOn = o.screen;
    speak = o.speak;
    voiceName = o.voice;
    if (o.reset) { layer.querySelectorAll<HTMLElement>('.panel, .region').forEach((p) => p.remove()); marksLayer.replaceChildren(); }
    if (o.listening) return; // the voice event follows
    if (o.submit && o.text) { void submit(o.text); return; }
    noteMode = !!o.note;
    openAsk(o.region ? { x: o.region.x + o.region.w, y: o.region.y - 18 } : cursor, o.text ?? '', { clip: o.clip, note: o.note });
    setInteractive(false); // the cursor isn't over the prompt; clicks elsewhere still go to your apps
  });
  api.onBlur(() => {
    if (ask && !ask.input.value.trim()) { closeAsk(); layer.querySelectorAll('.region').forEach((r) => r.remove()); maybeIdle(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || selecting) return;
    if (answer && !answer.done) { void api.stop(); return; }
    if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
    clearAll();
    maybeIdle();
  });
  // Voices load asynchronously; asking early makes them ready when the first answer is read.
  speechSynthesis.getVoices();
})();

// The cursor overlay page: the prompt that opens at the cursor, the answer card, and the visual cards around it.
// The window covers the whole screen but lets clicks through everywhere except over our own things (.hit).
(() => {
  const api = window.overlay;
  const layer = document.getElementById('layer')!;
  const KIND_NAME: Record<Visual['kind'], string> = { card: 'NOTE', mindmap: 'MIND MAP', flow: 'FLOW', chart: 'CHART', timeline: 'TIMELINE', table: 'TABLE', steps: 'DEMONSTRATION', model: 'MODEL' };
  const WIDTH: Record<'small' | 'normal' | 'large', number> = { small: 300, normal: 400, large: 540 };
  const GAP = 14;

  let view = { width: window.innerWidth, height: window.innerHeight };
  let cursor = { x: 200, y: 200 };
  let hasKey = true;
  let screenOn = false;
  let ask: { el: HTMLElement; input: HTMLTextAreaElement } | null = null;
  let answer: { id: string; el: HTMLElement; body: HTMLElement; text: string; queued: boolean; done: boolean } | null = null;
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
    if (dragging) return;
    const over = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('.hit');
    setInteractive(!!over);
  });

  // ---- layout: find a free spot near the cursor --------------------------------------------------------------
  type Rect = { x: number; y: number; w: number; h: number };
  const rectOf = (el: HTMLElement): Rect => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
  const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;
  function place(el: HTMLElement, anchor: { x: number; y: number }) {
    const w = el.offsetWidth, h = Math.min(el.offsetHeight, view.height - 2 * GAP);
    const taken = [...layer.querySelectorAll<HTMLElement>('.panel')].filter((p) => p !== el && !p.classList.contains('closing')).map((p) => {
      const r = rectOf(p);
      // The answer is still being written: keep room for it to grow.
      if (p === answer?.el && !answer.done) r.h = Math.max(r.h, 240);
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
    // No free space: stack near the anchor anyway, inside the screen.
    const x = best ? best.x : Math.max(GAP, Math.min(view.width - w - GAP, anchor.x + 20));
    const y = best ? best.y : Math.max(GAP, Math.min(view.height - h - GAP, anchor.y + 20));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }

  // ---- panels: shared chrome (header, drag, pin, close) -------------------------------------------------------
  function panel(opts: { kind: string; title: string; width: number; cls?: string; tools?: HTMLElement[] }) {
    const el = document.createElement('section');
    el.className = `panel hit ${opts.cls ?? ''}`;
    el.style.width = opts.width + 'px';
    const head = document.createElement('header');
    head.className = 'p-head';
    const kind = document.createElement('span'); kind.className = 'p-kind'; kind.textContent = opts.kind;
    const title = document.createElement('span'); title.className = 'p-title'; title.textContent = opts.title;
    const tools = document.createElement('span'); tools.className = 'p-tools';
    for (const t of opts.tools ?? []) tools.append(t);
    const pin = button('◇', 'Keep on screen', () => { el.classList.toggle('pinned'); pin.textContent = el.classList.contains('pinned') ? '◆' : '◇'; });
    const close = button('✕', 'Close', () => closePanel(el));
    tools.append(pin, close);
    head.append(kind, title, tools);
    const body = document.createElement('div');
    body.className = 'p-body';
    el.append(head, body);
    drag(el, head);
    layer.append(el);
    return { el, body };
  }
  function button(text: string, title: string, onClick: () => void) {
    const b = document.createElement('button');
    b.className = 'p-btn'; b.textContent = text; b.title = title; b.setAttribute('aria-label', title);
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
    if (answer?.el === el) { if (!answer.done) api.stop(); answer = null; }
    setTimeout(() => { el.remove(); maybeIdle(); }, 180);
  }
  /** Clear the screen for a new answer, keeping pinned cards. */
  function clearUnpinned() {
    layer.querySelectorAll<HTMLElement>('.panel:not(.pinned):not(.ask)').forEach(closePanel);
  }
  function clearAll() {
    layer.querySelectorAll<HTMLElement>('.panel').forEach(closePanel);
    closeAsk();
  }
  function maybeIdle() {
    if (!ask && !layer.querySelector('.panel:not(.closing)')) { setInteractive(false); api.idle(); }
  }

  // ---- the prompt at the cursor -------------------------------------------------------------------------------
  function openAsk() {
    closeAsk();
    const el = document.createElement('form');
    el.className = 'panel ask hit';
    el.innerHTML = '';
    const mark = document.createElement('span'); mark.className = 'a-mark'; mark.textContent = '›';
    const input = document.createElement('textarea');
    input.rows = 1; input.placeholder = hasKey ? 'Ask about anything…' : 'Sign in first: press Enter to open the panel'; input.spellcheck = true;
    const eye = document.createElement('button');
    eye.type = 'button'; eye.className = 'a-eye'; eye.title = 'Include my screen (Tab)';
    const hint = document.createElement('div'); hint.className = 'a-hint';
    hint.textContent = 'ENTER ASK · TAB SCREEN · ESC CLOSE';
    el.append(mark, input, eye, hint);
    layer.append(el);
    const sync = () => { eye.textContent = screenOn ? 'SCREEN ●' : 'SCREEN ○'; eye.classList.toggle('on', screenOn); };
    sync();
    const toggleScreen = () => { screenOn = !screenOn; sync(); api.setScreen(screenOn); input.focus(); };
    eye.addEventListener('click', toggleScreen);

    // Just below-right of the cursor, so it doesn't cover what you're pointing at; flipped near the edges.
    const w = 420;
    el.style.width = w + 'px';
    let x = cursor.x + 14, y = cursor.y + 18;
    if (x + w > view.width - GAP) x = cursor.x - w - 14;
    if (y + 90 > view.height - GAP) y = cursor.y - 90;
    el.style.left = Math.max(GAP, x) + 'px';
    el.style.top = Math.max(GAP, y) + 'px';

    const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
      else if (e.key === 'Tab') { e.preventDefault(); toggleScreen(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAsk(); maybeIdle(); }
    });
    el.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    ask = { el, input };
    setTimeout(() => input.focus(), 0);
  }
  function closeAsk() {
    if (!ask) return;
    ask.el.remove();
    ask = null;
  }

  async function submit() {
    if (!ask) return;
    if (!hasKey) { api.openPanel(); closeAsk(); maybeIdle(); return; }
    const q = ask.input.value.trim();
    if (!q) return;
    const at = { x: ask.el.offsetLeft, y: ask.el.offsetTop };
    const withScreen = screenOn;
    closeAsk();
    clearUnpinned();
    await new Promise((r) => setTimeout(r, 0));

    // The answer card takes the prompt's place.
    const copy = button('⧉', 'Copy answer', () => { if (answer) navigator.clipboard.writeText(answer.text); });
    const fresh = button('⟲', 'New topic (forget this conversation)', () => { api.reset(); clearAll(); maybeIdle(); });
    const { el, body } = panel({ kind: 'GHOST', title: '', width: 420, cls: 'answer', tools: [copy, fresh] });
    const qEl = document.createElement('div'); qEl.className = 'q'; qEl.textContent = q;
    const status = document.createElement('div'); status.className = 'status'; status.textContent = withScreen ? 'READING SCREEN' : 'THINKING';
    const text = document.createElement('div'); text.className = 'body a-text';
    body.append(qEl, status, text);
    el.style.left = at.x + 'px'; el.style.top = at.y + 'px';
    el.classList.add('busy');
    // Keep it on screen as it grows.
    const keepInside = new ResizeObserver(() => {
      const r = rectOf(el);
      if (r.y + r.h > view.height - GAP) el.style.top = Math.max(GAP, view.height - GAP - r.h) + 'px';
      // If the growing answer now covers a visual you haven't moved, find that visual a new spot.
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
      e.visuals.forEach((v, i) => setTimeout(() => showVisual(v, a.el), i * 140));
    } else if (e.type === 'done') {
      a.done = true;
      a.el.classList.remove('busy');
      a.el.querySelector('.status')?.remove();
      a.body.innerHTML = renderMarkdown(a.text.trim() || (e.stopped ? '— halted —' : ''));
      if (!a.text.trim() && !e.stopped && !layer.querySelector('.panel.visual')) a.body.textContent = '(no answer)';
    } else {
      a.done = true;
      a.el.classList.remove('busy');
      a.el.querySelector('.status')?.remove();
      a.body.textContent = e.message;
      a.el.classList.add('error');
      if (e.code === 'auth') { hasKey = false; }
    }
  });

  function showVisual(v: Visual, near: HTMLElement) {
    const width = WIDTH[v.size ?? 'normal'];
    const n = String(++serial).padStart(2, '0');
    const { el, body } = panel({ kind: `${KIND_NAME[v.kind]} · ${n}`, title: v.title ?? '', width, cls: `visual v-${v.kind}` });
    el.style.left = '-9999px';
    const render = window.GL.render[v.kind];
    try {
      const cleanup = render?.(body, v, width - 28);
      if (cleanup) cleanups.set(el, cleanup);
    } catch (err) {
      body.textContent = `Couldn't draw this ${v.kind}.`;
      console.error(err);
    }
    // Measure, then place near the answer card.
    requestAnimationFrame(() => {
      const r = rectOf(near);
      place(el, { x: r.x + r.w / 2, y: r.y + r.h / 2 });
      el.classList.add('in');
    });
  }

  // ---- open / close -------------------------------------------------------------------------------------------
  api.onOpen((o) => {
    view = { width: o.width, height: o.height };
    cursor = { x: o.x, y: o.y };
    hasKey = o.hasKey;
    screenOn = o.screen;
    if (o.reset) layer.querySelectorAll<HTMLElement>('.panel').forEach((p) => p.remove());
    openAsk();
    setInteractive(false); // the cursor isn't over the prompt; clicks elsewhere still go to your apps
  });
  api.onBlur(() => {
    // Clicked into another app: drop an empty prompt, keep everything else.
    if (ask && !ask.input.value.trim()) { closeAsk(); maybeIdle(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (answer && !answer.done) { api.stop(); return; }
    clearAll();
    maybeIdle();
  });
})();

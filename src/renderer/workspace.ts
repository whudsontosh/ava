// The Workspace window: pages, the trail of step cards (rendered with KaTeX), the live graph and sliders (evaluated
// with mathjs), and the ask box.
(() => {
  const api = window.ws;
  type Page = import('../shared/api').WsPage;
  type StepT = import('../shared/api').WsStep;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  };
  const COLORS = ['#5fd3e0', '#9fefc8', '#f2c46b', '#ff7a7a', '#b79cff', '#e4fff9'];
  const BADGE: Record<StepT['check'], string> = { exact: '✓ EXACT', checked: '✓ CHECKED', failed: '✗ LOOKS WRONG', unchecked: '? NOT CHECKED', given: 'GIVEN' };
  const BADGE_TIP: Record<StepT['check'], string> = {
    exact: 'Worked out by the maths engine', checked: "Ava's own step, confirmed by the engine with numbers", failed: "Ava's own step, and the numbers say it's wrong",
    unchecked: "Couldn't be checked", given: 'From the question',
  };

  let page: Page | null = null;
  let seen = new Set<string>();
  let selected: string | null = null;
  let busy: string | null = null;
  let withScreen = false;
  let replyText = '';

  $('w-close').addEventListener('click', () => api.close());
  $('w-min').addEventListener('click', () => api.minimize());
  $('w-max').addEventListener('click', () => api.toggleMaximize());

  // ---- pages ---------------------------------------------------------------------------------------------------------
  async function drawPages() {
    const list = await api.list();
    const ul = $('pages');
    ul.replaceChildren();
    for (const p of list) {
      const li = el('li', p.id === page?.id ? 'on' : '', undefined, ul);
      const t = el('div', 't', undefined, li);
      el('b', '', p.title, t);
      el('small', '', `${p.steps} step${p.steps === 1 ? '' : 's'}`, t);
      li.addEventListener('click', () => void show(p.id));
      li.addEventListener('dblclick', () => {
        const inp = el('input'); inp.value = p.title; t.replaceChildren(inp); inp.focus(); inp.select();
        const done = async (save: boolean) => { if (save && inp.value.trim()) await api.rename(p.id, inp.value.trim()); void drawPages(); crumb(); };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') void done(true); if (e.key === 'Escape') void done(false); e.stopPropagation(); });
        inp.addEventListener('blur', () => void done(true));
      });
      const x = el('button', '', '✕', li); x.title = 'Delete this page';
      x.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!x.classList.contains('sure')) { x.classList.add('sure'); x.textContent = 'DELETE?'; setTimeout(() => { x.classList.remove('sure'); x.textContent = '✕'; }, 3000); return; }
        const next = await api.remove(p.id);
        await show(next.id);
      });
    }
  }
  $('new-page').addEventListener('click', async () => { const p = await api.create(); await show(p.id); $<HTMLTextAreaElement>('ask-text').focus(); });

  async function show(id: string) {
    const p = await api.open(id);
    if (!p) return;
    seen = new Set(p.steps.map((s) => s.id));
    selected = null;
    setPage(p, false);
    void drawPages();
  }
  function crumb() { $('crumb').textContent = page ? `// ${page.title.toUpperCase()}` : ''; }

  function setPage(p: Page, animate = true) {
    const fresh = animate ? p.steps.filter((s) => !seen.has(s.id)).map((s) => s.id) : [];
    page = p;
    for (const s of p.steps) seen.add(s.id);
    crumb();
    drawTrail(new Set(fresh));
    drawSliders();
    if (fresh.length || !animate) fitIfNeeded();
    drawGraph();
  }

  // ---- step cards ------------------------------------------------------------------------------------------------------
  function depthOf(steps: StepT[]): Map<string, number> {
    const d = new Map<string, number>();
    const firstChild = new Map<string, string>();
    for (const s of steps) if (s.parent && !firstChild.has(s.parent)) firstChild.set(s.parent, s.id);
    for (const s of steps) d.set(s.id, s.parent ? (d.get(s.parent) ?? 0) + (firstChild.get(s.parent) === s.id ? 0 : 1) : 0);
    return d;
  }

  function mathInto(host: HTMLElement, tex: string) {
    try { window.katex.render(tex, host, { displayMode: true, throwOnError: false, strict: 'ignore', trust: false }); }
    catch { host.textContent = tex; }
  }

  function liveValue(s: StepT): string | null {
    if (!page?.sliders.length || !['expr', 'number'].includes(s.kind)) return null;
    const scope = Object.fromEntries(page.sliders.map((x) => [x.name, x.value]));
    const used = page.sliders.filter((x) => new RegExp(`\\b${x.name}\\b`).test(s.input));
    if (!used.length) return null;
    const v = evalAt(s.input, scope);
    return v === null ? null : `with ${used.map((x) => `${x.name} = ${round(x.value)}`).join(', ')}: = ${round(v)}`;
  }

  function drawTrail(fresh = new Set<string>()) {
    const trail = $('trail');
    const atBottom = trail.scrollHeight - trail.scrollTop - trail.clientHeight < 80;
    trail.replaceChildren();
    if (!page || !page.steps.length) { drawEmpty(trail); return; }
    const depth = depthOf(page.steps);
    let prev: string | null = null;
    for (const s of page.steps) {
      const card = el('div', `card${s.check === 'failed' ? ' failed' : ''}${s.id === selected ? ' sel' : ''}${(depth.get(s.id) ?? 0) > 0 ? ' branch' : ''}${fresh.has(s.id) ? ' fresh' : ''}`, undefined, trail);
      card.style.marginLeft = `${Math.min(6, depth.get(s.id) ?? 0) * 26}px`;
      card.dataset.id = s.id;
      const head = el('div', 'head', undefined, card);
      el('span', 'id', s.id, head);
      el('span', 'label', s.label, head);
      if (s.parent && s.parent !== prev) el('span', 'from', `FROM ${s.parent}`, head);
      const b = el('span', `badge ${s.check}`, BADGE[s.check], head); b.title = BADGE_TIP[s.check];
      const x = el('button', 'x', '✕', head); x.title = 'Remove this step (and what came from it)';
      x.addEventListener('click', async (e) => { e.stopPropagation(); if (page) { const p = await api.removeStep(page.id, s.id); if (p) setPage(p, false); } });
      if (s.kind === 'note') el('div', 'text', s.input, card);
      else mathInto(el('div', 'math', undefined, card), s.latex || s.input);
      if (s.value && s.kind !== 'number' && !s.latex.includes(s.value)) el('div', 'val', `≈ ${s.value}`, card);
      const live = liveValue(s);
      if (live) el('div', 'live', live, card);
      if (s.why) el('div', 'why', s.why, card);
      if (s.note) el('div', 'note', s.note, card);
      card.addEventListener('click', () => { selected = selected === s.id ? null : s.id; drawTrail(); about(); });
      prev = s.id;
    }
    if (atBottom || fresh.size) trail.scrollTo({ top: trail.scrollHeight, behavior: fresh.size ? 'smooth' : 'auto' });
  }

  function drawEmpty(trail: HTMLElement) {
    const box = el('div', 'empty', undefined, trail);
    el('b', '', 'AN EMPTY PAGE', box);
    el('span', '', 'Ask Ava to put a question here, then tell her what to do with it. The maths engine works out each step; graphs and sliders appear on the right.', box);
    const tries = el('div', 'tries', undefined, box);
    for (const t of ['Differentiate x^2 sin(x), then graph it with its derivative', 'Solve x^2 - 5x + 6 = 0 and show the roots on a graph', 'Integrate x·e^x by parts and check it', 'Eigenvalues of the matrix [[2, 1], [1, 2]]', 'v = u + a·t: rearrange for t, then put in v = 20, u = 5, a = 3']) {
      const b = el('button', '', t, tries) as HTMLButtonElement; b.type = 'button';
      b.addEventListener('click', () => { $<HTMLTextAreaElement>('ask-text').value = t; void submit(); });
    }
  }

  function about() {
    $('about').hidden = !selected;
    if (selected) $('about-text').textContent = `ABOUT ${selected}: your question refers to this step`;
  }
  $('about-x').addEventListener('click', () => { selected = null; drawTrail(); about(); });

  // ---- sliders -----------------------------------------------------------------------------------------------------------
  function drawSliders() {
    const box = $('sliders');
    box.replaceChildren();
    for (const s of page?.sliders ?? []) {
      const row = el('div', 'slider', undefined, box);
      el('b', '', s.name, row);
      const r = el('input') as HTMLInputElement; r.type = 'range'; r.min = String(s.min); r.max = String(s.max); r.step = String(s.step); r.value = String(s.value);
      const n = el('input') as HTMLInputElement; n.type = 'number'; n.step = String(s.step); n.value = String(round(s.value));
      row.append(r, n);
      const set = (v: number, save: boolean) => {
        if (!Number.isFinite(v) || !page) return;
        s.value = v; r.value = String(v); n.value = String(round(v));
        drawGraph();
        for (const c of document.querySelectorAll<HTMLElement>('.card')) {
          const st = page.steps.find((x) => x.id === c.dataset.id);
          const live = st ? liveValue(st) : null;
          const lv = c.querySelector('.live');
          if (live && lv) lv.textContent = live;
        }
        if (save) void api.slider(page.id, s.name, v);
      };
      r.addEventListener('input', () => set(Number(r.value), false));
      r.addEventListener('change', () => set(Number(r.value), true));
      n.addEventListener('change', () => set(Number(n.value), true));
    }
  }

  // ---- maths in the page (graphs and live values) -------------------------------------------------------------------
  const compiled = new Map<string, { evaluate(scope?: Record<string, unknown>): unknown } | null>();
  function compile(expr: string) {
    if (!compiled.has(expr)) { try { compiled.set(expr, window.math.compile(expr.replace(/\bln\(/g, 'log('))); } catch { compiled.set(expr, null); } }
    return compiled.get(expr) ?? null;
  }
  function evalAt(expr: string, scope: Record<string, number>): number | null {
    const c = compile(expr);
    if (!c) return null;
    try { const v = c.evaluate({ e: Math.E, pi: Math.PI, ...scope }); const n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : null; } catch { return null; }
  }
  const round = (v: number) => Number(v.toPrecision(6));

  // ---- the graph ---------------------------------------------------------------------------------------------------------
  const canvas = $<HTMLCanvasElement>('graph');
  const ctx = canvas.getContext('2d')!;
  let view = { x: [-10, 10] as [number, number], y: [-6, 6] as [number, number] };
  let viewFor = '';

  function scope(): Record<string, number> { return Object.fromEntries((page?.sliders ?? []).map((s) => [s.name, s.value])); }

  /** On a new page or new plots, fit the view: x from the page, y from the curves. */
  function fitIfNeeded(force = false) {
    if (!page) return;
    const key = `${page.id}|${page.graph.plots.map((p) => p.expr).join('|')}|${page.graph.x.join(',')}`;
    if (!force && key === viewFor) return;
    viewFor = key;
    view.x = [...page.graph.x];
    if (page.graph.y) { view.y = [...page.graph.y]; return; }
    const ys: number[] = [];
    const sc = scope();
    for (const p of page.graph.plots) for (let i = 0; i <= 200; i++) { const x = view.x[0] + ((view.x[1] - view.x[0]) * i) / 200; const y = evalAt(p.expr, { ...sc, x }); if (y !== null) ys.push(y); }
    for (const pt of page.graph.points) ys.push(pt.y);
    if (ys.length < 2) { view.y = [-(view.x[1] - view.x[0]) * 0.3, (view.x[1] - view.x[0]) * 0.3]; return; }
    ys.sort((a, b) => a - b);
    let lo = ys[Math.floor(ys.length * 0.03)], hi = ys[Math.ceil(ys.length * 0.97) - 1];
    if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12;
    view.y = [Math.min(lo - pad, 0 < lo ? -pad : lo - pad), Math.max(hi + pad, hi < 0 ? pad : hi + pad)];
  }

  function niceStep(span: number, px: number) {
    const raw = span / Math.max(2, px / 70);
    const p = 10 ** Math.floor(Math.log10(raw));
    for (const m of [1, 2, 5, 10]) if (raw <= m * p) return m * p;
    return 10 * p;
  }

  function drawGraph() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const plots = page?.graph.plots ?? [];
    $('graph-empty').hidden = plots.length > 0;
    $('legend').replaceChildren();
    const X = (x: number) => ((x - view.x[0]) / (view.x[1] - view.x[0])) * W;
    const Y = (y: number) => H - ((y - view.y[0]) / (view.y[1] - view.y[0])) * H;
    // grid and axes
    const sx = niceStep(view.x[1] - view.x[0], W), sy = niceStep(view.y[1] - view.y[0], H);
    ctx.lineWidth = 1;
    ctx.font = '10px "Share Tech Mono", monospace';
    ctx.fillStyle = 'rgba(191, 237, 230, .55)';
    for (let x = Math.ceil(view.x[0] / sx) * sx; x <= view.x[1]; x += sx) {
      ctx.strokeStyle = Math.abs(x) < sx / 1e6 ? 'rgba(191,237,230,.55)' : 'rgba(95,211,224,.09)';
      ctx.beginPath(); ctx.moveTo(Math.round(X(x)) + 0.5, 0); ctx.lineTo(Math.round(X(x)) + 0.5, H); ctx.stroke();
      if (Math.abs(x) > sx / 1e6) ctx.fillText(String(round(x)), X(x) + 3, Math.min(H - 4, Math.max(12, Y(0) + 12)));
    }
    for (let y = Math.ceil(view.y[0] / sy) * sy; y <= view.y[1]; y += sy) {
      ctx.strokeStyle = Math.abs(y) < sy / 1e6 ? 'rgba(191,237,230,.55)' : 'rgba(95,211,224,.09)';
      ctx.beginPath(); ctx.moveTo(0, Math.round(Y(y)) + 0.5); ctx.lineTo(W, Math.round(Y(y)) + 0.5); ctx.stroke();
      if (Math.abs(y) > sy / 1e6) ctx.fillText(String(round(y)), Math.min(W - 30, Math.max(3, X(0) + 4)), Y(y) - 3);
    }
    if (!page) return;
    const sc = scope();
    const colorOf = (id: string) => COLORS[Math.max(0, plots.findIndex((p) => p.id === id)) % COLORS.length];
    // shaded area (an integral)
    const area = page.graph.area;
    const ap = area ? plots.find((p) => p.id === area.plot) : null;
    if (area && ap) {
      ctx.fillStyle = 'rgba(242, 196, 107, .22)';
      ctx.beginPath(); ctx.moveTo(X(area.from), Y(0));
      const n = 200;
      for (let i = 0; i <= n; i++) { const x = area.from + ((area.to - area.from) * i) / n; const y = evalAt(ap.expr, { ...sc, x }); ctx.lineTo(X(x), Y(y ?? 0)); }
      ctx.lineTo(X(area.to), Y(0)); ctx.closePath(); ctx.fill();
    }
    // the curves
    for (const p of plots) {
      ctx.strokeStyle = colorOf(p.id); ctx.lineWidth = 2;
      ctx.beginPath();
      let pen = false, lastY = 0;
      for (let px = 0; px <= W; px += 1) {
        const x = view.x[0] + (px / W) * (view.x[1] - view.x[0]);
        const y = evalAt(p.expr, { ...sc, x });
        if (y === null) { pen = false; continue; }
        const py = Y(y);
        // a jump of several screens is an asymptote: lift the pen
        if (!pen || Math.abs(py - lastY) > H * 2) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        pen = true; lastY = py;
      }
      ctx.stroke();
      const lg = el('span', '', `— ${p.label}`, $('legend')); lg.style.color = colorOf(p.id);
    }
    // the tangent line
    const tg = page.graph.tangent;
    const tp = tg ? plots.find((p) => p.id === tg.plot) : null;
    if (tg && tp) {
      const h = 1e-5 * Math.max(1, Math.abs(tg.at));
      const y0 = evalAt(tp.expr, { ...sc, x: tg.at }), y1 = evalAt(tp.expr, { ...sc, x: tg.at + h }), ym = evalAt(tp.expr, { ...sc, x: tg.at - h });
      if (y0 !== null && y1 !== null && ym !== null) {
        const m = (y1 - ym) / (2 * h);
        ctx.strokeStyle = '#f2c46b'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(0, Y(y0 + m * (view.x[0] - tg.at))); ctx.lineTo(W, Y(y0 + m * (view.x[1] - tg.at))); ctx.stroke();
        ctx.setLineDash([]);
        dot(X(tg.at), Y(y0), '#f2c46b', `slope ${round(m)} at x = ${round(tg.at)}`);
      }
    }
    for (const pt of page.graph.points) dot(X(pt.x), Y(pt.y), '#e4fff9', pt.label);
    function dot(x: number, y: number, color: string, label: string) {
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
      if (label) {
        ctx.font = '11px "Share Tech Mono", monospace';
        const w = ctx.measureText(label).width;
        // Near the right edge the label goes on the left of the dot.
        const lx = x + w + 20 > W ? x - w - 15 : x + 7;
        ctx.fillStyle = 'rgba(6,17,19,.8)'; ctx.fillRect(lx, y - 17, w + 8, 15);
        ctx.fillStyle = color; ctx.fillText(label, lx + 4, y - 6);
      }
    }
  }

  // pan and zoom (saved shortly after you stop)
  let drag: { x: number; y: number; vx: [number, number]; vy: [number, number] } | null = null;
  let saveView = 0;
  const persistView = () => { clearTimeout(saveView); saveView = window.setTimeout(() => { if (page) void api.view(page.id, view.x, view.y); }, 600); };
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, vx: [...view.x], vy: [...view.y] }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = ((e.clientX - drag.x) / canvas.clientWidth) * (drag.vx[1] - drag.vx[0]);
    const dy = ((e.clientY - drag.y) / canvas.clientHeight) * (drag.vy[1] - drag.vy[0]);
    view.x = [drag.vx[0] - dx, drag.vx[1] - dx]; view.y = [drag.vy[0] + dy, drag.vy[1] + dy];
    drawGraph();
  });
  canvas.addEventListener('pointerup', () => { if (drag) persistView(); drag = null; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = Math.exp(e.deltaY * 0.0015);
    const r = canvas.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = 1 - (e.clientY - r.top) / r.height;
    const cx = view.x[0] + fx * (view.x[1] - view.x[0]), cy = view.y[0] + fy * (view.y[1] - view.y[0]);
    view.x = [cx - (cx - view.x[0]) * k, cx + (view.x[1] - cx) * k];
    view.y = [cy - (cy - view.y[0]) * k, cy + (view.y[1] - cy) * k];
    drawGraph(); persistView();
  }, { passive: false });
  const refit = () => { if (page) { page.graph.y = null; fitIfNeeded(true); drawGraph(); } };
  canvas.addEventListener('dblclick', refit);
  $('fit').addEventListener('click', refit);
  new ResizeObserver(() => drawGraph()).observe(canvas);

  // ---- asking ------------------------------------------------------------------------------------------------------------
  const ta = $<HTMLTextAreaElement>('ask-text');
  $('shot').addEventListener('click', () => { withScreen = !withScreen; $('shot').setAttribute('aria-pressed', String(withScreen)); });
  ta.addEventListener('input', () => { ta.style.height = ''; ta.style.height = `${Math.min(160, ta.scrollHeight)}px`; });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void submit(); } });
  $('ask').addEventListener('submit', (e) => { e.preventDefault(); void submit(); });
  $('stop').addEventListener('click', () => void api.stop());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && busy) void api.stop(); });

  function setBusy(id: string | null) { busy = id; $('stop').hidden = !id; $<HTMLButtonElement>('send').disabled = !!id; $('reply').classList.toggle('thinking', !!id); }

  async function submit() {
    const q = ta.value.trim();
    if (!q || busy) return;
    ta.value = ''; ta.style.height = '';
    const text = selected ? `(About step ${selected}.) ${q}` : q;
    replyText = '';
    const reply = $('reply'); reply.hidden = false; reply.replaceChildren();
    setBusy('pending');
    const r = await api.ask(text, withScreen);
    if (withScreen) { withScreen = false; $('shot').setAttribute('aria-pressed', 'false'); }
    if ('error' in r) { setBusy(null); el('p', '', r.error, reply); return; }
    setBusy(r.id);
  }

  api.onChat((e) => {
    if (busy !== e.id && busy !== 'pending') return;
    const reply = $('reply');
    if (e.type === 'delta') { replyText += e.text; reply.innerHTML = renderMarkdown(replyText); reply.hidden = false; reply.scrollTop = reply.scrollHeight; }
    if (e.type === 'done' || e.type === 'error') {
      setBusy(null);
      if (e.type === 'error') el('p', '', `⚠ ${e.message}`, reply);
      if (!replyText.trim() && e.type === 'done') reply.hidden = true;
      $('status').hidden = true;
    }
  });
  api.onConfirm((c) => {
    const reply = $('reply'); reply.hidden = false;
    const box = el('div', 'confirm', undefined, reply);
    el('b', '', c.title, box); el('span', '', c.detail, box);
    const row = el('div', 'row', undefined, box);
    const no = el('button', 'btn', "DON'T", row), yes = el('button', 'btn primary', 'ALLOW', row);
    const answer = (v: boolean) => { box.remove(); api.confirm(c.id, v); };
    yes.addEventListener('click', () => answer(true)); no.addEventListener('click', () => answer(false));
  });
  api.onStatus((t) => { $('status').hidden = !t; $('status').textContent = t ? `▲ ${t.toUpperCase()}` : ''; });
  api.onChanged(async (id) => {
    if (page && id === page.id) { const p = await api.get(id); if (p) setPage(p); else { const c = await api.current(); await show(c.id); } }
    void drawPages();
  });
  api.onShow((id) => void show(id));

  void (async () => { const c = await api.current(); await show(c.id); })();
})();

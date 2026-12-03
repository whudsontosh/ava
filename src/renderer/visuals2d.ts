// The overlay's 2D visuals: card, mind map, flow diagram, chart, timeline, table and steps.
// All text goes in through textContent / SVG text nodes, never as HTML, except Markdown cards, which go through the
// escaping renderer in markdown.ts. Colours come from theme.css through tone-* classes.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const R: Partial<Record<Visual['kind'], Renderer>> = {};

  // ---- helpers ---------------------------------------------------------------------------------------------
  const measureCtx = document.createElement('canvas').getContext('2d')!;
  function textWidth(t: string, font: string) { measureCtx.font = font; return measureCtx.measureText(t).width; }
  function wrap(text: string, max: number, font: string): string[] {
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (textWidth(next, font) <= max || !cur) cur = next;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    // A single word wider than the line gets cut with an ellipsis.
    return lines.map((l) => {
      if (textWidth(l, font) <= max) return l;
      while (l.length > 1 && textWidth(l + '…', font) > max) l = l.slice(0, -1);
      return l + '…';
    });
  }
  function toneColor(t: Tone | undefined, fallback: Tone = 'amber') {
    return getComputedStyle(document.documentElement).getPropertyValue(`--tone-${t ?? fallback}`).trim() || '#ff9a3c';
  }
  function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    parent?.append(el);
    return el;
  }
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string, parent?: Element): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  }
  /** Multi-line SVG text, centred on (x, y). */
  function label(parent: Element, lines: string[], x: number, y: number, lh: number, cls: string, anchor = 'middle') {
    const t = svg('text', { x, y: y - ((lines.length - 1) * lh) / 2, class: cls, 'text-anchor': anchor, 'dominant-baseline': 'central' }, parent);
    lines.forEach((l, i) => { const s = svg('tspan', { x, dy: i ? lh : 0 }, t); s.textContent = l; });
    return t;
  }
  const toneClass = (t: Tone | undefined, d: Tone = 'amber') => `tone-${t ?? d}`;
  const FONT_BODY = '500 12.5px Barlow, "Segoe UI", sans-serif';
  const FONT_SMALL = '400 11.5px Barlow, "Segoe UI", sans-serif';

  // ---- card ------------------------------------------------------------------------------------------------
  R.card = (host, v: Extract<Visual, { kind: 'card' }>) => {
    const b = el('div', 'v-card body', undefined, host);
    b.innerHTML = renderMarkdown(v.text); // escaped by renderMarkdown
  };

  // ---- mind map --------------------------------------------------------------------------------------------
  R.mindmap = (host, v: Extract<Visual, { kind: 'mindmap' }>, width) => {
    const n = v.branches.length;
    const W = width, H = Math.max(300, Math.min(520, 220 + n * 34));
    const cx = W / 2, cy = H / 2;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'v-svg v-mindmap', width: W, height: H }, host);
    const links = svg('g', {}, s), nodes = svg('g', {}, s);
    const totalItems = v.branches.reduce((a, b) => a + b.items.length, 0);
    const startOpen = totalItems <= 14;

    v.branches.forEach((b, i) => {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2 + (n % 2 ? 0 : Math.PI / n);
      const bx = cx + Math.cos(a) * W * 0.33, by = cy + Math.sin(a) * H * 0.31;
      const tc = toneClass(b.tone, (['amber', 'teal', 'blue', 'pink', 'white', 'rust'] as Tone[])[i % 6]);
      const path = svg('path', { d: `M${cx},${cy} Q${(cx + bx) / 2 + Math.sin(a) * 18},${(cy + by) / 2 - Math.cos(a) * 18} ${bx},${by}`, class: `mm-link ${tc}` }, links);
      path.style.animationDelay = `${i * 60}ms`;

      const g = svg('g', { class: `mm-branch ${tc}`, tabindex: 0 }, nodes);
      g.style.animationDelay = `${120 + i * 60}ms`;
      const lines = wrap(b.text, 96, FONT_BODY).slice(0, 2);
      const bw = Math.max(...lines.map((l) => textWidth(l, FONT_BODY))) + 22, bh = lines.length * 15 + 12;
      svg('rect', { x: bx - bw / 2, y: by - bh / 2, width: bw, height: bh, class: 'mm-node' }, g);
      label(g, lines, bx, by, 15, 'mm-text');
      if (b.items.length) {
        const badge = svg('text', { x: bx + bw / 2 - 2, y: by - bh / 2 - 4, class: 'mm-count', 'text-anchor': 'end' }, g);
        badge.textContent = `+${b.items.length}`;
        // Items fan out away from the centre.
        const up = Math.sin(a) < -0.2, side = Math.cos(a);
        const items = svg('g', { class: 'mm-items' }, g);
        b.items.forEach((it, j) => {
          const iy = up ? by - bh / 2 - 12 - (b.items.length - 1 - j) * 15 : by + bh / 2 + 12 + j * 15;
          const parts = wrap(it, 150, FONT_SMALL);
          const txt = parts.length > 1 ? parts[0].replace(/…$/, '') + '…' : parts[0];
          // Centre under the branch, then nudge so the whole line stays inside the card.
          const tw = textWidth(txt, FONT_SMALL);
          const ix = Math.max(4 + tw / 2, Math.min(W - 4 - tw / 2, bx + (Math.abs(side) < 0.3 ? 0 : side > 0 ? tw / 2 - bw / 2 + 6 : bw / 2 - 6 - tw / 2)));
          const t = svg('text', { x: ix, y: iy, class: 'mm-item', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, items);
          t.textContent = txt;
          if (parts.length > 1) { const tip = svg('title', {}, t); tip.textContent = it; }
        });
        if (startOpen) g.classList.add('open');
        const toggle = () => g.classList.toggle('open');
        g.addEventListener('click', toggle);
        g.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') toggle(); });
      }
    });

    const cl = wrap(v.center, 120, '400 11px Michroma, sans-serif').slice(0, 3);
    const cw = Math.max(...cl.map((l) => textWidth(l, '400 11px Michroma, sans-serif'))) + 30, ch = cl.length * 16 + 18;
    const c = svg('g', { class: 'mm-center' }, nodes);
    svg('rect', { x: cx - cw / 2, y: cy - ch / 2, width: cw, height: ch }, c);
    label(c, cl, cx, cy, 16, 'mm-center-text');
  };

  // ---- flow diagram ----------------------------------------------------------------------------------------
  R.flow = (host, v: Extract<Visual, { kind: 'flow' }>, width) => {
    // Layers by longest path from the starts (cycle-safe: a node's layer is fixed the first time it's reached deep enough).
    const ids = v.nodes.map((n) => n.id);
    const incoming = new Map(ids.map((id) => [id, 0]));
    v.links.forEach((l) => incoming.set(l.to, (incoming.get(l.to) ?? 0) + 1));
    const layer = new Map<string, number>();
    const starts = ids.filter((id) => !incoming.get(id));
    (starts.length ? starts : [ids[0]]).forEach((id) => layer.set(id, 0));
    for (let pass = 0; pass < ids.length; pass++) {
      let changed = false;
      for (const l of v.links) {
        const a = layer.get(l.from);
        if (a === undefined) continue;
        const b = layer.get(l.to);
        if ((b === undefined || b < a + 1) && a + 1 < ids.length) { layer.set(l.to, a + 1); changed = true; }
      }
      if (!changed) break;
    }
    ids.forEach((id) => { if (!layer.has(id)) layer.set(id, 0); });
    const layers: string[][] = [];
    ids.forEach((id) => { (layers[layer.get(id)!] ??= []).push(id); });
    const rows = layers.filter(Boolean);

    const down = v.dir !== 'right';
    const maxText = down ? Math.min(150, (width - 40) / Math.max(...rows.map((r) => r.length)) - 24) : 120;
    const box = new Map<string, { w: number; h: number; lines: string[] }>();
    v.nodes.forEach((n) => {
      const lines = wrap(n.text, Math.max(60, maxText), FONT_BODY).slice(0, 3);
      const w = Math.max(...lines.map((l) => textWidth(l, FONT_BODY))) + (n.shape === 'diamond' ? 44 : 26);
      const h = lines.length * 15 + (n.shape === 'diamond' ? 30 : 16);
      box.set(n.id, { w, h, lines });
    });
    const gapMain = 46, gapCross = 22;
    const pos = new Map<string, { x: number; y: number }>();
    let main = 20, crossMax = 0;
    const rowSizes = rows.map((r) => r.reduce((a, id) => a + (down ? box.get(id)!.w : box.get(id)!.h) + gapCross, -gapCross));
    crossMax = Math.max(...rowSizes);
    rows.forEach((r, ri) => {
      const thick = Math.max(...r.map((id) => (down ? box.get(id)!.h : box.get(id)!.w)));
      let cross = 20 + (crossMax - rowSizes[ri]) / 2;
      r.forEach((id) => {
        const b = box.get(id)!;
        const along = down ? b.w : b.h;
        pos.set(id, down ? { x: cross + along / 2, y: main + thick / 2 } : { x: main + thick / 2, y: cross + along / 2 });
        cross += along + gapCross;
      });
      main += thick + gapMain;
    });
    const W = down ? crossMax + 40 : main - gapMain + 20;
    const H = down ? main - gapMain + 20 : crossMax + 40;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'v-svg v-flow', width: Math.min(width, W), height: Math.min(width, W) * (H / W) }, host);
    const defs = svg('defs', {}, s);
    const mk = svg('marker', { id: `arr-${Math.random().toString(36).slice(2)}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    svg('path', { d: 'M0,0 L10,5 L0,10 z', class: 'fl-arrow' }, mk);
    const gl = svg('g', {}, s), gn = svg('g', {}, s);

    // Where a line from a node's centre towards (tx, ty) leaves its box.
    const edge = (id: string, tx: number, ty: number) => {
      const p = pos.get(id)!, b = box.get(id)!;
      const dx = tx - p.x, dy = ty - p.y;
      const k = Math.min(Math.abs((b.w / 2) / (dx || 1e-6)), Math.abs((b.h / 2) / (dy || 1e-6)));
      return { x: p.x + dx * Math.min(k, 1), y: p.y + dy * Math.min(k, 1) };
    };
    v.links.forEach((l, i) => {
      const a = pos.get(l.from)!, b = pos.get(l.to)!;
      const p1 = edge(l.from, b.x, b.y), p2 = edge(l.to, a.x, a.y);
      const back = down ? b.y <= a.y : b.x <= a.x; // a loop back up: bend it out to the side
      const bend = back ? 60 : 0;
      const mx = (p1.x + p2.x) / 2 + (down ? bend : 0), my = (p1.y + p2.y) / 2 + (down ? 0 : bend);
      const d = `M${p1.x},${p1.y} Q${mx},${my} ${p2.x},${p2.y}`;
      const path = svg('path', { d, class: 'fl-link', 'marker-end': `url(#${mk.id})` }, gl);
      path.style.animationDelay = `${150 + i * 50}ms`;
      // A dot travelling along the link shows the direction of flow.
      const dot = svg('circle', { r: 2.2, class: 'fl-dot' }, gl);
      // A few trips, then it rests at the arrow (endless motion would keep the whole overlay redrawing).
      const am = svg('animateMotion', { dur: `${2.2 + (i % 3) * 0.3}s`, repeatCount: '4', fill: 'freeze', path: d, begin: `${(i * 0.37) % 2}s` }, dot);
      void am;
      if (l.label) {
        const tx = (p1.x + 2 * mx + p2.x) / 4, ty = (p1.y + 2 * my + p2.y) / 4;
        const w = textWidth(l.label, FONT_SMALL) + 10;
        svg('rect', { x: tx - w / 2, y: ty - 8, width: w, height: 16, class: 'fl-label-bg' }, gl);
        const t = svg('text', { x: tx, y: ty, class: 'fl-label', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, gl);
        t.textContent = l.label;
      }
    });
    v.nodes.forEach((n, i) => {
      const p = pos.get(n.id)!, b = box.get(n.id)!;
      const g = svg('g', { class: `fl-node ${toneClass(n.tone, n.shape === 'diamond' ? 'teal' : n.shape === 'round' ? 'white' : 'amber')}` }, gn);
      g.style.animationDelay = `${i * 45}ms`;
      if (n.shape === 'diamond') svg('polygon', { points: `${p.x},${p.y - b.h / 2} ${p.x + b.w / 2},${p.y} ${p.x},${p.y + b.h / 2} ${p.x - b.w / 2},${p.y}` }, g);
      else svg('rect', { x: p.x - b.w / 2, y: p.y - b.h / 2, width: b.w, height: b.h, rx: n.shape === 'round' ? b.h / 2 : 0 }, g);
      label(g, b.lines, p.x, p.y, 15, 'fl-text');
    });
  };

  // ---- chart -----------------------------------------------------------------------------------------------
  function niceTicks(lo: number, hi: number, count = 5): number[] {
    if (lo === hi) { lo -= 1; hi += 1; }
    const step0 = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(step0));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) ?? 10 * mag;
    const out: number[] = [];
    // From the tick at or below lo to the tick at or above hi, so the data always fits inside the axis.
    const end = Math.ceil(hi / step - 1e-9) * step;
    for (let t = Math.floor(lo / step + 1e-9) * step; t <= end + step * 1e-9; t += step) out.push(+t.toPrecision(12));
    return out;
  }
  const fmt = (n: number) => (Math.abs(n) >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.abs(n) >= 1e4 ? (n / 1e3).toFixed(0) + 'k' : +n.toPrecision(4) + '');

  R.chart = (host, v: Extract<Visual, { kind: 'chart' }>, width) => {
    if (v.type === 'bar') {
      const W = width, rowH = 26, labelW = Math.min(140, Math.max(...v.bars.map((b) => textWidth(b.label, FONT_SMALL))) + 12);
      const H = v.bars.length * rowH + 16;
      const max = Math.max(...v.bars.map((b) => Math.abs(b.value)), 1e-9);
      const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'v-svg v-bars', width: W, height: H }, host);
      const barMax = W - labelW - 70;
      v.bars.forEach((b, i) => {
        const y = 8 + i * rowH;
        const t = svg('text', { x: labelW - 8, y: y + rowH / 2, class: 'ch-label', 'text-anchor': 'end', 'dominant-baseline': 'central' }, s);
        t.textContent = wrap(b.label, labelW - 10, FONT_SMALL)[0];
        svg('rect', { x: labelW, y: y + 6, width: barMax, height: rowH - 12, class: 'ch-track' }, s);
        const r = svg('rect', { x: labelW, y: y + 6, width: Math.max(2, (Math.abs(b.value) / max) * barMax), height: rowH - 12, class: `ch-bar ${toneClass(b.tone)}` }, s);
        r.style.animationDelay = `${i * 50}ms`;
        const vt = svg('text', { x: labelW + (Math.abs(b.value) / max) * barMax + 8, y: y + rowH / 2, class: 'ch-value', 'dominant-baseline': 'central' }, s);
        vt.textContent = fmt(b.value) + (v.unit ? ' ' + v.unit : '');
      });
      return;
    }
    const pts = v.series.flatMap((s) => s.points);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const xt = niceTicks(Math.min(...xs), Math.max(...xs)), yt = niceTicks(Math.min(0, ...ys), Math.max(...ys));
    const x0 = Math.min(xt[0], ...xs), x1 = Math.max(xt[xt.length - 1], ...xs), y0 = yt[0], y1 = yt[yt.length - 1];
    const W = width, H = Math.round(width * 0.62), L = 44, Rr = 14, T = v.y_label ? 26 : 14, B = v.x_label ? 40 : 26;
    const X = (x: number) => L + ((x - x0) / (x1 - x0 || 1)) * (W - L - Rr);
    const Y = (y: number) => H - B - ((y - y0) / (y1 - y0 || 1)) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'v-svg v-line', width: W, height: H }, host);
    yt.forEach((t) => {
      svg('line', { x1: L, x2: W - Rr, y1: Y(t), y2: Y(t), class: 'ch-grid' }, s);
      const tx = svg('text', { x: L - 6, y: Y(t), class: 'ch-tick', 'text-anchor': 'end', 'dominant-baseline': 'central' }, s); tx.textContent = fmt(t);
    });
    xt.forEach((t) => {
      if (t < x0 || t > x1) return;
      svg('line', { x1: X(t), x2: X(t), y1: H - B, y2: H - B + 4, class: 'ch-axis' }, s);
      const tx = svg('text', { x: X(t), y: H - B + 14, class: 'ch-tick', 'text-anchor': 'middle' }, s); tx.textContent = fmt(t);
    });
    svg('line', { x1: L, x2: W - Rr, y1: H - B, y2: H - B, class: 'ch-axis' }, s);
    if (v.x_label) { const t = svg('text', { x: (L + W - Rr) / 2, y: H - 6, class: 'ch-axis-label', 'text-anchor': 'middle' }, s); t.textContent = v.x_label; }
    if (v.y_label) { const t = svg('text', { x: 4, y: 9, class: 'ch-axis-label' }, s); t.textContent = v.y_label + (v.unit ? ` (${v.unit})` : ''); }
    v.series.forEach((se, i) => {
      const tc = toneClass(se.tone, (['amber', 'teal', 'blue', 'pink'] as Tone[])[i % 4]);
      const d = se.points.map((p, j) => `${j ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
      const area = `${d} L${X(se.points[se.points.length - 1][0])},${Y(y0)} L${X(se.points[0][0])},${Y(y0)} Z`;
      svg('path', { d: area, class: `ch-area ${tc}` }, s);
      const path = svg('path', { d, class: `ch-path ${tc}` }, s);
      path.style.animationDelay = `${i * 120}ms`;
      if (se.points.length <= 40) se.points.forEach((p) => svg('circle', { cx: X(p[0]), cy: Y(p[1]), r: 2.4, class: `ch-pt ${tc}` }, s));
    });
    if (v.series.some((s) => s.label)) {
      const lg = el('div', 'ch-legend', undefined, host);
      v.series.forEach((se, i) => {
        if (!se.label) return;
        const it = el('span', `ch-key ${toneClass(se.tone, (['amber', 'teal', 'blue', 'pink'] as Tone[])[i % 4])}`, undefined, lg);
        el('i', '', undefined, it); el('span', '', se.label, it);
      });
    }
  };

  // ---- timeline --------------------------------------------------------------------------------------------
  R.timeline = (host, v: Extract<Visual, { kind: 'timeline' }>) => {
    const list = el('ol', 'v-timeline', undefined, host);
    v.events.forEach((e, i) => {
      const li = el('li', '', undefined, list);
      li.style.animationDelay = `${i * 60}ms`;
      el('span', 'tl-when', e.when, li);
      el('span', 'tl-text', e.text, li);
    });
  };

  // ---- table -----------------------------------------------------------------------------------------------
  R.table = (host, v: Extract<Visual, { kind: 'table' }>) => {
    const wrapEl = el('div', 'v-table-wrap', undefined, host);
    const t = el('table', 'v-table', undefined, wrapEl);
    const hr = el('tr', '', undefined, el('thead', '', undefined, t));
    v.columns.forEach((c) => el('th', '', c, hr));
    const tb = el('tbody', '', undefined, t);
    v.rows.forEach((r) => {
      const tr = el('tr', '', undefined, tb);
      r.forEach((c, i) => {
        const td = el(i === 0 ? 'th' : 'td', '', undefined, tr);
        const k = c.trim().toLowerCase();
        if (i > 0 && (k === 'yes' || k === 'no' || k === '✓' || k === '✗')) {
          const yes = k === 'yes' || k === '✓';
          el('span', yes ? 'yes' : 'no', yes ? '✓' : '✕', td);
        } else td.textContent = c;
      });
    });
  };

  // ---- steps (a demonstration played step by step) ---------------------------------------------------------
  R.steps = (host, v: Extract<Visual, { kind: 'steps' }>) => {
    const root = el('div', 'v-steps', undefined, host);
    const bar = el('div', 'st-bar', undefined, root);
    const segs = v.steps.map(() => el('i', '', undefined, bar));
    const stage = el('div', 'st-stage', undefined, root);
    const nav = el('div', 'st-nav', undefined, root);
    const prev = el('button', 'st-btn', '◂', nav);
    const play = el('button', 'st-btn st-play', '❚❚', nav);
    const count = el('span', 'st-count', '', nav);
    const next = el('button', 'st-btn', '▸', nav);
    let i = 0, playing = true, timer = 0;

    const show = (k: number) => {
      i = (k + v.steps.length) % v.steps.length;
      stage.replaceChildren();
      const s = v.steps[i];
      const card = el('div', 'st-card', undefined, stage);
      el('div', 'st-num', String(i + 1).padStart(2, '0'), card);
      const txt = el('div', 'st-body', undefined, card);
      el('div', 'st-title', s.title, txt);
      el('div', 'st-text', s.text, txt);
      segs.forEach((g, j) => { g.className = j < i ? 'done' : j === i ? 'now' : ''; });
      count.textContent = `${String(i + 1).padStart(2, '0')} / ${String(v.steps.length).padStart(2, '0')}`;
      // Restart the progress animation on the current segment.
      root.style.setProperty('--step-ms', `${stepMs(s)}ms`);
      clearTimeout(timer);
      if (playing) timer = window.setTimeout(() => show(i + 1 < v.steps.length ? i + 1 : 0), stepMs(s));
    };
    const stepMs = (s: { title: string; text: string }) => Math.min(9000, 2600 + (s.title.length + s.text.length) * 28);
    const setPlaying = (p: boolean) => { playing = p; play.textContent = p ? '❚❚' : '▶'; root.classList.toggle('paused', !p); show(i); };
    prev.onclick = () => { setPlaying(false); show(i - 1); };
    next.onclick = () => { setPlaying(false); show(i + 1); };
    play.onclick = () => setPlaying(!playing);
    root.tabIndex = 0;
    root.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') prev.click();
      else if (e.key === 'ArrowRight') next.click();
      else if (e.key === ' ') { e.preventDefault(); play.click(); }
    });
    show(0);
    return () => clearTimeout(timer);
  };


  // ---- schedule (a table of your days, from your calendars; ◂ TODAY ▸ moves through them) -------------------
  R.schedule = (host, v0: Extract<Visual, { kind: 'schedule' }>) => {
    const root = el('div', 'v-sched', undefined, host);
    let v = v0, busy = false;
    const parse = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const rangeLabel = (a: Date, b: Date) => {
      const o: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
      return +a === +b ? a.toLocaleDateString(undefined, { weekday: 'long', ...o }) : `${a.toLocaleDateString(undefined, o)} – ${b.toLocaleDateString(undefined, { ...o, year: 'numeric' })}`;
    };

    async function go(from: Date, to: Date) {
      if (busy || !window.overlay?.schedule) return;
      busy = true; root.classList.add('loading');
      try { v = { ...v, ...(await window.overlay.schedule(iso(from), iso(to))) }; draw(); }
      catch (e) { console.error(e); }
      finally { busy = false; root.classList.remove('loading'); }
    }

    function draw() {
      root.replaceChildren();
      const from = parse(v.from), to = parse(v.to);
      const span = Math.round((+to - +from) / 86_400_000) + 1;
      const today = new Date(); today.setHours(0, 0, 0, 0);

      const nav = el('div', 'sc-nav', undefined, root);
      const prev = el('button', 'st-btn', '◂', nav); prev.title = `Previous ${span} day${span > 1 ? 's' : ''}`;
      el('span', 'sc-range', rangeLabel(from, to), nav);
      const now = el('button', 'st-btn sc-today', 'TODAY', nav); now.title = 'Back to today';
      const next = el('button', 'st-btn', '▸', nav); next.title = `Next ${span} day${span > 1 ? 's' : ''}`;
      prev.onclick = () => go(addDays(from, -span), addDays(to, -span));
      next.onclick = () => go(addDays(from, span), addDays(to, span));
      now.onclick = () => go(today, addDays(today, span - 1));

      if (v.calendars.length) {
        const legend = el('div', 'sc-legend', undefined, root);
        for (const c of v.calendars) { const s = el('span', '', c.name, legend); s.style.setProperty('--c', toneColor(c.color as Tone, 'teal')); }
      }

      const wrapEl = el('div', 'v-table-wrap sc-wrap', undefined, root);
      const t = el('table', 'v-table sc-table', undefined, wrapEl);
      const hr = el('tr', '', undefined, el('thead', '', undefined, t));
      ['DATE', 'TIME', 'EVENT', 'WHERE'].forEach((c) => el('th', '', c, hr));
      const tb = el('tbody', '', undefined, t);
      const seen = new Set<object>();
      for (let i = 0; i < span; i++) {
        const d0 = addDays(from, i), d1 = addDays(from, i + 1);
        const evs = v.events.filter((e) => { const s = new Date(e.start), en = new Date(e.end); return s < d1 && (en > d0 || +s === +d0); });
        evs.forEach((e) => seen.add(e));
        const isToday = +d0 === +today;
        // Overlapping timed events on the same day are flagged.
        const clash = new Set<number>();
        const timed = evs.map((e, k) => ({ k, s: +new Date(e.start), en: +new Date(e.end), all: e.allDay })).filter((x) => !x.all);
        for (const a of timed) for (const b of timed) if (a.k < b.k && a.s < b.en && b.s < a.en) { clash.add(a.k); clash.add(b.k); }
        const rows = Math.max(1, evs.length);
        for (let r = 0; r < rows; r++) {
          const tr = el('tr', `${isToday ? 'today' : ''} ${r === 0 ? 'day-start' : ''} ${d0.getDay() % 6 === 0 ? 'weekend' : ''}`, undefined, tb);
          if (r === 0) {
            const th = el('th', 'sc-date', undefined, tr);
            th.rowSpan = rows;
            el('span', 'sc-dow', d0.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase(), th);
            el('span', 'sc-day', String(d0.getDate()), th);
            el('span', 'sc-mon', d0.toLocaleDateString(undefined, { month: 'short' }).toUpperCase(), th);
            if (isToday) el('span', 'sc-now', 'TODAY', th);
          }
          const e = evs[r];
          if (!e) { el('td', 'sc-free', '—', tr); el('td', 'sc-free', 'Nothing scheduled', tr); el('td', '', '', tr); continue; }
          const s = new Date(e.start), en = new Date(e.end);
          const when = e.allDay ? 'All day' : s < d0 ? `until ${time(en)}` : `${time(s)}${+en > +s ? ` – ${time(en)}` : ''}`;
          el('td', 'sc-time', when, tr);
          const ev = el('td', 'sc-ev', undefined, tr);
          ev.style.setProperty('--c', toneColor(e.color as Tone, 'teal'));
          el('span', 'sc-title', e.title, ev);
          if (e.calendar && v.calendars.length + (v.events.some((x) => x.calendar?.startsWith('Ghostline')) ? 1 : 0) > 1) el('span', 'sc-cal', e.calendar, ev);
          if (clash.has(r)) { const c = el('span', 'sc-clash', 'OVERLAP', ev); c.title = 'Overlaps another event'; }
          el('td', 'sc-where', e.location ?? '', tr);
          const past = en < new Date();
          if (past) tr.classList.add('past');
        }
      }
      const foot = el('div', 'sc-foot', undefined, root);
      const total = seen.size;
      el('span', '', `${total} event${total === 1 ? '' : 's'} · ${span} day${span === 1 ? '' : 's'}`, foot);
      if (!v.connected) el('div', 'sc-note', 'No calendars connected yet: showing Ghostline reminders only. Add one in Ghostline → Settings → Calendars.', root);
      for (const p of v.problems) el('div', 'sc-note warn', `Couldn't read ${p}`, root);
      root.querySelector('tr.today')?.scrollIntoView({ block: 'nearest' });
    }
    draw();
  };

  window.GL = { render: R, wrap, toneColor };
})();

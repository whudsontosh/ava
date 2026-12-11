// Home: everything at a glance. The top panel is a window onto the city at night; the real weather outside is drawn
// into it (rain, snow, drizzle, fog, storms; stars on clear nights), behind the clock and the conditions.
(() => {
  const api = window.home;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  type Kind = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';
  let data: HomeData | null = null;

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: HTMLElement) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.append(e);
    return e;
  };
  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const until = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 1440)} days`; };

  // ---- weather icons (simple line drawings) ------------------------------------------------------------------
  function icon(kind: Kind, night = false): string {
    const sun = night ? '<path d="M14 4a7 7 0 1 0 6 10A6 6 0 0 1 14 4z"/>' : '<circle cx="12" cy="10" r="4"/><path d="M12 2v2M12 16v2M4 10H2M22 10h-2M6.3 4.3l1.4 1.4M16.3 14.3l1.4 1.4M6.3 15.7l1.4-1.4M16.3 5.7l1.4-1.4"/>';
    const cloud = '<path d="M7 19h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.5 3.5 0 0 0 7 19z"/>';
    const body: Record<Kind, string> = {
      clear: sun,
      partly: (night ? '<path d="M10 3a5 5 0 1 0 5 7 4 4 0 0 1-5-7z"/>' : '<circle cx="9" cy="8" r="3"/><path d="M9 2v1.5M3 8h1.5M4.8 3.8l1 1M13.2 3.8l-1 1"/>') + '<path d="M9 20h8a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.4 1.2A3 3 0 0 0 9 20z"/>',
      cloudy: cloud,
      fog: '<path d="M4 9h16M2 13h20M5 17h14M8 21h8"/>',
      drizzle: '<path d="M7 15h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.5 3.5 0 0 0 7 15z"/><path d="M9 19v1M13 19v1M17 19v1"/>',
      rain: '<path d="M7 14h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.5 3.5 0 0 0 7 14z"/><path d="M8 17l-1 4M12 17l-1 4M16 17l-1 4"/>',
      snow: '<path d="M7 14h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.5 3.5 0 0 0 7 14z"/><path d="M8 18v.01M12 20v.01M16 18v.01M10 22v.01M14 22v.01" stroke-width="2.4"/>',
      storm: '<path d="M7 14h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.5 3.5 0 0 0 7 14z"/><path d="M12 15l-2 4h3l-2 4"/>',
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body[kind] ?? cloud}</svg>`;
  }

  // ---- the city window ---------------------------------------------------------------------------------------
  const canvas = document.getElementById('sky') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let skyline: HTMLCanvasElement | null = null;
  let parts: { x: number; y: number; v: number; s: number; d: number }[] = [];
  let kind: Kind = 'cloudy';
  let night = true;
  let flash = 0, nextFlash = 0;
  let lastMove = Date.now();
  let timer = 0;

  // A fixed little random generator, so the skyline is the same every time.
  function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; }

  function buildSkyline(w: number, h: number) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    const r = rng(2049);
    const layer = (base: number, maxH: number, color: string, lit: number, minW: number) => {
      let x = -10;
      while (x < w + 20) {
        const bw = minW + r() * minW * 1.6;
        const bh = maxH * (0.35 + r() * 0.65);
        const top = h - base - bh;
        g.fillStyle = color;
        g.fillRect(x, top, bw, bh + base);
        if (r() > 0.7) g.fillRect(x + bw * 0.45, top - 18 - r() * 30, 2, 20 + r() * 30); // antenna
        // windows
        for (let wy = top + 6; wy < h - base - 4; wy += 7) {
          for (let wx = x + 4; wx < x + bw - 4; wx += 6) {
            const p = r();
            if (p < lit) { g.fillStyle = p < lit * 0.18 ? 'rgba(228,255,249,0.55)' : 'rgba(95,211,224,0.45)'; g.fillRect(wx, wy, 2, 3); }
          }
        }
        // an occasional sign (original, wordless blocks of neon)
        if (r() > 0.86 && bh > maxH * 0.5) {
          const sx = x + bw * 0.2, sy = top + bh * 0.25, sw = Math.max(6, bw * 0.12), sh = bh * 0.3;
          const col = r() > 0.5 ? '143,230,238' : '159,239,200';
          g.shadowColor = `rgba(${col},0.9)`; g.shadowBlur = 14;
          g.fillStyle = `rgba(${col},0.8)`; g.fillRect(sx, sy, sw, sh);
          g.shadowBlur = 0;
        }
        x += bw + r() * 6;
      }
    };
    layer(0, h * 0.55, '#0b1d1f', 0.10, 26);
    layer(0, h * 0.42, '#08191b', 0.16, 34);
    layer(0, h * 0.28, '#051112', 0.22, 46);
    return c;
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    skyline = buildSkyline(Math.round(r.width), Math.round(r.height));
    seedParticles();
    frame();
  }

  function seedParticles() {
    const r = canvas.getBoundingClientRect();
    const count = { rain: 260, storm: 340, drizzle: 110, snow: 160, fog: 0, clear: 0, partly: 0, cloudy: 0 }[kind];
    parts = Array.from({ length: count }, () => ({ x: Math.random() * r.width, y: Math.random() * r.height, v: 0.6 + Math.random() * 0.8, s: Math.random(), d: Math.random() * Math.PI * 2 }));
  }

  function frame() {
    const r = canvas.getBoundingClientRect();
    const w = r.width, h = r.height;
    // Sky: night teal-black, day pale console teal; heavier weather greys it out.
    const grey = kind === 'cloudy' || kind === 'fog' || kind === 'rain' || kind === 'storm' || kind === 'snow';
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    if (night) { sky.addColorStop(0, grey ? '#0a1416' : '#040d0f'); sky.addColorStop(0.6, '#0b2224'); sky.addColorStop(1, '#0f3335'); }
    else { sky.addColorStop(0, grey ? '#3e4c4d' : '#3c6a70'); sky.addColorStop(0.55, grey ? '#52605f' : '#5fa3a8'); sky.addColorStop(1, '#173c3e'); }
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    if (night && (kind === 'clear' || kind === 'partly')) {
      const rs = rng(7);
      for (let i = 0; i < 90; i++) { const a = 0.25 + rs() * 0.5 * (0.7 + 0.3 * Math.sin(Date.now() / 900 + i)); ctx.fillStyle = `rgba(228,255,249,${a})`; ctx.fillRect(rs() * w, rs() * h * 0.55, 1.2, 1.2); }
    }
    // City glow at the horizon.
    const glow = ctx.createRadialGradient(w * 0.6, h, 0, w * 0.6, h, h * 0.9);
    glow.addColorStop(0, night ? 'rgba(95,211,224,0.22)' : 'rgba(143,230,238,0.16)'); glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
    if (skyline) ctx.drawImage(skyline, 0, 0, w, h);
    // Weather.
    const now = Date.now();
    if (kind === 'fog' || kind === 'cloudy') {
      for (let i = 0; i < 4; i++) {
        const y = h * (0.35 + i * 0.14), off = ((now / (90 + i * 30)) % w);
        const fg = ctx.createLinearGradient(0, y - 30, 0, y + 30);
        fg.addColorStop(0, 'rgba(180,190,190,0)'); fg.addColorStop(0.5, `rgba(180,190,190,${kind === 'fog' ? 0.12 : 0.05})`); fg.addColorStop(1, 'rgba(180,190,190,0)');
        ctx.fillStyle = fg; ctx.fillRect(-off, y - 30, w * 2, 60);
      }
    }
    if (kind === 'rain' || kind === 'storm' || kind === 'drizzle') {
      ctx.strokeStyle = kind === 'drizzle' ? 'rgba(170,200,210,0.28)' : 'rgba(170,200,210,0.38)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const p of parts) {
        const len = (kind === 'drizzle' ? 6 : 14) * p.v;
        ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - len * 0.25, p.y + len);
        if (!reduced) { p.y += (kind === 'drizzle' ? 5 : 11) * p.v; p.x -= 2.5 * p.v; if (p.y > h) { p.y = -10; p.x = Math.random() * (w + 40); } }
      }
      ctx.stroke();
    }
    if (kind === 'snow') {
      ctx.fillStyle = 'rgba(232,236,236,0.75)';
      for (const p of parts) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 0.8 + p.s * 1.6, 0, Math.PI * 2); ctx.fill();
        if (!reduced) { p.y += 0.6 + p.v * 0.9; p.d += 0.02; p.x += Math.sin(p.d) * 0.5; if (p.y > h) { p.y = -4; p.x = Math.random() * w; } }
      }
    }
    if (kind === 'storm' && !reduced) {
      if (!nextFlash) nextFlash = now + 6000 + Math.random() * 10000;
      if (now > nextFlash) { flash = 1; nextFlash = now + 7000 + Math.random() * 12000; }
      if (flash > 0) { ctx.fillStyle = `rgba(210,225,255,${flash * 0.22})`; ctx.fillRect(0, 0, w, h); flash -= 0.12; }
    }
  }

  /** Animate only while it adds something, the window is visible, and someone's around (fans stay quiet). */
  function loop() {
    clearTimeout(timer);
    const moving = ['rain', 'storm', 'drizzle', 'snow', 'fog'].includes(kind) || (night && (kind === 'clear' || kind === 'partly'));
    if (reduced || document.hidden || !moving || Date.now() - lastMove > 90_000) { frame(); return; }
    frame();
    timer = window.setTimeout(loop, kind === 'fog' || kind === 'clear' || kind === 'partly' ? 120 : 42);
  }
  const wake = () => { const idle = Date.now() - lastMove > 90_000; lastMove = Date.now(); if (idle) loop(); };
  window.addEventListener('pointermove', wake);
  window.addEventListener('focus', wake);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { lastMove = Date.now(); loop(); } });
  new ResizeObserver(() => resize()).observe(canvas);

  // ---- the clock (every second; text only) -------------------------------------------------------------------------
  function tick() {
    const d = new Date();
    // Your clock format; a 12-hour clock keeps its AM/PM, small, under the seconds.
    const parts = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).formatToParts(d);
    $('hhmm').textContent = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
    $('ampm').textContent = parts.find((p) => p.type === 'dayPeriod')?.value.toUpperCase() ?? '';
    $('ss').textContent = String(d.getSeconds()).padStart(2, '0');
    $('date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    $('today').textContent = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    const sod = new Date(d); sod.setHours(0, 0, 0, 0);
    $('daybar').style.width = `${((d.getTime() - sod.getTime()) / 864e5) * 100}%`;
    if (d.getSeconds() === 0) renderNext();
  }

  // ---- everything else -----------------------------------------------------------------------------------------------
  function renderWeather() {
    const w = data?.weather;
    const form = $('cityform');
    form.hidden = !!w && !!data?.city;
    $('werr').textContent = data?.weatherError ?? '';
    if (!data?.city) $<HTMLInputElement>('city-input').placeholder = 'e.g. Edmonton, AB';
    if (!w) {
      $('temp').textContent = '--'; $('cond').textContent = data?.city ? (data.weatherError ? 'Weather unavailable' : 'Loading the weather…') : 'Where are you?';
      $('place').textContent = data?.city ?? ''; $('wfacts').replaceChildren(); $('hours').replaceChildren(); $('forecast').replaceChildren();
      setKind('cloudy', true);
      return;
    }
    $('place').textContent = `${w.place} · updated ${ago(w.fetchedAt)}`;
    $('temp').textContent = String(Math.round(w.now.temp));
    $('cond').textContent = w.now.text;
    const today = w.days[0];
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const facts: [string, string][] = [
      ['Feels like', `${Math.round(w.now.feels)}°`],
      ['High / low', today ? `${Math.round(today.hi)}° / ${Math.round(today.lo)}°` : '–'],
      ['Wind', `${Math.round(w.now.wind)} km/h ${dirs[Math.round(w.now.windDir / 45) % 8]}`],
      ['Humidity', `${Math.round(w.now.humidity)}%`],
      ['Rain or snow today', today ? `${Math.round(today.pop)}%` : '–'],
      ['UV max', today ? String(Math.round(today.uv)) : '–'],
    ];
    $('wfacts').replaceChildren(...facts.flatMap(([k, v]) => { const dt = el('dt', '', k); const dd = el('dd', '', v); return [dt, dd]; }));
    // Day and night for the picture: from today's sunrise and sunset.
    const nowMs = Date.now();
    const sr = today?.sunrise ? Date.parse(today.sunrise) : NaN, ss = today?.sunset ? Date.parse(today.sunset) : NaN;
    setKind(w.now.kind, !w.now.isDay);
    if (!Number.isNaN(sr) && !Number.isNaN(ss)) {
      const len = ss - sr;
      $('dayline').textContent = nowMs < sr ? `Sunrise at ${time(new Date(sr))}` : nowMs < ss ? `${until(ss - nowMs)} of daylight left · sunset ${time(new Date(ss))}` : `Sun set at ${time(new Date(ss))} · ${Math.floor(len / 36e5)} h ${Math.round((len % 36e5) / 6e4)} min of daylight today`;
    }
    // Hourly
    const hrs = $('hours');
    hrs.replaceChildren(...w.hours.slice(0, 24).map((hh, i) => {
      const li = el('li', i === 0 ? 'now-h' : '');
      const d = new Date(hh.time);
      const hour = d.getHours();
      el('span', 'h', i === 0 ? 'Now' : d.toLocaleTimeString(undefined, { hour: 'numeric' }), li);
      const ic = el('span', ''); ic.innerHTML = icon(hh.kind as Kind, hour < 7 || hour > 18); li.append(ic.firstElementChild!);
      el('span', 't', `${Math.round(hh.temp)}°`, li);
      const pop = el('span', 'pop', undefined, li); pop.title = `${hh.pop}% chance of rain or snow`;
      const bar = el('i', '', undefined, pop); bar.style.width = `${hh.pop}%`;
      return li;
    }));
    // 7 days
    const lo = Math.min(...w.days.map((d) => d.lo)), hi = Math.max(...w.days.map((d) => d.hi));
    $('forecast').replaceChildren(...w.days.map((d, i) => {
      const li = el('li');
      const date = new Date(`${d.date}T12:00:00`);
      el('span', 'dn', i === 0 ? 'Today' : date.toLocaleDateString(undefined, { weekday: 'short' }), li);
      const ic = el('span', ''); ic.innerHTML = icon(d.kind as Kind); li.append(ic.firstElementChild!); (li.lastElementChild as HTMLElement).setAttribute('aria-label', d.text);
      el('span', 'lo', `${Math.round(d.lo)}°`, li);
      const rng = el('span', 'rng', undefined, li);
      const bar = el('i', '', undefined, rng);
      const span = Math.max(1, hi - lo);
      bar.style.left = `${((d.lo - lo) / span) * 100}%`; bar.style.width = `${Math.max(4, ((d.hi - d.lo) / span) * 100)}%`;
      el('span', 'hi', `${Math.round(d.hi)}°`, li);
      el('span', 'p', d.pop >= 20 ? `${Math.round(d.pop)}%` : '', li);
      li.title = `${d.text}, ${Math.round(d.pop)}% chance of rain or snow`;
      return li;
    }));
  }

  function setKind(k: Kind, isNight: boolean) {
    if (k === kind && isNight === night && skyline) return;
    kind = k; night = isNight;
    seedParticles();
    loop();
  }

  interface Ev { title: string; start: Date; end: Date; allDay: boolean; location?: string }
  const events = (): Ev[] => (data?.week ?? []).map((e) => ({ title: e.title, start: new Date(e.start), end: new Date(e.end || e.start), allDay: e.allDay, location: e.location }));

  function renderNext() {
    const now = new Date();
    const evs = events().filter((e) => !e.allDay);
    const current = evs.find((e) => e.start <= now && e.end > now);
    const next = evs.find((e) => e.start > now);
    const n = $('next');
    n.replaceChildren();
    if (current) { n.append('Now: '); el('b', '', current.title, n); el('small', '', `until ${time(current.end)}${current.location ? ` · ${current.location}` : ''}`, n); }
    else if (next) { n.append('Next: '); el('b', '', next.title, n); el('small', '', `${next.start.toDateString() === now.toDateString() ? 'today' : next.start.toLocaleDateString(undefined, { weekday: 'long' })} at ${time(next.start)} · in ${until(next.start.getTime() - now.getTime())}${next.location ? ` · ${next.location}` : ''}`, n); }
    else n.textContent = data?.syncedAt ? 'Nothing else on your calendar this week.' : 'Sync to bring in your calendar.';
    const cd = $('countdown');
    cd.replaceChildren();
    if (next) { el('b', '', until(next.start.getTime() - now.getTime()), cd); cd.append(`until ${next.title}`); el('small', '', ` · ${time(next.start)}`, cd); }
    else el('small', '', 'No more events this week.', cd);
  }

  function renderSide() {
    const d = data!;
    const rem = $('reminders');
    rem.replaceChildren(...d.reminders.map((r) => {
      const li = el('li');
      const due = new Date(r.due);
      el('span', 'w', due.toDateString() === new Date().toDateString() ? time(due) : due.toLocaleDateString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }), li);
      const x = el('span', 'x', r.task ? `${r.text} ` : r.text, li); if (r.task) el('small', '', '(task)', x);
      if (r.repeat) el('span', 'tag', r.repeat, li);
      return li;
    }));
    if (!d.reminders.length) el('li', 'empty', 'No reminders. Try "remind me to stretch at 3".', rem);
    // Inbox
    $('unread').textContent = d.inbox ? String(d.inbox.unread) : '–';
    $('unread-label').textContent = d.inbox ? (d.inbox.unread === 1 ? 'unread email' : 'unread emails') : 'Sync to check your inbox';
    const mail = $('mail');
    mail.replaceChildren(...(d.inbox?.items ?? []).map((m) => {
      const li = el('li');
      const x = el('span', 'x', m.subject, li); x.title = `${m.from}: ${m.subject}`;
      el('small', '', ` · ${m.from}`, x);
      if (m.needs) el('span', `tag ${m.needs.toLowerCase().split(/\W/)[0]}`, m.needs, li);
      return li;
    }));
    const btn = $<HTMLButtonElement>('sync');
    btn.disabled = d.syncing; btn.textContent = d.syncing ? 'SYNCING…' : 'SYNC';
    $('synced').textContent = d.syncing ? 'Reading your calendar and inbox…' : d.syncError ? `Sync failed: ${d.syncError}` : d.syncedAt ? `Calendar and inbox synced ${ago(d.syncedAt)}.${d.inbox?.note ? ` ${d.inbox.note}` : ''}` : 'Not synced yet.';
  }

  function renderWeek() {
    const d = data!;
    const evs = events();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const wx = new Map((d.weather?.days ?? []).map((x) => [x.date, x]));
    $('weeknote').textContent = `${evs.length} event${evs.length === 1 ? '' : 's'}${d.syncedAt ? '' : ' · sync to include your Google Calendar'}`;
    $('days').replaceChildren(...Array.from({ length: 7 }, (_, i) => {
      const d0 = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i), d1 = new Date(d0.getTime() + 864e5);
      const col = el('div', `day${i === 0 ? ' today' : ''}${d0.getDay() % 6 === 0 ? ' weekend' : ''}`);
      const head = el('div', 'dhead', undefined, col);
      el('span', 'dname', i === 0 ? 'TODAY' : d0.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase(), head);
      el('span', 'dnum', String(d0.getDate()), head);
      const f = wx.get(dayKey(d0));
      if (f) { const w = el('span', 'dwx', undefined, head); w.innerHTML = icon(f.kind as Kind); w.append(`${Math.round(f.hi)}°/${Math.round(f.lo)}°`); w.title = f.text; }
      const day = evs.filter((e) => e.start < d1 && (e.end > d0 || +e.start === +d0)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || +a.start - +b.start);
      if (!day.length) { el('div', 'free', 'Free', col); return col; }
      const ul = el('ul', 'evs', undefined, col);
      const timed = day.filter((e) => !e.allDay);
      for (const e of day) {
        const clash = !e.allDay && timed.some((o) => o !== e && o.start < e.end && e.start < o.end);
        const li = el('li', `ev${e.allDay ? ' all' : ''}${e.end < new Date() ? ' past' : ''}${clash ? ' clash' : ''}`, undefined, ul);
        el('b', '', e.allDay ? 'All day' : time(e.start), li);
        el('span', '', e.title, li);
        li.title = `${e.title}${e.location ? ` · ${e.location}` : ''}${clash ? ' (overlaps another event)' : ''}`;
      }
      return col;
    }));
  }

  function renderMonth() {
    const now = new Date();
    $('month-title').textContent = now.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }).toUpperCase();
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const busy = new Set(events().map((e) => dayKey(e.start)));
    for (const r of data?.reminders ?? []) busy.add(dayKey(new Date(r.due)));
    const cal = $('cal');
    cal.replaceChildren();
    for (let i = 0; i < 7; i++) el('span', 'wd', new Date(2026, 10, 1 + i).toLocaleDateString(undefined, { weekday: 'narrow' }), cal); // Nov 1 2026 is a Sunday
    for (let i = 0; i < first.getDay(); i++) el('span', 'd out', '.', cal);
    for (let d = 1; d <= days; d++) {
      const dt = new Date(now.getFullYear(), now.getMonth(), d);
      const c = el('span', `d${d === now.getDate() ? ' today' : ''}${busy.has(dayKey(dt)) ? ' has' : ''}`, String(d), cal);
      if (busy.has(dayKey(dt))) c.title = 'Something on this day';
    }
    // Moon (worked out locally).
    const synodic = 29.530588853, p = ((((now.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 864e5) % synodic) + synodic) % synodic / synodic;
    const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
    const week = Math.ceil((((+now - +new Date(now.getFullYear(), 0, 1)) / 864e5) + new Date(now.getFullYear(), 0, 1).getDay() + 1) / 7);
    const toFull = ((0.5 - p + 1) % 1) * synodic;
    $('moon').textContent = `${names[Math.round(p * 8) % 8]} · full moon in ${Math.round(toFull)} days · week ${week} · day ${Math.ceil((+now - +new Date(now.getFullYear(), 0, 1) + 1) / 864e5)} of the year`;
  }

  function renderLists() {
    const d = data!;
    const notes = $('notes');
    notes.replaceChildren(...d.notes.map((t) => { const li = el('li'); el('span', 'x', t, li); return li; }));
    if (!d.notes.length) el('li', 'empty', `No notes in the inbox. ${d.system.shortcuts.note ? `Press ${d.system.shortcuts.note.replace(/Control/g, 'Ctrl').replace(/\+/g, ' + ')} or start a question with "note:".` : ''}`, notes);
    const flows = $('flows');
    flows.replaceChildren(...d.workflows.map((w) => {
      const li = el('li');
      const x = el('span', 'x', w.name, li); el('small', '', ` · ${w.description || w.steps.slice(0, 3).join(', ')}`, x); x.title = w.steps.join('\n');
      const b = el('button', 'go', 'RUN', li); b.addEventListener('click', () => void api.action(`workflow:${w.id}`));
      return li;
    }));
    if (!d.workflows.length) el('li', 'empty', 'Ask Ava to save a routine: "save opening my work apps as a workflow".', flows);
    const maps = $('maps');
    maps.replaceChildren(...d.maps.map((m) => {
      const li = el('li');
      const b = el('button', 'link', m.title, li); b.addEventListener('click', () => void api.action(`map:${m.id}`));
      el('span', 'tag', `${m.nodes} ideas`, li);
      return li;
    }));
    if (!d.maps.length) el('li', 'empty', 'No mind maps yet. Ask for "a mind map I can keep" about anything.', maps);
    const rec = $('recent');
    rec.replaceChildren(...d.history.map((h) => {
      const li = el('li');
      el('span', 'w', new Date(h.at).toDateString() === new Date().toDateString() ? time(new Date(h.at)) : new Date(h.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), li);
      const b = el('button', 'link', h.q, li); b.title = 'Ask again'; b.addEventListener('click', () => void api.action(`ask:${h.q}`));
      return li;
    }));
    if (!d.history.length) el('li', 'empty', 'Your questions show up here.', rec);
    const mem = $('memory');
    mem.replaceChildren();
    const p1 = el('p', '', undefined, mem); el('b', '', String(d.facts), p1); p1.append(d.facts === 1 ? ' thing about you' : ' things about you');
    const p2 = el('p', '', undefined, mem); el('b', '', String(d.skills.length), p2); p2.append(` saved how-to${d.skills.length === 1 ? '' : 's'}${d.skills.length ? ': ' + d.skills.slice(0, 5).map((k) => k.name).join(', ') : ''}`);
    const p3 = el('p', '', undefined, mem); el('b', '', String(d.reminders.length), p3); p3.append(` reminder${d.reminders.length === 1 ? '' : 's'} and tasks`);
  }

  function renderSystem() {
    const d = data!, s = d.system;
    const short = (a: string) => a ? a.replace(/Control/g, 'Ctrl').replace(/Super/g, 'Win').replace(/\+/g, ' + ') : 'off';
    const rows: [string, string, ('ok' | 'bad' | '')?][] = [
      ['Claude', d.signedIn === null ? 'Checking…' : d.signedIn ? 'Signed in' : 'Not signed in', d.signedIn ? 'ok' : d.signedIn === false ? 'bad' : ''],
      ['Speed', `${d.speed[0].toUpperCase()}${d.speed.slice(1)} (${d.model})`],
      ['Version', `Ava ${d.version}${s.update.status === 'ready' ? ` · ${s.update.version} ready to install` : s.update.status === 'downloading' ? ' · update downloading' : ''}`],
      ['Windows helper', s.helper === 'ready' ? 'Ready' : s.helper === 'off' ? 'Installed (app control is off)' : s.helper === 'missing' ? 'Missing: reinstall Ava' : 'Windows only', s.helper === 'ready' ? 'ok' : s.helper === 'missing' ? 'bad' : ''],
      ['Web search', s.web ? 'On' : 'Off'],
      ['Sees your screen', s.screen ? 'By default' : 'When you press Tab'],
      ['Monitors', s.monitors.join(', ')],
      ['Briefing', s.briefing ? `Daily at ${s.briefing}` : 'Off'],
      ['Meeting heads-up', s.headsUp ? `${s.headsUp} min before` : 'Off'],
      ['Shortcuts', `Panel ${short(s.shortcuts.panel)} · area ${short(s.shortcuts.area)} · clipboard ${short(s.shortcuts.clipboard)} · note ${short(s.shortcuts.note)}`],
    ];
    $('sys').replaceChildren(...rows.flatMap(([k, v, c]) => { const dt = el('dt', '', k); const dd = el('dd', c ?? '', v); return [dt, dd]; }));
    const chips = $('chips');
    chips.replaceChildren();
    const chip = (t: string, c: string) => el('span', `chip ${c}`, t, chips);
    if (d.syncing) chip('Syncing calendar and inbox', 'busy');
    chip(d.signedIn ? 'Claude connected' : d.signedIn === false ? 'Not signed in' : 'Checking sign-in', d.signedIn ? 'ok' : d.signedIn === false ? 'warn' : '');
    if (s.helper === 'missing') chip('Helper missing', 'warn');
    if (s.update.status === 'ready') chip(`Update ${s.update.version} ready`, 'busy');
  }

  function renderTools() {
    const d = data!;
    const groups: HomeData['tools'][number]['group'][] = ['Ask', 'Plan', 'Capture', 'Automate', 'System'];
    $('tools').replaceChildren(...groups.map((g) => {
      const list = d.tools.filter((t) => t.group === g).sort((a, b) => Number(a.status === 'soon') - Number(b.status === 'soon'));
      const sec = el('div', 'group');
      el('h3', '', g, sec);
      const tiles = el('div', 'tiles', undefined, sec);
      for (const t of list) {
        const b = el('button', `tile ${t.status}`, undefined, tiles) as HTMLButtonElement;
        el('b', '', t.name, b);
        el('span', '', t.desc, b);
        if (t.keys) el('kbd', '', t.keys, b);
        if (t.status !== 'ready') el('i', 'st', t.status === 'soon' ? 'In development' : 'Off in Settings', b);
        if (t.status === 'soon') b.disabled = true;
        else b.addEventListener('click', async () => {
          if (t.id === 'selftest') return runTest();
          await api.action(t.id);
        });
      }
      return sec;
    }));
  }

  async function runTest() {
    const btn = $<HTMLButtonElement>('selftest'), ul = $('test');
    btn.disabled = true; btn.textContent = 'CHECKING…'; ul.hidden = false; ul.replaceChildren();
    const items = (await api.action('selftest')) ?? [];
    ul.replaceChildren(...items.map((it) => {
      const li = el('li', it.ok === true ? 'ok' : it.ok === false ? 'bad' : 'info');
      el('span', 'm', it.ok === true ? '✓' : it.ok === false ? '✗' : '–', li);
      const x = el('span', 'x', it.name, li); el('small', '', it.detail, x);
      return li;
    }));
    btn.disabled = false; btn.textContent = 'RUN AGAIN';
    $('test').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function load() {
    try { data = await api.data(); } catch (e) { console.error(e); return; }
    if (!data) return;
    renderWeather(); renderNext(); renderSide(); renderWeek(); renderMonth(); renderLists(); renderSystem(); renderTools();
  }

  // ---- controls ----------------------------------------------------------------------------------------------------
  $('sync').addEventListener('click', () => api.sync());
  $('selftest').addEventListener('click', () => void runTest());
  document.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => b.addEventListener('click', () => void api.action(b.dataset.act!)));
  $('ask').addEventListener('submit', (e) => {
    e.preventDefault();
    const i = $<HTMLInputElement>('ask-text');
    const q = i.value.trim();
    if (!q) return;
    i.value = '';
    void api.action(`ask:${q}`);
  });
  $('cityform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = $<HTMLInputElement>('city-input').value.trim();
    if (!v) return;
    $('cond').textContent = 'Loading the weather…';
    await api.setCity(v);
  });
  $('place').addEventListener('click', () => { $('cityform').hidden = false; $<HTMLInputElement>('city-input').value = data?.city ?? ''; $('city-input').focus(); });
  $('place').title = 'Change city';
  $('w-min').addEventListener('click', () => api.minimize());
  $('w-max').addEventListener('click', () => api.toggleMaximize());
  $('w-close').addEventListener('click', () => api.close());
  api.onChanged(() => void load());

  void (async () => {
    await document.fonts.ready.catch(() => undefined);
    tick();
    setInterval(tick, 1000);
    resize();
    await load();
    setInterval(() => void load(), 60_000);
  })();
})();

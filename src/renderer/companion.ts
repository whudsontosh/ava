// The companion's look: a small holographic wisp drawn on a canvas. A teal teardrop with a curling tail, an amber
// core and two eye slits, faint scanlines, a slow bob. Each state has its own motion:
//   idle: breathes and blinks · listening: pink rings pulse out · thinking: three sparks orbit
//   talking: the core flickers with speech · acting: a scan line sweeps, pink tint · alert: amber glow and a shake
//   happy: eyes curve into a smile and a few sparks fly
interface Window { companion: { onState(cb: (s: string) => void): () => void } }
(() => {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const TEAL = color('--tone-teal', '#5fd3e0'), AMBER = color('--tone-amber', '#f2c46b'), PINK = color('--tone-pink', '#ff7a7a');
  const CORE = color('--tone-white', '#e4fff9'); // the heart and eyes: bright console white

  let state = 'idle';
  let since = performance.now();
  // Frame pacing keeps it light: 30 fps while something is happening, 10 at rest, 4 after a minute of nothing.
  // (0.4.0 redrew at 60 fps nonstop with blurred glows, which kept the CPU and GPU busy and the fans spinning.)
  const fpsFor = (s: string, idleFor: number) => (s === 'idle' ? (idleFor > 60 ? 4 : 10) : 30);
  let lastDraw = 0;
  let blinkAt = performance.now() + 2500;
  let look = { x: 0, y: 0, tx: 0, ty: 0, next: 0 };
  const sparks: { x: number; y: number; vx: number; vy: number; life: number }[] = [];

  window.companion.onState((s) => {
    if (s === state) return;
    state = s;
    since = performance.now();
    requestAnimationFrame(frame);
    if (s === 'happy') for (let i = 0; i < 10; i++) sparks.push({ x: 0, y: -6, vx: (Math.random() - 0.5) * 2.4, vy: -1 - Math.random() * 1.6, life: 1 });
  });

  function size() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  function rgba(hex: string, a: number) {
    const n = parseInt(hex.replace('#', ''), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  /** The wisp's outline: a round head that narrows into one tapering tail, curling to the side and swaying. */
  function body(r: number, t: number) {
    const sway = Math.sin(t * 1.8) * r * 0.28;
    const tipX = r * 0.5 + sway, tipY = r * 1.55;
    ctx.beginPath();
    ctx.moveTo(-r, -r * 0.1);
    ctx.arc(0, -r * 0.1, r, Math.PI, 0);
    // right side down into the tail tip
    ctx.bezierCurveTo(r, r * 0.55, tipX + r * 0.35, r * 0.95, tipX, tipY);
    // back up the left side, with a little hook where the tail starts
    ctx.bezierCurveTo(tipX - r * 0.15, r * 1.05, -r * 0.2 + sway * 0.4, r * 1.05, -r * 0.55, r * 0.72);
    ctx.bezierCurveTo(-r * 0.95, r * 0.45, -r, r * 0.2, -r, -r * 0.1);
    ctx.closePath();
  }

  let scan: CanvasPattern | null = null;
  /** Scanlines drawn once into a tiny tile, then reused as a fill pattern. */
  function scanPattern() {
    if (scan) return scan;
    const tile = document.createElement('canvas');
    tile.width = 4; tile.height = 3;
    const c = tile.getContext('2d')!;
    c.fillStyle = 'rgba(0, 0, 0, 0.22)';
    c.fillRect(0, 0, 4, 1);
    scan = ctx.createPattern(tile, 'repeat')!;
    return scan;
  }

  // Sleep between frames (a timer, not requestAnimationFrame, which would wake 60 times a second regardless).
  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    if (document.hidden) return;
    const idleFor = (performance.now() - since) / 1000;
    timer = window.setTimeout(() => requestAnimationFrame(frame), 1000 / fpsFor(state, idleFor));
  }
  document.addEventListener('visibilitychange', schedule);

  function frame(now: number) {
    schedule();
    lastDraw = now;
    const { w, h } = size();
    const t = now / 1000;
    const age = (now - since) / 1000;
    ctx.clearRect(0, 0, w, h);
    const r = Math.min(w, h) * 0.24;
    let cx = w / 2, cy = h / 2 - r * 0.28 + Math.sin(t * 1.6) * 3;
    if (state === 'alert') cx += Math.sin(t * 40) * Math.max(0, 1.6 - age) * 2;
    ctx.save();
    ctx.translate(cx, cy);

    const tint = state === 'acting' ? PINK : TEAL;

    // Listening: rings pulse outward.
    if (state === 'listening') {
      for (let i = 0; i < 3; i++) {
        const p = ((t * 0.9 + i / 3) % 1);
        ctx.beginPath();
        ctx.arc(0, 0, r * (1.1 + p * 1.1), 0, Math.PI * 2);
        ctx.strokeStyle = rgba(PINK, 0.55 * (1 - p));
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Glow behind the body.
    const glowA = state === 'alert' ? 0.5 + 0.2 * Math.sin(t * 8) : 0.28 + 0.06 * Math.sin(t * 2);
    const g = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 2.1);
    g.addColorStop(0, rgba(state === 'alert' ? AMBER : tint, glowA));
    g.addColorStop(1, rgba(tint, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-w / 2, -h / 2, w, h);

    // Body: translucent with a bright rim.
    body(r, t);
    const fill = ctx.createLinearGradient(0, -r * 1.2, 0, r * 1.1);
    fill.addColorStop(0, rgba(tint, 0.42));
    fill.addColorStop(1, rgba(tint, 0.06));
    ctx.fillStyle = fill;
    ctx.fill();
    // A soft rim from two wide faint strokes under a sharp one (no blur filters: they're expensive every frame).
    ctx.strokeStyle = rgba(tint, 0.12); ctx.lineWidth = 7; ctx.stroke();
    ctx.strokeStyle = rgba(tint, 0.25); ctx.lineWidth = 3.5; ctx.stroke();
    ctx.strokeStyle = rgba(tint, 0.95); ctx.lineWidth = 1.4; ctx.stroke();

    // Scanlines inside the body.
    ctx.save();
    body(r, t);
    ctx.clip();
    ctx.fillStyle = scanPattern();
    ctx.translate(0, (t * 12) % 3);
    ctx.fillRect(-r * 1.3, -r * 1.4, r * 2.6, r * 3.2);
    ctx.translate(0, -((t * 12) % 3));
    // Acting: a scan line sweeps down.
    if (state === 'acting') {
      const sy = -r * 1.2 + ((t * 1.4) % 1) * r * 2.4;
      ctx.fillStyle = rgba(PINK, 0.7);
      ctx.fillRect(-r * 1.2, sy, r * 2.4, 2);
    }
    ctx.restore();

    // Core: a bright heart that flickers while talking.
    const talk = state === 'talking' ? 0.55 + 0.45 * Math.abs(Math.sin(t * 13) * Math.sin(t * 5.3)) : state === 'thinking' ? 0.6 + 0.2 * Math.sin(t * 4) : 0.5;
    const core = ctx.createRadialGradient(0, r * 0.45, 0, 0, r * 0.45, r * 0.55);
    core.addColorStop(0, rgba(CORE, 0.9 * talk));
    core.addColorStop(1, rgba(CORE, 0));
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.arc(0, r * 0.45, r * 0.6, 0, Math.PI * 2); ctx.fill();

    // Eyes: drift around, blink, curve up when happy.
    if (now > look.next) { look.tx = (Math.random() - 0.5) * r * 0.35; look.ty = (Math.random() - 0.5) * r * 0.18; look.next = now + 1500 + Math.random() * 2500; }
    if (state === 'thinking') { look.tx = r * 0.22; look.ty = -r * 0.14; }
    look.x += (look.tx - look.x) * 0.08; look.y += (look.ty - look.y) * 0.08;
    if (now > blinkAt + 140) blinkAt = now + 2500 + Math.random() * 3500;
    const blinking = now > blinkAt && now < blinkAt + 140;
    const EYE = state === 'alert' ? AMBER : CORE;
    ctx.fillStyle = EYE;
    ctx.strokeStyle = EYE;
    for (const side of [-1, 1]) {
      const ex = side * r * 0.36 + look.x, ey = -r * 0.25 + look.y;
      if (state === 'happy') {
        ctx.beginPath(); ctx.lineWidth = 2.2; ctx.arc(ex, ey + r * 0.06, r * 0.14, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
      } else {
        const eh = blinking ? 1.2 : state === 'alert' ? r * 0.2 : state === 'listening' ? r * 0.17 : r * 0.12;
        ctx.beginPath();
        ctx.ellipse(ex, ey, r * 0.2, eh / 2 + 2.5, 0, 0, Math.PI * 2);
        ctx.fillStyle = rgba(EYE, 0.18); ctx.fill(); // glow
        ctx.beginPath();
        ctx.ellipse(ex, ey, r * 0.13, eh / 2, 0, 0, Math.PI * 2);
        ctx.fillStyle = EYE; ctx.fill();
      }
    }

    // Thinking: three sparks orbit.
    if (state === 'thinking') {
      for (let i = 0; i < 3; i++) {
        const a = t * 2.6 + (i * Math.PI * 2) / 3;
        const x = Math.cos(a) * r * 1.45, y = Math.sin(a) * r * 0.55 - r * 0.1;
        ctx.beginPath(); ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? CORE : TEAL; ctx.fill();
      }
    }

    // Alert: a small "!" above the head.
    if (state === 'alert') {
      ctx.fillStyle = AMBER;
      ctx.fillRect(-1.5, -r * 1.75, 3, r * 0.32); ctx.fillRect(-1.5, -r * 1.33, 3, 3);
    }

    // Sparks (happy).
    for (const s of sparks) {
      s.x += s.vx; s.y += s.vy; s.vy += 0.05; s.life -= 0.02;
      ctx.fillStyle = rgba(sparks.indexOf(s) % 2 ? CORE : TEAL, Math.max(0, s.life));
      ctx.fillRect(s.x * 6, s.y * 6 - r, 2, 2);
    }
    for (let i = sparks.length - 1; i >= 0; i--) if (sparks[i].life <= 0) sparks.splice(i, 1);

    ctx.restore();
  }
  requestAnimationFrame(frame);
  void lastDraw;
})();

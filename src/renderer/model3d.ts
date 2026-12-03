// 3D models for the overlay: a tiny WebGL renderer with no dependencies. Boxes, spheres, cylinders, cones and tori,
// each with its own position, size, rotation and colour; key light + rim light, a faint scanline shimmer so it reads
// as a hologram, a floor grid, a slow turn, and drag to orbit. Parts can move (spin, orbit, slide, pulse) to show
// how a thing works. Same idea as Roamies' roamies/ink3d.js.
(() => {
  type V3 = [number, number, number];
  type Part = import('../shared/visuals').ModelPart;
  type Mesh = { buf: WebGLBuffer; count: number };
  const TAU = Math.PI * 2;

  // ---- geometry: flat arrays of [x, y, z, nx, ny, nz] per vertex, unit-sized, centred on the origin ------------
  function grid(fn: (u: number, v: number) => [V3, V3], nu: number, nv: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      for (const [a, b] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) {
        const [p, n] = fn(a / nu, b / nv);
        out.push(...p, ...n);
      }
    }
    return out;
  }
  function box(): number[] {
    const out: number[] = [];
    const faces: [V3, V3, V3][] = [ // normal, u axis, v axis
      [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
      [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
    ];
    for (const [n, u, v] of faces) {
      const c = (su: number, sv: number): V3 => [0, 1, 2].map((k) => n[k] * 0.5 + u[k] * su * 0.5 + v[k] * sv * 0.5) as V3;
      for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) out.push(...c(su, sv), ...n);
    }
    return out;
  }
  const sphere = () => grid((u, v) => {
    const th = u * TAU, ph = v * Math.PI;
    const n: V3 = [Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th)];
    return [[n[0] * 0.5, n[1] * 0.5, n[2] * 0.5], n];
  }, 32, 16);
  function cylinder(top: number): number[] {
    // Side (top radius `top`, bottom 0.5, height 1), then the caps.
    const slope = 0.5 - top;
    const len = Math.hypot(slope, 1);
    const side = grid((u, v) => {
      const th = u * TAU, r = 0.5 - slope * v;
      return [[Math.cos(th) * r, v - 0.5, Math.sin(th) * r], [Math.cos(th) / len, slope / len, Math.sin(th) / len]];
    }, 32, 1);
    const caps: number[] = [];
    for (const [y, r, ny] of [[-0.5, 0.5, -1], [0.5, top, 1]] as const) {
      if (r <= 0) continue;
      for (let i = 0; i < 32; i++) {
        const a = (i / 32) * TAU, b = ((i + 1) / 32) * TAU;
        const pts: V3[] = ny > 0
          ? [[0, y, 0], [Math.cos(b) * r, y, Math.sin(b) * r], [Math.cos(a) * r, y, Math.sin(a) * r]]
          : [[0, y, 0], [Math.cos(a) * r, y, Math.sin(a) * r], [Math.cos(b) * r, y, Math.sin(b) * r]];
        for (const p of pts) caps.push(...p, 0, ny, 0);
      }
    }
    return side.concat(caps);
  }
  const torus = () => grid((u, v) => {
    const R = 0.35, r = 0.15, th = u * TAU, ph = v * TAU;
    const n: V3 = [Math.cos(ph) * Math.cos(th), Math.sin(ph), Math.cos(ph) * Math.sin(th)];
    return [[(R + r * Math.cos(ph)) * Math.cos(th), r * Math.sin(ph) * 2, (R + r * Math.cos(ph)) * Math.sin(th)], n];
  }, 40, 16);

  // ---- 4x4 matrices (column-major, like WebGL) -----------------------------------------------------------------
  type M = Float32Array;
  const ident = (): M => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  function mul(a: M, b: M): M {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
    return o;
  }
  const translate = (x: number, y: number, z: number): M => { const m = ident(); m[12] = x; m[13] = y; m[14] = z; return m; };
  const scale = (x: number, y: number, z: number): M => { const m = ident(); m[0] = x; m[5] = y; m[10] = z; return m; };
  function rot(axis: 0 | 1 | 2, a: number): M {
    const m = ident(), c = Math.cos(a), s = Math.sin(a);
    const [i, j] = axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1];
    m[i * 5] = c; m[j * 5] = c; m[i * 4 + j] = s; m[j * 4 + i] = -s;
    return m;
  }
  function perspective(fov: number, aspect: number, near: number, far: number): M {
    const f = 1 / Math.tan(fov / 2), m = new Float32Array(16);
    m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far);
    return m;
  }
  /** The normal matrix: inverse transpose of the model matrix's 3x3, so non-uniform scaling lights correctly. */
  function normalMat(m: M): Float32Array {
    const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C || 1e-9;
    return new Float32Array([
      A / det, B / det, C / det,
      -(b * i - c * h) / det, (a * i - c * g) / det, -(a * h - b * g) / det,
      (b * f - c * e) / det, -(a * f - c * d) / det, (a * e - b * d) / det,
    ]);
  }

  // ---- shaders -----------------------------------------------------------------------------------------------
  const VS = `
    attribute vec3 aPos; attribute vec3 aNor;
    uniform mat4 uModel, uView, uProj; uniform mat3 uNorm;
    varying vec3 vN; varying vec3 vW;
    void main() {
      vec4 w = uModel * vec4(aPos, 1.0);
      vW = w.xyz; vN = normalize(uNorm * aNor);
      gl_Position = uProj * uView * w;
    }`;
  const FS = `
    precision mediump float;
    uniform vec3 uColor, uEye; uniform float uFlat, uAlpha, uTime;
    varying vec3 vN; varying vec3 vW;
    void main() {
      if (uFlat > 0.5) { gl_FragColor = vec4(uColor * uAlpha, uAlpha); return; }
      vec3 n = normalize(vN), v = normalize(uEye - vW);
      float key = max(dot(n, normalize(vec3(0.5, 0.9, 0.6))), 0.0);
      float fill = max(dot(n, normalize(vec3(-0.7, 0.2, -0.4))), 0.0) * 0.25;
      float rim = pow(1.0 - max(dot(n, v), 0.0), 2.5);
      vec3 c = uColor * (0.18 + key * 0.75 + fill) + mix(uColor, vec3(0.31, 0.84, 0.78), 0.5) * rim * 0.9;
      float scan = 0.92 + 0.08 * sin(gl_FragCoord.y * 1.7 + uTime * 3.0);
      gl_FragColor = vec4(c * scan, 1.0);
    }`;

  function hex(c: string): V3 {
    const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
    if (!m) return [1, 0.6, 0.24];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  window.GL.render.model = (host, raw: { parts: Part[] }, width) => {
    // The app checks parts before they get here; still, fill anything missing so a bad part can't break the frame loop.
    const v3 = (x: unknown, d: V3): V3 => (Array.isArray(x) && x.length === 3 && x.every((n) => Number.isFinite(n)) ? (x as V3) : d);
    const v = { parts: (raw.parts ?? []).map((p) => ({
      ...p, shape: p.shape in { box: 1, sphere: 1, cylinder: 1, cone: 1, torus: 1 } ? p.shape : 'box',
      at: v3(p.at, [0, 0, 0]), size: v3(p.size, [1, 1, 1]), rot: v3(p.rot, [0, 0, 0]),
      motion: p.motion ? { ...p.motion, axis: p.motion.axis ?? 'y', secs: p.motion.secs || 4 } : undefined,
    })) as Part[] };
    if (!v.parts.length) return;
    const W = width, H = Math.round(width * 0.72);
    const wrapEl = document.createElement('div');
    wrapEl.className = 'v-model';
    host.append(wrapEl);
    const canvas = document.createElement('canvas');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    wrapEl.append(canvas);
    const hint = document.createElement('div');
    hint.className = 'md-hint';
    hint.textContent = 'DRAG TO ORBIT';
    wrapEl.append(hint);

    const gl = canvas.getContext('webgl', { antialias: true, premultipliedAlpha: true, alpha: true });
    if (!gl) { hint.textContent = '3D not available on this machine'; return; }

    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { hint.textContent = '3D shader failed'; return; }
    gl.useProgram(prog);
    const loc = (n: string) => gl.getUniformLocation(prog, n);
    const U = { model: loc('uModel'), view: loc('uView'), proj: loc('uProj'), norm: loc('uNorm'), color: loc('uColor'), eye: loc('uEye'), flat: loc('uFlat'), alpha: loc('uAlpha'), time: loc('uTime') };
    const aPos = gl.getAttribLocation(prog, 'aPos'), aNor = gl.getAttribLocation(prog, 'aNor');

    const upload = (data: number[]): Mesh => {
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      return { buf, count: data.length / 6 };
    };
    const meshes: Record<Part['shape'], Mesh> = { box: upload(box()), sphere: upload(sphere()), cylinder: upload(cylinder(0.5)), cone: upload(cylinder(0)), torus: upload(torus()) };

    // Fit the camera to the model, and put a floor grid just under it.
    let lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const p of v.parts) {
      const pts = [p.at, ...(p.motion?.to ? [p.motion.to] : [])];
      for (const at of pts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], at[k] - p.size[k] / 2); hi[k] = Math.max(hi[k], at[k] + p.size[k] / 2); }
    }
    const center: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const radius = Math.max(0.5, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
    const floorY = lo[1] - 0.02;
    const gridLines: number[] = [];
    const gs = Math.ceil(radius * 1.6), step = gs / 6;
    for (let i = -6; i <= 6; i++) {
      const t = i * step;
      gridLines.push(center[0] + t, floorY, center[2] - gs, 0, 1, 0, center[0] + t, floorY, center[2] + gs, 0, 1, 0);
      gridLines.push(center[0] - gs, floorY, center[2] + t, 0, 1, 0, center[0] + gs, floorY, center[2] + t, 0, 1, 0);
    }
    const gridMesh = upload(gridLines);
    const proj = perspective(0.75, W / H, 0.05, 200);
    gl.uniformMatrix4fv(U.proj, false, proj);
    gl.enable(gl.DEPTH_TEST);

    // Labels: small HTML tags that follow their parts.
    const labels = v.parts.map((p) => {
      if (!p.label) return null;
      const d = document.createElement('div');
      d.className = 'md-label';
      d.textContent = p.label;
      wrapEl.append(d);
      return d;
    });

    let yaw = 0.6, pitch = 0.42, dragging = false, lastX = 0, lastY = 0, idleSince = 0;
    canvas.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; canvas.setPointerCapture(e.pointerId); hint.classList.add('gone'); });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      yaw += (e.clientX - lastX) * 0.01; pitch = Math.max(-0.2, Math.min(1.3, pitch + (e.clientY - lastY) * 0.01));
      lastX = e.clientX; lastY = e.clientY;
    });
    const end = () => { dragging = false; idleSince = performance.now(); };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);

    const axisIdx = (a: 'x' | 'y' | 'z') => (a === 'x' ? 0 : a === 'y' ? 1 : 2) as 0 | 1 | 2;
    function partMatrix(p: Part, t: number): { m: M; pos: V3 } {
      let pos: V3 = [...p.at] as V3;
      let s: V3 = [...p.size] as V3;
      let spin = 0;
      const mo = p.motion;
      if (mo) {
        const phase = (t / mo.secs) * TAU;
        if (mo.do === 'spin') spin = phase;
        if (mo.do === 'pulse') { const k = 1 + 0.12 * Math.sin(phase); s = [s[0] * k, s[1] * k, s[2] * k]; }
        if (mo.do === 'slide' && mo.to) { const k = (1 - Math.cos(phase)) / 2; pos = [0, 1, 2].map((i) => p.at[i] + (mo.to![i] - p.at[i]) * k) as V3; }
        if (mo.do === 'orbit') {
          const c = mo.around ?? center;
          const rel = [p.at[0] - c[0], p.at[1] - c[1], p.at[2] - c[2], 0];
          const r = rot(axisIdx(mo.axis), phase);
          const x = r[0] * rel[0] + r[4] * rel[1] + r[8] * rel[2], y = r[1] * rel[0] + r[5] * rel[1] + r[9] * rel[2], z = r[2] * rel[0] + r[6] * rel[1] + r[10] * rel[2];
          pos = [c[0] + x, c[1] + y, c[2] + z];
        }
      }
      let m = translate(pos[0], pos[1], pos[2]);
      if (spin) m = mul(m, rot(axisIdx(mo!.axis), spin));
      m = mul(m, rot(1, p.rot[1] * TAU));
      m = mul(m, rot(0, p.rot[0] * TAU));
      m = mul(m, rot(2, p.rot[2] * TAU));
      m = mul(m, scale(s[0], s[1], s[2]));
      return { m, pos };
    }

    const colors = v.parts.map((p) => hex(window.GL.toneColor(p.tone)));
    const gridColor = hex(window.GL.toneColor('teal'));
    const bind = (mesh: Mesh) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buf);
      gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(aNor); gl.vertexAttribPointer(aNor, 3, gl.FLOAT, false, 24, 12);
    };

    // 30 fps at most, and it settles after 25 s without a touch (drag or hover wakes it), so a model left on screen
    // doesn't keep the computer busy.
    let raf = 0;
    const t0 = performance.now();
    let last = t0;
    let lastDrawn = 0;
    let wokeAt = t0;
    let paused = 0; // time spent asleep, so motions resume where they stopped
    let sleepingSince = 0;
    const wake = () => {
      if (sleepingSince) { paused += performance.now() - sleepingSince; sleepingSince = 0; last = performance.now(); raf = requestAnimationFrame(frame); }
      wokeAt = performance.now();
      hint.classList.add('gone');
    };
    canvas.addEventListener('pointerenter', wake);
    canvas.addEventListener('pointerdown', wake);
    const frame = (now: number) => {
      if (!canvas.isConnected) return;
      if (!dragging && now - wokeAt > 25_000) { sleepingSince = now; hint.textContent = 'HOVER TO ANIMATE'; hint.classList.remove('gone'); return; }
      if (now - lastDrawn < 1000 / 30 - 2) { raf = requestAnimationFrame(frame); return; }
      lastDrawn = now;
      const dt = (now - last) / 1000; last = now;
      if (!dragging && now - idleSince > 1500) yaw += dt * 0.25; // slow turn when left alone
      const t = (now - t0 - paused) / 1000;
      const dist = radius * 2.7;
      const eye: V3 = [center[0] + Math.sin(yaw) * Math.cos(pitch) * dist, center[1] + Math.sin(pitch) * dist, center[2] + Math.cos(yaw) * Math.cos(pitch) * dist];
      const view = mul(mul(rot(0, pitch), rot(1, -yaw)), translate(-eye[0], -eye[1], -eye[2]));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(U.view, false, view);
      gl.uniform3fv(U.eye, eye);
      gl.uniform1f(U.time, t);

      // Floor grid, faint and see-through.
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      bind(gridMesh);
      gl.uniform1f(U.flat, 1); gl.uniform1f(U.alpha, 0.22); gl.uniform3fv(U.color, gridColor);
      gl.uniformMatrix4fv(U.model, false, ident()); gl.uniformMatrix3fv(U.norm, false, normalMat(ident()));
      gl.drawArrays(gl.LINES, 0, gridMesh.count);
      gl.depthMask(true); gl.disable(gl.BLEND);

      gl.uniform1f(U.flat, 0);
      const vp = mul(proj, view);
      v.parts.forEach((p, i) => {
        const { m, pos } = partMatrix(p, t);
        bind(meshes[p.shape]);
        gl.uniformMatrix4fv(U.model, false, m);
        gl.uniformMatrix3fv(U.norm, false, normalMat(m));
        gl.uniform3fv(U.color, colors[i]);
        gl.drawArrays(gl.TRIANGLES, 0, meshes[p.shape].count);
        const lab = labels[i];
        if (lab) {
          const top: V3 = [pos[0], pos[1] + p.size[1] / 2, pos[2]];
          const cx = vp[0] * top[0] + vp[4] * top[1] + vp[8] * top[2] + vp[12];
          const cy = vp[1] * top[0] + vp[5] * top[1] + vp[9] * top[2] + vp[13];
          const cw = vp[3] * top[0] + vp[7] * top[1] + vp[11] * top[2] + vp[15];
          if (cw > 0) {
            lab.style.transform = `translate(${((cx / cw) * 0.5 + 0.5) * W}px, ${(1 - ((cy / cw) * 0.5 + 0.5)) * H}px) translate(-50%, -130%)`;
            lab.style.opacity = '1';
          } else lab.style.opacity = '0';
        }
      });
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  };
})();

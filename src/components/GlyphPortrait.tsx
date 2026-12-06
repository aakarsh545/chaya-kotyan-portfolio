import React, { useEffect, useRef, useState } from 'react';

/**
 * GlyphPortrait
 * -------------
 * A living portrait rebuilt from thousands of letters. Every glyph is a letter of
 * her name (C·H·A·Y·A·K·O·T·Y·A·N), coloured by the photograph beneath it.
 *
 *  - Intro: the letters bloom out of her face and settle into place.
 *  - Touch / drag: letters part around the finger and the real photograph
 *    shows through the gap ("the code becomes her").
 *  - Tap: a ripple ring travels out through the portrait (with a tiny haptic tick).
 *  - Tilt the phone: the face floats forward of the background (gyro parallax).
 *  - Decode shimmer: every few seconds a band of letters scrambles and resolves.
 *  - Scroll away: the portrait drifts apart like petals in the wind.
 *
 * Rendered with WebGL2 instancing (one draw call for every glyph) and a tiny
 * spring simulation on typed arrays, so it stays at 60fps on phones. It pauses
 * when the cover is off-screen, and falls back to the still cut-out without WebGL.
 */

const PHOTO = '/assets/photos/hero-portrait.webp';
const NAME = 'CHAYAKOTYAN';
const ATLAS_CHARS = 'CHAYKOTN·:+*01<>/{}=#%&';
const ATLAS_COLS = 6;
const ATLAS_ROWS = 4;
const ATLAS_CELL = 64;
const FACE = { x: 0.5, y: 0.3 }; // face centre inside the photo (0..1)

// The page loader covers the first ~3.2s (see Loader.tsx), so the bloom-in starts after it.
const LOADER_MS = 3200;

interface Props {
  /** Fires once on the first touch. */
  onInteract?: () => void;
}

// ---------------------------------------------------------------- shaders
const GLYPH_VS = `#version 300 es
layout(location=0) in vec2 a_corner;
layout(location=1) in vec4 a_dyn;    // x, y, energy, visibility
layout(location=2) in vec4 a_color;  // rgb, base alpha
layout(location=3) in vec4 a_meta;   // glyph, size, seed, depth
uniform vec2 u_res;
uniform float u_cell;
uniform float u_time;
uniform vec2 u_tilt;
uniform float u_scatter;
uniform vec3 u_wave;     // dirX, dirY, position (px)
uniform vec3 u_pointer;  // x, y, strength
out vec2 v_uv;
out vec4 v_col;

float hash(float n) { return fract(sin(n) * 43758.5453123); }

void main() {
  float seed = a_meta.z;
  float depth = a_meta.w;
  vec2 p = a_dyn.xy;
  float energy = a_dyn.z;

  // gyro / pointer parallax: the face floats forward, background drifts back
  p += u_tilt * depth * 16.0;

  // scroll-away: drift upward and sideways like petals
  float sc = u_scatter * (0.55 + seed * 0.9);
  p.y -= sc * (90.0 + seed * 420.0);
  p.x += sin(seed * 31.0 + u_time * 0.8) * sc * 70.0;

  // decode shimmer band
  float glyph = a_meta.x;
  float boost = 0.0;
  float d = dot(a_dyn.xy, u_wave.xy) - u_wave.z;
  float band = 1.0 - smoothstep(0.0, 34.0, abs(d));
  if (band > 0.15 && a_color.a > 0.2) {
    glyph = floor(hash(seed * 97.0 + floor(u_time * 18.0)) * ${ATLAS_CHARS.length}.0);
    boost = band * 0.7;
  }

  // background letters light up around the finger like a torch
  float pd = distance(a_dyn.xy, u_pointer.xy);
  float torch = u_pointer.z * (1.0 - smoothstep(30.0, 150.0, pd));

  float size = u_cell * a_meta.y * (1.0 + energy * 0.5 + boost * 0.25);
  float ang = energy * (seed - 0.5) * 3.0 + sc * (seed - 0.5) * 6.0;
  vec2 c = a_corner * size;
  c = vec2(c.x * cos(ang) - c.y * sin(ang), c.x * sin(ang) + c.y * cos(ang));
  vec2 pos = p + c;

  vec2 clip = (pos / u_res) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);

  float col = mod(glyph, ${ATLAS_COLS}.0);
  float row = floor(glyph / ${ATLAS_COLS}.0);
  v_uv = (vec2(col, row) + a_corner + 0.5) / vec2(${ATLAS_COLS}.0, ${ATLAS_ROWS}.0);

  float alpha = a_color.a;
  if (a_color.a < 0.2) alpha += torch * 0.55;
  alpha = min(1.0, alpha + energy * 0.35 + boost * 0.4);
  alpha *= a_dyn.w;
  alpha *= 1.0 - smoothstep(0.35, 1.0, sc);
  vec3 rgb = a_color.rgb * (1.0 + energy * 0.45 + boost * 0.5);
  rgb = mix(rgb, vec3(1.0, 0.85, 0.78), boost * 0.35);
  v_col = vec4(rgb, alpha);
}`;

const GLYPH_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in vec4 v_col;
uniform sampler2D u_atlas;
out vec4 o;
void main() {
  float a = texture(u_atlas, v_uv).a * v_col.a;
  o = vec4(v_col.rgb * a, a);
}`;

const LENS_VS = `#version 300 es
layout(location=0) in vec2 a_corner;
uniform vec2 u_res;
uniform vec4 u_rect; // x, y, w, h (css px)
out vec2 v_uv;
out vec2 v_px;
void main() {
  vec2 uv = a_corner + 0.5;
  vec2 px = u_rect.xy + uv * u_rect.zw;
  v_uv = uv;
  v_px = px;
  vec2 clip = (px / u_res) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

const LENS_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in vec2 v_px;
uniform sampler2D u_photo;
uniform vec3 u_lens; // x, y, radius
uniform float u_amount;
out vec4 o;
void main() {
  float d = distance(v_px, u_lens.xy);
  float m = 1.0 - smoothstep(u_lens.z * 0.45, u_lens.z, d);
  vec4 c = texture(u_photo, v_uv); // premultiplied
  o = c * m * u_amount;
}`;

// ---------------------------------------------------------------- helpers
function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) || 'shader compile failed');
    }
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) || 'program link failed');
  }
  return p;
}

function buildAtlas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = ATLAS_COLS * ATLAS_CELL;
  c.height = ATLAS_ROWS * ATLAS_CELL;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  [...ATLAS_CHARS].forEach((ch, i) => {
    const x = (i % ATLAS_COLS) * ATLAS_CELL + ATLAS_CELL / 2;
    const y = Math.floor(i / ATLAS_COLS) * ATLAS_CELL + ATLAS_CELL / 2 + 3;
    const isLetter = /[A-Z]/.test(ch);
    ctx.font = isLetter
      ? `800 ${ATLAS_CELL * 0.86}px Inter, system-ui, sans-serif`
      : `700 ${ATLAS_CELL * 0.8}px Inter, system-ui, sans-serif`;
    ctx.fillText(ch, x, y);
  });
  return c;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------- component
export const GlyphPortrait: React.FC<Props> = ({ onInteract }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [armed, setArmed] = useState(false);
  const readyRef = useRef(false);
  const interactRef = useRef(onInteract);
  const [fallback, setFallback] = useState(false);

  readyRef.current = armed;
  interactRef.current = onInteract;

  useEffect(() => {
    const t = window.setTimeout(() => setArmed(true), LOADER_MS);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    const wrap = wrapRef.current!;
    const canvas = canvasRef.current!;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      setFallback(true);
      return;
    }

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let disposed = false;
    let raf = 0;

    // ---------- GL state
    let glyphProg: WebGLProgram, lensProg: WebGLProgram;
    try {
      glyphProg = compile(gl, GLYPH_VS, GLYPH_FS);
      lensProg = compile(gl, LENS_VS, LENS_FS);
    } catch (e) {
      console.warn('[GlyphPortrait]', e);
      setFallback(true);
      return;
    }
    const U = (p: WebGLProgram, n: string) => gl.getUniformLocation(p, n);
    const gu = {
      res: U(glyphProg, 'u_res'), cell: U(glyphProg, 'u_cell'), time: U(glyphProg, 'u_time'),
      tilt: U(glyphProg, 'u_tilt'), scatter: U(glyphProg, 'u_scatter'), wave: U(glyphProg, 'u_wave'),
      pointer: U(glyphProg, 'u_pointer'), atlas: U(glyphProg, 'u_atlas'),
    };
    const lu = {
      res: U(lensProg, 'u_res'), rect: U(lensProg, 'u_rect'), lens: U(lensProg, 'u_lens'),
      amount: U(lensProg, 'u_amount'), photo: U(lensProg, 'u_photo'),
    };

    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);

    const vao = gl.createVertexArray()!;
    const dynBuf = gl.createBuffer()!;
    const staticBuf = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, staticBuf);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 32, 16);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);

    const lensVao = gl.createVertexArray()!;
    gl.bindVertexArray(lensVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const makeTex = (src: TexImageSource, mips: boolean) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (mips) {
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
      return t;
    };
    let atlasTex: WebGLTexture | null = null;
    let photoTex: WebGLTexture | null = null;

    // ---------- simulation state
    let W = 0, H = 0, dpr = 1, cell = 7, N = 0;
    let hx = new Float32Array(0), hy = hx, x = hx, y = hx, vx = hx, vy = hx;
    let delay = hx, energy = hx, seedArr = hx, isSubject = new Uint8Array(0);
    let dyn = new Float32Array(0);
    let rect = { x: 0, y: 0, w: 0, h: 0 };
    let photo: HTMLImageElement | null = null;
    let introStart = -1;
    let introDone = reduceMotion;
    let builtW = 0, builtH = 0;

    const build = () => {
      if (!photo) return;
      const r = wrap.getBoundingClientRect();
      W = Math.max(1, r.width);
      H = Math.max(1, r.height);
      builtW = W;
      builtH = H;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);

      // Fit the photo big: face near the top, shoulders/arms allowed to bleed off the edges.
      const iw = photo.naturalWidth, ih = photo.naturalHeight;
      const s = Math.min((W * 1.1) / iw, (H * 1.2) / ih);
      const top = ih * s > H ? H * 0.01 : H - ih * s;
      rect = { w: iw * s, h: ih * s, x: (W - iw * s) / 2, y: top };

      cell = Math.min(7, Math.max(4.2, W / 82));
      const cols = Math.ceil(W / cell);
      const rows = Math.ceil(H / cell);

      // Average the photo into one sample per cell.
      const sc = document.createElement('canvas');
      sc.width = cols;
      sc.height = rows;
      const sctx = sc.getContext('2d', { willReadFrequently: true })!;
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(photo, rect.x / cell, rect.y / cell, rect.w / cell, rect.h / cell);
      const px = sctx.getImageData(0, 0, cols, rows).data;

      const fx = rect.x + rect.w * FACE.x;
      const fy = rect.y + rect.h * FACE.y;
      const maxD = Math.hypot(W, H) * 0.6;

      N = cols * rows;
      hx = new Float32Array(N); hy = new Float32Array(N);
      x = new Float32Array(N); y = new Float32Array(N);
      vx = new Float32Array(N); vy = new Float32Array(N);
      delay = new Float32Array(N); energy = new Float32Array(N);
      seedArr = new Float32Array(N); isSubject = new Uint8Array(N);
      dyn = new Float32Array(N * 4);
      const stat = new Float32Array(N * 8);

      const nameIdx = [...NAME].map((ch) => ATLAS_CHARS.indexOf(ch));
      const bgIdx = [ATLAS_CHARS.indexOf('·'), ATLAS_CHARS.indexOf(':'), ATLAS_CHARS.indexOf('+')];
      let letter = 0;

      for (let row = 0, i = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++, i++) {
          const o = i * 4;
          const a = px[o + 3] / 255;
          let rr = px[o] / 255, gg = px[o + 1] / 255, bb = px[o + 2] / 255;
          const cx = col * cell + cell / 2;
          const cy = row * cell + cell / 2;
          const seed = Math.random();
          hx[i] = cx; hy[i] = cy; seedArr[i] = seed;

          const fadeBottom = smooth(H, H * 0.8, cy);
          const subject = a > 0.4 && fadeBottom > 0.02;
          isSubject[i] = subject ? 1 : 0;
          const s8 = i * 8;
          const dFace = Math.hypot(cx - fx, cy - fy) / maxD;

          if (subject) {
            // gentle grade: richer saturation, lifted mids
            // grade: richer saturation, lifted shadows tinted rose so dark hair still reads
            const lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
            // S-curve on luminance so eyes, brows and lips stay crisp
            const L = smooth(0.12, 0.72, lum);
            const sat = (c: number) => Math.min(1, Math.max(0, lum + (c - lum) * 1.4));
            const gain = (0.42 + 0.95 * L) / Math.max(0.12, lum);
            const shadow = (1 - L) * 0.1; // faint rose lift so dark hair still reads
            rr = Math.min(1, sat(rr) * gain * lum + shadow * 1.0);
            gg = Math.min(1, sat(gg) * gain * lum + shadow * 0.55);
            bb = Math.min(1, sat(bb) * gain * lum + shadow * 0.9);
            stat[s8] = rr; stat[s8 + 1] = gg; stat[s8 + 2] = bb;
            stat[s8 + 3] = Math.min(1, a) * (0.55 + 0.45 * L) * fadeBottom;
            stat[s8 + 4] = nameIdx[letter++ % nameIdx.length];
            stat[s8 + 5] = 0.85 + 0.35 * L;
            stat[s8 + 7] = 0.35 + 0.65 * Math.max(0, 1 - dFace * 1.6);
          } else {
            // faint backdrop of dots tinted peach → midnight
            stat[s8] = 0.96; stat[s8 + 1] = 0.66; stat[s8 + 2] = 0.59;
            stat[s8 + 3] = 0.05 + seed * 0.05;
            stat[s8 + 4] = bgIdx[Math.floor(seed * 3)];
            stat[s8 + 5] = 0.85;
            stat[s8 + 7] = -0.55;
          }
          stat[s8 + 6] = seed;

          // intro: bloom outward from the face, centre first
          delay[i] = 0.1 + dFace * 2.0 + seed * 0.45 + (subject ? 0 : 0.5);
          if (introDone) {
            x[i] = cx; y[i] = cy;
          } else {
            const k = 0.12 + seed * 0.1;
            x[i] = fx + (cx - fx) * k + (Math.random() - 0.5) * 26;
            y[i] = fy + (cy - fy) * k + (Math.random() - 0.5) * 26;
            const ang = Math.atan2(cy - fy, cx - fx) + Math.PI / 2;
            vx[i] = Math.cos(ang) * 2.2;
            vy[i] = Math.sin(ang) * 2.2;
          }
        }
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, staticBuf);
      gl.bufferData(gl.ARRAY_BUFFER, stat, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf);
      gl.bufferData(gl.ARRAY_BUFFER, dyn.byteLength, gl.DYNAMIC_DRAW);
    };

    // ---------- input
    const pointer = { x: -9999, y: -9999, down: false, active: 0, lens: 0, inside: false };
    const waves: { x: number; y: number; t: number }[] = [];
    const tilt = { x: 0, y: 0, tx: 0, ty: 0, gyro: false, baseBeta: null as number | null };
    let downAt = 0, downX = 0, downY = 0, interacted = false;

    const local = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const firstTouch = () => {
      if (interacted) return;
      interacted = true;
      interactRef.current?.();
      // iOS needs a user gesture before it will share orientation.
      const DOE = (window as any).DeviceOrientationEvent;
      if (DOE && typeof DOE.requestPermission === 'function') {
        DOE.requestPermission().then((s: string) => s === 'granted' && listenGyro()).catch(() => {});
      }
    };
    const onDown = (e: PointerEvent) => {
      const p = local(e);
      pointer.x = p.x; pointer.y = p.y; pointer.down = true; pointer.inside = true;
      downAt = performance.now(); downX = p.x; downY = p.y;
      firstTouch();
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      pointer.x = p.x; pointer.y = p.y; pointer.inside = true;
      if (e.pointerType === 'mouse' && !tilt.gyro) {
        tilt.tx = (p.x / W - 0.5) * 2;
        tilt.ty = (p.y / H - 0.5) * 2;
      }
    };
    const onUp = (e: PointerEvent) => {
      const p = local(e);
      if (pointer.down && performance.now() - downAt < 280 && Math.hypot(p.x - downX, p.y - downY) < 12) {
        waves.push({ x: p.x, y: p.y, t: performance.now() / 1000 });
        if (waves.length > 3) waves.shift();
        if ('vibrate' in navigator) {
          try { navigator.vibrate(8); } catch { /* not supported */ }
        }
      }
      pointer.down = false;
      if (e.pointerType !== 'mouse') pointer.inside = false;
    };
    const onCancel = () => { pointer.down = false; pointer.inside = false; };
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') { pointer.inside = false; pointer.down = false; tilt.tx = 0; tilt.ty = 0; }
    };

    const onOrient = (e: DeviceOrientationEvent) => {
      if (e.gamma == null || e.beta == null) return;
      tilt.gyro = true;
      if (tilt.baseBeta == null) tilt.baseBeta = e.beta;
      // let the resting angle slowly follow how she's holding the phone
      tilt.baseBeta += (e.beta - tilt.baseBeta) * 0.01;
      tilt.tx = Math.max(-1, Math.min(1, e.gamma / 22));
      tilt.ty = Math.max(-1, Math.min(1, (e.beta - tilt.baseBeta) / 22));
    };
    let gyroOn = false;
    const listenGyro = () => {
      if (gyroOn) return;
      gyroOn = true;
      window.addEventListener('deviceorientation', onOrient);
    };
    const DOE = (window as any).DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission !== 'function') listenGyro();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('pointerleave', onLeave);

    // ---------- visibility / scroll
    let visible = true;
    const io = new IntersectionObserver(([en]) => {
      visible = en.isIntersecting;
      if (visible && !raf) raf = requestAnimationFrame(frame);
    });
    io.observe(wrap);
    const onVis = () => {
      if (!document.hidden && visible && !raf) raf = requestAnimationFrame(frame);
    };
    document.addEventListener('visibilitychange', onVis);

    const section = wrap.closest('section') || wrap;
    let scatter = 0;
    const readScroll = () => {
      if (reduceMotion) return;
      const r = section.getBoundingClientRect();
      scatter = Math.min(1, Math.max(0, -r.top / (r.height * 0.85)));
    };

    const ro = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      // Ignore the mobile URL-bar height wobble; rebuild only on real layout changes.
      if (Math.abs(r.width - builtW) > 2 || Math.abs(r.height - builtH) > 80) {
        if (introStart >= 0) introDone = true;
        build();
      }
    });

    // ---------- frame loop
    let last = performance.now();
    let waveClock = 2.2;
    let wave = { dx: 0.7, dy: 0.7, pos: -9999, from: 0, to: 0, t: -1 };

    function frame(now: number) {
      raf = 0;
      if (disposed || !visible || document.hidden) return;
      raf = requestAnimationFrame(frame);
      if (!N) return;

      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const f = dt * 60; // frame-rate normalisation
      const t = now / 1000;

      let it = 0;
      if (readyRef.current && introStart < 0) introStart = t;
      if (introStart >= 0) it = t - introStart;
      if (!introDone && it > 4.2) introDone = true;
      const started = introStart >= 0 || reduceMotion;

      readScroll();

      // tilt smoothing (idle sway when there is no gyro / mouse input)
      if (!tilt.gyro && !pointer.inside && !reduceMotion) {
        tilt.tx = Math.sin(t * 0.45) * 0.35;
        tilt.ty = Math.cos(t * 0.37) * 0.22;
      }
      tilt.x += (tilt.tx - tilt.x) * Math.min(1, 0.08 * f);
      tilt.y += (tilt.ty - tilt.y) * Math.min(1, 0.08 * f);

      // pointer intensity / lens size
      const want = pointer.inside ? 1 : 0;
      pointer.active += (want - pointer.active) * Math.min(1, 0.15 * f);
      const lensWant = pointer.down ? 1 : 0;
      pointer.lens += (lensWant - pointer.lens) * Math.min(1, (pointer.down ? 0.07 : 0.12) * f);

      // live ripple rings
      for (let w = waves.length - 1; w >= 0; w--) if (t - waves[w].t > 1.4) waves.splice(w, 1);

      // decode shimmer sweep
      if (!reduceMotion && introDone) {
        waveClock -= dt;
        if (waveClock <= 0 && wave.t < 0) {
          const a = Math.random() * Math.PI * 2;
          wave = { dx: Math.cos(a), dy: Math.sin(a), pos: 0, from: 0, to: 0, t: 0 };
          const proj = [0, W].flatMap((cx) => [0, H].map((cy) => cx * wave.dx + cy * wave.dy));
          wave.from = Math.min(...proj) - 40;
          wave.to = Math.max(...proj) + 40;
          waveClock = 5 + Math.random() * 3;
        }
        if (wave.t >= 0) {
          wave.t += dt / 1.6;
          wave.pos = wave.from + (wave.to - wave.from) * wave.t;
          if (wave.t >= 1) { wave.t = -1; wave.pos = -9999; }
        }
      }

      const R = pointer.down ? 78 : 58;
      const R2 = R * R;
      const pStrength = pointer.active;
      const lensR = 30 + pointer.lens * 62;
      const damp = Math.pow(0.84, f);

      for (let i = 0; i < N; i++) {
        let vis = 1;
        let k = 0.07;
        if (!introDone) {
          if (!started) { vis = 0; k = 0; }
          else {
            vis = smooth(delay[i] - 0.35, delay[i] + 0.15, it);
            k = it < delay[i] ? 0.004 : 0.018 + 0.05 * smooth(delay[i], delay[i] + 1.2, it);
          }
        }

        let ax = (hx[i] - x[i]) * k;
        let ay = (hy[i] - y[i]) * k;

        // finger / cursor repulsion
        if (pStrength > 0.01) {
          const dx = x[i] - pointer.x, dy = y[i] - pointer.y;
          const d2 = dx * dx + dy * dy;
          const rr = pointer.down ? Math.max(R2, lensR * lensR * 1.1) : R2;
          if (d2 < rr && d2 > 0.01) {
            const d = Math.sqrt(d2);
            const fall = 1 - d / Math.sqrt(rr);
            const force = fall * fall * 7.5 * pStrength;
            ax += (dx / d) * force;
            ay += (dy / d) * force;
          }
        }

        // ripple rings
        for (let w = 0; w < waves.length; w++) {
          const age = t - waves[w].t;
          const ring = age * 520;
          const dx = x[i] - waves[w].x, dy = y[i] - waves[w].y;
          const d = Math.sqrt(dx * dx + dy * dy) + 0.001;
          const off = Math.abs(d - ring);
          if (off < 36) {
            const s = (1 - off / 36) * 3.4 * (1 - age / 1.4);
            ax += (dx / d) * s;
            ay += (dy / d) * s;
          }
        }

        vx[i] = (vx[i] + ax * f) * damp;
        vy[i] = (vy[i] + ay * f) * damp;
        x[i] += vx[i] * f;
        y[i] += vy[i] * f;

        const ex = x[i] - hx[i], ey = y[i] - hy[i];
        const disp = Math.sqrt(ex * ex + ey * ey);
        const e = introDone ? Math.min(1, disp / 26) : Math.min(0.6, disp / 120);
        energy[i] += (e - energy[i]) * 0.25;

        const o = i * 4;
        dyn[o] = x[i];
        dyn[o + 1] = y[i];
        dyn[o + 2] = energy[i];
        dyn[o + 3] = vis;
      }

      // ---------- draw
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      // the real photograph, revealed only inside the lens under the finger
      if (photoTex && pointer.lens > 0.01) {
        gl.useProgram(lensProg);
        gl.bindVertexArray(lensVao);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, photoTex);
        gl.uniform1i(lu.photo, 1);
        gl.uniform2f(lu.res, W, H);
        gl.uniform4f(lu.rect, rect.x + tilt.x * 8, rect.y + tilt.y * 8, rect.w, rect.h);
        gl.uniform3f(lu.lens, pointer.x, pointer.y, lensR);
        gl.uniform1f(lu.amount, pointer.lens * (1 - scatter));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      gl.useProgram(glyphProg);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dyn);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(gu.atlas, 0);
      gl.uniform2f(gu.res, W, H);
      gl.uniform1f(gu.cell, cell * 1.3);
      gl.uniform1f(gu.time, t);
      gl.uniform2f(gu.tilt, tilt.x, tilt.y);
      gl.uniform1f(gu.scatter, scatter);
      gl.uniform3f(gu.wave, wave.dx, wave.dy, wave.pos);
      gl.uniform3f(gu.pointer, pointer.x, pointer.y, pointer.active);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N);
      gl.bindVertexArray(null);
    }

    // ---------- boot: wait for fonts (atlas) and the photo
    const img = new Image();
    img.decoding = 'async';
    img.src = PHOTO;
    Promise.all([
      img.decode().then(() => img),
      (document as any).fonts?.load
        ? Promise.all([
            document.fonts.load('800 48px "Bodoni Moda"'),
            document.fonts.load('600 48px Inter'),
          ]).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([im]) => {
        if (disposed) return;
        photo = im;
        atlasTex = makeTex(buildAtlas(), true);
        photoTex = makeTex(im, false);
        build();
        ro.observe(wrap);
        window.addEventListener('scroll', readScroll, { passive: true });
        last = performance.now();
        raf = requestAnimationFrame(frame);
      })
      .catch((e) => {
        console.warn('[GlyphPortrait] failed to load', e);
        if (!disposed) setFallback(true);
      });

    const onLost = (e: Event) => { e.preventDefault(); setFallback(true); };
    canvas.addEventListener('webglcontextlost', onLost);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('scroll', readScroll);
      window.removeEventListener('deviceorientation', onOrient);
      window.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('webglcontextlost', onLost);
    };
  }, []);

  return (
    <div ref={wrapRef} className="absolute inset-0">
      {fallback ? (
        <img
          src={PHOTO}
          alt="Chaya Kotyan"
          className="absolute bottom-0 left-1/2 -translate-x-1/2 h-full w-auto max-w-none object-contain"
        />
      ) : (
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Portrait of Chaya Kotyan, drawn from the letters of her name"
          className="absolute inset-0 w-full h-full select-none"
          style={{ touchAction: 'pan-y', WebkitTapHighlightColor: 'transparent' }}
        />
      )}
    </div>
  );
};

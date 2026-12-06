import React, { useEffect, useRef, useState } from 'react';

/**
 * GlyphPortrait
 * -------------
 * A portrait rebuilt from thousands of letters of her name, each one coloured
 * from the photograph beneath it.
 *
 * Two modes:
 *  - Hero (no scrollRef): one photo. The letters bloom out of her face and settle.
 *  - Sequence (scrollRef): several photos. As you scroll, the same letters
 *    reform into the next photo, blending from one to the next.
 *
 * Touch / drag parts the letters around the finger and the real photograph shows
 * through. Tap sends a ripple. Rendering is WebGL2 instancing with a small spring
 * simulation on typed arrays. It pauses off-screen and falls back to a still image
 * without WebGL.
 */

const HERO_PHOTO = '/assets/photos/hero-portrait.webp';
// The page loader covers the first ~3.2s (see Loader.tsx), so the hero starts after it.
const LOADER_MS = 3200;
const NAME = 'CHAYAKOTYAN';
const ATLAS_CHARS = 'CHAYKOTN·:+*01<>/{}=#%&';
const ATLAS_COLS = 6;
const ATLAS_ROWS = 4;
const ATLAS_CELL = 64;
const FACE = { x: 0.5, y: 0.3 }; // face centre inside the hero photo (0..1)
const MAX_PARTICLES = 7000;

export interface GlyphPortraitProps {
  /** Photos to build, in order. One photo is the static hero; several are a scroll sequence. */
  images?: string[];
  /** Scroll-driven mode: the element whose scroll position picks the photo. */
  scrollRef?: React.RefObject<HTMLElement>;
}

// ---------------------------------------------------------------- shaders
const GLYPH_VS = `#version 300 es
layout(location=0) in vec2 a_corner;
layout(location=1) in vec4 a_dyn;    // x, y, energy, visibility
layout(location=2) in vec4 a_color;  // rgb, alpha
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

  // letters light up around the finger like a torch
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
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// Small seeded random, so the same layout comes out on every rebuild.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Grade one sampled pixel: richer saturation, lifted shadows, a soft S-curve.
function gradeRGB(rr: number, gg: number, bb: number): [number, number, number, number] {
  const lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
  const L = smooth(0.12, 0.72, lum);
  const sat = (c: number) => Math.min(1, Math.max(0, lum + (c - lum) * 1.4));
  const gain = (0.42 + 0.95 * L) / Math.max(0.12, lum);
  const shadow = (1 - L) * 0.1; // faint rose lift so dark hair still reads
  return [
    Math.min(1, sat(rr) * gain * lum + shadow),
    Math.min(1, sat(gg) * gain * lum + shadow * 0.55),
    Math.min(1, sat(bb) * gain * lum + shadow * 0.9),
    L,
  ];
}

function sampleCells(img: HTMLImageElement, cols: number, rows: number, cell: number, rect: { x: number; y: number; w: number; h: number }) {
  const sc = document.createElement('canvas');
  sc.width = cols;
  sc.height = rows;
  const sctx = sc.getContext('2d', { willReadFrequently: true })!;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(img, rect.x / cell, rect.y / cell, rect.w / cell, rect.h / cell);
  return sctx.getImageData(0, 0, cols, rows).data;
}

// ---------------------------------------------------------------- component
export const GlyphPortrait: React.FC<GlyphPortraitProps> = ({ images = [HERO_PHOTO], scrollRef }) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const imagesKey = images.join('|');
  const scrollDriven = !!scrollRef;

  useEffect(() => {
    const list = imagesKey.split('|');
    const K = list.length;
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
    const colBuf = gl.createBuffer()!;
    const metaBuf = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 16, 0);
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
    const photoTexs: WebGLTexture[] = [];
    const photoRects: { x: number; y: number; w: number; h: number }[] = [];

    // ---------- simulation state
    let W = 0, H = 0, dpr = 1, cell = 7, N = 0;
    let xs: Float32Array[] = [], ys: Float32Array[] = [], cols4: Float32Array[] = [];
    let hx = new Float32Array(0), hy = hx, x = hx, y = hx, vx = hx, vy = hx;
    let delay = hx, energy = hx;
    let colArr = new Float32Array(0);
    let dyn = new Float32Array(0);
    let introStart = -1;
    let introDone = reduceMotion;
    let builtW = 0, builtH = 0;
    let loaded: HTMLImageElement[] = [];
    // filled by build(): static per-particle data and bloom-in start points
    let metaArr = new Float32Array(0);
    let startArr = new Float32Array(0);
    const armed = { v: false };

    const build = () => {
      if (!loaded.length) return;
      const r = wrap.getBoundingClientRect();
      W = Math.max(1, r.width);
      H = Math.max(1, r.height);
      builtW = W;
      builtH = H;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);

      const hero = !scrollDriven;
      cell = hero ? Math.min(7, Math.max(4.2, W / 82)) : Math.min(7, Math.max(5, W / 66));
      const cols = Math.ceil(W / cell);
      const rows = Math.ceil(H / cell);
      const cellCount = cols * rows;
      const nameIdx = [...NAME].map((ch) => ATLAS_CHARS.indexOf(ch));
      const dotIdx = [ATLAS_CHARS.indexOf('·'), ATLAS_CHARS.indexOf(':'), ATLAS_CHARS.indexOf('+')];

      // Where each photo sits on the canvas
      const rects = loaded.map((img) => {
        const iw = img.naturalWidth, ih = img.naturalHeight;
        if (hero) {
          const s = Math.min((W * 1.1) / iw, (H * 1.2) / ih);
          const top = ih * s > H ? H * 0.01 : H - ih * s;
          return { w: iw * s, h: ih * s, x: (W - iw * s) / 2, y: top };
        }
        const s = Math.min((W * 0.98) / iw, (H * 0.92) / ih);
        return { w: iw * s, h: ih * s, x: (W - iw * s) / 2, y: (H - ih * s) / 2 };
      });

      if (hero) {
        // One photo. Every cell is a particle, home at its own cell.
        N = cellCount;
        const px = sampleCells(loaded[0], cols, rows, cell, rects[0]);
        const fx = rects[0].x + rects[0].w * FACE.x;
        const fy = rects[0].y + rects[0].h * FACE.y;
        const maxD = Math.hypot(W, H) * 0.6;
        const homeX = new Float32Array(N), homeY = new Float32Array(N);
        const col = new Float32Array(N * 4);
        const meta = new Float32Array(N * 4);
        delay = new Float32Array(N);
        energy = new Float32Array(N);
        const starts = new Float32Array(N * 2);
        const seeds = new Float32Array(N);
        let letter = 0;
        for (let row = 0, i = 0; row < rows; row++) {
          for (let c = 0; c < cols; c++, i++) {
            const o = i * 4;
            const a = px[o + 3] / 255;
            const cx = c * cell + cell / 2;
            const cy = row * cell + cell / 2;
            const seed = Math.random();
            const fadeBottom = smooth(H, H * 0.8, cy);
            const subject = a > 0.4 && fadeBottom > 0.02;
            const dFace = Math.hypot(cx - fx, cy - fy) / maxD;
            homeX[i] = cx; homeY[i] = cy; seeds[i] = seed;
            const m = i * 4;
            if (subject) {
              const [rr, gg, bb, L] = gradeRGB(px[o] / 255, px[o + 1] / 255, px[o + 2] / 255);
              col[m] = rr; col[m + 1] = gg; col[m + 2] = bb;
              col[m + 3] = Math.min(1, a) * (0.85 + 0.15 * L) * fadeBottom;
              meta[m] = nameIdx[letter++ % nameIdx.length];
              meta[m + 1] = 0.85 + 0.35 * L;
              meta[m + 3] = 0.35 + 0.65 * Math.max(0, 1 - dFace * 1.6);
            } else {
              col[m] = 0.96; col[m + 1] = 0.66; col[m + 2] = 0.59;
              col[m + 3] = 0.12 + seed * 0.06;
              meta[m] = dotIdx[Math.floor(seed * 3)];
              meta[m + 1] = 0.85;
              meta[m + 3] = -0.55;
            }
            meta[m + 2] = seed;
            delay[i] = 0.1 + dFace * 2.0 + seed * 0.45 + (subject ? 0 : 0.5);
            const k = 0.12 + seed * 0.1;
            starts[i * 2] = fx + (cx - fx) * k + (Math.random() - 0.5) * 26;
            starts[i * 2 + 1] = fy + (cy - fy) * k + (Math.random() - 0.5) * 26;
          }
        }
        xs = [homeX]; ys = [homeY]; cols4 = [col];
        metaArr = meta;
        startArr = starts;
      } else {
        // Several photos. Each photo's subject cells become the targets; particle i goes to target i.
        // Particles past a photo's last target hang as dust.
        const subjects: Int32Array[] = [];
        const samples: Uint8ClampedArray[] = [];
        let maxSubject = 0;
        loaded.forEach((img, k) => {
          const px = sampleCells(img, cols, rows, cell, rects[k]);
          samples.push(px as unknown as Uint8ClampedArray);
          const list: number[] = [];
          for (let i = 0; i < cellCount; i++) if (px[i * 4 + 3] > 102) list.push(i);
          // A photo with no detectable subject falls back to its whole frame, so every particle still has a target.
          subjects.push(Int32Array.from(list.length ? list : Array.from({ length: cellCount }, (_, n) => n)));
          maxSubject = Math.max(maxSubject, list.length);
        });
        N = Math.min(MAX_PARTICLES, maxSubject);
        const meta = new Float32Array(N * 4);
        delay = new Float32Array(N);
        energy = new Float32Array(N);
        const starts = new Float32Array(N * 2);
        const rand = rng(7919 + N);
        for (let i = 0; i < N; i++) {
          const seed = rand();
          meta[i * 4] = nameIdx[i % nameIdx.length];
          meta[i * 4 + 1] = 1.0;
          meta[i * 4 + 2] = seed;
          meta[i * 4 + 3] = 0;
          delay[i] = 0.1 + seed * 1.3;
          starts[i * 2] = W / 2 + (rand() - 0.5) * W * 0.3;
          starts[i * 2 + 1] = H / 2 + (rand() - 0.5) * H * 0.3;
        }
        // The same N particles for every photo. Particle i takes the target at the same relative
        // position in each photo's subject list, so neighbours stay neighbours as the crowd reforms.
        // If a photo has fewer subject cells than N, particles share cells with a small jitter.
        xs = []; ys = []; cols4 = [];
        loaded.forEach((img, k) => {
          const px = samples[k];
          const list = subjects[k];
          const count = list.length;
          const tx = new Float32Array(N), ty = new Float32Array(N);
          const tc = new Float32Array(N * 4);
          const jitterRand = rng(104729 * (k + 1) + N);
          for (let i = 0; i < N; i++) {
            const idx = list[Math.min(count - 1, Math.floor((i * count) / N))];
            const c = idx % cols;
            const row = (idx - c) / cols;
            const spread = N > count ? (jitterRand() - 0.5) * cell * 0.8 : 0;
            const spreadY = N > count ? (jitterRand() - 0.5) * cell * 0.8 : 0;
            tx[i] = c * cell + cell / 2 + spread;
            ty[i] = row * cell + cell / 2 + spreadY;
            const o = idx * 4;
            const [rr, gg, bb, L] = gradeRGB(px[o] / 255, px[o + 1] / 255, px[o + 2] / 255);
            tc[i * 4] = rr; tc[i * 4 + 1] = gg; tc[i * 4 + 2] = bb;
            tc[i * 4 + 3] = 0.95 * (0.85 + 0.15 * L);
          }
          xs.push(tx); ys.push(ty); cols4.push(tc);
        });
        metaArr = meta;
        startArr = starts;
      }

      // (Re)allocate per-particle state
      hx = new Float32Array(N); hy = new Float32Array(N);
      x = new Float32Array(N); y = new Float32Array(N);
      vx = new Float32Array(N); vy = new Float32Array(N);
      colArr = new Float32Array(N * 4);
      dyn = new Float32Array(N * 4);
      gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
      gl.bufferData(gl.ARRAY_BUFFER, metaArr, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.bufferData(gl.ARRAY_BUFFER, N * 16, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf);
      gl.bufferData(gl.ARRAY_BUFFER, dyn.byteLength, gl.DYNAMIC_DRAW);

      // Starting positions for the bloom-in
      for (let i = 0; i < N; i++) {
        if (introDone) {
          x[i] = xs[0][i]; y[i] = ys[0][i];
        } else {
          x[i] = startArr[i * 2]; y[i] = startArr[i * 2 + 1];
          const ang = Math.atan2(y[i] - H / 2, x[i] - W / 2) + Math.PI / 2;
          vx[i] = Math.cos(ang) * 2.2;
          vy[i] = Math.sin(ang) * 2.2;
        }
      }
      photoRects.length = 0;
      rects.forEach((rc) => photoRects.push(rc));
    };

    // ---------- input
    const pointer = { x: -9999, y: -9999, down: false, active: 0, lens: 0, inside: false };
    const waves: { x: number; y: number; t: number }[] = [];
    const tilt = { x: 0, y: 0, tx: 0, ty: 0, gyro: false, baseBeta: null as number | null };
    let downAt = 0, downX = 0, downY = 0;

    const local = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onDown = (e: PointerEvent) => {
      const p = local(e);
      pointer.x = p.x; pointer.y = p.y; pointer.down = true; pointer.inside = true;
      downAt = performance.now(); downX = p.x; downY = p.y;
      // iOS needs a user gesture before it will share orientation.
      const DOE = (window as any).DeviceOrientationEvent;
      if (DOE && typeof DOE.requestPermission === 'function' && !gyroOn) {
        DOE.requestPermission().then((s: string) => s === 'granted' && listenGyro()).catch(() => {});
      }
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

    // ---------- visibility
    let visible = true;
    const io = new IntersectionObserver(([en]) => {
      visible = en.isIntersecting;
      if (visible && scrollDriven) armed.v = true;
      if (visible && !raf) raf = requestAnimationFrame(frame);
    });
    io.observe(wrap);
    const onVis = () => {
      if (!document.hidden && visible && !raf) raf = requestAnimationFrame(frame);
    };
    document.addEventListener('visibilitychange', onVis);

    // Hero only: letters drift away as the section scrolls off
    const section = wrap.closest('section') || wrap;
    let scatter = 0;
    const readScroll = () => {
      if (reduceMotion || scrollDriven) return;
      const r = section.getBoundingClientRect();
      scatter = Math.min(1, Math.max(0, -r.top / (r.height * 0.85)));
    };

    const ro = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      if (Math.abs(r.width - builtW) > 2 || Math.abs(r.height - builtH) > 80) {
        if (introStart >= 0) introDone = true;
        build();
      }
    });

    // Progress through the sequence: 0 at the top of the scroll range, 1 at the bottom
    const readProgress = () => {
      if (!scrollRef) return 0;
      const el = scrollRef.current;
      if (!el) return 0;
      const r = el.getBoundingClientRect();
      const total = Math.max(1, el.offsetHeight - window.innerHeight);
      return clamp01(-r.top / total);
    };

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

      if (armed.v && introStart < 0) introStart = t;
      const it = introStart >= 0 ? t - introStart : 0;
      if (!introDone && it > 4.2) introDone = true;
      const started = introStart >= 0 || reduceMotion;

      readScroll();

      // which photo, and how far between the two neighbours
      const progress = readProgress();
      const idx = (K - 1) * progress;
      const a = Math.min(K - 1, Math.floor(idx));
      const b = Math.min(K - 1, a + 1);
      const fr = K > 1 ? idx - a : 0;
      const xa = xs[a], ya = ys[a], xb = xs[b], yb = ys[b];
      const ca = cols4[a], cb = cols4[b];
      // Morph between photos: each particle moves on a curved path, a little later than its
      // neighbour (seeded), so the change ripples through the crowd instead of sliding in lockstep.
      for (let i = 0; i < N; i++) {
        const m = i * 4;
        const seed = metaArr[m + 2];
        const fi = K > 1 ? clamp01((fr - seed * 0.3) / 0.7) : 0;
        const dxp = xb[i] - xa[i], dyp = yb[i] - ya[i];
        const L = Math.hypot(dxp, dyp) + 1;
        const bend = Math.sin(Math.PI * fi) * (seed - 0.5) * 2 * Math.min(110, L * 0.5);
        hx[i] = xa[i] + dxp * fi - (dyp / L) * bend;
        hy[i] = ya[i] + dyp * fi + (dxp / L) * bend;
        colArr[m] = ca[m] + (cb[m] - ca[m]) * fi;
        colArr[m + 1] = ca[m + 1] + (cb[m + 1] - ca[m + 1]) * fi;
        colArr[m + 2] = ca[m + 2] + (cb[m + 2] - ca[m + 2]) * fi;
        colArr[m + 3] = ca[m + 3] + (cb[m + 3] - ca[m + 3]) * fi;
      }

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

      for (let w = waves.length - 1; w >= 0; w--) if (t - waves[w].t > 1.4) waves.splice(w, 1);

      // decode shimmer sweep
      if (!reduceMotion && introDone) {
        waveClock -= dt;
        if (waveClock <= 0 && wave.t < 0) {
          const ang = Math.random() * Math.PI * 2;
          wave = { dx: Math.cos(ang), dy: Math.sin(ang), pos: 0, from: 0, to: 0, t: 0 };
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
      const lensK = Math.min(K - 1, Math.round(idx));
      if (photoTexs[lensK] && pointer.lens > 0.01 && photoRects[lensK]) {
        const rc = photoRects[lensK];
        gl.useProgram(lensProg);
        gl.bindVertexArray(lensVao);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, photoTexs[lensK]);
        gl.uniform1i(lu.photo, 1);
        gl.uniform2f(lu.res, W, H);
        gl.uniform4f(lu.rect, rc.x + (scrollDriven ? 0 : tilt.x * 8), rc.y + (scrollDriven ? 0 : tilt.y * 8), rc.w, rc.h);
        gl.uniform3f(lu.lens, pointer.x, pointer.y, lensR);
        gl.uniform1f(lu.amount, pointer.lens * (1 - scatter));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      gl.useProgram(glyphProg);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, dyn);
      gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, colArr);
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

    // Hero: arm the bloom-in once the page loader has cleared
    const armTimer = scrollDriven ? 0 : window.setTimeout(() => { armed.v = true; }, LOADER_MS);

    // ---------- boot: wait for the atlas font and every photo
    atlasTex = makeTex(buildAtlas(), true);
    Promise.all([
      ...list.map((src) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
        return img.decode().then(() => img);
      }),
      (document as any).fonts?.load
        ? Promise.all([
            document.fonts.load('800 48px Inter'),
            document.fonts.load('700 48px Inter'),
          ]).catch(() => null)
        : Promise.resolve(null),
    ])
      .then((res) => {
        if (disposed) return;
        loaded = res.slice(0, K) as HTMLImageElement[];
        loaded.forEach((img) => photoTexs.push(makeTex(img, false)));
        build();
        ro.observe(wrap);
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
      if (armTimer) window.clearTimeout(armTimer);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('deviceorientation', onOrient);
      window.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('webglcontextlost', onLost);
    };
  }, [imagesKey, scrollDriven, scrollRef]);

  return (
    <div ref={wrapRef} className="absolute inset-0">
      {fallback ? (
        <img
          src={images[0]}
          alt="Chaya Kotyan"
          className={
            scrollDriven
              ? 'absolute inset-0 w-full h-full object-contain'
              : 'absolute bottom-0 left-1/2 -translate-x-1/2 h-full w-auto max-w-none object-contain'
          }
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

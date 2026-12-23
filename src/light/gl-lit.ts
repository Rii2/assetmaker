// 光を当てた絵を画面に描く。WebGL2 で 1 度に描いて、2D のキャンバスへ写す。使えないときは shade.ts の renderLit（遅いが同じ式）で描く。
// document・window に触らない（worker の OffscreenCanvas でも同じに動く）。式は shade.ts の shadePixel と 1 行ずつ同じにする（試験 e2e-light が画素で比べる）。
import type { RGBAImage } from '../core/types.ts';
import type { Mat } from '../rig/types.ts';
import { K, PAD, STRIDE, clipBox, geometry, lightGain, lightZ, renderLit } from './shade.ts';
import type { LitOptions, LitPiece } from './shade.ts';
import { MAX_LIGHTS } from './types.ts';
import type { NormalMap } from './types.ts';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** 画素を持たずに、描いてあるキャンバスをそのまま使う絵（背景の下書き）。live = 毎回送り直す。 */
export interface CanvasSource { readonly canvas: HTMLCanvasElement | OffscreenCanvas; readonly live: boolean }
/** 画面に描く 1 枚。source があれば、色はそちらから取る（image は大きさと、WebGL の無いときの画素）。 */
export interface ScreenPiece extends LitPiece { readonly source?: CanvasSource }

const TEX_BYTES = 512 * 1024 * 1024;
const TEX_IDLE = 600;
const f = (n: number): string => { const s = String(n); return /[.e]/.test(s) ? s : `${s}.0`; };

const VERT = `#version 300 es
in vec2 p; in vec2 t; in vec4 b; uniform vec4 view; out vec2 uv; out vec2 px; out vec4 bend;
void main() { uv = t; px = p; bend = b; vec2 d = (p - view.xy) * view.zw; gl_Position = vec4(d.x * 2.0 - 1.0, 1.0 - d.y * 2.0, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float;
in vec2 uv; in vec2 px; in vec4 bend; out vec4 o;
uniform sampler2D tex; uniform sampler2D nrm;
uniform vec4 size;   // 絵の幅・高さ・足した余白・色を 4 点で引くか
uniform vec2 wrapAt; // つなぐ向き（1 = つなぐ）
uniform float alpha; uniform vec4 space;
uniform vec3 ambient; uniform vec4 mode; // つや・区切った陰・背景の板・光の数
uniform vec4 la[${MAX_LIGHTS}]; uniform vec4 lb[${MAX_LIGHTS}]; uniform vec4 lc[${MAX_LIGHTS}];
vec4 pick(vec2 q, vec2 gx, vec2 gy, vec2 lo) {
  q = mix(q, clamp(q, lo, 1.0 - lo), wrapAt);
  return textureGrad(tex, (q * size.xy + size.z) / (size.xy + 2.0 * size.z), gx, gy);
}
float zero(float v) { return abs(v) < 0.006 ? 0.0 : v; }
float st(float a, float b, float v) { float t = clamp((v - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
void main() {
  vec2 dx = dFdx(uv); vec2 dy = dFdy(uv); vec2 q = mix(uv, fract(uv), wrapAt);
  vec2 k = size.xy / (size.xy + 2.0 * size.z); vec4 c;
  // つなぎ目の画素を、縮小したときも外（透明）と混ぜない
  vec2 lo = 0.5 * max(vec2(1.0), max(abs(dx), abs(dy)) * size.xy) / size.xy;
  if (size.w > 0.5) {
    vec2 gx = dx * 0.5 * k; vec2 gy = dy * 0.5 * k;
    c = (pick(q + dx * 0.125 + dy * 0.375, gx, gy, lo) + pick(q - dx * 0.125 - dy * 0.375, gx, gy, lo)
       + pick(q + dx * 0.375 - dy * 0.125, gx, gy, lo) + pick(q - dx * 0.375 + dy * 0.125, gx, gy, lo)) * 0.25;
  } else c = pick(q, dx * k, dy * k, lo);
  if (c.a <= 0.0005) discard;
  vec3 n0 = textureGrad(nrm, q, dx, dy).rgb * 2.0 - 1.0; float nz0 = max(0.05, n0.z);
  vec2 s0 = vec2(-zero(n0.x), zero(n0.y)) / nz0; vec2 s = vec2(dot(bend.xy, s0), dot(bend.zw, s0));
  vec3 n = normalize(vec3(-s, 1.0)); vec2 P = (px - space.xy) * space.zw;
  float gloss = mode.x; bool toon = mode.y > 0.5; bool back = mode.z > 0.5; int count = int(mode.w + 0.5);
  vec3 mulc = ambient; vec3 addc = vec3(0.0);
  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= count) break;
    vec4 A = la[i]; vec4 B = lb[i]; vec4 C = lc[i]; vec2 l; float att = 1.0; // B.w: 0 = 電球・1 = 遠く・2 = スポット
    if (B.w > 0.5 && B.w < 1.5) l = C.xy;
    else {
      l = A.xy - P; float d2 = dot(l, l); float q1 = 1.0 - d2 / (A.w * A.w);
      if (q1 <= 0.0) continue;
      att = q1 * q1;
      if (B.w > 1.5) { float d = sqrt(d2); float co = d < 1e-4 ? 1.0 : dot(-l, C.xy) / d; att *= max(st(C.z, C.w, co), 1.0 - st(0.0, 0.03, d)); }
    }
    vec3 L = normalize(vec3(l, A.z)); float dt = dot(n, L);
    float dif = max(0.0, (dt + ${f(K.wrap)}) / ${f(1 + K.wrap)});
    if (toon) dif = st(${f(K.toonA)}, ${f(K.toonB)}, dif);
    float sp = 0.0;
    if (gloss > 0.0 && !back) {
      sp = pow(max(0.0, dot(n, normalize(L + vec3(0.0, 0.0, 1.0)))), ${f(K.power)});
      if (toon) sp = st(0.45, 0.55, sp);
      sp *= gloss * (dt > 0.0 ? 1.0 : 0.0);
    }
    float lift = back ? 0.0 : A.z < 0.0 ? ${f(K.liftBack)} : ${f(K.liftFront)};
    mulc += B.rgb * att * dif; addc += B.rgb * att * (dif * lift + sp);
  }
  vec3 r = c.rgb * mulc + c.a * addc; float over = max(r.r, max(r.g, r.b)) - c.a;
  if (over > 0.0) r += over * ${f(K.spill)};
  o = vec4(min(r, vec3(c.a)), c.a) * alpha;
}`;

interface Tex { tex: WebGLTexture; bytes: number; used: number }
const UNIFORMS = ['view', 'tex', 'nrm', 'size', 'wrapAt', 'alpha', 'space', 'ambient', 'mode', 'la', 'lb', 'lc'] as const;
interface GlState {
  canvas: OffscreenCanvas; gl: WebGL2RenderingContext; u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  tex: Map<object, Tex>; live: Tex | null; liveSize: string; bytes: number; tick: number; max: number;
}
let state: GlState | null = null;
let tries = 0;
let off = false;
/** 試験用: WebGL を使わない描き方に切り替える。 */
export function setSoftLit(on: boolean): void { off = on; }

function open(): GlState | null {
  if (off) return null;
  if (state) { if (!state.gl.isContextLost()) return state; state = null; }
  if (tries >= 4 || typeof OffscreenCanvas === 'undefined') return null;
  tries++;
  try {
    const canvas = new OffscreenCanvas(256, 256);
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
    if (!gl) { tries = 99; return null; }
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) console.warn('照明の描画を用意できません', gl.getShaderInfoLog(s));
      gl.attachShader(prog, s); gl.deleteShader(s);
    }
    ['p', 't', 'b'].forEach((n, i) => gl.bindAttribLocation(prog, i, n));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn('照明の描画を用意できません', gl.getProgramInfoLog(prog)); tries = 99; return null; }
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    for (const [i, n, at] of [[0, 2, 0], [1, 2, 8], [2, 4, 16]] as const) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, STRIDE * 4, at); }
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
    const u = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(prog, n)])) as GlState['u'];
    gl.uniform1i(u.tex, 0); gl.uniform1i(u.nrm, 1);
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    state = { canvas, gl, u, tex: new Map(), live: null, liveSize: '', bytes: 0, tick: 0, max: Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, vp[0], vp[1]) };
    return state;
  } catch (e) { console.warn('照明の描画を用意できません', e); return null; }
}

function params(gl: WebGL2RenderingContext, mip: boolean): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}
const bytesOf = (img: RGBAImage): Uint8Array => new Uint8Array(img.data.buffer, img.data.byteOffset, img.width * img.height * 4);
/** 覚えるテクスチャ。pad = まわりに足す透明な画素。色は乗算済みにして送る。 */
function texture(s: GlState, key: object, w: number, h: number, pad: number, src: RGBAImage | HTMLCanvasElement | OffscreenCanvas, premultiply: boolean): boolean {
  const { gl } = s; const hit = s.tex.get(key);
  if (hit) { hit.used = s.tick; gl.bindTexture(gl.TEXTURE_2D, hit.tex); return true; }
  const W = w + pad * 2; const H = h + pad * 2;
  if (W > s.max || H > s.max) return false;
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(W, H))) + 1, gl.RGBA8, W, H);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  if ('data' in src) gl.texSubImage2D(gl.TEXTURE_2D, 0, pad, pad, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytesOf(src)); else gl.texSubImage2D(gl.TEXTURE_2D, 0, pad, pad, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.generateMipmap(gl.TEXTURE_2D); params(gl, true);
  const bytes = Math.ceil(W * H * 4 * 1.34);
  s.tex.set(key, { tex, bytes, used: s.tick }); s.bytes += bytes;
  return true;
}
/** 毎回変わる 1 枚（背景の下書き）。 */
function liveTexture(s: GlState, c: HTMLCanvasElement | OffscreenCanvas): boolean {
  const { gl } = s; const size = `${c.width}x${c.height}`;
  if (c.width > s.max || c.height > s.max) return false;
  if (!s.live || s.liveSize !== size) {
    if (s.live) gl.deleteTexture(s.live.tex);
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, c.width, c.height); params(gl, false);
    s.live = { tex, bytes: 0, used: 0 }; s.liveSize = size;
  }
  gl.bindTexture(gl.TEXTURE_2D, s.live.tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, c);
  return true;
}
function trim(s: GlState): void {
  if (s.tick % 64 === 0) for (const [k, e] of s.tex) if (e.used < s.tick - TEX_IDLE) { s.gl.deleteTexture(e.tex); s.tex.delete(k); s.bytes -= e.bytes; }
  if (s.bytes <= TEX_BYTES) return;
  for (const [k, e] of [...s.tex].sort((a, b) => a[1].used - b[1].used)) { if (s.bytes <= TEX_BYTES || e.used === s.tick) break; s.gl.deleteTexture(e.tex); s.tex.delete(k); s.bytes -= e.bytes; }
}
/** 覚えたテクスチャを全部捨てる。 */
export function releaseLit(): void {
  if (!state) return;
  for (const e of state.tex.values()) state.gl.deleteTexture(e.tex);
  if (state.live) state.gl.deleteTexture(state.live.tex);
  state.tex.clear(); state.bytes = 0; state.live = null; state.liveSize = '';
}

function drawGl(ctx: Ctx2D, pieces: readonly ScreenPiece[], v: Mat, o: LitOptions, alpha: number, solo: boolean): boolean {
  const s = open();
  if (!s) return false;
  const { gl, canvas, u } = s; const g = geometry(pieces, v); const box = clipBox(g.vert, ctx.canvas.width, ctx.canvas.height);
  if (!box) return true;
  if (box.w > s.max || box.h > s.max) return false;
  if (canvas.width < box.w || canvas.height < box.h) { canvas.width = Math.min(s.max, Math.ceil(Math.max(canvas.width, box.w) / 256) * 256); canvas.height = Math.min(s.max, Math.ceil(Math.max(canvas.height, box.h) / 256) * 256); }
  if (gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height) return false;
  s.tick++;
  gl.viewport(0, canvas.height - box.h, box.w, box.h); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform4f(u.view, box.x, box.y, 1 / box.w, 1 / box.h); gl.uniform4f(u.space, o.space.ox, o.space.oy, o.space.kx, o.space.ky);
  const { light } = o; const back = o.backdrop === true; const ls = light.lights.slice(0, MAX_LIGHTS);
  gl.uniform3f(u.ambient, ...light.ambient); gl.uniform4f(u.mode, light.gloss, light.look === 'toon' && !back ? 1 : 0, back ? 1 : 0, ls.length);
  const a = new Float32Array(MAX_LIGHTS * 4); const b = new Float32Array(MAX_LIGHTS * 4); const c = new Float32Array(MAX_LIGHTS * 4);
  ls.forEach((l, i) => { a.set([l.x, l.y, lightZ(l, o.depth, back), l.radius], i * 4); const gain = lightGain(l, back); b.set([l.r * gain, l.g * gain, l.b * gain, l.kind === 'point' ? 0 : l.kind === 'sun' ? 1 : 2], i * 4); c.set([l.dx, l.dy, l.cosOut, l.cosIn], i * 4); });
  gl.uniform4fv(u.la, a); gl.uniform4fv(u.lb, b); gl.uniform4fv(u.lc, c);
  gl.bufferData(gl.ARRAY_BUFFER, g.vert, gl.STREAM_DRAW); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.index, gl.STREAM_DRAW);
  for (const { piece, from, count } of g.runs) {
    const p = piece as ScreenPiece; const live = p.source?.live === true; const w = p.source?.canvas.width ?? p.image.width; const h = p.source?.canvas.height ?? p.image.height;
    gl.activeTexture(gl.TEXTURE1);
    if (!texture(s, p.normal, p.normal.width, p.normal.height, 0, p.normal, false)) return false;
    gl.activeTexture(gl.TEXTURE0);
    if (!(live ? liveTexture(s, p.source!.canvas) : texture(s, p.source?.canvas ?? p.image, w, h, PAD, p.source?.canvas ?? p.image, true))) return false;
    gl.uniform4f(u.size, w, h, live ? 0 : PAD, live ? 0 : 1); gl.uniform2f(u.wrapAt, p.tile?.wrapX || live ? 1 : 0, p.tile?.wrapY || live ? 1 : 0);
    gl.uniform1f(u.alpha, solo ? 1 : p.alpha);
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, from * 4);
  }
  trim(s);
  if (gl.isContextLost()) return false;
  if (s.tick === 300) tries = 0;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = alpha * (solo ? pieces[0].alpha : 1);
  ctx.drawImage(canvas, 0, 0, box.w, box.h, box.x, box.y, box.w, box.h);
  ctx.globalAlpha = 1;
  return true;
}
/** 絵の画素（WebGL の無いときだけ読む）。 */
function pixels(p: ScreenPiece): LitPiece {
  if (!p.source) return p;
  const c = p.source.canvas; const g = c.getContext('2d') as Ctx2D | null; const d = g?.getImageData(0, 0, c.width, c.height);
  return d ? { ...p, image: { data: d.data, width: c.width, height: c.height } } : p;
}
function drawSoft(ctx: Ctx2D, pieces: readonly ScreenPiece[], v: Mat, o: LitOptions, alpha: number): void {
  const list = pieces.map(pixels); const box = clipBox(geometry(list, v).vert, ctx.canvas.width, ctx.canvas.height);
  if (!box) return;
  const img = renderLit(list, v, box, o); const oc = new OffscreenCanvas(img.width, img.height);
  oc.getContext('2d')?.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = alpha; ctx.drawImage(oc, box.x, box.y); ctx.globalAlpha = 1;
}

/** pieces（奥 → 手前）を v（絵の座標 → ctx の画素）で、光を当てて描く。alpha < 1 のときは、全部を 1 枚にしてから薄くする。 */
export function drawLit(ctx: Ctx2D, pieces: readonly ScreenPiece[], v: Mat, o: LitOptions, alpha = 1): void {
  const list = pieces.filter((p) => p.alpha > 0 && p.image.width > 0 && p.image.height > 0);
  if (!list.length || alpha <= 0) return;
  // 半透明の網があり、全体も薄くするときだけ、1 枚に重ねてから写す
  const runs: { pieces: ScreenPiece[]; solo: boolean }[] = [];
  for (const p of list) { const solo = !!p.mesh && p.alpha < 0.999; const last = runs[runs.length - 1]; if (solo || !last || last.solo) runs.push({ pieces: [p], solo }); else last.pieces.push(p); }
  if (runs.length > 1 && alpha < 1) {
    const oc = new OffscreenCanvas(ctx.canvas.width, ctx.canvas.height); const g = oc.getContext('2d');
    if (g) { drawLit(g, pieces, v, o); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = alpha; ctx.drawImage(oc, 0, 0); ctx.globalAlpha = 1; return; }
  }
  for (const r of runs) if (!drawGl(ctx, r.pieces, v, o, alpha, r.solo)) drawSoft(ctx, r.pieces, v, o, alpha);
}
export type { NormalMap };

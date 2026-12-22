// 網の付いた絵を画面に描く。WebGL2 で 1 度に描いて、2D のキャンバスへ 1 回で写す。使えないときは書き出しと同じ計算（遅いが同じ絵）で描く。
// document・window に触らない（worker の OffscreenCanvas でも同じに動く）。契約は docs/assetmaker/p11-contract.md §6。
import { applyMat, mul } from '../math.ts';
import { itemsBounds, renderFrame } from '../raster.ts';
import type { RGBAImage } from '../../core/types.ts';
import type { DrawItem, Mat, Rect } from '../types.ts';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface MeshDrawOptions { alpha: number; smooth: boolean }

/** 絵のまわりに足す透明な画素（端の画素が外へにじまず、輪郭がなめらかになる）。 */
const PAD = 2;
/** 覚えておくテクスチャの量（バイト・縮小版を含む）。 */
const TEX_BYTES = 384 * 1024 * 1024;
/** これだけの回数、使わずに描いたら捨てる（前のキャラクターの絵を持ち続けない）。 */
const TEX_IDLE = 600;

const VERT = `#version 300 es
in vec2 p; in vec2 t; uniform vec4 view; out vec2 uv;
void main() { uv = t; vec2 d = (p - view.xy) * view.zw; gl_Position = vec4(d.x * 2.0 - 1.0, 1.0 - d.y * 2.0, 0.0, 1.0); }`;
// 1 画素を 4 点で引いて平均する（縮小した細い線と、折れた所の縁がきれいに出る）
const FRAG = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D tex; uniform float alpha; out vec4 o;
void main() {
  vec2 dx = dFdx(uv); vec2 dy = dFdy(uv); vec2 gx = dx * 0.5; vec2 gy = dy * 0.5;
  o = (textureGrad(tex, uv + dx * 0.125 + dy * 0.375, gx, gy) + textureGrad(tex, uv - dx * 0.125 - dy * 0.375, gx, gy)
     + textureGrad(tex, uv + dx * 0.375 - dy * 0.125, gx, gy) + textureGrad(tex, uv - dx * 0.375 + dy * 0.125, gx, gy)) * 0.25 * alpha;
}`;

interface Tex { tex: WebGLTexture; bytes: number; used: number; smooth: boolean }
interface GlState {
  canvas: OffscreenCanvas; gl: WebGL2RenderingContext;
  view: WebGLUniformLocation | null; alpha: WebGLUniformLocation | null;
  vbo: WebGLBuffer; ibo: WebGLBuffer; tex: Map<RGBAImage, Tex>; bytes: number; tick: number; max: number;
}
let state: GlState | null = null;
let tries = 0;

function open(): GlState | null {
  if (state) {
    if (!state.gl.isContextLost()) return state;
    state = null; // 失われた文脈は捨てて作り直す（テクスチャも作り直しになる）
  }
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
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s); gl.deleteShader(s);
    }
    gl.bindAttribLocation(prog, 0, 'p'); gl.bindAttribLocation(prog, 1, 't');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn('変形の描画を用意できません', gl.getProgramInfoLog(prog)); tries = 99; return null; }
    gl.useProgram(prog);
    const vbo = gl.createBuffer(); const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.enableVertexAttribArray(0); gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, vp[0], vp[1]);
    state = { canvas, gl, view: gl.getUniformLocation(prog, 'view'), alpha: gl.getUniformLocation(prog, 'alpha'), vbo, ibo, tex: new Map(), bytes: 0, tick: 0, max };
    return state;
  } catch (e) {
    console.warn('変形の描画を用意できません', e);
    return null;
  }
}

function texture(s: GlState, img: RGBAImage, smooth: boolean): WebGLTexture | null {
  const { gl } = s;
  const hit = s.tex.get(img);
  if (hit) {
    hit.used = s.tick;
    gl.bindTexture(gl.TEXTURE_2D, hit.tex);
    if (hit.smooth !== smooth) { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST); hit.smooth = smooth; }
    return hit.tex;
  }
  const w = img.width + PAD * 2; const h = img.height + PAD * 2;
  if (w > s.max || h > s.max) return null;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, gl.RGBA8, w, h); // 0 で始まる = まわりは透明
  gl.texSubImage2D(gl.TEXTURE_2D, 0, PAD, PAD, img.width, img.height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(img.data.buffer, img.data.byteOffset, img.width * img.height * 4));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const bytes = Math.ceil(w * h * 4 * 1.34);
  s.tex.set(img, { tex, bytes, used: s.tick, smooth });
  s.bytes += bytes;
  return tex;
}
/** 使っていない物から捨てる（今のコマで使った物は残す）。 */
function trim(s: GlState): void {
  if (s.tick % 64 === 0) for (const [img, e] of s.tex) if (e.used < s.tick - TEX_IDLE) { s.gl.deleteTexture(e.tex); s.tex.delete(img); s.bytes -= e.bytes; }
  if (s.bytes <= TEX_BYTES) return;
  for (const [img, e] of [...s.tex].sort((a, b) => a[1].used - b[1].used)) {
    if (s.bytes <= TEX_BYTES || e.used === s.tick) break;
    s.gl.deleteTexture(e.tex); s.tex.delete(img); s.bytes -= e.bytes;
  }
}

/** 覚えたテクスチャを全部捨てる（ステージを閉じたとき）。 */
export function releaseMeshTextures(): void {
  if (!state) return;
  for (const e of state.tex.values()) state.gl.deleteTexture(e.tex);
  state.tex.clear(); state.bytes = 0;
}

/** 点と三角形の並び（絵の座標のまま v を掛けて、出力の画素にした物）。 */
function geometry(items: readonly DrawItem[], v: Mat): { vert: Float32Array; index: Uint32Array; runs: { it: DrawItem; from: number; count: number }[] } {
  let nv = 0; let ni = 0;
  for (const it of items) { nv += it.mesh ? it.mesh.xy.length / 2 : 4; ni += it.mesh ? it.mesh.grid.tris.length : 6; }
  const vert = new Float32Array(nv * 4); const index = new Uint32Array(ni);
  const runs: { it: DrawItem; from: number; count: number }[] = [];
  let p = 0; let q = 0;
  for (const it of items) {
    const { x: ax, y: ay, image } = it.attachment;
    const tw = image.width + PAD * 2; const th = image.height + PAD * 2;
    const base = p / 4; const from = q;
    if (it.mesh) {
      const { xy, grid } = it.mesh; const { rest, tris } = grid;
      for (let i = 0; i < xy.length; i += 2) {
        vert[p++] = v[0] * xy[i] + v[2] * xy[i + 1] + v[4]; vert[p++] = v[1] * xy[i] + v[3] * xy[i + 1] + v[5];
        vert[p++] = (rest[i] - ax + PAD) / tw; vert[p++] = (rest[i + 1] - ay + PAD) / th;
      }
      for (let i = 0; i < tris.length; i++) index[q++] = base + tris[i];
    } else {
      const m = mul(v, it.m);
      for (const [cx, cy] of [[-1, -1], [image.width + 1, -1], [-1, image.height + 1], [image.width + 1, image.height + 1]] as const) {
        const d = applyMat(m, { x: ax + cx, y: ay + cy });
        vert[p++] = d.x; vert[p++] = d.y; vert[p++] = (cx + PAD) / tw; vert[p++] = (cy + PAD) / th;
      }
      for (const i of [0, 1, 2, 1, 3, 2]) index[q++] = base + i;
    }
    runs.push({ it, from, count: q - from });
  }
  return { vert, index, runs };
}

/** 描く範囲（出力の画素・キャンバスの中だけ）。 */
function clipBox(vert: Float32Array, W: number, H: number): Rect | null {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i < vert.length; i += 4) {
    const x = vert[i]; const y = vert[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  x0 = Math.max(0, Math.floor(x0) - 1); y0 = Math.max(0, Math.floor(y0) - 1); x1 = Math.min(W, Math.ceil(x1) + 1); y1 = Math.min(H, Math.ceil(y1) + 1);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function drawGl(ctx: Ctx2D, items: readonly DrawItem[], v: Mat, opt: MeshDrawOptions, solo: boolean): boolean {
  const s = open();
  if (!s) return false;
  const { gl, canvas } = s;
  const { vert, index, runs } = geometry(items, v);
  const box = clipBox(vert, ctx.canvas.width, ctx.canvas.height);
  if (!box) return true;
  if (box.w > s.max || box.h > s.max) return false;
  if (canvas.width < box.w || canvas.height < box.h) {
    canvas.width = Math.min(s.max, Math.ceil(Math.max(canvas.width, box.w) / 256) * 256);
    canvas.height = Math.min(s.max, Math.ceil(Math.max(canvas.height, box.h) / 256) * 256);
  }
  // 大きすぎると、ブラウザが小さい描き先しか渡さないことがある → 控えの描き方へ
  if (gl.drawingBufferWidth !== canvas.width || gl.drawingBufferHeight !== canvas.height) return false;
  s.tick++;
  gl.viewport(0, canvas.height - box.h, box.w, box.h);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform4f(s.view, box.x, box.y, 1 / box.w, 1 / box.h);
  gl.bufferData(gl.ARRAY_BUFFER, vert, gl.STREAM_DRAW);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STREAM_DRAW);
  for (const { it, from, count } of runs) {
    if (!texture(s, it.attachment.image, opt.smooth)) return false;
    gl.uniform1f(s.alpha, solo ? 1 : it.alpha * opt.alpha);
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, from * 4);
  }
  trim(s);
  if (gl.isContextLost()) return false;
  if (s.tick === 300) tries = 0; // しばらく描けていれば、次に失われてもまた作り直してよい
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = solo ? items[0].alpha * opt.alpha : 1;
  ctx.drawImage(canvas, 0, 0, box.w, box.h, box.x, box.y, box.w, box.h);
  ctx.globalAlpha = 1;
  return true;
}

/** 書き出しと同じソフトウェアの描画で描く（WebGL の無い環境）。 */
export function softItems(items: readonly DrawItem[], v: Mat, alpha: number, W: number, H: number): { image: RGBAImage; x: number; y: number } | null {
  const moved = items.map((it): DrawItem => {
    if (!it.mesh) return { ...it, m: mul(v, it.m), alpha: it.alpha * alpha };
    const src = it.mesh.xy; const xy = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 2) { xy[i] = v[0] * src[i] + v[2] * src[i + 1] + v[4]; xy[i + 1] = v[1] * src[i] + v[3] * src[i + 1] + v[5]; }
    return { ...it, alpha: it.alpha * alpha, mesh: { grid: it.mesh.grid, xy } };
  });
  const b = itemsBounds(moved);
  if (!b) return null;
  const x = Math.max(0, b.x); const y = Math.max(0, b.y); const w = Math.min(W, b.x + b.w) - x; const h = Math.min(H, b.y + b.h) - y;
  if (!(w > 0) || !(h > 0)) return null;
  return { image: renderFrame(moved, { x, y, w, h }), x, y };
}

/** items を v（絵の座標 → ctx の画素）で描く。描き終わると globalAlpha は 1。 */
export function drawMeshItems(ctx: Ctx2D, items: readonly DrawItem[], v: Mat, opt: MeshDrawOptions): void {
  const list = items.filter((it) => it.alpha > 0 && it.attachment.image.width > 0 && it.attachment.image.height > 0);
  if (!list.length) return;
  // 半透明の網は、折れて重なった所が二重に濃くならないよう、1 枚だけ描いてから薄くして写す
  const runs: { items: DrawItem[]; solo: boolean }[] = [];
  for (const it of list) {
    const solo = !!it.mesh && it.alpha * opt.alpha < 0.999; const last = runs[runs.length - 1];
    if (solo || !last || last.solo) runs.push({ items: [it], solo }); else last.items.push(it);
  }
  for (const r of runs) if (!drawGl(ctx, r.items, v, opt, r.solo)) drawSoft(ctx, r.items, v, opt);
}
function drawSoft(ctx: Ctx2D, list: readonly DrawItem[], v: Mat, opt: MeshDrawOptions): void {
  const r = softItems(list, v, opt.alpha, ctx.canvas.width, ctx.canvas.height);
  if (!r) return;
  const oc = new OffscreenCanvas(r.image.width, r.image.height);
  oc.getContext('2d')?.putImageData(new ImageData(r.image.data as Uint8ClampedArray<ArrayBuffer>, r.image.width, r.image.height), 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.drawImage(oc, r.x, r.y);
}

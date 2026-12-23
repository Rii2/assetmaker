// 光の計算の正本。画面の描画（gl-lit.ts の GLSL）と、WebGL の無い所・試験・見本の描画（このファイルの renderLit）は、同じ式を使う。DOM なし。
//
// 絵の画素 → 画面の向きの直し方: 高さ h の絵が、画面へ x' = A·x で写るとき、画面での傾きは A の逆行列の転置 × 絵での傾き。
// 大きさの分は、絵が 2 倍に映れば高さも 2 倍とみなして √|det A| を掛ける（寄っても引いても、陰の濃さは変わらない）。回転・左右の反転・骨と網の曲がりは、全部これ 1 つで合う。
import { applyMat, mul } from '../rig/math.ts';
import type { RGBAImage } from '../core/types.ts';
import type { Mat, Rect, RestMesh } from '../rig/types.ts';
import type { FrameLight, FrameLighting, NormalMap } from './types.ts';

/** 描く 1 枚。点の座標は「絵の左上 + (x, y)」に m か網を掛けた物。 */
export interface LitPiece {
  readonly image: RGBAImage;
  readonly normal: NormalMap;
  readonly x: number;
  readonly y: number;
  readonly m: Mat;
  readonly mesh?: { readonly grid: RestMesh; readonly xy: Float32Array };
  readonly alpha: number;
  /** 並べてつなぐ絵（流れる背景）: 絵の幅・高さを 1 とした、描く範囲。 */
  readonly tile?: { readonly x0: number; readonly x1: number; readonly y0: number; readonly y1: number; readonly wrapX: boolean; readonly wrapY: boolean; /** 流れた量（0〜1）。 */ readonly dx: number; readonly dy: number };
}
/** 出力の画素 → 光の座標（枠の高さ = 1）: x = (px − ox) · kx。 */
export interface LitSpace { readonly ox: number; readonly oy: number; readonly kx: number; readonly ky: number }
export interface LitOptions {
  readonly light: FrameLighting;
  readonly space: LitSpace;
  /** 描く物の奥行き（光との前後が決まる）。 */
  readonly depth: number;
  /** 背景の板: 後ろからの光も前から受けたことにする（背景が真っ暗にならない）・区切った陰にしない。 */
  readonly backdrop?: boolean;
}

// ---- 数（GLSL にも同じ数を渡す）-------------------------------------------------------------

export const K = {
  /** 光と物の間がこれより近いときは、これだけ離れているとみなす（枠の高さ）。 */
  near: 0.05,
  /** やわらかい陰の回り込み。 */
  wrap: 0.18,
  /** 区切った陰（アニメ塗り）の境目。 */
  toonA: 0.4, toonB: 0.46,
  /** 絵の色に関係なく足す光（前から・後ろから）。黒い服や髪にも、光の色がのる。 */
  liftFront: 0.05, liftBack: 0.5,
  /** つやの鋭さ。 */
  power: 36,
  /** 1 を越えた明るさを、ほかの色へ逃がす割合（強い光は白へ寄る）。 */
  spill: 0.4,
  /** 遠くの後ろの光が、背景の板に当たる割合。 */
  farBack: 0.25,
} as const;
/** 光が、この物よりどれだけ手前か（枠の高さ）。0 の近くは near まで離す。 */
export function lightZ(l: FrameLight, depth: number, backdrop: boolean): number {
  const z = (l.kind === 'sun' ? 0 : depth) - l.depth; const s = z >= 0 ? 1 : -1; const v = Math.max(K.near, Math.abs(z));
  return backdrop ? v : s * v;
}
/** 遠くの後ろの光（月・夕日）は、背景の板をあまり照らさない（空が昼のように明るくならない）。 */
export const lightGain = (l: FrameLight, backdrop: boolean): number => (backdrop && l.kind === 'sun' && l.depth > 0 ? K.farBack : 1);
const step01 = (a: number, b: number, v: number): number => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** 乗算済みの色 c（r, g, b, a）に光を当てる。(sx, sy) = 画面での傾き・(px, py) = 光の座標。結果は out に書く。 */
export function shadePixel(c: readonly number[], sx: number, sy: number, px: number, py: number, o: LitOptions, out: number[]): void {
  const a = c[3];
  if (a <= 0) { out[0] = out[1] = out[2] = out[3] = 0; return; }
  const nl = 1 / Math.sqrt(sx * sx + sy * sy + 1); const nx = -sx * nl; const ny = -sy * nl; const nz = nl;
  const { light } = o; const back = o.backdrop === true; const toon = light.look === 'toon' && !back;
  let mr = light.ambient[0]; let mg = light.ambient[1]; let mb = light.ambient[2]; let ar = 0; let ag = 0; let ab = 0;
  for (const l of light.lights) {
    const z = lightZ(l, o.depth, back); let lx: number; let ly: number; let att = lightGain(l, back);
    if (l.kind === 'sun') { lx = l.dx; ly = l.dy; } else {
      lx = l.x - px; ly = l.y - py;
      const d2 = lx * lx + ly * ly; const q = 1 - d2 / (l.radius * l.radius);
      if (q <= 0) continue;
      att = q * q;
      if (l.kind === 'spot') {
        const d = Math.sqrt(d2); const cos = d < 1e-4 ? 1 : (-lx * l.dx - ly * l.dy) / d;
        att *= Math.max(step01(l.cosOut, l.cosIn, cos), step01(0.03, 0, d));
        if (att <= 0) continue;
      }
    }
    const ll = 1 / Math.sqrt(lx * lx + ly * ly + z * z); lx *= ll; ly *= ll; const lz = z * ll;
    const dot = nx * lx + ny * ly + nz * lz;
    let dif = Math.max(0, (dot + K.wrap) / (1 + K.wrap));
    if (toon) dif = step01(K.toonA, K.toonB, dif);
    let spec = 0;
    if (light.gloss > 0 && !back) {
      const hl = 1 / Math.sqrt(lx * lx + ly * ly + (lz + 1) * (lz + 1)); const hd = Math.max(0, (nx * lx + ny * ly + nz * (lz + 1)) * hl);
      spec = hd ** K.power; if (toon) spec = step01(0.45, 0.55, spec);
      spec *= light.gloss * (dot > 0 ? 1 : 0);
    }
    const add = att * (dif * (back ? 0 : z < 0 ? K.liftBack : K.liftFront) + spec); const m = att * dif;
    mr += l.r * m; mg += l.g * m; mb += l.b * m; ar += l.r * add; ag += l.g * add; ab += l.b * add;
  }
  let r = c[0] * mr + a * ar; let g = c[1] * mg + a * ag; let b = c[2] * mb + a * ab;
  const over = Math.max(r, g, b) - a;
  if (over > 0) { r += over * K.spill; g += over * K.spill; b += over * K.spill; }
  out[0] = Math.min(a, r); out[1] = Math.min(a, g); out[2] = Math.min(a, b); out[3] = a;
}

// ---- 点と三角形 -----------------------------------------------------------------------------

/** 1 点の数: x・y（出力の画素）・u・v（絵の幅・高さを 1）・向きの直し 4 つ。 */
export const STRIDE = 8;
/** 絵のまわりに足す透明な画素（端がなめらかになる）。 */
export const PAD = 2;
export interface LitGeometry { vert: Float32Array; index: Uint32Array; runs: { piece: LitPiece; from: number; count: number }[] }

/** x' = m·x のときの、傾きの直し [bxx, bxy, byx, byy]（画面 x = bxx·sx + bxy·sy）。潰れていれば null。 */
export function slopeMat(a: number, b: number, c: number, d: number): [number, number, number, number] | null {
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-9)) return null;
  const q = Math.sqrt(Math.abs(det)) / det;
  return [d * q, -b * q, -c * q, a * q];
}

export function geometry(pieces: readonly LitPiece[], v: Mat): LitGeometry {
  let nv = 0; let ni = 0;
  for (const p of pieces) { nv += p.mesh ? p.mesh.xy.length / 2 : 4; ni += p.mesh ? p.mesh.grid.tris.length : 6; }
  const vert = new Float32Array(nv * STRIDE); const index = new Uint32Array(ni); const runs: LitGeometry['runs'] = [];
  let at = 0; let q = 0;
  for (const p of pieces) {
    const iw = p.image.width; const ih = p.image.height; const base = at; const from = q;
    if (p.mesh) {
      const { xy, grid } = p.mesh; const { rest, tris } = grid; const n = xy.length / 2;
      for (let i = 0; i < n; i++) {
        const o = (base + i) * STRIDE; const x = xy[i * 2]; const y = xy[i * 2 + 1];
        vert[o] = v[0] * x + v[2] * y + v[4]; vert[o + 1] = v[1] * x + v[3] * y + v[5];
        vert[o + 2] = (rest[i * 2] - p.x) / iw; vert[o + 3] = (rest[i * 2 + 1] - p.y) / ih;
      }
      bend(vert, base, rest, tris, v, p.m);
      for (let i = 0; i < tris.length; i++) index[q++] = base + tris[i];
      at += n;
    } else {
      const m = mul(v, p.m); const s = slopeMat(m[0], m[1], m[2], m[3]) ?? [1, 0, 0, 1]; const t = p.tile;
      // 並べる絵は、つなぐ向きに範囲を広げて 1 枚で描く（つなぎ目が出ない）
      const ex = 1 / iw; const ey = 1 / ih; const x0 = t?.wrapX ? t.x0 : -ex; const x1 = t?.wrapX ? t.x1 : 1 + ex; const y0 = t?.wrapY ? t.y0 : -ey; const y1 = t?.wrapY ? t.y1 : 1 + ey;
      for (const [cu, cv] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
        const d = applyMat(m, { x: p.x + cu * iw, y: p.y + cv * ih }); const o = at++ * STRIDE;
        vert[o] = d.x; vert[o + 1] = d.y; vert[o + 2] = cu - (t?.dx ?? 0); vert[o + 3] = cv - (t?.dy ?? 0); vert.set(s, o + 4);
      }
      for (const i of [0, 1, 2, 1, 3, 2]) index[q++] = base + i;
    }
    runs.push({ piece: p, from, count: q - from });
  }
  return { vert, index, runs };
}
/** 網: 三角形ごとの直しを、点のまわりの三角形で平均する（曲がった所の陰がなめらかにつながる）。 */
function bend(vert: Float32Array, base: number, rest: Float32Array, tris: Uint16Array, v: Mat, m: Mat): void {
  const n = tris.length; const f = mul(v, m); const sign = f[0] * f[3] - f[1] * f[2] < 0 ? -1 : 1;
  const nv = rest.length / 2; const wsum = new Float32Array(nv);
  for (let k = 0; k < n; k += 3) {
    const a = tris[k]; const b = tris[k + 1]; const c = tris[k + 2]; const oa = (base + a) * STRIDE; const ob = (base + b) * STRIDE; const oc = (base + c) * STRIDE;
    const e1x = rest[b * 2] - rest[a * 2]; const e1y = rest[b * 2 + 1] - rest[a * 2 + 1]; const e2x = rest[c * 2] - rest[a * 2]; const e2y = rest[c * 2 + 1] - rest[a * 2 + 1];
    const dr = e1x * e2y - e1y * e2x;
    if (Math.abs(dr) < 1e-9) continue;
    const f1x = vert[ob] - vert[oa]; const f1y = vert[ob + 1] - vert[oa + 1]; const f2x = vert[oc] - vert[oa]; const f2y = vert[oc + 1] - vert[oa + 1];
    // A = [f1 f2]·[e1 e2]⁻¹
    const s = slopeMat((f1x * e2y - f2x * e1y) / dr, (f1y * e2y - f2y * e1y) / dr, (f2x * e1x - f1x * e2x) / dr, (f2y * e1x - f1y * e2x) / dr);
    if (!s || (s[0] * s[3] - s[1] * s[2]) * sign <= 0) continue; // 折り返した三角形は数えない
    const w = Math.abs(dr);
    for (const i of [a, b, c]) { const o = (base + i) * STRIDE + 4; for (let j = 0; j < 4; j++) vert[o + j] += s[j] * w; wsum[i] += w; }
  }
  const flat = slopeMat(f[0], f[1], f[2], f[3]) ?? [1, 0, 0, 1];
  for (let i = 0; i < nv; i++) {
    const o = (base + i) * STRIDE + 4;
    for (let j = 0; j < 4; j++) vert[o + j] = wsum[i] > 0 ? vert[o + j] / wsum[i] : flat[j];
  }
}

/** 描く範囲（出力の画素・W × H の中だけ）。 */
export function clipBox(vert: Float32Array, W: number, H: number): Rect | null {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (let i = 0; i < vert.length; i += STRIDE) { const x = vert[i]; const y = vert[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  x0 = Math.max(0, Math.floor(x0) - 1); y0 = Math.max(0, Math.floor(y0) - 1); x1 = Math.min(W, Math.ceil(x1) + 1); y1 = Math.min(H, Math.ceil(y1) + 1);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

// ---- 光を使わないで計算する描画（書き出しの控え・試験）-----------------------------------------

/** 絵の色（乗算済み・0〜1）。外は透明。wrap の向きは端の画素を続ける。 */
function texel(img: RGBAImage, x: number, y: number, wrapX: boolean, wrapY: boolean, k: number, out: number[]): void {
  const w = img.width; const h = img.height;
  if (wrapX) x = x < 0 ? 0 : x >= w ? w - 1 : x; else if (x < 0 || x >= w) return;
  if (wrapY) y = y < 0 ? 0 : y >= h ? h - 1 : y; else if (y < 0 || y >= h) return;
  const o = (y * w + x) * 4; const a = (img.data[o + 3] / 255) * k; const s = a / 255;
  out[0] += img.data[o] * s; out[1] += img.data[o + 1] * s; out[2] += img.data[o + 2] * s; out[3] += a;
}
/** ノーマルマップから傾き（絵の向き・y は下が正）。 */
export function sampleSlope(n: NormalMap, u: number, v: number, out: [number, number]): void {
  const fx = Math.min(1, Math.max(0, u)) * n.width - 0.5; const fy = Math.min(1, Math.max(0, v)) * n.height - 0.5;
  const x0 = Math.floor(fx); const y0 = Math.floor(fy); const tx = fx - x0; const ty = fy - y0; let r = 0; let g = 0; let b = 0;
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
    const x = Math.min(n.width - 1, Math.max(0, x0 + i)); const y = Math.min(n.height - 1, Math.max(0, y0 + j)); const w = (i ? tx : 1 - tx) * (j ? ty : 1 - ty); const o = (y * n.width + x) * 4;
    r += n.data[o] * w; g += n.data[o + 1] * w; b += n.data[o + 2] * w;
  }
  const z = Math.max(0.05, b / 127.5 - 1);
  out[0] = -flat0(r / 127.5 - 1) / z; out[1] = flat0(g / 127.5 - 1) / z;
}
/** 128 は「0」のつもりの値（8 ビットでは 0 をちょうど表せない）。 */
const flat0 = (v: number): number => (Math.abs(v) < 0.006 ? 0 : v);

/** 光を当てて描いた絵（region の範囲・α は乗算しない）。 */
export function renderLit(pieces: readonly LitPiece[], v: Mat, region: Rect, o: LitOptions): RGBAImage {
  const W = Math.max(1, Math.round(region.w)); const H = Math.max(1, Math.round(region.h)); const acc = new Float32Array(W * H * 4);
  const list = pieces.filter((p) => p.alpha > 0 && p.image.width > 0 && p.image.height > 0); const g = geometry(list, v);
  for (const r of g.runs) {
    // 半透明の網は、折れて重なった所が濃くならないよう、1 枚にしてから重ねる
    const solo = !!r.piece.mesh && r.piece.alpha < 0.999; const to = solo ? new Float32Array(W * H * 4) : acc;
    for (let k = r.from; k < r.from + r.count; k += 3) triangle(g.vert, g.index[k], g.index[k + 1], g.index[k + 2], r.piece, solo ? 1 : r.piece.alpha, region, W, H, o, to);
    if (solo) for (let i = 0; i < acc.length; i += 4) { const a = to[i + 3] * r.piece.alpha; if (a <= 0) continue; for (let j = 0; j < 3; j++) acc[i + j] = to[i + j] * r.piece.alpha + acc[i + j] * (1 - a); acc[i + 3] = a + acc[i + 3] * (1 - a); }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < data.length; i += 4) { const a = acc[i + 3]; if (a <= 0) continue; data[i] = Math.round((acc[i] / a) * 255); data[i + 1] = Math.round((acc[i + 1] / a) * 255); data[i + 2] = Math.round((acc[i + 2] / a) * 255); data[i + 3] = Math.round(a * 255); }
  return { data, width: W, height: H };
}
function triangle(vert: Float32Array, a: number, b: number, c: number, p: LitPiece, alpha: number, region: Rect, W: number, H: number, o: LitOptions, acc: Float32Array): void {
  let A = a * STRIDE; let B = b * STRIDE; const C = c * STRIDE;
  let det = (vert[B] - vert[A]) * (vert[C + 1] - vert[A + 1]) - (vert[C] - vert[A]) * (vert[B + 1] - vert[A + 1]);
  if (Math.abs(det) < 1e-9) return;
  if (det < 0) { [A, B] = [B, A]; det = -det; }
  const x0 = vert[A] - region.x; const y0 = vert[A + 1] - region.y; const x1 = vert[B] - region.x; const y1 = vert[B + 1] - region.y; const x2 = vert[C] - region.x; const y2 = vert[C + 1] - region.y;
  // 値 q の 1 次式: q = q0 + dx·(x − x0) + dy·(y − y0)
  const gx = new Float64Array(STRIDE); const gy = new Float64Array(STRIDE);
  for (let j = 2; j < STRIDE; j++) { const d1 = vert[B + j] - vert[A + j]; const d2 = vert[C + j] - vert[A + j]; gx[j] = (d1 * (y2 - y0) - d2 * (y1 - y0)) / det; gy[j] = (d2 * (x1 - x0) - d1 * (x2 - x0)) / det; }
  const { image: img, normal } = p; const iw = img.width; const ih = img.height; const wx = p.tile?.wrapX === true; const wy = p.tile?.wrapY === true;
  const foot = Math.max(Math.hypot(gx[2] * iw, gx[3] * ih), Math.hypot(gy[2] * iw, gy[3] * ih)); const n = foot > 1.02 ? Math.min(12, Math.ceil(foot)) : 1; const n2 = 1 / (n * n);
  const col = [0, 0, 0, 0]; const out = [0, 0, 0, 0]; const s: [number, number] = [0, 0]; const { space } = o;
  const ys = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)); const ye = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2) - 0.5) - 1);
  for (let y = ys; y <= ye; y++) {
    const yc = y + 0.5; let lo = -Infinity; let hi = Infinity;
    for (let e = 0; e < 3; e++) {
      const ax = e === 0 ? x0 : e === 1 ? x1 : x2; const ay = e === 0 ? y0 : e === 1 ? y1 : y2; const bx = e === 0 ? x1 : e === 1 ? x2 : x0; const by = e === 0 ? y1 : e === 1 ? y2 : y0;
      if (ay === by) continue;
      const x = ay < by ? ax + ((bx - ax) * (yc - ay)) / (by - ay) : bx + ((ax - bx) * (yc - by)) / (ay - by);
      if (by < ay) { if (x > lo) lo = x; } else if (x < hi) hi = x;
    }
    if (!(hi > lo)) continue;
    const xs = Math.max(0, Math.ceil(lo - 0.5)); const xe = Math.min(W - 1, Math.ceil(hi - 0.5) - 1);
    for (let x = xs; x <= xe; x++) {
      const dx = x + 0.5 - x0; const dy = yc - y0; const at = (j: number): number => vert[A + j] + gx[j] * dx + gy[j] * dy;
      let u = at(2); let v = at(3);
      if (wx) u -= Math.floor(u); if (wy) v -= Math.floor(v);
      col[0] = col[1] = col[2] = col[3] = 0;
      for (let q = 0; q < n * n; q++) {
        const ox = ((q % n) + 0.5) / n - 0.5; const oy = (Math.floor(q / n) + 0.5) / n - 0.5;
        const fx = (u + gx[2] * ox + gy[2] * oy) * iw - 0.5; const fy = (v + gx[3] * ox + gy[3] * oy) * ih - 0.5; const ix = Math.floor(fx); const iy = Math.floor(fy); const tx = fx - ix; const ty = fy - iy;
        texel(img, ix, iy, wx, wy, (1 - tx) * (1 - ty), col); texel(img, ix + 1, iy, wx, wy, tx * (1 - ty), col); texel(img, ix, iy + 1, wx, wy, (1 - tx) * ty, col); texel(img, ix + 1, iy + 1, wx, wy, tx * ty, col);
      }
      if (n > 1) for (let q = 0; q < 4; q++) col[q] *= n2;
      if (col[3] <= 0.0005) continue;
      sampleSlope(normal, u, v, s);
      const sx = at(4) * s[0] + at(5) * s[1]; const sy = at(6) * s[0] + at(7) * s[1];
      shadePixel(col, sx, sy, (x + 0.5 + region.x - space.ox) * space.kx, (yc + region.y - space.oy) * space.ky, o, out);
      const d = (y * W + x) * 4; const ia = 1 - out[3] * alpha;
      for (let q = 0; q < 4; q++) acc[d + q] = out[q] * alpha + acc[d + q] * ia;
    }
  }
}

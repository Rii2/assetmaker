// 絵 → 高さ → ノーマルマップ。DOM なし・乱数なし（同じ絵と設定なら、画面でも書き出しでも同じ物になる）。
//
// 高さの出し方: 絵の不透明な所に薄い膜を張り、手前へ一様に押す（∇²u = k·u − 1・縁で u = 0）。√(2u) を高さにすると、細長い所の断面がちょうど半円になる。
//   k は「押し戻す力」。小さい値を全体に掛けると広い所の真ん中が平らになり（= 丸みの幅）、線の所だけ大きくすると、そこがくぼむ（= 線で分ける）。
// 解き方は、粗い絵から順に細かくしながらならす方法（1024 画素の絵で 0.1 秒ほど）。
import type { RGBAImage } from '../core/types.ts';
import { RELIEF_DEFAULT } from './types.ts';
import type { NormalMap, Relief } from './types.ts';

/** 高さを計算する絵の長辺。大きな絵はここまで縮めてから計算する。 */
export const HEIGHT_MAX_SIDE = 1024;
/** 傾きの頭打ち（まっすぐ横を向いた面を作らない）。 */
const SLOPE_MAX = 2.4;


/** 面積平均で縮めた、乗算済みの R・G・B・α（0〜1）。k = 1 ならそのまま。 */
export function shrink(img: RGBAImage, w: number, h: number): Float32Array {
  const { width: iw, height: ih, data } = img; const out = new Float32Array(w * h * 4);
  const sx = iw / w; const sy = ih / h;
  if (w === iw && h === ih) {
    for (let i = 0; i < w * h * 4; i += 4) { const a = data[i + 3] / 255; out[i] = (data[i] / 255) * a; out[i + 1] = (data[i + 1] / 255) * a; out[i + 2] = (data[i + 2] / 255) * a; out[i + 3] = a; }
    return out;
  }
  // 横 → 縦の順に、覆う画素を重さ付きで足す
  const tmp = new Float32Array(w * ih * 4);
  for (let x = 0; x < w; x++) {
    const a = x * sx; const b = Math.min(iw, a + sx); const i0 = Math.floor(a); const i1 = Math.min(iw - 1, Math.ceil(b) - 1);
    for (let i = i0; i <= i1; i++) {
      const wt = (Math.min(b, i + 1) - Math.max(a, i)) / (b - a);
      if (wt <= 0) continue;
      for (let y = 0; y < ih; y++) {
        const s = (y * iw + i) * 4; const o = (y * w + x) * 4; const al = (data[s + 3] / 255) * wt;
        tmp[o] += (data[s] / 255) * al; tmp[o + 1] += (data[s + 1] / 255) * al; tmp[o + 2] += (data[s + 2] / 255) * al; tmp[o + 3] += al;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const a = y * sy; const b = Math.min(ih, a + sy); const i0 = Math.floor(a); const i1 = Math.min(ih - 1, Math.ceil(b) - 1);
    for (let i = i0; i <= i1; i++) {
      const wt = (Math.min(b, i + 1) - Math.max(a, i)) / (b - a);
      if (wt <= 0) continue;
      const s = i * w * 4; const o = y * w * 4;
      for (let x = 0; x < w * 4; x++) out[o + x] += tmp[s + x] * wt;
    }
  }
  return out;
}

/** 箱のぼかしを 3 回（ガウスぼかしに近い）。端は外を端の値とみなす。 */
export function blur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (!(sigma > 0.3)) return src.slice();
  const r = Math.max(1, Math.round(sigma)); // 半径 r の箱 3 回 ≒ σ = √(r(r + 1))
  let a = src.slice(); let b = new Float32Array(w * h); const n = 2 * r + 1; const sum = new Float64Array(w);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const o = y * w; let s = a[o] * (r + 1);
      for (let i = 1; i <= r; i++) s += a[o + Math.min(w - 1, i)];
      for (let x = 0; x < w; x++) { b[o + x] = s / n; s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; }
    }
    [a, b] = [b, a];
    // 縦は 1 行ずつ、列ごとの合計を持って進む（とびとびに読むより速い）
    for (let x = 0; x < w; x++) sum[x] = a[x] * (r + 1);
    for (let i = 1; i <= r; i++) { const o = Math.min(h - 1, i) * w; for (let x = 0; x < w; x++) sum[x] += a[o + x]; }
    for (let y = 0; y < h; y++) {
      const o = y * w; const add = Math.min(h - 1, y + r + 1) * w; const sub = Math.max(0, y - r) * w;
      for (let x = 0; x < w; x++) { b[o + x] = sum[x] / n; sum[x] += a[add + x] - a[sub + x]; }
    }
    [a, b] = [b, a];
  }
  return a;
}
/** 重さ（不透明さ）付きのぼかし。透明な所の値が混ざらない。 */
function blurIn(v: Float32Array, m: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (!(sigma > 0.3)) return v.slice();
  const p = new Float32Array(v.length);
  for (let i = 0; i < p.length; i++) p[i] = v[i] * m[i];
  const a = blur(p, w, h, sigma); const b = blur(m, w, h, sigma);
  for (let i = 0; i < a.length; i++) a[i] = b[i] > 1e-4 ? a[i] / b[i] : 0;
  return a;
}
/** 半径 r の正方形での最大（sign = 1）か最小（−1）。r は小さい（数画素）ので、そのまま比べる。 */
function spreadMax(src: Float32Array, w: number, h: number, r: number, sign: 1 | -1): Float32Array {
  const a = new Float32Array(w * h); const b = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      let v = src[o + x]; const e = o + Math.min(w - 1, x + r);
      if (sign > 0) { for (let i = o + Math.max(0, x - r); i <= e; i++) if (src[i] > v) v = src[i]; } else for (let i = o + Math.max(0, x - r); i <= e; i++) if (src[i] < v) v = src[i];
      a[o + x] = v;
    }
  }
  b.set(a);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) { if (j === y) continue; const q = j * w; for (let x = 0; x < w; x++) { const v = a[q + x]; if (sign > 0 ? v > b[o + x] : v < b[o + x]) b[o + x] = v; } }
  }
  return b;
}
const smooth01 = (a: number, b: number, v: number): number => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** 線らしさ（0〜1）: まわりより暗い細い所と、色の変わり目。広い黒（黒い服）は線とみなさない。 */
export function lineField(px: Float32Array, w: number, h: number, long: number): Float32Array {
  const n = w * h; const lum = new Float32Array(n); const ca = new Float32Array(n); const cb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = px[i * 4 + 3];
    if (a <= 0.02) { lum[i] = 1; continue; }
    const r = px[i * 4] / a; const g = px[i * 4 + 1] / a; const b = px[i * 4 + 2] / a;
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b; ca[i] = r - g; cb[i] = (r + g) / 2 - b;
  }
  const r = Math.max(1, Math.round(long * 0.0065));
  const closed = spreadMax(spreadMax(lum, w, h, r, 1), w, h, r, -1); // 細い暗い所を埋めた明るさ
  const s = Math.max(0.6, long * 0.0012); const A = blur(ca, w, h, s); const B = blur(cb, w, h, s);
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (px[i * 4 + 3] < 0.5) continue;
    const x0 = x > 0 ? i - 1 : i; const x1 = x < w - 1 ? i + 1 : i; const y0 = y > 0 ? i - w : i; const y1 = y < h - 1 ? i + w : i;
    const inside = px[x0 * 4 + 3] > 0.5 && px[x1 * 4 + 3] > 0.5 && px[y0 * 4 + 3] > 0.5 && px[y1 * 4 + 3] > 0.5;
    let edge = 0;
    if (inside) { const p = A[x1] - A[x0]; const q = A[y1] - A[y0]; const u = B[x1] - B[x0]; const v = B[y1] - B[y0]; edge = Math.sqrt(p * p + q * q) + Math.sqrt(u * u + v * v); }
    out[i] = Math.max(smooth01(0.07, 0.3, closed[i] - lum[i]), 0.6 * smooth01(0.05, 0.2, edge * s));
  }
  return out;
}

/**
 * 膜の高さ u を解く。inside = 絵がある所（1 / 0）・k = 押し戻す力（1 画素あたり）。
 * 枠の外は、絵が枠で切れているとみなして「続いている」扱いにする（バストアップの下の端が丸まらない）。
 */
export function membrane(inside: Uint8Array, k: Float32Array, w: number, h: number): Float32Array {
  const levels: { w: number; h: number; m: Uint8Array; k: Float32Array }[] = [{ w, h, m: inside, k }];
  while (Math.min(levels[levels.length - 1].w, levels[levels.length - 1].h) > 12) {
    const p = levels[levels.length - 1]; const cw = Math.ceil(p.w / 2); const ch = Math.ceil(p.h / 2);
    const m = new Uint8Array(cw * ch); const kk = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      let c = 0; let s = 0; let n = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const xx = x * 2 + i; const yy = y * 2 + j; if (xx >= p.w || yy >= p.h) continue; const q = yy * p.w + xx; n++; if (p.m[q]) { c++; s += p.k[q]; } }
      m[y * cw + x] = c * 2 >= n ? 1 : 0; kk[y * cw + x] = c ? (s / c) * 4 : 0; // 1 画素が倍になるので、力は 4 倍
    }
    levels.push({ w: cw, h: ch, m, k: kk });
  }
  let u = new Float32Array(0);
  for (let l = levels.length - 1; l >= 0; l--) {
    const { w: W, h: H, m, k: K } = levels[l]; const g = 4 ** l; // この粗さでの「押す力」
    const next = new Float32Array(W * H);
    if (l < levels.length - 1) {
      const p = levels[l + 1];
      for (let y = 0; y < H; y++) {
        const fy = (y - 0.5) / 2; const y0 = Math.max(0, Math.floor(fy)); const y1 = Math.min(p.h - 1, y0 + 1); const ty = Math.min(1, Math.max(0, fy - y0));
        for (let x = 0; x < W; x++) {
          if (!m[y * W + x]) continue;
          const fx = (x - 0.5) / 2; const x0 = Math.max(0, Math.floor(fx)); const x1 = Math.min(p.w - 1, x0 + 1); const tx = Math.min(1, Math.max(0, fx - x0));
          next[y * W + x] = (u[y0 * p.w + x0] * (1 - tx) + u[y0 * p.w + x1] * tx) * (1 - ty) + (u[y1 * p.w + x0] * (1 - tx) + u[y1 * p.w + x1] * tx) * ty;
        }
      }
    }
    u = next;
    const iters = l === levels.length - 1 ? 200 : l === 0 ? 10 : 24; const om = l === levels.length - 1 ? 1.5 : 1.25;
    for (let it = 0; it < iters; it++) for (let c = 0; c < 2; c++) for (let y = 0; y < H; y++) {
      const o = y * W;
      for (let x = (y + c) & 1; x < W; x += 2) {
        const i = o + x;
        if (!m[i]) continue;
        const v = u[i];
        const s = (x > 0 ? u[i - 1] : v) + (x < W - 1 ? u[i + 1] : v) + (y > 0 ? u[i - W] : v) + (y < H - 1 ? u[i + W] : v);
        u[i] = Math.max(0, v + om * ((s + g) / (4 + K[i]) - v));
      }
    }
  }
  return u;
}

export interface HeightInput {
  /** 乗算済みの R・G・B・α（0〜1）。 */
  px: Float32Array;
  w: number;
  h: number;
  /** ふくらみの形を決める範囲（無ければ px の不透明な所）。つながるパーツを含めると、つなぎ目が丸まらない。 */
  mask?: Uint8Array;
  /** 長さの基準（画素）: 絵かキャラ全体の長辺。 */
  long: number;
  /** 線の効きの倍率（顔の部品では弱める）。 */
  lineScale?: number;
}
/** 高さ（画素）。 */
export function heightField(o: HeightInput, r: Relief): Float32Array {
  const { px, w, h, long } = o; const n = w * h;
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) alpha[i] = px[i * 4 + 3];
  let mask = o.mask;
  if (!mask) { mask = new Uint8Array(n); for (let i = 0; i < n; i++) mask[i] = alpha[i] >= 0.5 ? 1 : 0; }
  const R = long * (0.012 + 0.3 * r.width * r.width);
  const k = new Float32Array(n).fill(1 / (R * R));
  const lines = r.lines * (o.lineScale ?? 1);
  if (lines > 0) { const e = lineField(px, w, h, long); const g = 0.35 * lines * lines * (1024 / Math.max(256, long)); for (let i = 0; i < n; i++) k[i] += g * e[i]; }
  const u = membrane(mask, k, w, h);
  const H = new Float32Array(n);
  for (let i = 0; i < n; i++) H[i] = Math.sqrt(2 * u[i]);
  if (r.detail > 0) {
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) if (alpha[i] > 0.02) lum[i] = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / alpha[i];
    const fine = blurIn(lum, alpha, w, h, long * 0.0012); const wide = blurIn(lum, alpha, w, h, long * 0.012);
    const amp = long * 0.03 * r.detail;
    for (let i = 0; i < n; i++) if (alpha[i] > 0.02) H[i] += amp * Math.max(-0.35, Math.min(0.35, fine[i] - wide[i]));
  }
  const m = new Float32Array(n);
  for (let i = 0; i < n; i++) m[i] = mask[i];
  const S = blurIn(H, m, w, h, long * (0.0008 + 0.02 * r.smooth * r.smooth));
  // 輪郭の段々が光に出ないよう、最後だけ外（高さ 0）も含めて 1 画素ほどぼかす
  for (let i = 0; i < n; i++) S[i] *= m[i];
  return blur(S, w, h, 1);
}

/** 傾き（高さの差 / 画素）を、3 バイトの向きにして書く。 */
export function encodeSlope(out: Uint8ClampedArray, i: number, sx: number, sy: number): void {
  const l = 1 / Math.sqrt(sx * sx + sy * sy + 1);
  out[i] = Math.round((0.5 - 0.5 * sx * l) * 255); out[i + 1] = Math.round((0.5 + 0.5 * sy * l) * 255); out[i + 2] = Math.round((0.5 + 0.5 * l) * 255); out[i + 3] = 255;
}
/** 高さ → ノーマルマップ。絵の外は、いちばん近い所の向きを少し広げる（縁の色がにじまない）。 */
export function normalsOf(H: Float32Array, inside: Uint8Array, w: number, h: number, strength: number): NormalMap {
  const n = w * h; const sx = new Float32Array(n); const sy = new Float32Array(n);
  let have = inside.slice();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!inside[i]) continue;
    const a = x > 0 ? H[i - 1] : H[i]; const b = x < w - 1 ? H[i + 1] : H[i]; const c = y > 0 ? H[i - w] : H[i]; const d = y < h - 1 ? H[i + w] : H[i];
    let gx = ((b - a) / (x > 0 && x < w - 1 ? 2 : 1)) * strength; let gy = ((d - c) / (y > 0 && y < h - 1 ? 2 : 1)) * strength;
    const q = 1 / Math.sqrt(1 + (gx * gx + gy * gy) / (SLOPE_MAX * SLOPE_MAX));
    gx *= q; gy *= q;
    sx[i] = gx; sy[i] = gy;
  }
  for (let pass = 0; pass < 4; pass++) {
    const next = have.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (have[i]) continue;
      let c = 0; let ax = 0; let ay = 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && have[j]) { c++; ax += sx[j]; ay += sy[j]; }
      if (c) { sx[i] = ax / c; sy[i] = ay / c; next[i] = 1; }
    }
    have = next;
  }
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) encodeSlope(data, i * 4, sx[i], sy[i]);
  return { data, width: w, height: h };
}

/** 縮めた後の大きさ。 */
export function fitSide(w: number, h: number, max: number): { w: number; h: number; k: number } {
  const k = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), k };
}

/** 平らなノーマルマップ（1 画素）。 */
export const FLAT_NORMAL: NormalMap = { data: new Uint8ClampedArray([128, 128, 255, 255]), width: 1, height: 1 };

/** 1 枚の絵のノーマルマップ。max = 計算する大きさの上限。 */
export function imageNormal(img: RGBAImage, r: Relief = RELIEF_DEFAULT, max = HEIGHT_MAX_SIDE): NormalMap {
  if (!(r.strength > 0) || !(img.width > 0) || !(img.height > 0)) return FLAT_NORMAL;
  const { w, h } = fitSide(img.width, img.height, max);
  const px = shrink(img, w, h);
  const H = heightField({ px, w, h, long: Math.max(w, h) }, r);
  return normalsOf(H, solidOf(px), w, h, r.strength);
}
export function solidOf(px: Float32Array): Uint8Array {
  const m = new Uint8Array(px.length / 4);
  for (let i = 0; i < m.length; i++) m[i] = px[i * 4 + 3] >= 0.5 ? 1 : 0;
  return m;
}

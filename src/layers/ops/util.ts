// 加工に共通の小物（DOM なし）。
import type { RGBAImage } from '../../core/types.ts';
import { ALPHA_EMPTY, bleed } from '../../restore/alpha.ts';
import { LayerOpError, type OpContext } from '../types.ts';

export function checkCancel(ctx: OpContext): void {
  if (ctx.signal?.aborted) throw new LayerOpError('cancelled', '中止しました');
}

/** alpha >= ALPHA_EMPTY の画素が 1 つも無い。 */
export function isEmptyImage(img: RGBAImage): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] >= ALPHA_EMPTY) return false;
  return true;
}

export function hasEmptyPixel(img: RGBAImage): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < ALPHA_EMPTY) return true;
  return false;
}

/** 新しい画像を返す: alpha < ALPHA_EMPTY の画素の RGB を、近くの色で埋める（入力は書き換えない）。 */
export function refillTransparent(img: RGBAImage): RGBAImage {
  const out: RGBAImage = { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
  if (!hasEmptyPixel(img) || isEmptyImage(img)) return out;
  const b = bleed(img).data;
  const d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < ALPHA_EMPTY) { d[i] = b[i]; d[i + 1] = b[i + 1]; d[i + 2] = b[i + 2]; }
  }
  return out;
}

export const hex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

export const fmt = (n: number): string => n.toLocaleString('en-US');

/** 箱ぼかし（端は最も近い画素で延ばす）。 */
function box(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const inv = 1 / (2 * r + 1);
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = src[row] * (r + 1);
    for (let k = 1; k <= r; k++) sum += src[row + Math.min(k, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      sum += src[row + Math.min(x + r + 1, w - 1)] - src[row + Math.max(x - r, 0)];
    }
  }
  const acc = new Float64Array(w);
  for (let x = 0; x < w; x++) acc[x] = tmp[x] * (r + 1);
  for (let k = 1; k <= r; k++) { const o = Math.min(k, h - 1) * w; for (let x = 0; x < w; x++) acc[x] += tmp[o + x]; }
  for (let y = 0; y < h; y++) {
    const o = y * w, add = Math.min(y + r + 1, h - 1) * w, sub = Math.max(y - r, 0) * w;
    for (let x = 0; x < w; x++) {
      dst[o + x] = acc[x] * inv;
      acc[x] += tmp[add + x] - tmp[sub + x];
    }
  }
}

/** ガウスぼかしの近似（箱 3 回）。sigma <= 0 は複製。 */
export function gaussBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return new Float32Array(src);
  // 箱 3 回で分散 σ² になる半径
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  let a: Float32Array = new Float32Array(src);
  let b: Float32Array = new Float32Array(src.length);
  for (let k = 0; k < 3; k++) { box(a, b, w, h, r); [a, b] = [b, a]; }
  return a;
}

/** 半径 r の円盤での最大（grow = true）か最小。r = 0 は複製。 */
export function discFilter(src: Float32Array, w: number, h: number, r: number, grow: boolean): Float32Array {
  if (r <= 0) return new Float32Array(src);
  // 行ごとの半幅
  const half: number[] = [];
  for (let dy = -r; dy <= r; dy++) half.push(Math.floor(Math.sqrt(r * r - dy * dy + 1e-9)));
  // 横方向の区間最大（半幅ごと）を作り、縦に合成
  const rowCache = new Map<number, Float32Array>();
  const rowF = (hw: number): Float32Array => {
    let c = rowCache.get(hw);
    if (c) return c;
    c = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = src[y * w + x];
        const lo = Math.max(0, x - hw), hi = Math.min(w - 1, x + hw);
        // 画像の外は「透明」扱いにはしない（端を伸ばす）
        for (let xx = lo; xx <= hi; xx++) { const s = src[y * w + xx]; v = grow ? (s > v ? s : v) : (s < v ? s : v); }
        c[y * w + x] = v;
      }
    }
    rowCache.set(hw, c);
    return c;
  };
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = src[y * w + x];
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        const s = rowF(half[dy + r])[yy * w + x];
        v = grow ? (s > v ? s : v) : (s < v ? s : v);
      }
      out[y * w + x] = v;
    }
  }
  return out;
}

/** 画素が 0/1 のマスクを半径 r（正方形）で広げる。 */
export function dilateMask(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  let cur = m;
  for (let pass = 0; pass < 2; pass++) {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = 0;
        if (pass === 0) { for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r) && !v; k++) v = cur[y * w + k]; }
        else { for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r) && !v; k++) v = cur[k * w + x]; }
        out[y * w + x] = v;
      }
    }
    cur = out;
  }
  return cur;
}

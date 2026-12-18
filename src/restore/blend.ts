import type { RGBAImage } from '../core/types.ts';
import type { FinishParams } from './types.ts';

export interface FinishOptions {
  /** 元画像に対する倍率（ぼかしの半径をこれに比例させる）。 */
  scale: number;
  /** 1 回に処理する行数（試験用）。0 = 自動。 */
  bandRows?: number;
}

/** 箱ぼかし 1 回分（横）。端は最も近い画素の値で延ばす。 */
function boxH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = src[row] * (r + 1);
    for (let k = 1; k <= r; k++) sum += src[row + Math.min(k, w - 1)];
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum * inv;
      sum += src[row + Math.min(x + r + 1, w - 1)] - src[row + Math.max(x - r, 0)];
    }
  }
}
/** 箱ぼかし 1 回分（縦）。行ごとに累積を持つので、列を飛び飛びに読まない。 */
function boxV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, acc: Float64Array): void {
  const inv = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) acc[x] = src[x] * (r + 1);
  for (let k = 1; k <= r; k++) {
    const o = Math.min(k, h - 1) * w;
    for (let x = 0; x < w; x++) acc[x] += src[o + x];
  }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    const add = Math.min(y + r + 1, h - 1) * w;
    const sub = Math.max(y - r, 0) * w;
    for (let x = 0; x < w; x++) {
      dst[o + x] = acc[x] * inv;
      acc[x] += src[add + x] - src[sub + x];
    }
  }
}
/** 箱ぼかし 3 回 ≒ ガウス（σ ≒ r）。結果は buf に入る。 */
function blur3(buf: Float32Array, tmp: Float32Array, w: number, h: number, r: number, acc: Float64Array): void {
  for (let i = 0; i < 3; i++) {
    boxH(buf, tmp, w, h, r);
    boxV(tmp, buf, w, h, r, acc);
  }
}

/** 近傍（半径 m）の最小・最大。 */
function minMax(src: Float32Array, mn: Float32Array, mx: Float32Array, w: number, h: number, m: number): void {
  // 横
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let lo = Infinity, hi = -Infinity;
      const a = Math.max(0, x - m), b = Math.min(w - 1, x + m);
      for (let k = a; k <= b; k++) {
        const v = src[row + k];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      mn[row + x] = lo;
      mx[row + x] = hi;
    }
  }
  // 縦（mn, mx を in-place では書けないので 1 列ぶんの作業を使う）
  const colLo = new Float32Array(h), colHi = new Float32Array(h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let lo = Infinity, hi = -Infinity;
      const a = Math.max(0, y - m), b = Math.min(h - 1, y + m);
      for (let k = a; k <= b; k++) {
        const i = k * w + x;
        if (mn[i] < lo) lo = mn[i];
        if (mx[i] > hi) hi = mx[i];
      }
      colLo[y] = lo;
      colHi[y] = hi;
    }
    for (let y = 0; y < h; y++) {
      mn[y * w + x] = colLo[y];
      mx[y * w + x] = colHi[y];
    }
  }
}

/**
 * 仕上げ。base = 元画像を Mitchell で拡大した版、ai = AI の出力（同じ大きさ）。
 * 色を固定:  X = ai − ぼかし(ai) + ぼかし(base) = ai − ぼかし(ai − base)
 * 強さ:      Y = base + strength × (X − base)
 * シャープ:  アンシャープマスク。近傍の最小・最大で頭打ち（ハロを出さない）。
 * 帯（行の範囲）ごとに 1 チャンネルずつ処理するので、Float32 は帯の分しか持たない。
 * 結果のアルファは 255（アルファは別に戻す）。
 */
export function finish(base: RGBAImage, ai: RGBAImage, p: FinishParams, opts: FinishOptions): RGBAImage {
  const { width: w, height: h } = base;
  if (ai.width !== w || ai.height !== h) throw new RangeError('base と ai の大きさが違います');
  const s = Math.min(1, Math.max(0, p.strength));
  const out = new Uint8ClampedArray(w * h * 4);
  const scale = Math.max(1, opts.scale);
  const rLock = Math.max(2, Math.round(scale * 1.5));
  const rSharp = Math.max(1, Math.round(scale * 0.6));
  const mm = scale >= 3 ? 2 : 1;
  const amount = Math.min(1, Math.max(0, p.sharpen)) * 1.5;
  const doLock = p.colorLock && s > 0;
  const doSharp = amount > 0;
  const halo = (doLock ? 3 * rLock + 1 : 0) + (doSharp ? 3 * rSharp + mm + 1 : 0);
  const rows = opts.bandRows && opts.bandRows > 0 ? opts.bandRows : Math.max(16, Math.floor(1_500_000 / w) - 2 * halo);
  const cap = w * Math.min(h, rows + 2 * halo);
  const A = new Float32Array(cap), L = new Float32Array(cap), T = new Float32Array(cap);
  const MN = doSharp ? new Float32Array(cap) : null;
  const MX = doSharp ? new Float32Array(cap) : null;
  const acc = new Float64Array(w);
  const bd = base.data, ad = ai.data;

  for (let y0 = 0; y0 < h; y0 += rows) {
    const y1 = Math.min(h, y0 + rows);
    const ry0 = Math.max(0, y0 - halo), ry1 = Math.min(h, y1 + halo);
    const rh = ry1 - ry0, rn = rh * w;
    const base0 = ry0 * w;
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < rn; i++) {
        const o = (base0 + i) * 4 + c;
        A[i] = ad[o] - bd[o];
      }
      if (doLock) {
        L.set(A.subarray(0, rn));
        blur3(L, T, w, rh, rLock, acc);
        for (let i = 0; i < rn; i++) A[i] = bd[(base0 + i) * 4 + c] + s * (A[i] - L[i]);
      } else {
        for (let i = 0; i < rn; i++) A[i] = bd[(base0 + i) * 4 + c] + s * A[i];
      }
      if (doSharp && MN && MX) {
        L.set(A.subarray(0, rn));
        blur3(L, T, w, rh, rSharp, acc);
        minMax(A, MN, MX, w, rh, mm);
        for (let i = 0; i < rn; i++) {
          const v = A[i] + amount * (A[i] - L[i]);
          A[i] = v < MN[i] ? MN[i] : v > MX[i] ? MX[i] : v;
        }
      }
      for (let y = y0; y < y1; y++) {
        const ro = (y - ry0) * w;
        const oo = y * w * 4 + c;
        for (let x = 0; x < w; x++) out[oo + x * 4] = A[ro + x];
      }
    }
    for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) out[(y * w + x) * 4 + 3] = 255;
  }
  return { data: out, width: w, height: h };
}

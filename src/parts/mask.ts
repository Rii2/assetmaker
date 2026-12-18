// パーツのマスク（Phase 6・契約 §3.1）。外接矩形で切って持つ。DOM なし・Node でも動く。
import type { Mask } from '../cutout/types.ts';
import type { PartMask, SelectOp } from './types.ts';

export const EMPTY_MASK: PartMask = Object.freeze({ x: 0, y: 0, width: 0, height: 0, data: new Uint8Array(0) }) as PartMask;

export const isEmptyMask = (pm: PartMask): boolean => pm.width <= 0 || pm.height <= 0;

/** 0 でない画素の外接矩形（pm の座標。無ければ null）。 */
export function nonZeroBounds(data: Uint8Array, width: number, height: number): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let first = -1, last = -1;
    for (let x = 0; x < width; x++) if (data[row + x] !== 0) { first = x; break; }
    if (first < 0) continue;
    for (let x = width - 1; x >= first; x--) if (data[row + x] !== 0) { last = x; break; }
    if (y < y0) y0 = y;
    y1 = y;
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** 一時的な矩形（x, y は元画像の座標）の中のデータを、0 でない所だけの PartMask に切り直す。全部 0 なら EMPTY_MASK。 */
export function tighten(data: Uint8Array, x: number, y: number, width: number, height: number): PartMask {
  const b = nonZeroBounds(data, width, height);
  if (!b) return EMPTY_MASK;
  const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1;
  if (w === width && h === height) return { x, y, width, height, data };
  const out = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) {
    const s = (b.y0 + r) * width + b.x0;
    out.set(data.subarray(s, s + w), r * w);
  }
  return { x: x + b.x0, y: y + b.y0, width: w, height: h, data: out };
}

/** 0 でない画素の外接矩形で切る。全部 0 なら EMPTY_MASK。入力は書き換えない（データは複製する）。 */
export function cropMask(full: Mask): PartMask {
  const { width, height } = full;
  const b = nonZeroBounds(full.data, width, height);
  if (!b) return EMPTY_MASK;
  const w = b.x1 - b.x0 + 1, h = b.y1 - b.y0 + 1;
  const out = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) {
    const s = (b.y0 + r) * width + b.x0;
    out.set(full.data.subarray(s, s + w), r * w);
  }
  return { x: b.x0, y: b.y0, width: w, height: h, data: out };
}

/** 全面のマスクに広げる（絵の外にはみ出した分は捨てる）。 */
export function expandMask(pm: PartMask, width: number, height: number): Mask {
  const data = new Uint8Array(Math.max(0, width) * Math.max(0, height));
  if (isEmptyMask(pm) || data.length === 0) return { data, width, height };
  const x0 = Math.max(0, pm.x), y0 = Math.max(0, pm.y);
  const x1 = Math.min(width, pm.x + pm.width), y1 = Math.min(height, pm.y + pm.height);
  if (x1 <= x0 || y1 <= y0) return { data, width, height };
  for (let y = y0; y < y1; y++) {
    const s = (y - pm.y) * pm.width + (x0 - pm.x);
    data.set(pm.data.subarray(s, s + (x1 - x0)), y * width + x0);
  }
  return { data, width, height };
}

/** 絵の大きさに収まるように切る（収まっていればそのまま返す）。0 でない所だけに切り直す。 */
export function clipMask(pm: PartMask, width: number, height: number): PartMask {
  if (isEmptyMask(pm)) return EMPTY_MASK;
  if (pm.x >= 0 && pm.y >= 0 && pm.x + pm.width <= width && pm.y + pm.height <= height) {
    return nonZeroBounds(pm.data, pm.width, pm.height) ? pm : EMPTY_MASK;
  }
  const x0 = Math.max(0, pm.x), y0 = Math.max(0, pm.y);
  const x1 = Math.min(width, pm.x + pm.width), y1 = Math.min(height, pm.y + pm.height);
  if (x1 <= x0 || y1 <= y0) return EMPTY_MASK;
  const w = x1 - x0, h = y1 - y0;
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const s = (y0 + y - pm.y) * pm.width + (x0 - pm.x);
    data.set(pm.data.subarray(s, s + w), y * w);
  }
  return tighten(data, x0, y0, w, h);
}

/** a と b を足す・引く・差し替える。2 つの外接矩形の範囲だけで計算する。入力は書き換えない。 */
export function combine(a: PartMask, b: PartMask, op: SelectOp): PartMask {
  if (op === 'replace') {
    if (isEmptyMask(b)) return EMPTY_MASK;
    const nb = nonZeroBounds(b.data, b.width, b.height);
    if (!nb) return EMPTY_MASK;
    if (nb.x0 === 0 && nb.y0 === 0 && nb.x1 === b.width - 1 && nb.y1 === b.height - 1) return b;
    return tighten(new Uint8Array(b.data), b.x, b.y, b.width, b.height);
  }
  if (isEmptyMask(b)) return a;
  if (op === 'add') {
    if (isEmptyMask(a)) return b;
    const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    const x1 = Math.max(a.x + a.width, b.x + b.width), y1 = Math.max(a.y + a.height, b.y + b.height);
    const w = x1 - x0, h = y1 - y0;
    const out = new Uint8Array(w * h);
    for (let y = 0; y < a.height; y++) out.set(a.data.subarray(y * a.width, (y + 1) * a.width), (a.y - y0 + y) * w + (a.x - x0));
    for (let y = 0; y < b.height; y++) {
      const o = (b.y - y0 + y) * w + (b.x - x0);
      const s = y * b.width;
      for (let x = 0; x < b.width; x++) { const v = b.data[s + x]; if (v > out[o + x]) out[o + x] = v; }
    }
    return tighten(out, x0, y0, w, h);
  }
  // subtract: 結果は a の矩形の中だけ
  if (isEmptyMask(a)) return EMPTY_MASK;
  const ix0 = Math.max(a.x, b.x), iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.width, b.x + b.width), iy1 = Math.min(a.y + a.height, b.y + b.height);
  if (ix1 <= ix0 || iy1 <= iy0) return a;
  const out = new Uint8Array(a.data);
  for (let y = iy0; y < iy1; y++) {
    const ao = (y - a.y) * a.width - a.x;
    const bo = (y - b.y) * b.width - b.x;
    for (let x = ix0; x < ix1; x++) {
      const inv = 255 - b.data[bo + x];
      if (inv < out[ao + x]) out[ao + x] = inv;
    }
  }
  return tighten(out, a.x, a.y, a.width, a.height);
}

/** マスク ≥ 128 かつ alpha > 0 の画素数。alpha は絵と同じ大きさのアルファ面（width = 絵の幅）。 */
export function maskArea(pm: PartMask, alpha: Uint8Array, width: number): number {
  if (isEmptyMask(pm)) return 0;
  const height = width > 0 ? Math.floor(alpha.length / width) : 0;
  let n = 0;
  for (let r = 0; r < pm.height; r++) {
    const y = pm.y + r;
    if (y < 0 || y >= height) continue;
    const mo = r * pm.width;
    const ao = y * width;
    for (let c = 0; c < pm.width; c++) {
      const x = pm.x + c;
      if (x < 0 || x >= width) continue;
      if (pm.data[mo + c] >= 128 && alpha[ao + x] > 0) n++;
    }
  }
  return n;
}

export function maskBytes(pm: PartMask): number {
  return pm.data.byteLength;
}

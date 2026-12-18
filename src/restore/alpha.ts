import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';

/** これ未満のアルファの画素は「透明」とみなし、色をにじませて埋める。 */
export const ALPHA_EMPTY = 8;

export function hasTransparency(img: RGBAImage): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
  return false;
}

/**
 * 透明な画素の RGB を、近くの不透明な画素の色でにじませて埋めた不透明な RGB 画像を返す。
 * AI に透明部分の黒や白を見せないため（縁のにじみ防止）。不透明な画素の色は変えない。
 * 外側へ 1 画素ずつ広げ、各画素は「1 つ内側の層の隣接 8 画素」の平均色になる。
 */
export function bleed(img: RGBAImage): RGBAImage {
  const { width: w, height: h } = img;
  const n = w * h;
  const out = new Uint8ClampedArray(img.data);
  // 0 = 未確定, 1 = 色が確定, 2 = 今の層で確定, 3 = 次の層の待ち行列に入れた
  const state = new Uint8Array(n);
  let frontier: Int32Array<ArrayBuffer> = new Int32Array(1024);
  let fn = 0;
  const push = (arr: Int32Array<ArrayBuffer>, len: number, v: number): Int32Array<ArrayBuffer> => {
    if (len >= arr.length) {
      const bigger = new Int32Array(arr.length * 2);
      bigger.set(arr);
      arr = bigger;
    }
    arr[len] = v;
    return arr;
  };
  let known = 0;
  for (let i = 0; i < n; i++) {
    if (img.data[i * 4 + 3] >= ALPHA_EMPTY) {
      state[i] = 1;
      known++;
    }
  }
  if (known === 0) {
    for (let i = 0; i < n; i++) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 128;
      out[i * 4 + 3] = 255;
    }
    return { data: out, width: w, height: h };
  }
  if (known < n) {
    // 最初の層: 色の確定した画素に隣接する未確定の画素
    for (let i = 0; i < n; i++) {
      if (state[i] !== 0) continue;
      const x = i % w, y = (i - x) / w;
      let adj = false;
      for (let dy = -1; dy <= 1 && !adj; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          if (state[yy * w + xx] === 1) { adj = true; break; }
        }
      }
      if (adj) {
        state[i] = 3;
        frontier = push(frontier, fn++, i);
      }
    }
    let next: Int32Array<ArrayBuffer> = new Int32Array(1024);
    while (fn > 0) {
      let nn = 0;
      for (let k = 0; k < fn; k++) {
        const i = frontier[k];
        const x = i % w, y = (i - x) / w;
        let r = 0, g = 0, b = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (state[j] === 1) {
              r += out[j * 4]; g += out[j * 4 + 1]; b += out[j * 4 + 2];
              c++;
            }
          }
        }
        out[i * 4] = r / c; out[i * 4 + 1] = g / c; out[i * 4 + 2] = b / c;
      }
      for (let k = 0; k < fn; k++) {
        const i = frontier[k];
        state[i] = 1;
        const x = i % w, y = (i - x) / w;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (state[j] === 0) {
              state[j] = 3;
              next = push(next, nn++, j);
            }
          }
        }
      }
      const t = frontier; frontier = next; next = t;
      fn = nn;
    }
  }
  for (let i = 0; i < n; i++) out[i * 4 + 3] = 255;
  return { data: out, width: w, height: h };
}

/** アルファだけを取り出す。完全に不透明なら null（後の処理を省ける）。 */
export function extractAlpha(img: RGBAImage): Uint8ClampedArray | null {
  if (!hasTransparency(img)) return null;
  const n = img.width * img.height;
  const a = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) a[i] = img.data[i * 4 + 3];
  return a;
}

/** 元のアルファを Mitchell（resize）で拡大する。 */
export function scaleAlpha(alpha: Uint8ClampedArray, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  const gray = new Uint8ClampedArray(sw * sh * 4);
  for (let i = 0; i < sw * sh; i++) {
    gray[i * 4] = gray[i * 4 + 1] = gray[i * 4 + 2] = alpha[i];
    gray[i * 4 + 3] = 255;
  }
  const big = resize({ data: gray, width: sw, height: sh }, dw, dh).data;
  const out = new Uint8ClampedArray(dw * dh);
  for (let i = 0; i < out.length; i++) out[i] = big[i * 4];
  return out;
}

/** 画像（in-place）にアルファを書き戻す。alpha が null なら何もしない。 */
export function applyAlpha(img: RGBAImage, alpha: Uint8ClampedArray | null): void {
  if (!alpha) return;
  const d = img.data;
  for (let i = 0; i < alpha.length; i++) d[i * 4 + 3] = alpha[i];
}

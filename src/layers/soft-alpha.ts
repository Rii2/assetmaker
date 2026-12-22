// 影・光のような「ぼかしの半透明」の量を測る。ベクターで描き直す加工（ops/redraw.ts）と PSD の高解像度化（export/psd.ts）で使う。
import { ALPHA_EMPTY } from '../restore/alpha.ts';

/** これ以上なら、ベクターにすると半透明が不透明の塊になる（描き直しでは注意を出し、高解像度化ではベクターにしない）。 */
export const SOFT_WARN = 0.1;

/**
 * 「奥まった半透明」の割合（0..1）= alpha 8〜249 の画素のうち、いちばん近い空（alpha < 8・画像の外も空）まで 3px より遠いもの ÷ alpha >= 8 の画素。
 * 縁から 3px 以内の半透明（アンチエイリアス・細い線）は数えない。影・光のようなぼかしだけが高くなる。
 */
export function softAlphaRatio(img: { data: ArrayLike<number>; width: number; height: number }): number {
  const { data: d, width: w, height: h } = img;
  const CAP = 4;
  const dist = new Uint8Array(w * h);
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    if (d[i * 4 + 3] < ALPHA_EMPTY) continue;
    n++;
    const x = i % w, y = (i - x) / w;
    dist[i] = x === 0 || y === 0 || x === w - 1 || y === h - 1 ? 1 : CAP;
  }
  if (!n) return 0;
  const relax = (i: number, j: number) => { if (dist[j] + 1 < dist[i]) dist[i] = dist[j] + 1; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x > 0) relax(i, i - 1);
    if (y > 0) { relax(i, i - w); if (x > 0) relax(i, i - w - 1); if (x < w - 1) relax(i, i - w + 1); }
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (x < w - 1) relax(i, i + 1);
    if (y < h - 1) { relax(i, i + w); if (x < w - 1) relax(i, i + w + 1); if (x > 0) relax(i, i + w - 1); }
  }
  let deep = 0;
  for (let i = 0; i < w * h; i++) {
    const a = d[i * 4 + 3];
    if (a >= ALPHA_EMPTY && a < 250 && dist[i] > 3) deep++;
  }
  return deep / n;
}

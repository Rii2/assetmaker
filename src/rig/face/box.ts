// 絵の不透明な所の外接（絵ごとに 1 回だけ求めて覚える）。
import type { RGBAImage } from '../../core/types.ts';
import type { Rect } from '../types.ts';

const cache = new WeakMap<RGBAImage, Rect | null>();
export function opaqueBox(img: RGBAImage): Rect | null {
  const hit = cache.get(img);
  if (hit !== undefined) return hit;
  const { width: w, height: h, data } = img;
  let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] < 128) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const v = x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  cache.set(img, v);
  return v;
}

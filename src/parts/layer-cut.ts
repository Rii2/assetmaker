// AI の自動パーツ分けで作ったパーツ（Part.layer）の切り出し。隠れていた所の絵も入れて返す。DOM も ag-psd も無し。
// 契約: docs/assetmaker/autosplit-contract.md §5。
import type { RGBAImage } from '../core/types.ts';
import { isEmptyMask } from './mask.ts';
import type { Part } from './types.ts';

/** 分けたときに「はっきり見えていた」とみなす割合。ここは開いている絵の色を使う（あとで絵の色を変えても追いつく）。 */
const SHOWN = 250;

/**
 * パーツの絵の全体（見えている所 + 隠れていた所）。余白は切り詰める。layer が無ければ null。
 * 分けたあとにマスクを直した所: 消した所は同じ割合で薄くし、足した所は元の絵の画素を入れる。
 */
export function cutLayer(img: RGBAImage, part: Part): { image: RGBAImage; x: number; y: number } | null {
  const L = part.layer;
  if (!L) return null;
  const { width: W, height: H, data: src } = img;
  const m = part.mask;
  let x0 = L.x, y0 = L.y, x1 = L.x + L.image.width, y1 = L.y + L.image.height;
  if (!isEmptyMask(m)) { x0 = Math.min(x0, m.x); y0 = Math.min(y0, m.y); x1 = Math.max(x1, m.x + m.width); y1 = Math.max(y1, m.y + m.height); }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
  const w = Math.max(0, x1 - x0), h = Math.max(0, y1 - y0);
  const out = new Uint8ClampedArray(w * h * 4);
  let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = x0 + x, gy = y0 + y, s = (gy * W + gx) * 4;
    const lx = gx - L.x, ly = gy - L.y, mx = gx - m.x, my = gy - m.y;
    const li = lx >= 0 && ly >= 0 && lx < L.image.width && ly < L.image.height ? ly * L.image.width + lx : -1;
    const base = li >= 0 ? L.visible[li] : 0;
    const now = mx >= 0 && my >= 0 && mx < m.width && my < m.height ? m.data[my * m.width + mx] : 0;
    let r = 0, g = 0, b = 0, a = 0;
    if (li >= 0) {
      const d = L.image.data;
      r = d[li * 4]; g = d[li * 4 + 1]; b = d[li * 4 + 2]; a = d[li * 4 + 3];
      if (base >= SHOWN) { r = src[s]; g = src[s + 1]; b = src[s + 2]; a = Math.min(a, src[s + 3]); }
    }
    if (now < base) a = Math.round((a * now) / base);
    else if (now > base) {
      const f = (now - base) / (255 - base), na = Math.min(src[s + 3], now);
      if (a === 0) { r = src[s]; g = src[s + 1]; b = src[s + 2]; } else { r += (src[s] - r) * f; g += (src[s + 1] - g) * f; b += (src[s + 2] - b) * f; }
      a = Math.max(a, na);
    }
    if (a <= 0) continue;
    const o = (y * w + x) * 4;
    out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = a;
    if (x < bx0) bx0 = x;
    if (x > bx1) bx1 = x;
    if (y < by0) by0 = y;
    by1 = y;
  }
  if (bx1 < 0) return { image: { data: new Uint8ClampedArray(0), width: 0, height: 0 }, x: 0, y: 0 };
  const cw = bx1 - bx0 + 1, ch = by1 - by0 + 1;
  if (cw === w && ch === h) return { image: { data: out, width: w, height: h }, x: x0, y: y0 };
  const t = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) { const s = ((by0 + y) * w + bx0) * 4; t.set(out.subarray(s, s + cw * 4), y * cw * 4); }
  return { image: { data: t, width: cw, height: ch }, x: x0 + bx0, y: y0 + by0 };
}

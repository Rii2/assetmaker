// 減色: quantize で N 色にまとめ、keepEdges なら色の境目の中間色を残す。
import { quantize, TRANSPARENT } from '../../core/quantize.ts';
import type { RGBAImage } from '../../core/types.ts';
import { ALPHA_EMPTY } from '../../restore/alpha.ts';
import type { LayerPixels, OpContext, OpOutput, ReduceParams } from '../types.ts';
import { checkCancel, fmt, refillTransparent } from './util.ts';

const COUNT_CAP = 4096;

/** alpha >= ALPHA_EMPTY の画素の 24bit 色数（cap を超えたら cap + 1 を返す）。 */
export function countColors(img: RGBAImage, cap = COUNT_CAP): number {
  const seen = new Uint32Array(1 << 19);
  let n = 0;
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < ALPHA_EMPTY) continue;
    const k = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    const m = 1 << (k & 31), wi = k >>> 5;
    if (!(seen[wi] & m)) { seen[wi] |= m; if (++n > cap) return n; }
  }
  return n;
}

export async function reduce(p: ReduceParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  const { width: w, height: h, data: sd } = src;
  const colors = Math.max(2, Math.min(64, Math.round(p.colors)));
  const before = countColors(src);
  checkCancel(ctx);

  // quantize は alpha < 128 を透明とみなすので、alpha >= 8 は不透明として渡す
  const qin = new Uint8ClampedArray(sd.length);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (sd[o + 3] >= ALPHA_EMPTY) { qin[o] = sd[o]; qin[o + 1] = sd[o + 1]; qin[o + 2] = sd[o + 2]; qin[o + 3] = 255; }
  }
  const q = quantize({ data: qin, width: w, height: h }, colors);
  checkCancel(ctx);
  const out = new Uint8ClampedArray(sd);
  const pal = q.rgb, idx = q.index;
  for (let i = 0; i < w * h; i++) {
    const c = idx[i];
    if (c === TRANSPARENT) continue;
    out[i * 4] = pal[c * 3]; out[i * 4 + 1] = pal[c * 3 + 1]; out[i * 4 + 2] = pal[c * 3 + 2];
  }

  if (p.keepEdges) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, c = idx[i];
        if (c === TRANSPARENT) continue;
        // 8 近傍に別の色があるか
        let n1 = -1, n2 = -1, n3 = -1;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const nc = idx[yy * w + xx];
            if (nc === c || nc === TRANSPARENT || nc === n1 || nc === n2 || nc === n3) continue;
            if (n1 < 0) n1 = nc; else if (n2 < 0) n2 = nc; else if (n3 < 0) n3 = nc;
          }
        }
        if (n1 < 0) continue;
        const o = i * 4;
        const r = sd[o], g = sd[o + 1], b = sd[o + 2];
        const ar = pal[c * 3], ag = pal[c * 3 + 1], ab = pal[c * 3 + 2];
        let best = (r - ar) ** 2 + (g - ag) ** 2 + (b - ab) ** 2;
        let br = ar, bg = ag, bb = ab;
        for (const nc of [n1, n2, n3]) {
          if (nc < 0) break;
          const cr = pal[nc * 3], cg = pal[nc * 3 + 1], cb = pal[nc * 3 + 2];
          const vr = cr - ar, vg = cg - ag, vb = cb - ab;
          const len2 = vr * vr + vg * vg + vb * vb;
          if (len2 === 0) continue;
          const t = Math.max(0, Math.min(1, ((r - ar) * vr + (g - ag) * vg + (b - ab) * vb) / len2));
          const mr = ar + t * vr, mg = ag + t * vg, mb = ab + t * vb;
          const e = (r - mr) ** 2 + (g - mg) ** 2 + (b - mb) ** 2;
          if (e < best) { best = e; br = mr; bg = mg; bb = mb; }
        }
        out[o] = br; out[o + 1] = bg; out[o + 2] = bb;
      }
    }
  }
  const image = refillTransparent({ data: out, width: w, height: h });
  const used = new Set<number>();
  for (let i = 0; i < w * h; i++) if (idx[i] !== TRANSPARENT) used.add(idx[i]);
  const beforeText = before > COUNT_CAP ? `${fmt(COUNT_CAP)} 色以上` : `${fmt(before)} 色`;
  return { image, left: src.left, top: src.top, note: `${beforeText} → ${used.size} 色` };
}

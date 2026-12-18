// Phase 3: そのままの大きさで減色する（ベクター化はしない）。契約 §3.2。
// quantize でパレットを決め、画素をパレットの色に置き換える。縁の画素は、割り当てた 2 色の混ざりで出す。
import { rgbToOklab } from '../core/color.ts';
import { quantize, TRANSPARENT } from '../core/quantize.ts';
import type { RGBAImage } from '../core/types.ts';
import type { ReduceOptions, ReduceResult } from './types.ts';

export function reduceImage(img: RGBAImage, o: ReduceOptions): ReduceResult {
  const t0 = performance.now();
  const { width: w, height: h, data: sd } = img;
  const n = w * h;
  if (n === 0) return { image: { data: new Uint8ClampedArray(0), width: w, height: h }, palette: [], error: 0, ms: 0 };
  const fixed = o.fixedPalette && o.fixedPalette.length > 0 ? o.fixedPalette : undefined;
  const colors = Math.max(2, Math.min(256, Math.round(o.colors || 2)));
  const q = quantize(img, colors, 1, undefined, { method: o.quantizer, protect: o.protect, fixed });
  const pal = q.rgb, idx = q.index;

  // アルファは入力のまま（透明な画素は色も入力のまま）。
  const out = new Uint8ClampedArray(sd);
  const counts = new Float64Array(q.count);
  let opaque = 0;
  for (let p = 0; p < n; p++) {
    const c = idx[p];
    if (c === TRANSPARENT) continue;
    const j = p * 4;
    out[j] = pal[c * 3]; out[j + 1] = pal[c * 3 + 1]; out[j + 2] = pal[c * 3 + 2];
    counts[c]++;
    opaque++;
  }

  if (o.keepEdges !== false && q.count > 1) keepEdges(sd, out, idx, pal, w, h);

  // 入力との色の差（OKLab の距離 × 100 の平均。不透明な画素だけ）。同じ色の組は 1 回だけ計算する。
  let err = 0;
  {
    const li = new Float32Array(3), lo = new Float32Array(3);
    let pi = -1, po = -1, d = 0;
    for (let p = 0; p < n; p++) {
      if (idx[p] === TRANSPARENT) continue;
      const j = p * 4;
      const ki = (sd[j] << 16) | (sd[j + 1] << 8) | sd[j + 2], ko = (out[j] << 16) | (out[j + 1] << 8) | out[j + 2];
      if (ki !== pi || ko !== po) {
        rgbToOklab(sd[j], sd[j + 1], sd[j + 2], li, 0);
        rgbToOklab(out[j], out[j + 1], out[j + 2], lo, 0);
        d = Math.hypot(li[0] - lo[0], li[1] - lo[1], li[2] - lo[2]);
        pi = ki; po = ko;
      }
      err += d;
    }
  }

  const palette: ReduceResult['palette'] = [];
  for (let c = 0; c < q.count; c++) if (counts[c] > 0) palette.push({ r: pal[c * 3], g: pal[c * 3 + 1], b: pal[c * 3 + 2], share: counts[c] / opaque });
  palette.sort((a, b) => b.share - a.share);
  return { image: { data: out, width: w, height: h }, palette, error: opaque ? (err / opaque) * 100 : 0, ms: performance.now() - t0 };
}

/**
 * 縁の画素: 8 近傍に別の色があるとき、自分の色と近傍の色（最大 3 色）との混ざりのうち、
 * 元の画素に一番近い物を使う（src/layers/ops/reduce.ts と同じ考え方）。
 */
function keepEdges(sd: Uint8ClampedArray, out: Uint8ClampedArray, idx: Uint16Array, pal: Uint8Array, w: number, h: number): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, c = idx[i];
      if (c === TRANSPARENT) continue;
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
        const vr = pal[nc * 3] - ar, vg = pal[nc * 3 + 1] - ag, vb = pal[nc * 3 + 2] - ab;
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

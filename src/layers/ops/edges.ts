// 縁を整える: にじみ除去（defringe）・太り細り（shift）・階段のなめらか化（smooth）。
import { ALPHA_EMPTY, bleed } from '../../restore/alpha.ts';
import type { EdgesParams, LayerPixels, OpContext, OpOutput } from '../types.ts';
import { checkCancel, discFilter, fmt, gaussBlur, isEmptyImage } from './util.ts';

const SOLID = 250;
const FRINGE_DIST = 3;

/** 内側（alpha >= SOLID）までの 8 近傍の歩数（上限 cap）。内側が無ければ全部 cap + 1。 */
function distToSolid(alpha: Uint8ClampedArray, w: number, h: number, cap: number): Uint8Array {
  const INF = cap + 1;
  const d = new Uint8Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = alpha[i] >= SOLID ? 0 : INF;
  const relax = (i: number, j: number) => { if (d[j] + 1 < d[i]) d[i] = d[j] + 1; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x > 0) relax(i, i - 1);
      if (y > 0) { relax(i, i - w); if (x > 0) relax(i, i - w - 1); if (x < w - 1) relax(i, i - w + 1); }
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (x < w - 1) relax(i, i + 1);
      if (y < h - 1) { relax(i, i + w); if (x < w - 1) relax(i, i + w + 1); if (x > 0) relax(i, i + w - 1); }
    }
  }
  return d;
}

export async function edges(p: EdgesParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  const { width: w, height: h, data: sd } = src;
  const skip = (why: string): OpOutput => ({ image: src, left: src.left, top: src.top, skipped: why });
  if (isEmptyImage(src)) return skip('画素がありません');
  let anyTransparent = false;
  for (let i = 3; i < sd.length; i += 4) if (sd[i] < 255) { anyTransparent = true; break; }
  if (!anyTransparent) return skip('透明な部分がありません');
  checkCancel(ctx);

  const shift = Math.max(-3, Math.min(3, p.shift || 0));
  const pad = shift > 0 ? Math.ceil(shift) : 0;
  const smooth = Math.max(0, Math.min(3, p.smooth || 0));

  // 元の alpha（0..255）
  const a0 = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) a0[i] = sd[i * 4 + 3];

  // 色の元: 内側の色をにじませた物（defringe）か、元の色をにじませた物
  let hasSolid = false;
  for (let i = 0; i < a0.length; i++) if (a0[i] >= SOLID) { hasSolid = true; break; }
  let colorBase: Uint8ClampedArray;
  let dist: Uint8Array | null = null;
  if (p.defringe && hasSolid) {
    const t = new Uint8ClampedArray(sd);
    for (let i = 0; i < w * h; i++) t[i * 4 + 3] = a0[i] >= SOLID ? 255 : 0;
    colorBase = bleed({ data: t, width: w, height: h }).data;
    dist = distToSolid(a0, w, h, FRINGE_DIST);
  } else {
    colorBase = bleed(src).data;
  }
  checkCancel(ctx);

  // アルファ（0..1 の float）
  let af: Float32Array = new Float32Array(w * h);
  for (let i = 0; i < af.length; i++) af[i] = a0[i] / 255;

  // 広げる・縮める
  if (shift !== 0) {
    const f = Math.abs(shift), r0 = Math.floor(f), r1 = Math.ceil(f), t = f - r0;
    const grow = shift > 0;
    const A = discFilter(af, w, h, r0, grow);
    if (t > 1e-6) {
      const B = discFilter(af, w, h, r1, grow);
      for (let i = 0; i < af.length; i++) A[i] = A[i] * (1 - t) + B[i] * t;
    }
    af = A;
  }
  checkCancel(ctx);

  // なめらか化: ぼかしてから締める。縁の外では動かさない（縁の近く = 5×5 の最大と最小の差が大きい所だけ）
  if (smooth > 0) {
    const sigma = 0.5 + 0.5 * smooth;
    const blur = gaussBlur(af, w, h, sigma);
    const mx = discFilter(af, w, h, 2, true), mn = discFilter(af, w, h, 2, false);
    const k = 2.5 * sigma;
    for (let i = 0; i < af.length; i++) {
      const range = mx[i] - mn[i];
      const wgt = Math.max(0, Math.min(1, (range - 0.35) / 0.3));
      if (wgt === 0) continue;
      const t = Math.max(0, Math.min(1, (blur[i] - 0.5) * k + 0.5));
      af[i] = af[i] * (1 - wgt) + t * wgt;
    }
  }
  checkCancel(ctx);

  // 書き出し
  const W = w + pad * 2, H = h + pad * 2;
  const out = new Uint8ClampedArray(W * H * 4);
  let changed = 0;
  // pad 付きの色の元（にじませた色の外側は端を伸ばす代わりに bleed し直す）
  let colorBig = colorBase;
  if (pad > 0) {
    const big = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * w + x) * 4, d = ((y + pad) * W + x + pad) * 4;
        big[d] = colorBase[s]; big[d + 1] = colorBase[s + 1]; big[d + 2] = colorBase[s + 2];
        big[d + 3] = a0[y * w + x] >= ALPHA_EMPTY ? 255 : 0;
      }
    }
    colorBig = bleed({ data: big, width: W, height: H }).data;
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = x - pad, sy = y - pad;
      const inside = sx >= 0 && sy >= 0 && sx < w && sy < h;
      const si = inside ? sy * w + sx : -1;
      const o = (y * W + x) * 4;
      // 範囲外の alpha は 0（広げた分）。af は範囲内だけ持つので、広げた帯は端の値から決める
      let a: number;
      if (inside) a = af[si];
      else {
        // 帯: 最も近い範囲内の画素の最大化の結果は discFilter が端を伸ばして持っているので、端の値を使う
        const cx = Math.max(0, Math.min(w - 1, sx)), cy = Math.max(0, Math.min(h - 1, sy));
        a = shift > 0 ? af[cy * w + cx] : 0;
      }
      const A = Math.round(a * 255);
      out[o + 3] = A;
      if (A < ALPHA_EMPTY) {
        out[o] = colorBig[o]; out[o + 1] = colorBig[o + 1]; out[o + 2] = colorBig[o + 2];
        if (inside && a0[si] > 0 && A !== a0[si]) changed++;
        continue;
      }
      let r: number, g: number, b: number;
      const trust = inside && a0[si] >= ALPHA_EMPTY && a0[si] >= 0.5 * A;
      const fringe = trust && dist !== null && a0[si] < SOLID && dist[si] <= FRINGE_DIST;
      if (trust && !fringe) { r = sd[si * 4]; g = sd[si * 4 + 1]; b = sd[si * 4 + 2]; }
      else if (inside && !fringe && !trust && a0[si] < ALPHA_EMPTY && !p.defringe) { r = colorBase[si * 4]; g = colorBase[si * 4 + 1]; b = colorBase[si * 4 + 2]; }
      else { r = colorBig[o]; g = colorBig[o + 1]; b = colorBig[o + 2]; }
      out[o] = r; out[o + 1] = g; out[o + 2] = b;
      if (inside) { if (A !== a0[si] || r !== sd[si * 4] || g !== sd[si * 4 + 1] || b !== sd[si * 4 + 2]) changed++; }
      else changed++;
    }
  }
  const note = changed > 0 ? `縁の ${fmt(changed)} 画素を直しました` : '直す所がありませんでした';
  return { image: { data: out, width: W, height: H }, left: src.left - pad, top: src.top - pad, note };
}

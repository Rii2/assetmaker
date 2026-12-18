// 背景を除く: 縁に一番多い色を背景とみなして透明にする。
import { keyField } from '../../cutout/key.ts';
import { compose, refineMask } from '../../cutout/mask.ts';
import { CutoutError, MATTE_MAX_PIXELS } from '../../cutout/types.ts';
import { ALPHA_EMPTY, bleed } from '../../restore/alpha.ts';
import { AI_MIN_SIDE, LayerOpError, type LayerPixels, type OpContext, type OpOutput, type RemoveBgParams } from '../types.ts';
import { checkCancel, dilateMask, gaussBlur, hex, isEmptyImage, refillTransparent } from './util.ts';

/** AI で被写体を切り抜く（mode 'ai'）。マスクは AI サーバから、仕上げと合成は src/cutout/mask.ts。 */
async function removeBgAi(p: RemoveBgParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  const { width: w, height: h } = src;
  const skip = (why: string): OpOutput => ({ image: src, left: src.left, top: src.top, skipped: why });
  if (!ctx.matte) throw new LayerOpError('ai_unavailable', 'AI サーバが必要です');
  if (w < AI_MIN_SIDE || h < AI_MIN_SIDE) return skip('小さすぎます（16px 未満）');
  if (w * h > MATTE_MAX_PIXELS) return skip('大きすぎます');
  if (isEmptyImage(src)) return skip('画素がありません');
  checkCancel(ctx);
  let mask;
  try {
    mask = (await ctx.matte({ data: src.data, width: w, height: h }, ctx.signal)).mask;
  } catch (e) {
    if (e instanceof CutoutError) throw new LayerOpError(e.code, e.message);
    throw e;
  }
  checkCancel(ctx);
  if (mask.width !== w || mask.height !== h) throw new LayerOpError('engine_failed', 'AI の結果の大きさが合いません');
  const refined = refineMask(mask, { shift: 0, feather: Math.max(0, Math.min(3, p.feather || 0)), defringe: true });
  const image = compose({ data: src.data, width: w, height: h }, refined, { defringe: true });
  let content = 0, kept = 0;
  for (let i = 0; i < w * h; i++) {
    if (src.data[i * 4 + 3] >= ALPHA_EMPTY) { content++; if (image.data[i * 4 + 3] >= ALPHA_EMPTY) kept++; }
  }
  const ratio = content ? kept / content : 0;
  if (content > 0 && ratio < 0.02) return { image, left: src.left, top: src.top, note: `ほとんど消えました（残り ${Math.round(ratio * 100)}%）`, warn: true }; // 98% 以上が透明
  return { image, left: src.left, top: src.top, note: `AI で切り抜きました（残り ${Math.round(ratio * 100)}%）` };
}

export async function removeBg(p: RemoveBgParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  if (p.mode === 'ai') return removeBgAi(p, src, ctx);
  const { width: w, height: h, data: sd } = src;
  const skip = (why: string): OpOutput => ({ image: src, left: src.left, top: src.top, skipped: why });
  if (isEmptyImage(src)) return skip('画素がありません');
  const n = w * h;

  // 1〜3. 背景色（外周で一番多い色）→ OKLab の距離からなだらかな alpha 係数 f（1 = 残す）→ contiguous
  // （規則の本体は src/cutout/key.ts。keyMask と同じ f になる）
  const kf = keyField(src, { colors: 'border', tolerance: p.tolerance, contiguous: p.contiguous });
  if (kf.skipped || !kf.bg) return skip(kf.skipped ?? '背景は既に透明です');
  const bg = kf.bg;
  const f = kf.f;
  checkCancel(ctx);

  // 4. 縁のにじみ: 切り口の近くで、背景と内側の色を結ぶ線上にある画素は、混ざり具合を alpha にする
  const removed = new Uint8Array(n);
  let anyRemoved = false;
  for (let i = 0; i < n; i++) if (f[i] < 0.5) { removed[i] = 1; anyRemoved = true; }
  // 内側の色（切り口から 3px 以上離れた残す画素の色を、外へにじませた物）
  let fg: Uint8ClampedArray | null = null;
  let zone: Uint8Array | null = null;
  if (anyRemoved) {
    zone = dilateMask(removed, w, h, 2);
    const far = dilateMask(removed, w, h, 3);
    const t = new Uint8ClampedArray(sd.length);
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      if (f[i] >= 1 && !far[i] && sd[i * 4 + 3] >= ALPHA_EMPTY) {
        t[i * 4] = sd[i * 4]; t[i * 4 + 1] = sd[i * 4 + 1]; t[i * 4 + 2] = sd[i * 4 + 2]; t[i * 4 + 3] = 255; cnt++;
      }
    }
    if (cnt > 0) fg = bleed({ data: t, width: w, height: h }).data;
  }
  const A = new Float32Array(n); // 新しい alpha（0..255）
  const col = new Uint8ClampedArray(sd);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const sa = sd[o + 3];
    let fi = f[i];
    if (sa < ALPHA_EMPTY) { A[i] = sa; continue; }
    if (fi >= 1 && !(zone && zone[i])) { A[i] = sa; continue; }
    if (fi > 0 && fg) {
      const fr = fg[o], fgc = fg[o + 1], fb = fg[o + 2];
      const vr = fr - bg[0], vg = fgc - bg[1], vb = fb - bg[2];
      const len2 = vr * vr + vg * vg + vb * vb;
      if (zone && zone[i] && len2 > 900) {
        const cr = sd[o] - bg[0], cg = sd[o + 1] - bg[1], cb = sd[o + 2] - bg[2];
        const t = Math.max(0, Math.min(1, (cr * vr + cg * vg + cb * vb) / len2));
        const er = cr - t * vr, eg = cg - t * vg, eb = cb - t * vb;
        if (Math.hypot(er, eg, eb) < 24 && t < fi) fi = t;
      }
      if (fi < 0.25) { col[o] = fr; col[o + 1] = fgc; col[o + 2] = fb; }
      else if (fi < 1) {
        col[o] = (sd[o] - (1 - fi) * bg[0]) / fi;
        col[o + 1] = (sd[o + 1] - (1 - fi) * bg[1]) / fi;
        col[o + 2] = (sd[o + 2] - (1 - fi) * bg[2]) / fi;
      }
    } else if (fi > 0 && fi < 1) {
      col[o] = (sd[o] - (1 - fi) * bg[0]) / fi;
      col[o + 1] = (sd[o + 1] - (1 - fi) * bg[1]) / fi;
      col[o + 2] = (sd[o + 2] - (1 - fi) * bg[2]) / fi;
    }
    A[i] = sa * fi;
  }
  // 5. 切り口のぼかし（alpha は増やさない）
  const feather = Math.max(0, Math.min(3, p.feather || 0));
  let Af = A;
  if (feather > 0 && anyRemoved) {
    const gate = dilateMask(removed, w, h, Math.ceil(feather) + 1);
    const blur = gaussBlur(A, w, h, feather * 0.6);
    Af = new Float32Array(A);
    for (let i = 0; i < n; i++) if (gate[i] && blur[i] < Af[i]) Af[i] = blur[i];
  }
  const out = new Uint8ClampedArray(col);
  let content = 0, gone = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.round(Af[i]);
    out[i * 4 + 3] = a;
    if (sd[i * 4 + 3] >= ALPHA_EMPTY) { content++; if (a < ALPHA_EMPTY) gone++; }
  }
  const image = refillTransparent({ data: out, width: w, height: h });
  const ratio = content ? gone / content : 0;
  const name = hex(bg[0], bg[1], bg[2]);
  if (ratio < 0.005) return { image, left: src.left, top: src.top, note: '背景らしい色がほとんどありません', warn: true };
  return { image, left: src.left, top: src.top, note: `背景 ${name} を除きました（${Math.round(ratio * 100)}%）` };
}

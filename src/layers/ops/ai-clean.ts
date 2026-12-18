// AI でくっきり: 2 倍にして直し、色と形を元に固定して元の大きさへ戻す。
import { resize } from '../../core/resample.ts';
import type { RGBAImage } from '../../core/types.ts';
import { checkFidelity } from '../../restore/fidelity.ts';
import { attachAi, finalize, prepare, SizeLimitError } from '../../restore/process.ts';
import { fitsLimit, MAX_INPUT_PX } from '../../restore/types.ts';
import { AI_MIN_SIDE, LayerOpError, type AiCleanParams, type LayerPixels, type OpContext, type OpOutput } from '../types.ts';
import { checkCancel, isEmptyImage, refillTransparent } from './util.ts';

/** 2 倍の画像を 2×2 で元の大きさへ戻す。アルファを掛けた色で平均する。 */
export function downscale2(big: RGBAImage, w: number, h: number): RGBAImage {
  const out = new Uint8ClampedArray(w * h * 4);
  const bw = big.width, d = big.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0, pr = 0, pg = 0, pb = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const o = ((2 * y + dy) * bw + 2 * x + dx) * 4;
          const al = d[o + 3];
          r += d[o] * al; g += d[o + 1] * al; b += d[o + 2] * al; a += al;
          pr += d[o]; pg += d[o + 1]; pb += d[o + 2];
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; }
      else { out[o] = pr / 4; out[o + 1] = pg / 4; out[o + 2] = pb / 4; }
      out[o + 3] = a / 4;
    }
  }
  return { data: out, width: w, height: h };
}

export async function aiClean(p: AiCleanParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  const skip = (why: string): OpOutput => ({ image: src, left: src.left, top: src.top, skipped: why });
  if (!ctx.ai) throw new LayerOpError('ai_unavailable', 'AI サーバが必要です');
  const { width: w, height: h } = src;
  if (w < AI_MIN_SIDE || h < AI_MIN_SIDE) return skip('小さすぎます（16px 未満）');
  if (w * h > MAX_INPUT_PX || !fitsLimit(w, h, 2)) return skip('大きすぎます');
  if (isEmptyImage(src)) return skip('画素がありません');
  checkCancel(ctx);

  let state, aiInput;
  try { ({ state, aiInput } = prepare(src, 2, 0)); }
  catch (e) { if (e instanceof SizeLimitError) return skip('大きすぎます'); throw e; }

  // AI サーバは illustration 以外で denoise が 'none' 以外だと断る
  const denoise = p.mode === 'illustration' ? p.denoise : 'none';
  const res = await ctx.ai(aiInput, { mode: p.mode, scale: 2, denoise }, ctx.signal);
  checkCancel(ctx);
  attachAi(state, res.image);
  const fin = finalize(state, { strength: p.strength, colorLock: true, sharpen: 0 });

  const big = fin.image;
  const small = big.width === 2 * w && big.height === 2 * h ? downscale2(big, w, h) : resize(big, w, h);
  // アルファは元のものをそのまま使う（形は変えない）
  const out = small.data;
  for (let i = 0; i < w * h; i++) out[i * 4 + 3] = src.data[i * 4 + 3];
  const image = refillTransparent(small);

  const report = checkFidelity(src, image).report;
  const warn = report.verdict === 'warn';
  const note = warn ? report.reasons[0] : `色のずれ 平均 ${report.deltaEMean.toFixed(1)}`;
  return { image, left: src.left, top: src.top, note, warn, report };
}

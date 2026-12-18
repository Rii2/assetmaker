// ノイズ除去: 輪郭を残す平滑化（AI なし）。
import { bilateral } from '../../core/resample.ts';
import { bleed, hasTransparency } from '../../restore/alpha.ts';
import type { DenoiseParams, LayerPixels, OpContext, OpOutput } from '../types.ts';
import { checkCancel, refillTransparent } from './util.ts';

const SIGMA = [0, 14, 28, 44];

export async function denoise(p: DenoiseParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  checkCancel(ctx);
  const sigma = SIGMA[p.level] ?? 28;
  const transparent = hasTransparency(src);
  const filtered = bilateral(transparent ? bleed(src) : src, sigma);
  if (transparent) for (let i = 3; i < filtered.data.length; i += 4) filtered.data[i] = src.data[i];
  const image = transparent ? refillTransparent(filtered) : filtered;
  return { image, left: src.left, top: src.top };
}

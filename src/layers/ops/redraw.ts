// ベクターで描き直す: ベクター化して同じ大きさで描き直す。
import { vectorize } from '../../core/pipeline.ts';
import { isFlatColor, LAYER_VECTORIZE_OPTIONS } from '../../export/psd.ts';
import { bleed } from '../../restore/alpha.ts';
import { SOFT_WARN, softAlphaRatio } from '../soft-alpha.ts';
import { LayerOpError, type LayerPixels, type OpContext, type OpOutput, type RedrawParams } from '../types.ts';
import { checkCancel, hasEmptyPixel, isEmptyImage, refillTransparent } from './util.ts';

export { softAlphaRatio };

const SOFT_SKIP = 0.35;

export async function redraw(p: RedrawParams, src: LayerPixels, ctx: OpContext): Promise<OpOutput> {
  if (isEmptyImage(src)) return { image: src, left: src.left, top: src.top, skipped: '画素がありません' };
  if (!ctx.render) throw new LayerOpError('internal', '描画の関数がありません');
  const { width: w, height: h } = src;
  // 半透明のぼかし（影・光）は、ベクターにすると不透明な塊になって絵が壊れる
  const soft = softAlphaRatio(src);
  if (soft > SOFT_SKIP) return { image: src, left: src.left, top: src.top, skipped: '半透明のぼかしが多いため描き直せません' };
  checkCancel(ctx);
  // 透明な画素の色（白・黒）を見せない
  let input = src;
  if (hasEmptyPixel(src)) {
    const b = bleed(src).data;
    const d = new Uint8ClampedArray(src.data);
    for (let i = 0; i < w * h; i++) if (d[i * 4 + 3] < 8) { d[i * 4] = b[i * 4]; d[i * 4 + 1] = b[i * 4 + 1]; d[i * 4 + 2] = b[i * 4 + 2]; }
    input = { data: d, width: w, height: h, left: src.left, top: src.top };
  }
  const flat = isFlatColor(src);
  const colors = p.colors === 0 ? 0 : Math.max(2, Math.min(64, Math.round(p.colors)));
  const { vector } = vectorize(input, w, h, { ...LAYER_VECTORIZE_OPTIONS, colors, smoothness: p.smoothness });
  checkCancel(ctx);
  const img = await ctx.render(vector.shapes, w, h, 1);
  checkCancel(ctx);
  if (img.width !== w || img.height !== h) throw new LayerOpError('internal', `描画の大きさが合いません（${img.width}×${img.height}）`);
  const image = refillTransparent(img);
  if (soft >= SOFT_WARN) return { image, left: src.left, top: src.top, note: '半透明の部分は不透明になります', warn: true };
  const note = flat
    ? `${vector.palette.length} 色・${vector.shapes.length} 図形で描き直しました`
    : '塗りが平らでないため、色がまとまりました';
  return { image, left: src.left, top: src.top, note, warn: flat ? undefined : true };
}

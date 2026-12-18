// ベクターで描き直す: ベクター化して同じ大きさで描き直す。
import { vectorize } from '../../core/pipeline.ts';
import { isFlatColor, LAYER_VECTORIZE_OPTIONS } from '../../export/psd.ts';
import { ALPHA_EMPTY, bleed } from '../../restore/alpha.ts';
import { LayerOpError, type LayerPixels, type OpContext, type OpOutput, type RedrawParams } from '../types.ts';
import { checkCancel, hasEmptyPixel, isEmptyImage, refillTransparent } from './util.ts';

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

const SOFT_SKIP = 0.35;
const SOFT_WARN = 0.1;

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

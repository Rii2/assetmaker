// 取り込みの元（RigSource）を作る: 大きすぎる絵を縮める。PSD を読むのは psd-read.ts・画像まわりの小さな道具は layer-image.ts（どちらもここから同じ名前で出す）。
// 契約: docs/assetmaker/p9-contract.md §3・pro-contract.md §6.1。
import { RIG_MAX_SIDE } from './types.ts';
import { cropOversize, scaleLayerImage } from './layer-image.ts';
import type { RigSource, RigSourceLayer } from './types.ts';

export { alphaBox, cropImage, cropOversize, scaleLayerImage, trimImage } from './layer-image.ts';
export { PSD_MAX_LAYERS, PSD_MAX_LAYER_PIXELS, PSD_MAX_PIXELS, asRGBA, psdSteps, sourceFromPsd } from './psd-read.ts';
export type { PsdDecoder, PsdReadOptions, PsdStep, RigSourceX } from './psd-read.ts';

/** 長辺が maxSide を超えたら縮める（位置も）。キャンバスより大きすぎるレイヤーは cropOversize で切る。どちらも要らなければ同じ物を返す。 */
export function limitSource(src: RigSource, maxSide: number = RIG_MAX_SIDE): RigSource {
  const s = shrinkSource(src, maxSide);
  if (!(maxSide >= 1) || !s.layers.some((l) => l.image.width > maxSide || l.image.height > maxSide)) return s;
  const layers: RigSourceLayer[] = [];
  let skipped = s.skipped;
  for (const l of s.layers) {
    const c = cropOversize(l.image, l.x, l.y, s.width, s.height, maxSide);
    if (c) layers.push(c.image === l.image ? l : { ...l, ...c }); else skipped++;
  }
  return { ...s, layers, skipped };
}

function shrinkSource(s: RigSource, maxSide: number): RigSource {
  const side = Math.max(s.width, s.height);
  if (!(maxSide >= 1) || side <= maxSide) return s;
  const f = maxSide / side;
  const layers: RigSourceLayer[] = [];
  for (const l of s.layers) {
    const sc = scaleLayerImage(l.image, l.x, l.y, f);
    layers.push({ ...l, image: sc.image, x: sc.x, y: sc.y });
  }
  return {
    ...s,
    width: Math.max(1, Math.round(s.width * f)),
    height: Math.max(1, Math.round(s.height * f)),
    layers,
    scale: s.scale * f,
  };
}

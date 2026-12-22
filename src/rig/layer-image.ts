// 切り詰めた絵の小さな道具（外接・切り出し・拡大縮小）。外の部品を使わないので、どこからでも読める（source.ts が同じ名前で出し直す）。
import { resize } from '../core/resample.ts';
import type { RGBAImage } from '../core/types.ts';
import { RIG_MAX_SIDE } from './types.ts';
import type { Rect } from './types.ts';

/** α > 0 の画素の外接（画像の中の座標）。無ければ null。 */
export function alphaBox(img: RGBAImage): Rect | null {
  const { data, width: w, height: h } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let first = -1, last = -1;
    for (let x = 0; x < w; x++) if (data[row + x * 4 + 3] > 0) { first = x; break; }
    if (first < 0) continue;
    for (let x = w - 1; x >= first; x--) if (data[row + x * 4 + 3] > 0) { last = x; break; }
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** 範囲 r（画像の中の座標）を切り出す。はみ出した所は透明。 */
export function cropImage(img: RGBAImage, r: Rect): RGBAImage {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  const sx0 = Math.max(0, r.x), sx1 = Math.min(img.width, r.x + r.w);
  for (let y = 0; y < r.h; y++) {
    const sy = r.y + y;
    if (sy < 0 || sy >= img.height || sx1 <= sx0) continue;
    const from = (sy * img.width + sx0) * 4;
    out.set(img.data.subarray(from, from + (sx1 - sx0) * 4), (y * r.w + (sx0 - r.x)) * 4);
  }
  return { data: out, width: r.w, height: r.h };
}

/** 透明な縁を切り詰める。全部透明なら null。位置（x, y）も直す。切り詰める所が無ければ同じ画像を返す。 */
export function trimImage(img: RGBAImage, x: number, y: number): { image: RGBAImage; x: number; y: number } | null {
  const b = alphaBox(img);
  if (!b) return null;
  if (b.x === 0 && b.y === 0 && b.w === img.width && b.h === img.height) return { image: img, x, y };
  return { image: cropImage(img, b), x: x + b.x, y: y + b.y };
}

/** 倍率 f で拡大・縮小（位置も）。 */
export function scaleLayerImage(img: RGBAImage, x: number, y: number, f: number): { image: RGBAImage; x: number; y: number } {
  if (f === 1) return { image: img, x, y };
  const w = Math.max(1, Math.round(img.width * f));
  const h = Math.max(1, Math.round(img.height * f));
  return { image: resize(img, w, h), x: Math.round(x * f), y: Math.round(y * f) };
}

/**
 * 絵が maxSide より大きい（キャンバスの外へ大きくはみ出した背景など）とき、キャンバスを真ん中に置いた maxSide 角の窓で切る。
 * キャンバス（長辺 maxSide まで）に見える所は必ず残る。大きいまま持つと、保存した .amchar を開けない（1 枚は長辺 4096 まで）。
 * 収まっていれば同じ画像を返す。切った後に絵が残らなければ null。
 */
export function cropOversize(img: RGBAImage, x: number, y: number, width: number, height: number, maxSide: number = RIG_MAX_SIDE): { image: RGBAImage; x: number; y: number } | null {
  if (img.width <= maxSide && img.height <= maxSide) return { image: img, x, y };
  /** 窓の始まり（絵の中の座標）。絵の端より外へは出さない（残せる絵を減らさない）。 */
  const start = (pos: number, size: number, canvas: number): number => (size <= maxSide ? 0
    : Math.min(size - maxSide, Math.max(0, Math.round((canvas - maxSide) / 2) - pos)));
  const sx = start(x, img.width, width), sy = start(y, img.height, height);
  return trimImage(cropImage(img, { x: sx, y: sy, w: Math.min(img.width, maxSide), h: Math.min(img.height, maxSide) }), x + sx, y + sy);
}

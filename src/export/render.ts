import type { RGBAImage, VectorShape } from '../core/types.ts';
import { svgPathData } from './vector.ts';

/**
 * Rasterises vector shapes. The canvas is Math.round(srcW*scale) x Math.round(srcH*scale);
 * shape coordinates are in source pixels. `fill` paints every shape in that single colour
 * (used for the "base coat" layer). `opts.gapFiller` adds a hairline stroke to hide seams.
 * Output is straight (non-premultiplied) RGBA.
 */
export type Renderer = (
  shapes: VectorShape[],
  srcW: number,
  srcH: number,
  scale: number,
  fill?: { r: number; g: number; b: number },
  opts?: { gapFiller?: boolean },
) => Promise<RGBAImage>;

/** Browser / worker renderer (OffscreenCanvas, no `document`). */
export const renderCanvas: Renderer = async (shapes, srcW, srcH, scale, fill, opts) => {
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.setTransform(w / srcW, 0, 0, h / srcH, 0, 0);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.5;
  for (const s of shapes) {
    const p = new Path2D(svgPathData(s.path));
    const c = fill ? `rgb(${fill.r} ${fill.g} ${fill.b})` : `rgb(${s.r} ${s.g} ${s.b})`;
    ctx.fillStyle = c;
    ctx.fill(p, 'nonzero');
    if (opts?.gapFiller) {
      ctx.strokeStyle = c;
      ctx.stroke(p);
    }
  }
  const id = ctx.getImageData(0, 0, w, h);
  return { data: id.data, width: w, height: h };
};

export interface CroppedImage extends RGBAImage {
  left: number;
  top: number;
}

/** Crops to the bounding box of pixels with alpha >= threshold; null when there are none. */
export function cropToOpaque(img: RGBAImage, threshold = 1): CroppedImage | null {
  const { data, width: w, height: h } = img;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4 + 3;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4] >= threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const s = ((y0 + y) * w + x0) * 4;
    out.set(data.subarray(s, s + cw * 4), y * cw * 4);
  }
  return { data: out, width: cw, height: ch, left: x0, top: y0 };
}

/** Number of pixels with alpha >= threshold. */
export function countOpaque(img: RGBAImage, threshold = 128): number {
  let n = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] >= threshold) n++;
  return n;
}

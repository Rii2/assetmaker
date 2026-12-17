// Node-only renderer (tests / CLI). Kept out of the browser bundle: it imports sharp.
import sharp from 'sharp';
import { svgPathData } from './vector.ts';
import type { Renderer } from './render.ts';

export const renderSharp: Renderer = async (shapes, srcW, srcH, scale, fill, opts) => {
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const hex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${srcW} ${srcH}" width="${w}" height="${h}">`];
  for (const s of shapes) {
    const c = fill ? hex(fill.r, fill.g, fill.b) : hex(s.r, s.g, s.b);
    parts.push(`<path fill="${c}" fill-rule="nonzero"${opts?.gapFiller ? ` stroke="${c}" stroke-width=".5" stroke-linejoin="round"` : ''} d="${svgPathData(s.path)}"/>`);
  }
  parts.push('</svg>');
  const { data, info } = await sharp(Buffer.from(parts.join('')), { limitInputPixels: false })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width !== w || info.height !== h) throw new Error(`sharp render size ${info.width}x${info.height}, expected ${w}x${h}`);
  return { data: new Uint8ClampedArray(data), width: w, height: h };
};

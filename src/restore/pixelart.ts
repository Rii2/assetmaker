import type { RGBAImage } from '../core/types.ts';

/** 最近傍の整数倍（ドット絵用）。 */
export function pixelUpscale(src: RGBAImage, k: number): RGBAImage {
  if (!Number.isInteger(k) || k < 1) throw new RangeError('倍率は 1 以上の整数');
  const { width: sw, height: sh, data } = src;
  const dw = sw * k, dh = sh * k;
  const out = new Uint8ClampedArray(dw * dh * 4);
  const s32 = new Uint32Array(data.buffer, data.byteOffset, sw * sh);
  const d32 = new Uint32Array(out.buffer);
  for (let y = 0; y < sh; y++) {
    const first = y * k * dw;
    for (let x = 0; x < sw; x++) {
      const v = s32[y * sw + x];
      const o = first + x * k;
      for (let i = 0; i < k; i++) d32[o + i] = v;
    }
    for (let j = 1; j < k; j++) d32.copyWithin(first + j * dw, first, first + dw);
  }
  return { data: out, width: dw, height: dh };
}

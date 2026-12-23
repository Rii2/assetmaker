// 絵の読み書き（sharp）。一括の画面と同じ結果にするため、ブラウザの canvas を通ったときの色の丸めも、同じだけ掛ける。
import sharp from 'sharp';
import type { OpsCodec } from '../../src/batch/worker-ops.ts';
import type { RGBAImage } from '../../src/core/types.ts';
import { renderSharp } from '../../src/export/render-node.ts';

/** canvas は、色に透明度を掛けた 8bit で絵を持つ。半透明の画素の色は、出し入れで少し丸まる（不透明の画素は変わらない）。 */
export function throughCanvas(img: RGBAImage): RGBAImage {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a === 255) continue;
    if (a === 0) { d[i] = d[i + 1] = d[i + 2] = 0; continue; }
    for (let k = 0; k < 3; k++) d[i + k] = Math.round((Math.round((d[i + k] * a) / 255) * 255) / a);
  }
  return img;
}
/** sRGB・8bit の RGBA で読む。向きの印（EXIF）は当てる。 */
export async function readPixels(bytes: Uint8Array): Promise<RGBAImage> {
  const { data, info } = await sharp(bytes, { limitInputPixels: false }).rotate().toColourspace('srgb').ensureAlpha().raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  return { data: new Uint8ClampedArray(data), width: info.width, height: info.height };
}
const view = (img: RGBAImage): Buffer => Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
export const writePng = async (img: RGBAImage): Promise<Uint8Array> => new Uint8Array(await sharp(view(img), { raw: { width: img.width, height: img.height, channels: 4 }, limitInputPixels: false }).png().toBuffer());
/** Claude に見せる小さな絵。 */
export async function smallPng(img: RGBAImage, max: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp(view(img), { raw: { width: img.width, height: img.height, channels: 4 }, limitInputPixels: false }).resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true }).png().toBuffer());
}
export const nodeCodec: OpsCodec = {
  async decodeFile(bytes) { return { image: throughCanvas(await readPixels(bytes)) }; },
  async encodePng(img) { return new Blob([await writePng(throughCanvas({ ...img, data: new Uint8ClampedArray(img.data) })) as BlobPart], { type: 'image/png' }); },
  async decodePng(png) { return throughCanvas(await readPixels(new Uint8Array(await png.arrayBuffer()))); },
  render: renderSharp,
};

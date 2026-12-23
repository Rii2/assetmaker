// 絵の読み書き（sharp）。一括の画面と同じ結果にするため、ブラウザの canvas を通ったときの色の丸めも、同じだけ掛ける。
import sharp from 'sharp';
import type { OpsCodec } from '../../src/batch/worker-ops.ts';
import type { RGBAImage } from '../../src/core/types.ts';
import { renderSharp } from '../../src/export/render-node.ts';

const f = Math.fround;
/** 四捨五入。ちょうど半分は偶数へ（ブラウザの描く部品と同じ）。 */
const even = (x: number): number => { const n = Math.floor(x), d = x - n; return d > 0.5 || (d === 0.5 && n % 2 === 1) ? n + 1 : n; };
/** 透明度 a の色 c が、canvas を通ると何になるか。32bit の小数で掛け直す順まで同じにしてある（Edge の 65,536 通り全部と一致）。 */
export function canvasTone(c: number, a: number): number {
  if (a === 0) return 0;
  const kept = Math.round((c * a) / 255);
  return Math.min(255, even(f(f(f(kept * f(1 / 255)) * f(1 / f(a * f(1 / 255)))) * 255)));
}
let tones: Uint8Array | null = null;
const toneTable = (): Uint8Array => { if (!tones) { tones = new Uint8Array(65536); for (let a = 0; a < 256; a++) for (let c = 0; c < 256; c++) tones[(a << 8) | c] = canvasTone(c, a); } return tones; };
/** canvas は、色に透明度を掛けた 8bit で絵を持つ。半透明の画素の色は、出し入れで少し丸まる（不透明の画素は変わらない）。 */
export function throughCanvas(img: RGBAImage): RGBAImage {
  const d = img.data, t = toneTable();
  for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] << 8; if (a === 0xff00) continue; d[i] = t[a | d[i]]; d[i + 1] = t[a | d[i + 1]]; d[i + 2] = t[a | d[i + 2]]; }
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

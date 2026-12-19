// ブラウザの PNG の符号化・復号（PngCodec）。画面（panel.ts）と worker（rig-worker.ts）の両方から使う。
// 今は仮の物（canvas 経由なので、半透明の画素の色が少し狂う）。WORKER が本物に差し替える。
import type { RGBAImage } from '../core/types.ts';
import type { PngCodec } from './types.ts';

export const browserPng: PngCodec = {
  async encode(img: RGBAImage): Promise<Uint8Array> {
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext('2d');
    if (!g) throw new Error('canvas を作れませんでした');
    g.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  },
  async decode(bytes: Uint8Array): Promise<RGBAImage> {
    const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) throw new Error('canvas を作れませんでした');
    g.drawImage(bmp, 0, 0);
    bmp.close();
    const d = g.getImageData(0, 0, c.width, c.height);
    return { data: d.data, width: d.width, height: d.height };
  },
};

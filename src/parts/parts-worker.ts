/// <reference lib="webworker" />
// パーツ分けの重い計算（色の面・候補・色分けの重ね絵・切り出し・書き出し）。処理の本体は handler.ts（DOM なし）。
// ここは worker の onmessage と PNG のエンコード（OffscreenCanvas.convertToBlob・既存の worker と同じ方法）につなぐだけ。
import type { RGBAImage } from '../core/types.ts';
import { tagPng } from '../delivery/file-info.ts';
import { createPartsHandler } from './handler.ts';
import type { PartsReply, PartsRequest } from './types.ts';

async function encodePng(img: RGBAImage): Promise<Uint8Array> {
  const c = new OffscreenCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  if (!ctx) throw new RangeError(`この大きさの画像は作れません（${img.width}×${img.height}）`);
  const d = new Uint8ClampedArray(img.data.length);
  d.set(img.data);
  ctx.putImageData(new ImageData(d, img.width, img.height), 0, 0);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return tagPng(new Uint8Array(await blob.arrayBuffer()), null); // sRGB の印
}

const handler = createPartsHandler({ encodePng });
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (r: PartsReply, transfer: Transferable[] = []) => scope.postMessage(r, transfer);

self.onmessage = (e: MessageEvent<PartsRequest>) => {
  void handler.handle(e.data, post);
};

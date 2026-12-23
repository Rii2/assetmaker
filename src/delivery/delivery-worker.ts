/// <reference lib="webworker" />
// 納品の検品の worker。1 つずつ: 開いて調べる（inspect）・直した写しを作る（fix）。画素はここから出さない（出すのは小さな見出しの絵と、できた PNG だけ）。
import { encodePng } from '../decode.ts';
import type { RGBAImage } from '../core/types.ts';
import type { Facts } from './facts.ts';
import { tagPng } from './file-info.ts';
import type { FileInfo } from './file-info.ts';
import { fixImage, recheck } from './fix.ts';
import { inspect } from './inspect.ts';
import type { Finding } from './judge.ts';
import { browserInflate } from './out-dpi.ts';
import type { DeliveryRule } from './rule.ts';

export type DeliveryRequest =
  | { id: number; op: 'inspect'; name: string; bytes: ArrayBuffer }
  | { id: number; op: 'fix'; name: string; bytes: ArrayBuffer; rule: DeliveryRule };
export type DeliveryReply =
  | { id: number; ok: true; op: 'inspect'; facts: Facts; thumb: Blob | null }
  | { id: number; ok: true; op: 'fix'; png: ArrayBuffer; left: Finding[] }
  | { id: number; ok: false; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const THUMB = 96;

async function decode(bytes: Uint8Array, _info: FileInfo): Promise<RGBAImage> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'default' });
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height); const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new RangeError('この大きさの絵は開けません');
    ctx.drawImage(bmp, 0, 0);
    return { data: ctx.getImageData(0, 0, bmp.width, bmp.height).data, width: bmp.width, height: bmp.height };
  } finally { bmp.close(); }
}
/** 見出しの小さな絵（縦横の比はそのまま）。 */
async function thumbOf(im: RGBAImage): Promise<Blob> {
  const k = Math.min(1, THUMB / Math.max(im.width, im.height)); const w = Math.max(1, Math.round(im.width * k)); const h = Math.max(1, Math.round(im.height * k));
  const bmp = await createImageBitmap(new ImageData(im.data as Uint8ClampedArray<ArrayBuffer>, im.width, im.height), { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
  const c = new OffscreenCanvas(w, h); c.getContext('2d')!.drawImage(bmp, 0, 0); bmp.close();
  return c.convertToBlob({ type: 'image/png' });
}

async function handle(m: DeliveryRequest): Promise<{ reply: DeliveryReply; transfer: Transferable[] }> {
  const { facts, image } = await inspect(m.name, new Uint8Array(m.bytes), { inflate: browserInflate, decode });
  if (m.op === 'inspect') return { reply: { id: m.id, ok: true, op: 'inspect', facts, thumb: image ? await thumbOf(image).catch(() => null) : null }, transfer: [] };
  if (!image) throw new Error(facts.error ?? '開けません');
  const out = fixImage(image, m.rule);
  const png = tagPng(new Uint8Array(await (await encodePng(out)).arrayBuffer()), m.rule.dpi ?? facts.info?.dpi ?? null);
  return { reply: { id: m.id, ok: true, op: 'fix', png: png.buffer as ArrayBuffer, left: recheck(facts, out, png.length, m.rule) }, transfer: [png.buffer as ArrayBuffer] };
}
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (e: MessageEvent<DeliveryRequest>) => {
  queue = queue.then(async () => {
    try { const { reply, transfer } = await handle(e.data); scope.postMessage(reply, transfer); } catch (err) {
      const message = err instanceof RangeError ? 'メモリが足りません。ほかのタブを閉じるか、枚数を減らしてください' : err instanceof Error ? err.message : String(err);
      scope.postMessage({ id: e.data.id, ok: false, message } satisfies DeliveryReply);
    }
  });
};

/// <reference lib="webworker" />
// 一括専用の worker（編集の画面の worker・結果・設定には触れない。一括が終わったら executors.ts が閉じる）。
// 重い計算（読み込み・復元の仕上げ・色で抜く・線画・減色・ベクター化・最適化・PNG・PSD）だけを受け持つ。
// AI サーバとの通信は主の側（executors.ts）でやる（中止したとき、サーバのジョブを消せるように）。
// 頼みは 1 つずつ順に来る（runBatch は同時に 1 枚・1 手順）。復元の途中経過（AI の元）と切り抜きの入力だけ、頼みの間に持ち越す。
import { readPsd } from 'ag-psd';
import { vectorize } from '../core/pipeline.ts';
import { optimizeVector } from '../core/optimize.ts';
import type { RGBAImage, VectorImage, VectorizeOptions } from '../core/types.ts';
import { compositePsd, withFlatLayer } from '../export/psd-composite.ts';
import { buildLayeredPsd, DEFAULT_LINE_ART, psdVectorizeOptions } from '../export/psd.ts';
import { renderCanvas } from '../export/render.ts';
import { decodeFile, encodePng } from '../decode.ts';
import { colorViewOf, view8 } from '../delivery/doc-color.ts';
import { tagPng } from '../delivery/file-info.ts';
import { reduceImage } from '../color/reduce.ts';
import { readImageSize } from '../color/ui-model.ts';
import type { ReduceOptions } from '../color/types.ts';
import { keyMask } from '../cutout/key.ts';
import { extractLineArt } from '../cutout/lineart.ts';
import { compose, refineMask } from '../cutout/mask.ts';
import { reachFor } from '../cutout/state.ts';
import type { LineArtOptions, Mask, MaskRefine } from '../cutout/types.ts';
import { RestoreSession } from '../restore/process.ts';
import { fitsLimit, MAX_OUTPUT_PX } from '../restore/types.ts';
import type { FinishParams } from '../restore/types.ts';
import type { OptimizeOptions } from '../vecopt/types.ts';
import { BATCH_INPUT_MAX_PIXELS } from './types.ts';

export interface RawImage { data: ArrayBuffer; width: number; height: number }

export type BatchWorkerRequest =
  | { id: number; op: 'decode'; bytes: ArrayBuffer; name: string; /** 復元の倍率（開く前に出力の大きさを確かめる）。 */ scale?: number }
  | { id: number; op: 'restore-prepare'; image: RawImage; scale: number; sigma: number }
  | { id: number; op: 'restore-pixel'; image: RawImage; scale: number }
  | { id: number; op: 'restore-finish'; png: Blob; finish: FinishParams }
  | { id: number; op: 'cutout-border'; image: RawImage; tolerance: number; contiguous: boolean; refine: MaskRefine }
  | { id: number; op: 'cutout-ai-encode'; image: RawImage }
  | { id: number; op: 'cutout-ai-apply'; mask: Blob; refine: MaskRefine }
  | { id: number; op: 'lineart'; image: RawImage; options: LineArtOptions }
  | { id: number; op: 'reduce'; image: RawImage; options: ReduceOptions }
  | { id: number; op: 'vectorize'; image: RawImage; opts: VectorizeOptions }
  | { id: number; op: 'optimize'; vector: VectorImage; opts: OptimizeOptions }
  | { id: number; op: 'encode-png'; image: RawImage }
  | { id: number; op: 'psd'; image: RawImage; opts: VectorizeOptions; background: 'white' | 'transparent' };

export type BatchWorkerReply =
  | { id: number; type: 'progress'; fraction: number; text?: string }
  | { id: number; type: 'done'; result: unknown }
  | { id: number; type: 'error'; code: string; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;

class Fail extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const wrap = (r: RawImage): RGBAImage => ({ data: new Uint8ClampedArray(r.data), width: r.width, height: r.height });
const raw = (i: RGBAImage): RawImage => ({ data: i.data.buffer as ArrayBuffer, width: i.width, height: i.height });
const rawTransfer = (i: RGBAImage): { value: RawImage; transfer: Transferable[] } => ({ value: raw(i), transfer: [i.data.buffer as ArrayBuffer] });
const fmt = (n: number): string => n.toLocaleString('en-US');

let restore: RestoreSession | null = null;
let held: RGBAImage | null = null;

async function pngBlob(img: RGBAImage): Promise<Blob> {
  return encodePng(img);
}

async function pngToImage(blob: Blob): Promise<RGBAImage> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new RangeError(`この大きさの画像は読めません（${bmp.width}×${bmp.height}）`);
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { data: d.data, width: bmp.width, height: bmp.height };
  } finally {
    bmp.close();
  }
}

function tooLarge(w: number, h: number): Fail {
  return new Fail('too_large', `大きすぎます（${fmt(w)}×${fmt(h)}・${fmt(BATCH_INPUT_MAX_PIXELS / 10_000)} 万画素まで）`);
}

/** 先頭が 8BPS（PSD / PSB）か。 */
const isPsd = (b: Uint8Array): boolean => b.length >= 26 && b[0] === 0x38 && b[1] === 0x42 && b[2] === 0x50 && b[3] === 0x53;

/** 読み込み。大きさはヘッダで先に確かめ、大きすぎる絵はデコードしない。 */
function checkScaled(w: number, h: number, scale: number): void {
  if (scale > 1 && !fitsLimit(w, h, scale)) throw new Fail('too_large', `拡大後が大きすぎます（${fmt(w * scale)}×${fmt(h * scale)}・${fmt(MAX_OUTPUT_PX / 1e6)}M 画素まで）`);
}

async function decode(bytes: Uint8Array, name: string, scale = 1): Promise<RGBAImage> {
  if (bytes.length === 0) throw new Fail('unreadable', '空のファイルです');
  if (isPsd(bytes)) {
    const version = (bytes[4] << 8) | bytes[5];
    if (version !== 1) throw new Fail('unreadable', 'PSB（大きな PSD）は読めません');
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const h = dv.getUint32(14), w = dv.getUint32(18);
    if (w * h > BATCH_INPUT_MAX_PIXELS) throw tooLarge(w, h);
    checkScaled(w, h, scale);
    let comp: RGBAImage;
    try {
      const psd = withFlatLayer(view8(readPsd(bytes, { useImageData: true, skipThumbnail: true })));
      comp = colorViewOf(psd).show(compositePsd(psd).image);
    } catch (e) {
      throw new Fail('unreadable', `PSD を読めませんでした: ${e instanceof Error ? e.message : String(e)}`);
    }
    return comp;
  }
  const dims = readImageSize(bytes);
  if (dims && dims.width * dims.height > BATCH_INPUT_MAX_PIXELS) throw tooLarge(dims.width, dims.height);
  if (dims) checkScaled(dims.width, dims.height, scale);
  try {
    const d = await decodeFile(new File([bytes as BlobPart], name), () => {});
    // 大きさがヘッダで分からない形式だけ、ここで断る（縮めて読んだなら元が大きすぎた）
    if (d.originalSize) throw tooLarge(d.originalSize.width, d.originalSize.height);
    checkScaled(d.image.width, d.image.height, scale);
    return d.image;
  } catch (e) {
    if (e instanceof Fail) throw e;
    throw new Fail('unreadable', '読めません。形式が対応していないか、ファイルが壊れています');
  }
}

async function maskFromPng(blob: Blob): Promise<Mask> {
  const img = await pngToImage(blob);
  const n = img.width * img.height;
  const data = new Uint8Array(n);
  for (let i = 0; i < n; i++) data[i] = img.data[i * 4];
  return { data, width: img.width, height: img.height };
}

async function handle(m: BatchWorkerRequest, reply: (r: BatchWorkerReply, transfer?: Transferable[]) => void): Promise<void> {
  const done = (result: unknown, transfer: Transferable[] = []) => reply({ id: m.id, type: 'done', result }, transfer);
  const progress = (fraction: number, text?: string) => reply({ id: m.id, type: 'progress', fraction, ...(text ? { text } : {}) });
  switch (m.op) {
    case 'decode': {
      const img = await decode(new Uint8Array(m.bytes), m.name, m.scale ?? 1);
      const r = rawTransfer(img);
      done(r.value, r.transfer);
      return;
    }
    case 'restore-prepare': {
      restore = new RestoreSession();
      const aiInput = restore.prepare(wrap(m.image), m.scale, m.sigma);
      const png = await pngBlob(aiInput);
      done({ png });
      return;
    }
    case 'restore-pixel': {
      const s = restore ?? (restore = new RestoreSession());
      const r = s.pixel(wrap(m.image), m.scale);
      s.commitPixel();
      const t = rawTransfer(r.image);
      done(t.value, t.transfer);
      return;
    }
    case 'restore-finish': {
      const s = restore;
      if (!s) throw new Fail('internal', '復元の準備がありません');
      s.attachAi(await pngToImage(m.png));
      const r = s.finish(m.finish, 'pending');
      s.drop();
      restore = null;
      const t = rawTransfer(r.image);
      done(t.value, t.transfer);
      return;
    }
    case 'cutout-border': {
      const img = wrap(m.image);
      const k = keyMask(img, { colors: 'border', tolerance: m.tolerance, contiguous: m.contiguous });
      const refined = refineMask(k.mask, m.refine);
      const out = compose(img, refined, { defringe: m.refine.defringe, reach: reachFor(m.refine.shift) });
      const t = rawTransfer(out);
      done(t.value, t.transfer);
      return;
    }
    case 'cutout-ai-encode': {
      held = wrap(m.image);
      done({ png: await pngBlob(held) });
      return;
    }
    case 'cutout-ai-apply': {
      const img = held;
      held = null;
      if (!img) throw new Fail('internal', '切り抜きの入力がありません');
      const mask = await maskFromPng(m.mask);
      if (mask.width !== img.width || mask.height !== img.height) throw new Fail('engine_failed', `AI の結果の大きさが合いません（${mask.width}×${mask.height}）`);
      const out = compose(img, refineMask(mask, m.refine), { defringe: m.refine.defringe, reach: reachFor(m.refine.shift) });
      const t = rawTransfer(out);
      done(t.value, t.transfer);
      return;
    }
    case 'lineart': {
      const r = extractLineArt(wrap(m.image), m.options);
      const t = rawTransfer(r.image);
      done({ image: t.value, note: r.note ?? '' }, t.transfer);
      return;
    }
    case 'reduce': {
      const r = reduceImage(wrap(m.image), m.options);
      const t = rawTransfer(r.image);
      done(t.value, t.transfer);
      return;
    }
    case 'vectorize': {
      const img = wrap(m.image);
      const { vector } = vectorize(img, img.width, img.height, m.opts, (_stage, fraction) => progress(fraction));
      done(vector, [...new Set(vector.shapes.map((s) => s.path.buffer as ArrayBuffer))]);
      return;
    }
    case 'optimize': {
      const { vector } = optimizeVector(m.vector, m.opts);
      done(vector, [...new Set(vector.shapes.map((s) => s.path.buffer as ArrayBuffer))]);
      return;
    }
    case 'encode-png': {
      const blob = await pngBlob(wrap(m.image));
      const buf = tagPng(new Uint8Array(await blob.arrayBuffer()), null).slice().buffer; // sRGB の印
      done(buf, [buf]);
      return;
    }
    case 'psd': {
      const img = wrap(m.image);
      const { vector } = vectorize(img, img.width, img.height, psdVectorizeOptions(m.opts, DEFAULT_LINE_ART), (_stage, fraction) => progress(fraction * 0.8));
      progress(0.85);
      // 04 ベクターの「PSD で書き出す」と同じ組み立て。大きさは元の絵と同じ（1×）・背景は白。
      const r = await buildLayeredPsd(vector, { scale: 1, background: m.background, render: renderCanvas });
      const u = r.bytes;
      const buf = u.byteOffset === 0 && u.byteLength === (u.buffer as ArrayBuffer).byteLength ? (u.buffer as ArrayBuffer) : (u.buffer as ArrayBuffer).slice(u.byteOffset, u.byteOffset + u.byteLength);
      done(buf, [buf]);
      return;
    }
  }
}

scope.onmessage = (e: MessageEvent<BatchWorkerRequest>) => {
  const m = e.data;
  const reply = (r: BatchWorkerReply, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  handle(m, reply).catch((err: unknown) => {
    const code = err instanceof Fail ? err.code : err instanceof RangeError ? 'too_large' : 'engine_failed';
    reply({ id: m.id, type: 'error', code, message: err instanceof Error && err.message ? err.message : String(err) });
  });
};


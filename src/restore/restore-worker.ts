/// <reference lib="webworker" />
import type { RGBAImage } from '../core/types.ts';
import { attachAi, finalize, pixelResult, prepare, type RestoreState } from './process.ts';
import type { FidelityReport, FinishParams } from './types.ts';

// 重い計算（にじませ・Mitchell 拡大・仕上げ・検査・ドット絵・PNG 化）を回す module worker。
// 使い方: new Worker(new URL('./restore-worker.ts', import.meta.url), { type: 'module' })
// RGBA は { data: ArrayBuffer, width, height } で受け渡し、バッファは転送する（コピーしない）。

export interface RawImage { data: ArrayBuffer; width: number; height: number }

export type WorkerRequest =
  | { type: 'prepare'; id: number; original: RawImage; scale: number; prefilterSigma: number; wantRaw?: boolean }
  | { type: 'setAiPng'; id: number; png: Blob }
  | { type: 'setAiRaw'; id: number; image: RawImage }
  | { type: 'finish'; id: number; finish: FinishParams }
  | { type: 'pixel'; id: number; original: RawImage; scale: number }
  | { type: 'drop'; id: number };

export type WorkerReply =
  | { type: 'prepared'; id: number; png: Blob; input: RawImage | null }
  | { type: 'aiSet'; id: number; width: number; height: number }
  | { type: 'finished'; id: number; image: RawImage; report: FidelityReport; heatmap: RawImage; previewPng: Blob; heatmapPng: Blob | null }
  | { type: 'dropped'; id: number }
  | { type: 'error'; id: number; message: string; code?: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
let state: RestoreState | null = null;

const wrap = (r: RawImage): RGBAImage => ({ data: new Uint8ClampedArray(r.data), width: r.width, height: r.height });
const raw = (i: RGBAImage): RawImage => ({ data: i.data.buffer as ArrayBuffer, width: i.width, height: i.height });

async function encode(img: RGBAImage): Promise<Blob> {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data.buffer as ArrayBuffer, img.data.byteOffset, img.data.length), img.width, img.height), 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}
async function decode(blob: Blob): Promise<RGBAImage> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { data: d.data, width: bmp.width, height: bmp.height };
  } finally {
    bmp.close();
  }
}

async function finished(id: number, r: { image: RGBAImage; report: FidelityReport; heatmap: RGBAImage }): Promise<void> {
  const previewPng = await encode(r.image);
  // 差が無ければ熱の図は空なので PNG にしない
  let any = false;
  for (let i = 3; i < r.heatmap.data.length; i += 4) if (r.heatmap.data[i]) { any = true; break; }
  const heatmapPng = any ? await encode(r.heatmap) : null;
  const image = raw(r.image), heatmap = raw(r.heatmap);
  const reply: WorkerReply = { type: 'finished', id, image, report: r.report, heatmap, previewPng, heatmapPng };
  scope.postMessage(reply, [image.data, heatmap.data]);
}

scope.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'prepare': {
        const { state: st, aiInput } = prepare(wrap(m.original), m.scale, m.prefilterSigma);
        state = st;
        const png = m.wantRaw ? new Blob() : await encode(aiInput);
        // ブラウザ内 AI には生の画素を渡す（バッファは複製して転送。state 側の bled は残す）
        const input = m.wantRaw ? raw({ data: new Uint8ClampedArray(aiInput.data), width: aiInput.width, height: aiInput.height }) : null;
        scope.postMessage({ type: 'prepared', id: m.id, png, input } satisfies WorkerReply, input ? [input.data] : []);
        break;
      }
      case 'setAiPng':
      case 'setAiRaw': {
        if (!state) throw new Error('先に prepare が要ります');
        const ai = m.type === 'setAiPng' ? await decode(m.png) : wrap(m.image);
        attachAi(state, ai);
        scope.postMessage({ type: 'aiSet', id: m.id, width: ai.width, height: ai.height } satisfies WorkerReply);
        break;
      }
      case 'finish': {
        if (!state) throw new Error('先に prepare が要ります');
        await finished(m.id, finalize(state, m.finish));
        break;
      }
      case 'pixel': {
        const original = wrap(m.original);
        state = null;
        await finished(m.id, pixelResult(original, m.scale));
        break;
      }
      case 'drop':
        state = null;
        scope.postMessage({ type: 'dropped', id: m.id } satisfies WorkerReply);
        break;
    }
  } catch (err) {
    const code = err instanceof RangeError ? 'too_large' : undefined;
    scope.postMessage({ type: 'error', id: m.id, message: err instanceof Error ? err.message : String(err), code } satisfies WorkerReply);
  }
};
